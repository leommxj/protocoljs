import json
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def reference(data, offset, width, endian, bit_order, signed):
    scalar_width = width
    parts = []
    while width:
        byte, start = divmod(offset, 8)
        take = min(width, 8 - start)
        binary = f"{data[byte]:08b}"
        part = binary[start:start + take] if bit_order == "msb0" else binary[::-1][start:start + take][::-1]
        parts.append(part)
        offset += take
        width -= take
    value = int("".join(parts if endian == "big" else reversed(parts)), 2)
    return value - (1 << scalar_width) if signed and value >= 1 << (scalar_width - 1) else value


def expected_field(data, case):
    offset = case["bitOffset"]
    width = case.get("elementBits", case["bits"])
    dimensions = case.get("dimensions", [])

    def dimension(level):
        nonlocal offset
        if level < len(dimensions):
            return [dimension(level + 1) for _ in range(dimensions[level])]
        value = reference(data, offset, width, case["endian"], case["bitOrder"], case.get("signed", False))
        offset += width
        return value

    return dimension(0)


def leaves(value, indices=""):
    if isinstance(value, list):
        for index, child in enumerate(value):
            yield from leaves(child, f"{indices}[{index}]")
    else:
        yield indices, value


def integer_strings(value):
    return [integer_strings(item) for item in value] if isinstance(value, list) else str(value)


def c_constant(value, signed):
    if not signed:
        return f"UINT64_C({value})"
    if value == -(1 << 63):
        return "INT64_MIN"
    return f"-INT64_C({-value})" if value < 0 else f"INT64_C({value})"


def run():
    payload = json.loads((ROOT / "scripts/range_cases.json").read_text())
    data = bytes(payload["bytes"])
    cases = [
        dict(case, endian=endian, bitOrder=bit_order)
        for endian in ["big", "little"]
        for bit_order in ["msb0", "lsb0"]
        for case in payload["cases"]
    ]
    script = """
        import { readFileSync } from 'node:fs';
        import { formatFieldExpression, readField } from './range.js';
        const { cases, bytes } = JSON.parse(readFileSync(0, 'utf8'));
        console.log(JSON.stringify(cases.map(c => {
            const field = { ...c, elementBits: c.elementBits ?? c.bits, dimensions: c.dimensions ?? [], signed: c.signed ?? false };
            const options = { endian: c.endian, bitOrder: c.bitOrder };
            return {
                python: formatFieldExpression(field, 'python', options),
                c: formatFieldExpression(field, 'c', options),
                value: readField(Uint8Array.from(bytes), field, options)
            };
        }), (_, value) => typeof value === 'bigint' ? value.toString() : value));
    """
    generated = json.loads(subprocess.check_output(
        ["node", "--input-type=module", "-e", script], cwd=ROOT, text=True,
        input=json.dumps({"cases": cases, "bytes": list(data)}),
    ))
    lines = [
        "#include <stdint.h>",
        "#include <stdio.h>",
        "int main(void) {",
        "  uint8_t x[] = {" + ", ".join(str(b) for b in data) + "};",
    ]
    c_count = 0
    for i, (case, expressions) in enumerate(zip(cases, generated)):
        expected = expected_field(data, case)
        assert expressions["value"] == integer_strings(expected), ("JS", case)
        actual = eval(expressions["python"], {"__builtins__": {}, "x": data, "int": int})
        assert actual == expected, ("Python", case, actual, expected)
        if case.get("elementBits", case["bits"]) > 64:
            assert expressions["c"] is None, case
            continue
        c_count += 1
        signed = case.get("signed", False)
        dimensions = "".join(f"[{size}]" for size in case.get("dimensions", []))
        lines.append(f"  {'int64_t' if signed else 'uint64_t'} value_{i}{dimensions} = {expressions['c']};")
        for indices, value in leaves(expected):
            lines.extend([
                f"  if (value_{i}{indices} != {c_constant(value, signed)}) {{",
                f'    puts("C range case {i}{indices} failed");',
                "    return 1;",
                "  }",
            ])
    lines.extend(["  return 0;", "}"])
    with tempfile.TemporaryDirectory() as directory:
        source = Path(directory) / "range.c"
        executable = Path(directory) / "range"
        source.write_text("\n".join(lines))
        subprocess.run([
            "gcc", "-std=c99", "-O2", "-Wall", "-Wextra", "-Werror",
            "-fsanitize=undefined", "-fno-sanitize-recover=undefined",
            str(source), "-o", str(executable),
        ], check=True)
        subprocess.run([str(executable)], check=True)
    print(f"Range checks passed: {len(cases)} JS/Python, {c_count} C with UBSan.")


if __name__ == "__main__":
    run()

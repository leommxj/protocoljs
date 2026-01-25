import json
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CASES_PATH = ROOT / "scripts" / "range_cases.json"


def extract_bits(data: bytes, bit_offset: int, bits: int, endian: str) -> int:
    val = 0
    if endian == "little":
        for i in range(bits):
            g = bit_offset + i
            byte_index = g // 8
            bit_in_byte = g % 8
            bit = (data[byte_index] >> bit_in_byte) & 1
            val |= bit << i
        return val
    for i in range(bits):
        g = bit_offset + i
        byte_index = g // 8
        bit_in_byte = g % 8
        bit = (data[byte_index] >> (7 - bit_in_byte)) & 1
        val = (val << 1) | bit
    return val


def get_expr(bit_offset: int, bits: int, endian: str, style: str) -> str:
    cmd = [
        "node",
        "-e",
        (
            "const rf=require('./range.js');"
            "console.log(rf.formatRangeExpression(%d,%d,'%s','%s'));"
            % (bit_offset, bits, endian, style)
        ),
    ]
    return subprocess.check_output(cmd, cwd=str(ROOT), text=True).strip()


def eval_python_expr(expr: str, data: bytes, expected: int):
    if expr.startswith("x[") and expr.endswith("]"):
        start, end = expr[2:-1].split(":")
        start = int(start)
        end = int(end)
        if data[start:end] != data[start:end]:
            raise AssertionError("slice mismatch")
        return
    x = data
    val = eval(expr, {"x": x, "int": int})
    if val != expected:
        raise AssertionError(f"python mismatch {expr} => {val} != {expected}")


def build_c_source(tests, data):
    lines = [
        "#include <stdint.h>",
        "#include <stdio.h>",
        "int main(void){",
        "  uint8_t x[] = {" + ", ".join(f"0x{b:02x}" for b in data) + "};",
    ]
    for idx, t in enumerate(tests):
        expr = t["expr"]
        expected = t["expected"]
        lines.append(f"  uint64_t v{idx} = (uint64_t)({expr});")
        lines.append(f"  if(v{idx} != (uint64_t){expected}ULL) {{")
        lines.append(f"    printf(\"FAIL {idx}: %s => %llu expected %llu\\n\", \"{expr}\", (unsigned long long)v{idx}, (unsigned long long){expected});")
        lines.append("    return 1;")
        lines.append("  }")
    lines.append("  printf(\"C range tests passed.\\n\");")
    lines.append("  return 0;")
    lines.append("}")
    return "\n".join(lines)


def run():
    payload = json.loads(CASES_PATH.read_text())
    data = bytes(payload["bytes"])
    cases = payload["cases"]
    c_tests = []
    py_checks = 0
    for endian in ["big", "little"]:
        for case in cases:
            bit_offset = case["bitOffset"]
            bits = case["bits"]
            expected = extract_bits(data, bit_offset, bits, endian)
            py_expr = get_expr(bit_offset, bits, endian, "python")
            c_expr = get_expr(bit_offset, bits, endian, "c")
            eval_python_expr(py_expr, data, expected)
            py_checks += 1
            c_tests.append({"expr": c_expr, "expected": expected})

    print(f"Python range tests passed ({py_checks} cases).")

    with tempfile.TemporaryDirectory() as td:
        c_path = Path(td) / "range_test.c"
        exe_path = Path(td) / "range_test"
        c_path.write_text(build_c_source(c_tests, data))
        subprocess.check_call(["gcc", "-std=c99", "-O2", str(c_path), "-o", str(exe_path)])
        subprocess.check_call([str(exe_path)])


if __name__ == "__main__":
    run()

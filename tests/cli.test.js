import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const cli = fileURLToPath(new URL("../cli.js", import.meta.url));
const run = (args, input = "") => spawnSync(process.execPath, [cli, ...args], { input, encoding: "utf8" });

test("CLI renders compact text, C/C++ structs and configurable platforms", () => {
  for (const [args, source, expected] of [
    [[], "A:64,B:8", /B/],
    [[], "// header\nA:64\nB:8", /B/],
    [["--input", "c", "--platform", "LP64"], "struct S { uint8_t a; long b; };", /b/],
    [["--input", "cpp"], "constexpr int N = 2; using Sample = int16_t; struct Header { uint8_t tag; }; struct Packet { Header header; Sample samples[N]; };", /header.tag/],
    [["--input", "c", "--root", "Header"], "struct Header { uint16_t tag; }; struct Packet { uint16_t body; };", /tag/],
    [["--help"], "", /Usage:/]
  ]) {
    const output = run(args, source);
    assert.equal(output.status, 0, output.stderr);
    assert.match(output.stdout, expected);
  }
  const override = run(["--bits", "32", "--numbers", "n"], "A:32?bits=16");
  assert.equal(override.status, 0, override.stderr);
  const lines = override.stdout.trimEnd().split("\n");
  assert.equal(lines.length, 3);
  assert.equal(lines[0].length, 65);
  assert.match(lines[1], /A/);
  const custom = run(["--input", "c", "--int-bits", "16", "--pointer-bits", "16", "--char-signed", "y", "--bits", "64", "--numbers", "n"], "int value; void *ptr;");
  assert.equal(custom.status, 0, custom.stderr);
  assert.equal(custom.stdout.trimEnd().split("\n")[0].length, 65);
});

test("CLI rejects malformed input and arguments without partial output", () => {
  for (const [args, source] of [
    [[], "A:8junk"],
    [["--input", "unknown"], "A:8"],
    [["--bits"], "A:8"],
    [["--unknown"], "A:8"],
    [["one", "two"], "A:8"],
    [["--input", "c", "--platform", "unknown"], "int x;"],
    [["--input", "c", "--int-bits", "3"], "int x;"],
    [["--input", "c", "--root", "Missing"], "struct S { int x; };"],
    [["--char-signed", "maybe"], "A:8"],
  ]) {
    const output = run(args, source);
    assert.equal(output.status, 1);
    assert.equal(output.stdout, "");
    assert.match(output.stderr, /^protocoljs: /);
  }
});

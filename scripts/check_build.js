import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";

const root = new URL("../dist/", import.meta.url);
assert.equal(await readFile(new URL("CNAME", root), "utf8"),
  await readFile(new URL("../public/CNAME", import.meta.url), "utf8"), "Missing or changed Pages domain.");
const html = await readFile(new URL("index.html", root), "utf8");
const scripts = [...html.matchAll(/<script\b[^>]*>/g)].map(match => match[0]);
assert(scripts.some(tag => /type="module"/.test(tag)), "Missing application module in built HTML.");
const styles = html.match(/<link\b[^>]*rel="stylesheet"[^>]*>/g) ?? [];
for (const tag of [...scripts, ...styles]) {
  const path = tag.match(/(?:src|href)="([^"]+)"/)?.[1];
  assert(path?.startsWith("./"), `Expected a bundled local asset: ${tag}`);
  const contents = await readFile(new URL(path, root));
  assert(contents.length > 0, `Empty built asset: ${path}`);
}
const assets = await readdir(root, { recursive: true });
const bundledCode = (await Promise.all(assets.filter(path => path.endsWith(".js"))
  .map(path => readFile(new URL(path, root), "utf8")))).join("\n");
for (const name of ["web-tree-sitter", "tree-sitter-c", "tree-sitter-cpp"]) {
  const path = assets.find(path => path.startsWith(`assets/${name}-`) && path.endsWith(".wasm"));
  assert(path, `Missing bundled WASM: ${name}`);
  assert(bundledCode.includes(path.split("/").at(-1)), `Unreferenced bundled WASM: ${path}`);
  const contents = await readFile(new URL(path, root));
  assert(contents.subarray(0, 4).equals(Buffer.from([0, 97, 115, 109])), `Invalid WASM: ${path}`);
}
const licenses = await readFile(new URL("THIRD_PARTY_LICENSES.txt", root), "utf8");
for (const name of ["web-tree-sitter 0.27.2", "tree-sitter-c 0.24.1", "tree-sitter-cpp 0.23.4"]) {
  assert(licenses.includes(name), `Missing third-party license: ${name}`);
}
assert.equal(licenses.match(/Permission is hereby granted/g)?.length, 3, "Missing MIT license text.");
console.log("Built HTML and C/C++ parser reference complete local assets and licenses.");

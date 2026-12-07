import { readFileSync } from "node:fs";

export default {
  base: "./",
  build: { target: "esnext" },
  server: { host: "0.0.0.0" },
  plugins: [{
    name: "parser-licenses",
    generateBundle() {
      const source = [
        ["web-tree-sitter 0.27.2", "./node_modules/web-tree-sitter/LICENSE"],
        ["tree-sitter-c 0.24.1", "./vendor/tree-sitter/LICENSE-c"],
        ["tree-sitter-cpp 0.23.4", "./vendor/tree-sitter/LICENSE-cpp"]
      ].map(([name, path]) => `${name}\n\n${readFileSync(new URL(path, import.meta.url), "utf8")}`).join("\n\n");
      this.emitFile({ type: "asset", fileName: "THIRD_PARTY_LICENSES.txt", source });
    }
  }]
};

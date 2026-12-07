import { Language, Parser } from "web-tree-sitter";

const grammarUrls = {
  c: new URL("./vendor/tree-sitter/tree-sitter-c.wasm", import.meta.url),
  cpp: new URL("./vendor/tree-sitter/tree-sitter-cpp.wasm", import.meta.url)
};

let initialization;
let parsers;

export function initCParser({ runtime, c = grammarUrls.c, cpp = grammarUrls.cpp } = {}) {
  initialization ??= (async () => {
    await Parser.init(runtime ? { locateFile: () => String(runtime) } : undefined);
    const loaded = {};
    for (const [name, url] of Object.entries({ c, cpp })) {
      const language = await Language.load(url);
      const parser = new Parser();
      parser.setLanguage(language);
      loaded[name] = parser;
    }
    parsers = loaded;
  })();
  return initialization;
}

export function parseSyntax(source, language = "c") {
  if (!parsers?.[language]) throw new Error("Initialize the C/C++ parser before parsing.");
  return parsers[language].parse(source);
}

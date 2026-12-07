#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { initCParser, normalizePlatform, parse, parseCStruct, renderAscii } from "./protocol.js";

const help = `Usage: node cli.js [file|-] [options]

Reads standard input when no file is given.
  --input protocol|c|cpp        Input format (default: protocol)
  --platform ILP32|LP64|LLP64    Type widths preset (default: LP64)
  --root NAME                   Select a struct (default: last definition)
  --short-bits N                Override short width
  --int-bits N                  Override int width
  --long-bits N                 Override long width
  --pointer-bits N              Override pointer width
  --bool-bits N                 Override bool width
  --char-signed y|n             Interpret plain char as signed or unsigned
  --bits N                      Bits per diagram row
  --numbers y|n                 Show diagram rulers
  --labelmin N                  Minimum field width for a label
  --help                        Show this help

C/C++ declarations use packed field order, without ABI padding.
`;

async function main(args) {
  const options = { input: "protocol", platform: "LP64" };
  const overrides = {};
  const platformOverrides = {};
  const widthOptions = {
    "short-bits": "shortBits", "int-bits": "intBits", "long-bits": "longBits",
    "pointer-bits": "pointerBits", "bool-bits": "boolBits",
  };
  let file;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--help" || arg === "-h") {
      process.stdout.write(help);
      return;
    }
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      if (!["input", "platform", "root", "bits", "numbers", "labelmin", "char-signed"].includes(key) && !Object.hasOwn(widthOptions, key)) {
        throw new Error(`Unknown option: ${arg}`);
      }
      const value = args[++i];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`Missing value for ${arg}`);
      }
      if (Object.hasOwn(widthOptions, key)) platformOverrides[widthOptions[key]] = Number(value);
      else if (key === "char-signed") {
        if (!["y", "n"].includes(value)) throw new Error("--char-signed expects y or n.");
        platformOverrides.charSigned = value === "y";
      } else if (["bits", "numbers", "labelmin"].includes(key)) overrides[key] = value;
      else options[key] = value;
    } else {
      if (file !== undefined) throw new Error("Provide one input file or use standard input.");
      file = arg;
    }
  }
  if (!["protocol", "c", "cpp"].includes(options.input)) throw new Error("Unknown input format.");
  const source = readFileSync(file === undefined || file === "-" ? 0 : file, "utf8");
  let model;
  if (options.input === "protocol") model = parse(source, overrides);
  else {
    const platform = normalizePlatform({ ...normalizePlatform(options.platform), ...platformOverrides });
    await initCParser();
    model = parseCStruct(source, { language: options.input, platform, root: options.root, options: overrides });
  }
  process.stdout.write(renderAscii(model) + "\n");
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`protocoljs: ${error.message}\n`);
  process.exitCode = 1;
}

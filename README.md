# ProtocolJS

A browser tool and JavaScript library for fixed protocol layouts, inspired by [Protocol](https://github.com/luismartingarcia/protocol).

Write a protocol description or paste C/C++ declarations to generate an ASCII diagram, inspect field offsets and get Python/C read expressions. Optional hex input lets you check fields against packet bytes. The UI includes 40 templates, ASCII copy, text download and local draft autosave. Tree-sitter and its C/C++ grammars run locally through WebAssembly; no backend or CDN is required.

## Run

Use Node.js 22.12 or newer.

```sh
npm ci
npm run dev
npm run build
npm run preview
```

On shared filesystems without symbolic link support, use `npm ci --no-bin-links`. The scripts call Node entry points directly.

The development server listens on `0.0.0.0`. `dist/` is a self-contained static site. `npm run deploy` builds and checks it, then publishes to the `gh-pages` branch with Jekyll disabled. The existing domain, [protocoljs.leommxj.com](https://protocoljs.leommxj.com), is preserved by `public/CNAME`.

## Write a fixed layout

Every field has a fixed position and width. Definitions do not depend on packet values, and arrays have constant lengths.

Use one field per line:

```text
// Header
Type:8
Flags:8
Length:16

// Fixed payload
Data:64
```

The original comma syntax also works: `Type:8,Flags:8,Length:16,Data:64`. Blank lines and `//` comments are allowed. Widths are positive integers in bits; offsets start at zero.

Optional display settings follow `?`:

```text
Type:8
Flags:8
Length:16
?bits=16,numbers=n
```

`bits` sets the diagram row width, `numbers` controls rulers, and `labelmin` sets the minimum labelled segment width. Drawing characters can be set with `startchar`, `endchar`, `oddchar`, `evenchar` and `sepchar`.

The page parses as you type. Protocol, C and C++ keep separate source drafts on this device. C and C++ share display and platform settings. Tab inserts four spaces, Shift+Tab leaves the editor, and Ctrl/Cmd+Enter parses immediately. Display controls preserve authored fields and comments; comments in the option suffix move below the rewritten options. C/C++ input retains its source; the collapsed bit layout shows widths and display options. All fields, bytes and decoded values are displayed without truncation or pagination. Select a field to highlight its packet bytes and copy its read expression; arrow keys move between fields. Dashed borders indicate partial bytes.

## C and C++ declarations

Fixed-width integer types make definitions easy to read and independent of platform integer widths:

```c
#define SAMPLES 3
typedef int16_t sample_t;

struct Header {
    uint8_t type;
    unsigned flags:3, code:5;
};

struct Packet {
    struct Header header;
    sample_t values[SAMPLES];
    uint8_t data[8];
};
```

You can also paste member declarations after any required type and constant definitions, without an enclosing struct. These members form the root layout; the helper structures are not separately selectable in this mode. Integer types, pointers, fixed arrays (including multiple dimensions), comma declarations, bitfields, `const`/`volatile`/`restrict` and comments are supported. Signed types decode as signed integers; arrays decode element by element in declaration order.

Named structures can be reused and nested, including fixed arrays of structures. Select the root structure in the page or pass `--root` to the CLI; the default is the last top-level structure. Nested members become paths such as `header.type` and `items[0].value`. Arrays of integers retain their dimensions; arrays of structures expand in their actual declaration order.

Select C++ for simple `using` aliases, `constexpr` integer constants and standard fixed-width types such as `std::uint16_t`:

```cpp
constexpr int COUNT = 3;
using Sample = std::int16_t;
struct Header { std::uint8_t type; };
struct Packet {
    Header header;
    Sample samples[COUNT];
};
```

Simple integer/struct `typedef` aliases and object-like `#define` constants may precede the declarations. Types and constants resolve in order, so a definition can refer to earlier names. Define values must be a single integer literal, an earlier constant name, or a fully parenthesized expression such as `#define COUNT (SAMPLES * 2)`. This keeps their meaning consistent with C macro expansion. Includes are ignored; function macros and other preprocessor directives are unsupported.

C/C++ import uses **tightly packed field order**, without compiler padding or ABI bitfield allocation. `char a; int b;` places `b` at byte 1 in this tool. Unnamed positive-width bitfields become padding fields. Unions, enums, empty structs, standalone forward declarations, floating-point types, function pointers, flexible arrays, field initializers and zero-width bitfields are rejected. C++ classes, inheritance, methods, templates and namespace blocks are outside the supported subset. Unsupported declarations produce an error rather than disappearing from the layout.

Array sizes and bit widths must be constant integer expressions. Expressions support unsuffixed signed 32-bit integers, earlier constant names, parentheses, arithmetic and bitwise operators. Division truncates toward zero. Overflow, integer suffixes and shifts of negative values are unsupported. This arithmetic stays signed 32-bit under every platform preset; it does not simulate C integer promotions. `constexpr` accepts signed integer types, `bool`, and unsigned types narrower than the configured `int`; values must fit the declared type. Wider unsigned constants are rejected because their arithmetic would require unsigned conversion rules.

## Platform parameters

ILP32, LP64 and LLP64 provide common integer and pointer widths. Open the platform settings to customize them:

| Setting | Accepted values (bits) | LP64 default |
| --- | --- | --- |
| `shortBits` | 16, 32, 64 | 16 |
| `intBits` | 16, 32, 64 | 32 |
| `longBits` | 32, 64 | 64 |
| `pointerBits` | 16, 32, 64 | 64 |
| `boolBits` | 8, 16, 32, 64 | 8 |
| `charSigned` | `false` or `true` | `false` |

Integer widths must satisfy `short ≤ int ≤ long ≤ long long`. Bytes and `char` are always 8 bits, and `long long` is 64 bits. Fixed-width types such as `int16_t` retain their declared width. `size_t`, `intptr_t` and `uintptr_t` use the configured pointer width. Partial configuration objects inherit LP64 defaults. Byte order and bit numbering remain independent inspector settings. Platform parameters describe type widths, not compiler ABI alignment.

## Library

The API uses ES modules. Protocol and C/C++ inputs produce the same field model. In Node.js:

```js
import { initCParser, parse, parseCStruct, renderAscii, toSpec } from './protocol.js';
import { parseHex, readBits, readField, formatFieldExpression } from './range.js';

const model = parse('Type:8\nLength:16', { bits: 16 });
console.log(model.fields, renderAscii(model));
console.log(toSpec(model));

await initCParser();
const imported = parseCStruct('uint8_t type; int16_t values[2];', {
    language: 'c',
    platform: 'LP64',
});
const bytes = parseHex('08 ff fe 00 10');
const options = { endian: 'big', bitOrder: 'msb0' };
console.log(readBits(bytes, 8, 16, options)); // 65534n
console.log(readField(bytes, imported.fields[1], options)); // [-2n, 16n]
console.log(formatFieldExpression(imported.fields[1], 'python', options));
```

`parse(text, overrides)` accepts protocol text without parser initialization. Call `await initCParser()` once before using `parseCStruct(code, settings)`; subsequent parses are synchronous. Settings are `{ language: 'c' | 'cpp', platform, root, options }`: `platform` accepts a preset name or a partial configuration object, `root` selects a top-level structure, and `options` contains diagram settings such as `{ bits: 16 }`. Defaults are C, LP64, the last structure and default diagram settings.

In a Vite browser entry, pass the bundled runtime URL during initialization, as `app.js` does. The C/C++ grammar URLs are included by the library:

```js
import runtime from 'web-tree-sitter/web-tree-sitter.wasm?url';
import { initCParser } from './protocol.js';
await initCParser({ runtime });
```

Both parsers compute each field's `bits`, `bitOffset`, integer `byteOffset`, and the model's `totalBits`. Fields also carry `type`, `signed`, `elementBits` and `dimensions`. Protocol fields are raw unsigned bits with no array dimensions; C/C++ fields retain their scalar widths and array shape. C/C++ models also provide `roots` and the selected `root`. Invalid input throws `Error`; source errors include `line` and `column` where available.

`renderAscii(model)` and `toSpec(model)` consume parsed models directly. `toSpec` writes one field per line and only nondefault options. It preserves the bit layout, not C types, signedness or array dimensions. `setOptions(text, normalizedOptions)` replaces the display option suffix and keeps all comments; field text stays unchanged. Definitions are plain text; the JavaScript model is an internal/library representation, not another input format.

`readBits(data, offset, bits, options)` returns a `BigInt`; `signed: true` enables two's-complement decoding. `readField(data, field, options)` uses the field's signedness and returns a `BigInt` or nested arrays of `BigInt`. Byte order controls how byte portions are combined; `msb0`/`lsb0` controls where numbering starts within each byte. For `b3 6a`, a 9-bit field at offset 3 is `0x136` with big/MSB0, `0xd3` with little/MSB0, `0x16a` with big/LSB0 and `0x156` with little/LSB0. Full-byte fields retain each byte's numeric value in either numbering mode.

`formatRangeExpression(offset, bits, style, options)` generates a scalar read expression. `formatFieldExpression(field, style, options)` also handles signed types and fixed arrays. `style` is `python` or `c`; options default to big endian, MSB0. Python expressions return integers or nested lists. C output is a scalar expression or an array initializer and requires `#include <stdint.h>`. It supports element widths up to 64 bits, including unaligned scalars spanning nine bytes; wider scalars return `null`. Callers must provide enough bytes before evaluating generated expressions; the JavaScript readers check buffer length.

## CLI

Reads a definition file or standard input and writes ASCII:

```sh
printf 'Type:8,Length:16' | node cli.js
node cli.js packet.h --input c --platform LP64
node cli.js packet.hpp --input cpp --root Packet
node cli.js packet.h --input c --platform ILP32 --int-bits 16 --pointer-bits 16
node cli.js packet.txt --bits 16 --numbers n
node cli.js --help
```

## Checks

```sh
npm test        # Node tests and generated Python/C execution checks
npm run check   # Tests, production build and bundled asset checks
```

Tests require Python 3 and GCC with UndefinedBehaviorSanitizer. Table-driven checks cover parsing, layout regressions, C/C++ import, CLI and generated expressions. Byte extraction checks include both byte orders and bit numbering modes, 32/64-bit high bits, and unaligned fields spanning nine bytes.

The C/C++ path is Tree-sitter syntax trees → declaration model → type resolution and packed fields. `c-syntax.js` loads the runtime and grammars, `c-parser.js` extracts declarations, `c-layout.js` resolves types/constants and expands fixed structures, and `platforms.js` defines the type-width settings. `protocol.js` computes final offsets and diagrams; `range.js` reads packet values and generates expressions. `specs.js` holds templates and `app.js` owns browser interaction.

## Current scope

Layouts are fixed. Templates are examples; adjust their optional/payload fields to the exact fixed structure you need. No lengths are inferred from packet values or field names.

Chinese and other variable-width glyphs may misalign in ASCII because label layout uses string length. Field names cannot contain description separators or control characters. There are no application-imposed content size limits; rendering remains synchronous for ordinary protocol definitions.

## License

See [LICENSE](LICENSE). Vendored grammars retain their MIT licenses in `vendor/tree-sitter/`; the build includes runtime and grammar notices in `THIRD_PARTY_LICENSES.txt`.

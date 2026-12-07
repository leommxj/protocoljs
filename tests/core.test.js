import test from 'node:test';
import assert from 'node:assert/strict';
import { specs, platforms, parse, parseCStruct, initCParser, normalizePlatform, normalizeOptions, setOptions, toSpec, renderAscii } from '../protocol.js';

await initCParser();

test('text definitions normalize with validated options and fixed offsets', () => {
    const model = parse('Flag:3,Value:13?bits=16,numbers=n', { numbers: true });
    assert.deepEqual(model.fields, [
        { name: 'Flag', bits: 3, bitOffset: 0, byteOffset: 0, type: 'bits', signed: false, elementBits: 3, dimensions: [] },
        { name: 'Value', bits: 13, bitOffset: 3, byteOffset: 0, type: 'bits', signed: false, elementBits: 13, dimensions: [] }
    ]);
    assert.equal(model.totalBits, 16);
    assert.equal(model.options.numbers, true);
    assert.deepEqual(parse(toSpec(model)), model);
    assert.equal(toSpec(parse('A:8,B:16')), 'A:8\nB:16');
    assert.equal(toSpec(parse('A:8?numbers=n')), 'A:8\n?numbers=false');
    const multiline = '// header? ignored\nFlag:3, // flag\n\nValue:13 // value\n?bits=16,numbers=n\n';
    assert.deepEqual(parse(multiline, { numbers: true }), model);
    const changed = setOptions(multiline, model.options);
    assert.ok(changed.startsWith(multiline.slice(0, multiline.lastIndexOf('?'))));
    assert.deepEqual(parse(changed), model);
    assert.equal(setOptions('A:8 // keep?', { numbers: false }), 'A:8 // keep?\n?numbers=false');
    const commentedOptions = 'A:8\n?bits=16 // Row width\n// Keep this explanation\n';
    for (const options of [{ bits: 32 }, { bits: 16, numbers: false }]) {
        const updated = setOptions(commentedOptions, options);
        assert.match(updated, /\/\/ Row width\n\/\/ Keep this explanation/);
        assert.deepEqual(parse(updated).options, parse('A:8', options).options);
        assert.equal(setOptions(updated, options), updated);
    }
    assert.equal(parse('A:1').options.bits, 32);
    assert.deepEqual(normalizeOptions({ BITS: '16', numbers: 'n' }), { bits: 16, numbers: false });
    assert.deepEqual(normalizeOptions({}), {});
    assert.equal(parseCStruct('int a;', { options: { bits: 16 } }).options.bits, 16);
    assert.equal(parse('A:65537?bits=257,labelmin=300').totalBits, 65537);
    assert.equal(parse(Array(4097).fill('A:1').join(',')).fields.length, 4097);
    assert.equal(parse(`A:${Number.MAX_SAFE_INTEGER}`).totalBits, Number.MAX_SAFE_INTEGER);
    assert.equal(parse('A:1?startchar= ,endchar= ').options.startchar, ' ');
    assert.equal(parse('A:8\n?sepchar=| // separator\n').options.sepchar, '|');
});

test('invalid DSL inputs fail before rendering', () => {
    for (const input of ['', 'A', ':8', 'A:0', 'A:-1', 'A:0.5', 'A:Infinity', 'A:8junk', 'A:8,',
        'A:1?bits=0.5', 'A:1?bits=0', 'A:1?numbers=maybe', 'A:1?labelmin=0',
        'A:1?wat=1', 'A:1?__proto__=x', 'A:1?constructor=x', 'A:1?bits=8,bits=16', 'A:1?bits=8?', 'A:1?sepchar=xx', 'A:8,\n,B:8', 'A:8\nB', 'A:8,,B:8', 'A:8,\n// end',
        `A:${Number.MAX_SAFE_INTEGER},B:1`, `A:${Number.MAX_SAFE_INTEGER + 1}`]) {
        assert.throws(() => parse(input), Error, input);
    }
    assert.throws(() => parse('A:8\nB:no'), error => error.line === 2 && error.column === 1 && /field 2/.test(error.message));
    for (const input of [null, [], {}, { fields: [{ name: 'A', bits: 8 }] }]) {
        assert.throws(() => parse(input), Error);
    }
});

test('ASCII keeps trailing fields and constrains multirow labels and narrow rows', () => {
    assert.equal(Object.keys(specs).length, 40);
    for (const spec of Object.values(specs)) {
        const model = parse(spec);
        assert.ok(renderAscii(model).includes(model.options.sepchar));
        assert.deepEqual(parse(toSpec(model)), model);
    }
    const trailing = renderAscii(parse('A:64,B:8?numbers=n'));
    assert.match(trailing, /\|       B       \|/);
    assert.equal(trailing.split('\n').at(-1).length, 17);
    assert.equal(trailing.split('\n')[2], '+' + ' '.repeat(63) + '+');
    assert.ok(!renderAscii(parse('Tiny:1?numbers=n')).includes('T'));
    assert.ok(renderAscii(parse('Tiny:1?numbers=n,labelmin=1')).includes('T'));
    const continued = renderAscii(parse('A:5,B:20,C:7?bits=16,numbers=n')).split('\n')[2];
    assert.equal(continued, '+-+-+-+-+-+' + ' '.repeat(7) + '+-+-+-+-+-+-+-+');
    for (const spec of ['A very long label for a multiple-row field:64,B:8?numbers=n', 'Long:8?bits=1,numbers=n', 'A:5,B:70,C:3?bits=16,numbers=n']) {
        const model = parse(spec);
        const lines = renderAscii(model).split('\n');
        assert.ok(lines.every(line => line.length <= model.options.bits * 2 + 1));
        assert.ok(lines.length > 2);
    }
    assert.match(renderAscii(parse('A:1?bits=128')), /1 2 3 4 5 6 7/);
});

test('C and C++ declarations produce configurable tightly packed layouts', () => {
    assert.deepEqual(platforms, ['ILP32', 'LP64', 'LLP64']);
    for (const [platform, longBits, pointerBits] of [['ILP32', 32, 32], ['LP64', 64, 64], ['LLP64', 32, 64]]) {
        assert.equal(parseCStruct('struct Packet { unsigned a:3,b : 5; uint16_t values[3/2]; long sequence; void *next; };', { platform }).fields.map(({ name, bits }) => `${name}:${bits}`).join(','),
            `a:3,b:5,values:16,sequence:${longBits},next:${pointerBits}`);
    }
    for (const [source, expected] of [
        ['#include <stdint.h>\ntypedef struct { /* flags */ uint8_t tag; // payload\n char data[(1 << 2) + 1]; } Packet;', 'tag:8,data:40'],
        ['uint8_t type; uint16_t length; uint8_t payload[12];', 'type:8,length:16,payload:96'],
        ['unsigned first, second; unsigned long long count; signed char c;', 'first:32,second:32,count:64,c:8'],
        ['unsigned const int a; struct Inner { unsigned volatile long n; } inner;', 'a:32,inner.n:64'],
        ['int :3; int padding_1; int :2; int padding_3;', 'padding_2:3,padding_1:32,padding_4:2,padding_3:32'],
        ['#define ROWS 2\n#define COLS (ROWS + 1)\ntypedef signed short sample; typedef sample reading; struct Packet { reading values[ROWS][COLS]; unsigned flags:COLS; };', 'values:96,flags:3'],
        ['typedef int sample; struct S { sample sample; };', 'sample:32'],
        ['typedef int T; struct S { T T; T x; };', 'T:32,x:32'],
        ['typedef int sample; struct S { int sample; };', 'sample:32'],
        ['typedef short sample; struct S { const sample volatile sample[2]; };', 'sample:32'],
        ['struct S { uint8_t uint8_t; int uint16_t; size_t size_t; };', 'uint8_t:8,uint16_t:32,size_t:64'],
        ['char a[65537];', 'a:524296'],
        ['struct A { int a; struct B { int b; } nested; };', 'a:32,nested.b:32'],
        ['struct Outer { struct N { char x; } *p; struct N n; };', 'p:64,n.x:8'],
        ['_Bool flag:1; bool enabled:1; _Bool stored;', 'flag:1,enabled:1,stored:8'],
        ['short a[2][3]; int :3; int b:5;', 'a:96,padding_2:3,b:5'],
        ['uint8_t a[07 & 3]; uint8_t b[(-3 / 2) + 2];', 'a:24,b:8']
    ]) assert.equal(parseCStruct(source).fields.map(({ name, bits }) => `${name}:${bits}`).join(','), expected);
    assert.deepEqual(normalizePlatform({ intBits: 16, pointerBits: 16 }), { shortBits: 16, intBits: 16, longBits: 64, longLongBits: 64, pointerBits: 16, boolBits: 8, charSigned: false });
    const custom = parseCStruct('char c; short s; int i; long l; long long ll; bool b; size_t n; void *p;', {
        platform: { intBits: 16, longBits: 32, pointerBits: 16, boolBits: 16, charSigned: true }
    });
    assert.deepEqual(custom.fields.map(field => field.bits), [8, 16, 16, 32, 64, 16, 16, 16]);
    assert.equal(custom.fields[0].signed, true);
    const records = 'typedef struct { uint8_t kind; uint16_t values[2]; } Header; struct Packet { unsigned flag:3; Header header; Header items[2]; };';
    const packed = parseCStruct(records);
    assert.deepEqual(packed.roots, ['Header', 'Packet']);
    assert.equal(packed.root, 'Packet');
    assert.deepEqual(packed.fields.map(({ name, bitOffset }) => [name, bitOffset]), [
        ['flag', 0], ['header.kind', 3], ['header.values', 11], ['items[0].kind', 43], ['items[0].values', 51], ['items[1].kind', 83], ['items[1].values', 91]
    ]);
    assert.deepEqual(packed.fields[2].dimensions, [2]);
    assert.equal(parseCStruct(records, { root: 'Header' }).totalBits, 40);
    assert.deepEqual(parseCStruct('int field;').roots, []);
    assert.equal(parseCStruct('int field;').root, '');
    for (const [source, language] of [
        ['typedef struct { uint8_t tag; } Header; Header header; uint8_t body;', 'c'],
        ['struct Header { uint8_t tag; }; struct Header header; uint8_t body;', 'c'],
        ['using Header=struct { uint8_t tag; }; Header header; uint8_t body;', 'cpp']
    ]) {
        const bare = parseCStruct(source, { language });
        assert.deepEqual(bare.roots, []);
        assert.equal(bare.root, '');
        assert.deepEqual(bare.fields.map(field => field.name), ['header.tag', 'body']);
    }
    const aliasRoot = parseCStruct('using Header=struct { uint8_t tag; };', { language: 'cpp' });
    assert.deepEqual(aliasRoot.roots, ['Header']);
    assert.equal(aliasRoot.root, 'Header');
    for (const [source, expected] of [
        ['constexpr int N=2; using Sample=std::int16_t; struct Header { Sample n; }; using H=Header; struct Packet { H header; Header items[N]; };', 'header.n:16,items[0].n:16,items[1].n:16'],
        ['constexpr int N=2; struct Packet { int N; };', 'N:32'],
        ['constexpr int padding_1=2; struct S { int :3; int a[padding_1]; };', 'padding_1:3,a:64'],
        ['using T=char; struct S { struct T { short a; } t; T x; };', 't.a:16,x.a:16'],
        ['constexpr int N=2; struct N { char x; }; struct S { struct N value; };', 'value.x:8'],
        ['constexpr int N=2; struct N { N *p; };', 'p:64'],
        ['struct A { struct N { char x; } n; N n2; }; struct B { struct N { short x; } n; };', 'n.x:16'],
        ['#define N 2 // count\nstruct Packet { int a[N]; };', 'a:64'],
        ['struct S { unsigned /* flags */ long a; };', 'a:64']
    ]) assert.equal(parseCStruct(source, { language: 'cpp' }).fields.map(({ name, bits }) => `${name}:${bits}`).join(','), expected);
    const source = '#define ROWS 2\n#define COLS (ROWS + 1)\ntypedef signed short sample; struct Packet { sample values[ROWS][COLS]; unsigned flags:3; signed char delta; char raw; int32_t count; void **next; };';
    const model = parseCStruct(source);
    assert.deepEqual(model.fields.map(({ name, type, signed, elementBits, dimensions }) => ({ name, type, signed, elementBits, dimensions })), [
        { name: 'values', type: 'signed short', signed: true, elementBits: 16, dimensions: [2, 3] },
        { name: 'flags', type: 'unsigned int', signed: false, elementBits: 3, dimensions: [] },
        { name: 'delta', type: 'signed char', signed: true, elementBits: 8, dimensions: [] },
        { name: 'raw', type: 'char', signed: false, elementBits: 8, dimensions: [] },
        { name: 'count', type: 'int32_t', signed: true, elementBits: 32, dimensions: [] },
        { name: 'next', type: 'void **', signed: false, elementBits: 64, dimensions: [] }
    ]);
    assert.equal(parse(toSpec(model)).totalBits, model.totalBits);
    assert.match(renderAscii(model), /values/);
});

test('C and C++ reject unsupported semantics and preserve source positions', () => {
    for (const source of ['struct A { int a; }; garbage;', 'struct A { int a; union { int b; } u; };',
        'int values[];', 'int a = 2;', 'int a:0;',
        'int :0;', 'unsigned a:33;', 'int a extra;', 'float f;', '#define N(x) x\nint a[N(2)];', '#define N UNKNOWN\nint a[N];', '#define N N\nint a[N];', '#define N 1 + 2\nint a[N * 2];', '#define N (1) + 2\nint a[N];', 'typedef float sample; sample x;', 'typedef int sample[2]; sample x;', '#define N 2\nstruct S { int N; };', '#if 1\nint a;\n#endif', 'int a[1/0];',
        'long long a[2147483647][2147483647];', 'int a[1 << 64];', 'int a[1u];', 'int a[2147483647 + 1];', 'int a[((-2147483647-1) % -1)+1];', 'int a[(-1 >> 1) + 2];', 'int #include <stdint.h>\na;', 'int a[0];', 'int a[09];', 'int a[2.5];', 'int a; int a;', 'int a', 'int (*f)(int);', '_Bool x:2;', 'bool x:8;', 'int return;', 'struct A { int a; } int;', 'struct return { int a; };']) {
        assert.throws(() => parseCStruct(source), /C line|width|Total/, source);
    }
    for (const source of ['struct A { int a; }; struct B { A value; };', '#define int 8\nstruct Packet { int x; };',
        'struct A { struct A value; };', 'struct A { int broken:; };', '#include HEADER\nint x;', 'int __based(base) *p;', 'int * __sptr p;',
        '#define S 2\nstruct S { int x; };', 'typedef int Sample;\n#define Sample 2\nSample x;',
        '#define N 2\nstruct N *p;', 'int a[static 3];', 'struct S { int a[static 3]; };',
        'struct A { int x; }; struct B { struct A items[2147483647][2147483647]; };']) {
        assert.throws(() => parseCStruct(source), /C line/, source);
    }
    for (const source of ['struct Empty {}; struct Packet { Empty value; int x; };',
        'constexpr uint8_t N=256; struct Packet { uint8_t values[N]; };',
        'constexpr uint32_t N=0; struct Packet { uint8_t values[(N-1)/2+1]; };',
        'struct N { uint16_t x; }; using N=int; struct Packet { N n; };',
        'using N=int; struct N { int x; };',
        'constexpr int N=2; struct S { int N; int a[N]; };',
        'constexpr int N=2; struct S { int N[N]; };',
        'constexpr int N=2; struct S { int a[N]; int N; };',
        'using T=int; struct S { int T; T x; };',
        'constexpr int N=2; struct N { char x; }; struct S { N value; };',
        'struct A { struct N { char x; } n; }; struct B { N value; };',
        'struct A { struct N { char x; } n; }; struct B { struct N value; };',
        'using Big [[gnu::vector_size(16)]] = int; Big field;', 'template<class T> struct A { T value; };',
        'struct Base { int x; }; struct Derived : Base { int y; };', 'struct S { int method(); };', 'namespace N { struct S { int x; }; }']) {
        assert.throws(() => parseCStruct(source, { language: 'cpp' }), /C line/, source);
    }
    for (const keyword of ['and', 'concept', 'co_await', 'char8_t']) {
        assert.throws(() => parseCStruct(`int ${keyword};`, { language: 'cpp' }), /C line/, keyword);
    }
    for (const platform of ['unknown', { intBits: 8 }, { longBits: 16 }, { pointerBits: 8 }, { intBits: 64, longBits: 32 }, { charSigned: 1 }, { byteBits: 16 }]) {
        assert.throws(() => normalizePlatform(platform), Error);
    }
    assert.throws(() => parseCStruct('int a;', { language: 'rust' }), /language/);
    assert.throws(() => parseCStruct('struct Header { int x; };', { root: 'Missing' }), error => error.code === 'UNKNOWN_ROOT');
    assert.throws(() => parseCStruct('int a;', { platform: 'unknown' }), /platform/);
    assert.throws(() => parseCStruct('int a;\nfloat b;'), error => error.line === 2 && error.column === 1);
    assert.throws(() => parseCStruct('char a[count];'), error => error.line === 1 && /count/.test(error.message));
    assert.throws(() => parseCStruct('/* preamble */\ntypedef int Word;\n#define N (2 + 1)\n\nWord valid;\nfloat bad;'), error => error.line === 6 && error.column === 1);
    assert.throws(() => parseCStruct('/* preamble */\n#define N (2 + UNKNOWN)\nint a[N];'), error => error.line === 2 && error.column === 16);
});

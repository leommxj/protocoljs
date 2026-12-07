import test from 'node:test';
import assert from 'node:assert/strict';
import { readBits, readField, formatRangeExpression, formatFieldExpression, parseHex } from '../range.js';

test('hex, signed scalars and fixed arrays preserve byte order and bit numbering', () => {
    assert.deepEqual(parseHex('12 ab\n0x34 0Xcd'), Uint8Array.of(0x12, 0xab, 0x34, 0xcd));
    assert.deepEqual(parseHex('12ab34cd'), Uint8Array.of(0x12, 0xab, 0x34, 0xcd));
    assert.deepEqual(parseHex(''), new Uint8Array());
    for (const text of ['a', '0x', '00 junk', '12:ab', '0x12zz', '1 2', '12,ab']) assert.throws(() => parseHex(text));
    const bytes = Uint8Array.of(0xb3, 0x6a);
    for (const [offset, bits, endian, bitOrder, expected] of [
        [0, 16, 'big', 'msb0', 0xb36an], [0, 16, 'little', 'lsb0', 0x6ab3n],
        [3, 9, 'big', 'msb0', 0x136n], [3, 9, 'little', 'msb0', 0xd3n],
        [3, 9, 'big', 'lsb0', 0x16an], [3, 9, 'little', 'lsb0', 0x156n]
    ]) {
        assert.equal(readBits(bytes, offset, bits, { endian, bitOrder }), expected);
        const signed = expected >= 1n << BigInt(bits - 1) ? expected - (1n << BigInt(bits)) : expected;
        assert.equal(readBits(bytes, offset, bits, { endian, bitOrder, signed: true }), signed);
    }
    const field = { bitOffset: 0, bits: 16, elementBits: 4, dimensions: [2, 2], signed: true };
    assert.deepEqual(readField(bytes, field), [[-5n, 3n], [6n, -6n]]);
    assert.deepEqual(readField(bytes, { ...field, dimensions: [4] }), [-5n, 3n, 6n, -6n]);
    assert.equal(readField(bytes, { ...field, dimensions: [], bits: 16, elementBits: 16 }), -19606n);
    assert.match(formatFieldExpression(field), /^\[\[.*\], \[.*\]\]$/);
    assert.match(formatFieldExpression(field, 'c'), /^\{\{.*\}, \{.*\}\}$/);
    assert.equal(formatFieldExpression({ ...field, bits: 130, elementBits: 65, dimensions: [2] }, 'c'), null);
    assert.match(formatRangeExpression(0, 16, 'python', { signed: true }), /signed=True/);
    assert.equal(formatRangeExpression(0, 65544), 'int.from_bytes(x[0:8193], "big")');
    assert.equal(readBits(new Uint8Array(8193), 0, 65544), 0n);
    assert.match(formatRangeExpression(1, 64, 'c', { signed: true }), /INT64_MIN/);
    assert.equal(formatRangeExpression(0, 65, 'c'), null);
    assert.throws(() => readBits(bytes, 0, 17), /requires 3 bytes/);
    assert.throws(() => readField(bytes, { ...field, bits: 20, dimensions: [5] }), /requires 3 bytes/);
    for (const [offset, bits, options] of [[-1, 8], [0, 0], [0, 1.5], [Number.MAX_SAFE_INTEGER, 1],
        [0, Number.MAX_SAFE_INTEGER + 1], [0, 8, { endian: 'middle' }], [0, 8, { bitOrder: 'weird' }]]) {
        assert.throws(() => readBits(bytes, offset, bits, options));
    }
});

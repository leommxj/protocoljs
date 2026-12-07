function validate(bitOffset, bits, endian, bitOrder) {
    if (!Number.isSafeInteger(bitOffset) || bitOffset < 0 || !Number.isSafeInteger(bitOffset + bits)) throw new Error('Bit offset must be a nonnegative safe integer');
    if (!Number.isSafeInteger(bits) || bits < 1) throw new Error('Field width must be a positive safe integer');
    if (!['big', 'little'].includes(endian)) throw new Error(`Unknown byte order '${endian}'`);
    if (!['msb0', 'lsb0'].includes(bitOrder)) throw new Error(`Unknown bit order '${bitOrder}'`);
}

function portions(bitOffset, bits, endian, bitOrder) {
    const result = [];
    let remaining = bits;
    let consumed = 0;
    while (remaining > 0) {
        const start = bitOffset % 8;
        const width = Math.min(8 - start, remaining);
        result.push({ byte: Math.floor(bitOffset / 8), width,
            sourceShift: bitOrder === 'msb0' ? 8 - start - width : start,
            targetShift: endian === 'big' ? remaining - width : consumed });
        remaining -= width;
        consumed += width;
        bitOffset += width;
    }
    return result;
}

function checkData(data, bitOffset, bits) {
    if (!(data instanceof Uint8Array)) throw new Error('Data must be a Uint8Array');
    if (Math.ceil((bitOffset + bits) / 8) > data.length) throw new Error(`Field requires ${Math.ceil((bitOffset + bits) / 8)} bytes; data contains ${data.length}`);
}

export function readBits(data, bitOffset, bits, { endian = 'big', bitOrder = 'msb0', signed = false } = {}) {
    validate(bitOffset, bits, endian, bitOrder);
    checkData(data, bitOffset, bits);
    const value = portions(bitOffset, bits, endian, bitOrder).reduce((value, piece) => value |
        (BigInt((data[piece.byte] >> piece.sourceShift) & ((1 << piece.width) - 1)) << BigInt(piece.targetShift)), 0n);
    return signed && value >= (1n << BigInt(bits - 1)) ? value - (1n << BigInt(bits)) : value;
}

export function formatRangeExpression(bitOffset, bits, style = 'python', { endian = 'big', bitOrder = 'msb0', signed = false } = {}) {
    validate(bitOffset, bits, endian, bitOrder);
    if (!['python', 'c'].includes(style)) throw new Error(`Unknown expression style '${style}'`);
    if (style === 'c' && bits > 64) return null;
    if (style === 'python' && bitOffset % 8 === 0 && bits % 8 === 0) {
        return `int.from_bytes(x[${bitOffset / 8}:${(bitOffset + bits) / 8}], "${endian}"${signed ? ', signed=True' : ''})`;
    }
    const terms = portions(bitOffset, bits, endian, bitOrder).map(({ byte, width, sourceShift, targetShift }) => {
        let value = style === 'c' ? `((uint64_t)(uint8_t)x[${byte}])` : `x[${byte}]`;
        if (sourceShift) value = `(${value} >> ${sourceShift})`;
        if (width < 8) value = `(${value} & ${style === 'c' ? 'UINT64_C(' + ((1 << width) - 1) + ')' : (1 << width) - 1})`;
        if (targetShift) value = `(${value} << ${targetShift})`;
        return value;
    });
    const value = terms.length === 1 ? terms[0] : `(${terms.join(' | ')})`;
    if (!signed) return value;
    const signBit = 1n << BigInt(bits - 1);
    if (style === 'python') return `((${value} ^ ${signBit}) - ${signBit})`;
    const negative = bits === 64 ? 'INT64_MIN' : `-INT64_C(${signBit})`;
    return `((int64_t)(${value} & UINT64_C(${signBit - 1n})) + ((${value} & UINT64_C(${signBit})) ? ${negative} : INT64_C(0)))`;
}

function mapField(field, scalar) {
    let offset = field.bitOffset;
    function dimension(level) {
        if (level < field.dimensions.length) return Array.from({ length: field.dimensions[level] }, () => dimension(level + 1));
        const value = scalar(offset, field.elementBits);
        offset += field.elementBits;
        return value;
    }
    return dimension(0);
}

export function readField(data, field, options = {}) {
    const settings = { ...options, signed: field.signed };
    validate(field.bitOffset, field.bits, settings.endian ?? 'big', settings.bitOrder ?? 'msb0');
    checkData(data, field.bitOffset, field.bits);
    return mapField(field, (offset, bits) => readBits(data, offset, bits, settings));
}

export function formatFieldExpression(field, style = 'python', options = {}) {
    const settings = { ...options, signed: field.signed };
    validate(field.bitOffset, field.bits, settings.endian ?? 'big', settings.bitOrder ?? 'msb0');
    if (!['python', 'c'].includes(style)) throw new Error(`Unknown expression style '${style}'`);
    if (style === 'c' && field.elementBits > 64) return null;
    const expression = mapField(field, (offset, bits) => formatRangeExpression(offset, bits, style, settings));
    const format = value => Array.isArray(value)
        ? `${style === 'python' ? '[' : '{'}${value.map(format).join(', ')}${style === 'python' ? ']' : '}'}`
        : value;
    return format(expression);
}

export function parseHex(text) {
    if (typeof text !== 'string') throw new Error('Hex data must be text');
    const trimmed = text.trim();
    if (!trimmed) return new Uint8Array();
    const bytes = [];
    for (const token of trimmed.split(/\s+/)) {
        const value = token.replace(/^0x/i, '');
        if (!/^[\da-fA-F]+$/.test(value) || value.length % 2) throw new Error(`Invalid hex token '${token}': expected complete byte pairs`);
        for (let index = 0; index < value.length; index += 2) bytes.push(parseInt(value.slice(index, index + 2), 16));
    }
    return Uint8Array.from(bytes);
}

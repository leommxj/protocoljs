import { specs } from './specs.js';
import { parseCDeclarations } from './c-parser.js';
import { normalizePlatform } from './platforms.js';

export { specs };
export { initCParser } from './c-syntax.js';
export { platforms, platformPresets, normalizePlatform } from './platforms.js';
const defaults = { bits: 32, numbers: true, labelmin: 2, startchar: '+', endchar: '+', oddchar: '+', evenchar: '-', sepchar: '|' };

function integer(value, label, position) {
    if ((typeof value !== 'number' && typeof value !== 'string') ||
        (typeof value === 'string' && !/^\d+$/.test(value.trim())) ||
        !Number.isSafeInteger(Number(value)) || Number(value) < 1) {
        throw Object.assign(new Error(`${label} must be a positive safe integer`), position);
    }
    return Number(value);
}

export function normalizeOptions(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Options must be an object');
    const result = {};
    for (const [rawKey, value] of Object.entries(input)) {
        const key = rawKey.toLowerCase();
        if (!Object.hasOwn(defaults, key)) throw new Error(`Unknown option '${rawKey}'`);
        if (key === 'bits' || key === 'labelmin') {
            result[key] = integer(value, `Option '${key}'`);
        } else if (key === 'numbers') {
            const text = String(value).trim().toLowerCase();
            if (['1', 'y', 'yes', 'true'].includes(text)) result[key] = true;
            else if (['0', 'n', 'no', 'none', 'false'].includes(text)) result[key] = false;
            else throw new Error(`Invalid value for option 'numbers': ${value}`);
        } else {
            if (typeof value !== 'string' || value.length !== 1 || /[,:?=\p{Cc}]/u.test(value)) {
                throw new Error(`Option '${key}' must be one printable character excluding , : ? =`);
            }
            result[key] = value;
        }
    }
    return result;
}

function optionStart(source) {
    for (const match of source.matchAll(/\/\/[^\r\n]*|\?/g)) {
        if (match[0] === '?') return match.index;
    }
    return -1;
}

export function parse(input, overrides = {}) {
    if (typeof input !== 'string') throw new Error('Specification must be text');
    const separator = optionStart(input);
    const fieldText = (separator < 0 ? input : input.slice(0, separator)).replace(/\/\/[^\r\n]*/g, '');
    const lines = fieldText.split(/\r?\n/).map((text, index) => ({ text: text.trim(), line: index + 1, column: text.search(/\S/) + 1 })).filter(({ text }) => text);
    const rawFields = [];
    for (const [index, { text, line, column }] of lines.entries()) {
        const items = text.split(',');
        if (items.at(-1) === '' && index < lines.length - 1) items.pop();
        for (const item of items) {
            const location = `Line ${line}, field ${rawFields.length + 1}`;
            const match = /^([^:]+):([^:]+)$/.exec(item);
            if (!match) throw Object.assign(new Error(`${location}: expected name:bits`), { line, column });
            rawFields.push({ name: match[1].trim(), bits: match[2].trim(), location, line, column });
        }
    }
    const options = Object.create(null);
    if (separator >= 0) {
        const suffix = input.slice(separator + 1);
        if (optionStart(suffix) >= 0) throw new Error("Use '?' only once, before options");
        const optionText = suffix.replace(/\/\/[^\r\n]*/g, '').replace(/(?:\r?\n[ \t]*)+$/, '');
        for (const option of optionText.split(',')) {
            const match = /^([^=]+)=(.*)$/.exec(option);
            if (!match) throw new Error(`Invalid option '${option}': expected key=value`);
            const key = match[1].trim().toLowerCase();
            if (Object.hasOwn(options, key)) throw new Error(`Duplicate option '${key}'`);
            options[key] = match[2].trim() || match[2];
        }
    }
    return buildModel(rawFields, { ...normalizeOptions(options), ...normalizeOptions(overrides) });
}

function buildModel(rawFields, options) {
    if (rawFields.length === 0) throw new Error('Specify at least one field');
    let totalBits = 0;
    const fields = rawFields.map((field, index) => {
        const { name } = field;
        const location = field.location ?? `Field ${index + 1}`;
        if (!name || /[,:?\p{Cc}]/u.test(name)) {
            throw new Error(`${location}: name must be nonempty without , : ? or control characters`);
        }
        const bits = integer(field.bits, `${location} '${name}' width`, field.line ? { line: field.line, column: field.column } : undefined);
        const result = { name, bits, bitOffset: totalBits, byteOffset: Math.floor(totalBits / 8),
            type: field.type ?? 'bits', signed: field.signed ?? false, elementBits: field.elementBits ?? bits, dimensions: field.dimensions ?? [] };
        totalBits += bits;
        if (!Number.isSafeInteger(totalBits)) throw new Error(`Total width exceeds a safe integer at field '${name}'`);
        return result;
    });
    return { fields, totalBits, options: { ...defaults, ...options } };
}

export function setOptions(source, options) {
    const separator = optionStart(source);
    const prefix = separator < 0 ? source : source.slice(0, separator);
    const values = Object.entries(defaults).filter(([key, value]) => Object.hasOwn(options, key) && options[key] !== value)
        .map(([key]) => `${key}=${options[key]}`).join(',');
    const comments = separator < 0 ? [] : source.slice(separator + 1).match(/\/\/[^\r\n]*/g) ?? [];
    const suffix = [values ? '?' + values : '', ...comments].filter(Boolean).join('\n');
    return suffix ? prefix + (prefix.endsWith('\n') ? '' : '\n') + suffix : prefix;
}

export function toSpec(model) {
    return setOptions(model.fields.map(({ name, bits }) => `${name}:${bits}`).join('\n'), model.options);
}

export function parseCStruct(code, { language = 'c', platform = 'LP64', root = '', options = {} } = {}) {
    const result = parseCDeclarations(code, { language, platform: normalizePlatform(platform), root });
    return { ...buildModel(result.fields, normalizeOptions(options)), roots: result.roots, root: result.root };
}

function fit(text, width) {
    if (text.length > width) {
        const prefix = text.slice(0, width === 1 ? 1 : width - 1).replace(/[\uD800-\uDBFF]$/, '');
        text = width === 1 ? prefix || '.' : prefix + '.';
    }
    const left = Math.floor((width - text.length) / 2);
    return ' '.repeat(left) + text + ' '.repeat(width - text.length - left);
}

export function renderAscii(model) {
    const { fields, totalBits, options: o } = model;
    const lines = [];
    const horizontal = (width, gapStart = 0, gapEnd = 0) => {
        const line = o.startchar + (o.evenchar + o.oddchar).repeat(width - 1) + o.evenchar + o.endchar;
        if (gapEnd <= gapStart) return line;
        return line.slice(0, gapStart * 2) + (gapStart === 0 ? o.startchar : o.endchar) +
            ' '.repeat((gapEnd - gapStart) * 2 - 1) + (gapEnd === width ? o.endchar : o.startchar) + line.slice(gapEnd * 2 + 1);
    };
    if (o.numbers) {
        const places = Math.max(2, String(o.bits - 1).length);
        for (let place = places - 1; place >= 0; place--) {
            lines.push(Array.from({ length: o.bits }, (_, bit) => ' ' +
                (place === 0 ? String(bit % 10) : bit >= 10 ** place && (o.bits >= 100 || bit % 10 === 0) ? String(Math.floor(bit / 10 ** place) % 10) : ' ')).join(''));
        }
    }
    const segments = [];
    for (const field of fields) {
        let labelled = false;
        let offset = field.bitOffset;
        let remaining = field.bits;
        while (remaining > 0) {
            const bits = Math.min(remaining, o.bits - offset % o.bits);
            const text = !labelled && bits >= o.labelmin ? field.name : '';
            if (text) labelled = true;
            segments.push({ offset, bits, field, text });
            remaining -= bits;
            offset += bits;
        }
    }
    lines.push(horizontal(Math.min(o.bits, totalBits)));
    let row = o.sepchar;
    let rowBits = 0;
    for (const [index, segment] of segments.entries()) {
        row += fit(segment.text, segment.bits * 2 - 1) + o.sepchar;
        rowBits += segment.bits;
        if (rowBits === o.bits || index === segments.length - 1) {
            const next = segments[index + 1];
            const continues = next?.field === segment.field;
            lines.push(row, horizontal(rowBits, continues ? segment.offset % o.bits : 0, continues ? next.bits : 0));
            row = o.sepchar;
            rowBits = 0;
        }
    }
    return lines.join('\n');
}

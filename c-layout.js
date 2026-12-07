function scalarType(name, platform, fail, loc) {
    const special = { bool: [platform.boolBits, false], _Bool: [platform.boolBits, false],
        size_t: [platform.pointerBits, false], intptr_t: [platform.pointerBits, true], uintptr_t: [platform.pointerBits, false] };
    if (Object.hasOwn(special, name)) return { kind: 'scalar', type: name, bits: special[name][0], signed: special[name][1] };
    const fixed = /^(?:std::)?(u?int)(8|16|32|64)_t$/.exec(name);
    if (fixed) return { kind: 'scalar', type: name, bits: Number(fixed[2]), signed: fixed[1] === 'int' };
    const words = name.split(' ');
    const counts = Object.fromEntries(['unsigned', 'signed', 'char', 'short', 'int', 'long'].map(word => [word, words.filter(value => value === word).length]));
    if (!name || words.some(word => !Object.hasOwn(counts, word)) || counts.unsigned + counts.signed > 1 ||
        counts.char > 1 || counts.short > 1 || counts.int > 1 || counts.long > 2 ||
        (counts.char && (counts.short || counts.int || counts.long)) || (counts.short && counts.long)) fail(`Unsupported C type '${name}'`, loc);
    const base = counts.char ? 'char' : counts.short ? 'short' : counts.long ? 'long '.repeat(counts.long).trim() : 'int';
    return { kind: 'scalar', type: (counts.unsigned ? 'unsigned ' : counts.signed ? 'signed ' : '') + base,
        bits: counts.char ? 8 : counts.short ? platform.shortBits : counts.long === 2 ? platform.longLongBits : counts.long ? platform.longBits : platform.intBits,
        signed: !counts.unsigned && (!counts.char || Boolean(counts.signed) || platform.charSigned) };
}

export function layoutDeclarations(declarations, platform, root, fail, language) {
    const aliases = new Map();
    const scopes = [{ tags: new Map(), members: new Set() }];
    const findTag = name => scopes.findLast(scope => scope.tags.has(name))?.tags.get(name);
    const localName = name => scopes.slice(1).findLast(scope => scope.members.has(name) || scope.tags.has(name));
    const constants = new Map();
    const macros = new Set();
    const roots = new Map();
    const prepared = new Map();
    const bounded = (value, loc) => {
        if (value < -2147483648n || value > 2147483647n) fail('Integer expressions support signed 32-bit values only; overflow is unsupported', loc);
        return value;
    };
    function evaluate(expression) {
        const { kind, loc } = expression;
        if (kind === 'literal') {
            let text = expression.text;
            if (!/^(?:0[xX][\da-fA-F]+|0[bB][01]+|\d+)$/.test(text)) fail('Expected an unsuffixed integer literal', loc);
            if (/^0\d+/.test(text)) {
                if (/[89]/.test(text)) fail(`Invalid octal integer '${text}'`, loc);
                text = '0o' + text.slice(1);
            }
            return bounded(BigInt(text), loc);
        }
        if (kind === 'name') {
            if (language === 'cpp' && scopes.slice(1).some(scope => scope.names.has(expression.name) || scope.tags.has(expression.name))) {
                fail(`Class member '${expression.name}' is not an integer constant`, loc);
            }
            if (!constants.has(expression.name)) fail(`Unknown or not previously defined integer constant '${expression.name}'`, loc);
            return constants.get(expression.name);
        }
        if (kind === 'unary') {
            const value = evaluate(expression.value);
            return bounded(expression.operator === '+' ? value : expression.operator === '-' ? -value : ~value, loc);
        }
        const left = evaluate(expression.left);
        const right = evaluate(expression.right);
        const op = expression.operator;
        if ((op === '/' || op === '%') && right === 0n) fail('Division by zero', loc);
        if ((op === '/' || op === '%') && left === -2147483648n && right === -1n) fail('Signed integer division overflow', loc);
        if (op === '<<' || op === '>>') {
            if (right < 0n || right > 31n) fail('Shift count must be between 0 and 31', loc);
            if (left < 0n) fail('Shifts of negative values are unsupported', loc);
        }
        const operations = { '+': () => left + right, '-': () => left - right, '*': () => left * right, '/': () => left / right,
            '%': () => left % right, '<<': () => left << right, '>>': () => left >> right,
            '&': () => left & right, '^': () => left ^ right, '|': () => left | right };
        return bounded(operations[op](), loc);
    }
    function resolve(type) {
        if (type.name && macros.has(type.name)) fail(`Macro name '${type.name}' cannot name a type`, type.loc);
        if (type.kind === 'pointer') {
            const target = type.target;
            if (macros.has(target.name)) fail(`Macro name '${target.name}' cannot name a type`, target.loc);
            if (target.kind === 'record') register(target);
            const base = target.kind === 'pointer' ? resolve(target) : target.kind === 'record' ? { type: `struct ${target.name ?? ''}`.trim() } :
                target.kind === 'tag' ? { type: `struct ${target.name}` } : target.name === 'void' ? { type: 'void' } : resolve(target);
            return { kind: 'scalar', type: base.type + (target.kind === 'pointer' ? '*' : ' *'), bits: platform.pointerBits, signed: false };
        }
        if (type.kind === 'array') {
            const length = evaluate(type.length);
            if (length < 1n) fail('Array length must be positive; flexible arrays are unsupported', type.loc);
            return { kind: 'array', item: resolve(type.item), length: Number(length), loc: type.loc };
        }
        if (type.kind === 'record') return register(type);
        if (type.kind === 'tag') {
            const record = findTag(type.name);
            if (!record) fail(`Unknown struct '${type.name}'`, type.loc);
            return record;
        }
        if (language === 'cpp') {
            const scope = localName(type.name);
            if (scope?.members.has(type.name)) fail(`Member '${type.name}' hides the type name`, type.loc);
            if (scope) return scope.tags.get(type.name);
        }
        if (aliases.has(type.name)) return aliases.get(type.name);
        if (language === 'cpp') {
            if (constants.has(type.name)) fail(`Constant '${type.name}' hides the type name`, type.loc);
            if (findTag(type.name)) return findTag(type.name);
        }
        return scalarType(type.name, platform, fail, type.loc);
    }
    function register(record) {
        if (prepared.has(record)) return prepared.get(record);
        if (macros.has(record.name)) fail(`Macro name '${record.name}' cannot name a struct`, record.loc);
        const result = { kind: 'record', type: record.name ? `struct ${record.name}` : 'struct', fields: [], loc: record.loc };
        if (!record.fields.length) fail('Empty structs have no supported fixed layout', record.loc);
        prepared.set(record, result);
        if (record.name) {
            const tags = scopes.at(-1).tags;
            if (tags.has(record.name) || language === 'cpp' && scopes.length === 1 && aliases.has(record.name)) {
                fail(`Duplicate struct or type alias '${record.name}'`, record.loc);
            }
            tags.set(record.name, result);
        }
        const names = new Set(record.fields.filter(field => field.name).map(field => field.name));
        if (language === 'cpp') scopes.push({ tags: new Map(record.name ? [[record.name, result]] : []), members: new Set(), names });
        const seen = new Set();
        for (const [index, field] of record.fields.entries()) {
            let name = field.name;
            if (name && (seen.has(name) || macros.has(name))) fail(`Duplicate field or macro name '${name}'`, field.loc);
            if (!name) {
                let number = index + 1;
                while (names.has(`padding_${number}`) || seen.has(`padding_${number}`)) number++;
                name = `padding_${number}`;
            }
            seen.add(name);
            let type = resolve(field.type);
            if (field.width) {
                if (type.kind !== 'scalar' || field.type.kind === 'pointer') fail('Bitfields must have an integer scalar type', field.loc);
                const width = evaluate(field.width);
                const maximum = /^(?:_Bool|bool)$/.test(type.type) ? 1 : type.bits;
                if (width < 1n || width > BigInt(maximum)) fail(`Bitfield width must be between 1 and ${maximum}; zero-width fields require ABI layout`, field.width.loc);
                type = { ...type, bits: Number(width) };
            }
            result.fields.push({ name, type, loc: field.loc });
            if (language === 'cpp' && field.name) scopes.at(-1).members.add(field.name);
        }
        if (language === 'cpp') scopes.pop();
        return result;
    }
    let last;
    for (const declaration of declarations) {
        if (declaration.kind === 'constant') {
            if (constants.has(declaration.name) || aliases.has(declaration.name)) fail(`Duplicate constant '${declaration.name}'`, declaration.loc);
            const value = evaluate(declaration.value);
            if (declaration.type) {
                const type = resolve(declaration.type);
                if (type.kind !== 'scalar') fail('constexpr requires an integer scalar type', declaration.loc);
                if (!type.signed && type.bits >= platform.intBits && !/^(?:_Bool|bool)$/.test(type.type)) {
                    fail('Unsigned constexpr types must be narrower than signed int; unsigned arithmetic is unsupported', declaration.loc);
                }
                const minimum = type.signed ? -(1n << BigInt(type.bits - 1)) : 0n;
                const maximum = /^(?:_Bool|bool)$/.test(type.type) ? 1n : (1n << BigInt(type.bits - Number(type.signed))) - 1n;
                if (value < minimum || value > maximum) fail(`Integer constant cannot be represented by '${type.type}'`, declaration.loc);
            }
            constants.set(declaration.name, value);
            if (declaration.macro) macros.add(declaration.name);
        } else if (declaration.kind === 'alias') {
            if (aliases.has(declaration.name) || constants.has(declaration.name)) fail(`Duplicate definition '${declaration.name}'`, declaration.loc);
            const type = resolve(declaration.type);
            if (language === 'cpp' && findTag(declaration.name) && findTag(declaration.name) !== type) {
                fail(`Type alias '${declaration.name}' conflicts with a struct`, declaration.loc);
            }
            aliases.set(declaration.name, type);
            if (type.kind === 'record' && declaration.type.kind === 'record') {
                roots.set(declaration.name, type);
                last = { name: declaration.name, type };
            }
        } else {
            const type = register(declaration);
            if (declaration.bare) roots.clear();
            if (declaration.name) roots.set(declaration.name, type);
            last = { name: declaration.name ?? '', type };
        }
    }
    const rootNames = [...roots.keys()];
    function width(type, stack = new Set()) {
        if (stack.has(type)) fail('Recursive by-value structs are unsupported', type.loc);
        const next = new Set(stack).add(type);
        const bits = type.kind === 'record' ? type.fields.reduce((sum, field) => sum + width(field.type, next), 0) :
            type.kind === 'array' ? type.length * width(type.item, next) : type.bits;
        if (!Number.isSafeInteger(bits)) fail('Layout width exceeds a safe integer', type.loc);
        return bits;
    }
    for (const record of prepared.values()) width(record);
    if (root) {
        if (!roots.has(root)) throw Object.assign(new Error(`Unknown root struct '${root}'`), { code: 'UNKNOWN_ROOT' });
        last = { name: root, type: roots.get(root) };
    }
    if (!last) fail('C struct has no fields');
    const fields = [];
    function append(type, name) {
        if (type.kind === 'record') {
            for (const field of type.fields) append(field.type, name ? `${name}.${field.name}` : field.name);
            return;
        }
        let element = type;
        const dimensions = [];
        while (element.kind === 'array') {
            dimensions.push(element.length);
            element = element.item;
        }
        if (element.kind === 'record') {
            function elements(index, path) {
                if (index === dimensions.length) return append(element, path);
                for (let i = 0; i < dimensions[index]; i++) elements(index + 1, `${path}[${i}]`);
            }
            elements(0, name);
            return;
        }
        const bits = dimensions.reduce((width, count) => width * count, element.bits);
        fields.push({ name, bits, type: element.type, signed: element.signed, elementBits: element.bits, dimensions });
    }
    append(last.type, '');
    return { fields, roots: rootNames, root: last.name };
}

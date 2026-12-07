import { parseSyntax } from './c-syntax.js';
import { layoutDeclarations } from './c-layout.js';

const qualifiers = new Set(['const', 'volatile', 'restrict']);
const binaryOperators = new Set(['+', '-', '*', '/', '%', '<<', '>>', '&', '^', '|']);
const reserved = new Set('auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while _Alignas _Alignof _Atomic _Bool _Complex _Generic _Imaginary _Noreturn _Static_assert _Thread_local bool'.split(' '));
const cppReserved = new Set('alignas alignof and and_eq asm bitand bitor catch char8_t char16_t char32_t class co_await co_return co_yield compl concept const_cast constexpr consteval constinit decltype delete dynamic_cast explicit export false friend mutable namespace new noexcept not not_eq nullptr operator or or_eq private protected public reinterpret_cast requires static_assert static_cast template this thread_local throw true try typeid typename using virtual wchar_t xor xor_eq'.split(' '));

export function parseCDeclarations(source, { language, platform, root }) {
    if (!['c', 'cpp'].includes(language)) throw new Error(`Unknown C language '${language}'`);
    const isReserved = name => reserved.has(name) || language === 'cpp' && cppReserved.has(name);
    if (typeof source !== 'string' || !source.trim()) throw new Error('C source is empty');
    let insertion = 0;
    let inserted = '';
    const location = offset => {
        if (inserted && offset >= insertion) offset = Math.max(insertion, offset - inserted.length);
        offset = Math.min(offset, source.length);
        const before = source.slice(0, offset);
        return { line: before.split('\n').length, column: offset - before.lastIndexOf('\n') };
    };
    const fail = (message, loc = location(source.length + inserted.length)) => {
        throw Object.assign(new Error(`C line ${loc.line}, column ${loc.column}: ${message}`), loc);
    };
    const loc = node => location(node.startIndex);
    function validate(node, nodeLocation = loc) {
        // The vendor grammars represent valid unnamed bitfields with a missing field identifier.
        const unnamedBitfield = node.isMissing && node.type === 'field_identifier' && node.startIndex === node.endIndex &&
            node.parent?.type === 'field_declaration' && node.nextNamedSibling?.type === 'bitfield_clause';
        if (unnamedBitfield) return;
        if (node.type === 'ERROR' || node.isMissing) fail(`Invalid syntax near '${node.text || node.type}'`, nodeLocation(node));
        for (const child of node.children) validate(child, nodeLocation);
    }
    function expression(node, nodeLocation = loc) {
        const position = nodeLocation(node);
        if (node.type === 'parenthesized_expression') return expression(node.namedChildren.find(child => child.type !== 'comment'), nodeLocation);
        if (node.type === 'number_literal') {
            const text = node.text.replace(/\s+/g, '');
            const value = { kind: 'literal', text: text.replace(/^[+-]/, ''), loc: position };
            return /^[+-]/.test(text) ? { kind: 'unary', operator: text[0], value, loc: position } : value;
        }
        if (node.type === 'identifier') return { kind: 'name', name: node.text, loc: position };
        if (node.type === 'unary_expression') {
            const operator = node.childForFieldName('operator')?.text;
            if (['+', '-', '~'].includes(operator)) return { kind: 'unary', operator, value: expression(node.childForFieldName('argument'), nodeLocation), loc: position };
        }
        if (node.type === 'binary_expression') {
            const operator = node.childForFieldName('operator')?.text;
            if (binaryOperators.has(operator)) return { kind: 'binary', operator,
                left: expression(node.childForFieldName('left'), nodeLocation), right: expression(node.childForFieldName('right'), nodeLocation), loc: position };
        }
        fail(`Unsupported integer expression '${node.text}'`, position);
    }
    function macro(node) {
        const value = node.childForFieldName('value');
        if (!value) fail('Define requires an integer value', loc(node));
        const prefix = 'int __protocol_constant = ';
        const tree = parseSyntax(prefix + value.text + '\n;', language);
        const valueLoc = child => location(value.startIndex + child.startIndex - prefix.length);
        try {
            validate(tree.rootNode, valueLoc);
            const declarations = tree.rootNode.namedChildren.filter(child => child.type !== 'comment');
            const declaration = declarations[0];
            const initializers = declaration?.namedChildren.filter(child => child.type === 'init_declarator');
            const parsed = initializers?.[0]?.childForFieldName('value');
            if (declarations.length !== 1 || declaration.type !== 'declaration' || initializers.length !== 1 || !parsed ||
                !['number_literal', 'identifier', 'parenthesized_expression'].includes(parsed.type)) {
                fail('Define values must be integer literals, prior names or fully parenthesized expressions', loc(value));
            }
            const name = node.childForFieldName('name');
            definitionName(name);
            return { kind: 'constant', macro: true, name: name.text, value: expression(parsed, valueLoc), loc: loc(node) };
        } finally {
            tree.delete();
        }
    }
    function definitionName(node) {
        if (isReserved(node.text) || /^(?:(?:u?int)(?:8|16|32|64)_t|size_t|intptr_t|uintptr_t)$/.test(node.text)) {
            fail(`Built-in type or reserved word '${node.text}' cannot name a definition`, loc(node));
        }
    }
    function type(node) {
        if (!node) fail('Expected an integer or struct type');
        if (node.type === 'struct_specifier') {
            const name = node.childForFieldName('name');
            if (name && isReserved(name.text)) fail(`Reserved word '${name.text}' cannot name a struct`, loc(name));
            const body = node.childForFieldName('body');
            for (const child of node.namedChildren) {
                if (child.id !== name?.id && child.id !== body?.id && child.type !== 'comment') fail(`Unsupported struct syntax '${child.text}'`, loc(child));
            }
            if (!body) return { kind: 'tag', name: name?.text, loc: loc(node) };
            const fields = [];
            for (const child of body.namedChildren) {
                if (child.type === 'comment') continue;
                if (child.type !== 'field_declaration') fail(`Unsupported struct member '${child.text}'`, loc(child));
                fields.push(...members(child));
            }
            return { kind: 'record', name: name?.text, fields, loc: loc(node) };
        }
        if (!['primitive_type', 'sized_type_specifier', 'type_identifier', 'qualified_identifier'].includes(node.type)) {
            fail(`Unsupported C type '${node.text}'`, loc(node));
        }
        if (node.type === 'sized_type_specifier') {
            for (const child of node.namedChildren) {
                if (child.type === 'type_qualifier' && !qualifiers.has(child.text)) fail(`Unsupported qualifier '${child.text}'`, loc(child));
            }
        }
        const text = node.type === 'sized_type_specifier' ? node.children.filter(child => !['comment', 'type_qualifier'].includes(child.type)).map(child => child.text).join(' ') :
            node.type === 'qualified_identifier' ? node.children.filter(child => child.type !== 'comment').map(child => child.text.trim()).join('') : node.text;
        return { kind: 'name', name: text.replace(/\s+/g, ' ').trim(), loc: loc(node) };
    }
    function declarator(node, base) {
        if (['field_identifier', 'identifier', 'type_identifier'].includes(node.type)) {
            if (isReserved(node.text)) fail(`Reserved word '${node.text}' cannot name a declaration`, loc(node));
            return { name: node.text || undefined, type: base, loc: loc(node) };
        }
        if (node.type === 'pointer_declarator') {
            const nested = node.childForFieldName('declarator');
            for (const child of node.namedChildren) {
                if (child.id !== nested?.id && child.type !== 'comment' && !(child.type === 'type_qualifier' && qualifiers.has(child.text))) {
                    fail(`Unsupported pointer declarator '${child.text}'`, loc(child));
                }
            }
            const pointer = { kind: 'pointer', target: base, loc: loc(node) };
            return declarator(nested, pointer);
        }
        if (node.type === 'array_declarator') {
            if (node.children.some(child => child.type === 'static')) fail('Static array bounds are unsupported for fields', loc(node));
            const size = node.childForFieldName('size');
            if (!size) fail('Flexible arrays are unsupported', loc(node));
            const nested = node.childForFieldName('declarator');
            const array = { kind: 'array', item: base, length: expression(size), loc: loc(node) };
            for (const child of node.namedChildren) {
                if (child.id !== nested?.id && child.id !== size.id && child.type !== 'comment') fail(`Unsupported array declarator '${child.text}'`, loc(child));
            }
            return declarator(nested, array);
        }
        fail(`Unsupported declarator '${node.text}'`, loc(node));
    }
    function members(node) {
        const baseNode = node.childForFieldName('type');
        const base = type(baseNode);
        const fields = [];
        for (const child of node.namedChildren) {
            if (child.id === baseNode.id || child.type === 'comment') continue;
            if (child.type === 'type_qualifier') {
                if (!qualifiers.has(child.text)) fail(`Unsupported qualifier '${child.text}'`, loc(child));
            } else if (child.type === 'bitfield_clause') {
                if (!fields.length) fail('Bitfield requires an integer type', loc(child));
                fields.at(-1).width = expression(child.namedChildren.find(node => node.type !== 'comment'));
            } else {
                fields.push(declarator(child, base));
            }
        }
        if (!fields.length) fail('Struct member requires a field name', loc(node));
        return fields;
    }
    function topLevel(node) {
        if (node.type === 'comment') return [];
        if (node.type === 'preproc_include') {
            if (!['system_lib_string', 'string_literal'].includes(node.childForFieldName('path')?.type)) fail('Includes require a literal header path', loc(node));
            return [];
        }
        if (node.type === 'preproc_def') return [macro(node)];
        if (node.type === 'struct_specifier') {
            const record = type(node);
            if (record.kind !== 'record') fail('Standalone forward declarations do not define a layout', loc(node));
            return [record];
        }
        if (node.type === 'type_definition') {
            const baseNode = node.childForFieldName('type');
            const base = type(baseNode);
            const declarations = [];
            for (const child of node.namedChildren) {
                if (child.id === baseNode.id || child.type === 'comment') continue;
                if (child.type === 'type_qualifier') {
                    if (!qualifiers.has(child.text)) fail(`Unsupported qualifier '${child.text}'`, loc(child));
                    continue;
                }
                const alias = declarator(child, base);
                definitionName(child);
                if (!alias.name || alias.type.kind === 'array' || alias.type.kind === 'pointer') fail('Only integer and struct typedef aliases are supported', loc(child));
                declarations.push({ kind: 'alias', name: alias.name, type: alias.type, loc: alias.loc });
            }
            return declarations;
        }
        if (node.type === 'alias_declaration' && language === 'cpp') {
            const name = node.childForFieldName('name');
            definitionName(name);
            const descriptor = node.childForFieldName('type');
            for (const child of node.namedChildren) {
                if (child.id !== name.id && child.id !== descriptor.id && child.type !== 'comment') fail(`Unsupported using syntax '${child.text}'`, loc(child));
            }
            const baseNode = descriptor.childForFieldName('type');
            for (const child of descriptor.namedChildren) {
                if (child.id !== baseNode.id && child.type !== 'comment' && !(child.type === 'type_qualifier' && qualifiers.has(child.text))) {
                    fail('Only integer and struct using aliases are supported', loc(child));
                }
            }
            return [{ kind: 'alias', name: node.childForFieldName('name').text, type: type(baseNode), loc: loc(node) }];
        }
        if (node.type === 'declaration' && language === 'cpp' && node.namedChildren.some(child => child.type === 'type_qualifier' && child.text === 'constexpr')) {
            const baseNode = node.childForFieldName('type');
            const base = type(baseNode);
            const declarations = [];
            for (const child of node.namedChildren) {
                if (child.id === baseNode.id || child.type === 'comment') continue;
                if (child.type === 'type_qualifier' && (qualifiers.has(child.text) || child.text === 'constexpr')) continue;
                if (child.type !== 'init_declarator') fail('constexpr requires an integer initializer', loc(child));
                const name = child.childForFieldName('declarator');
                if (name.type !== 'identifier') fail('constexpr requires a scalar integer name', loc(name));
                definitionName(name);
                declarations.push({ kind: 'constant', name: name.text, type: base, value: expression(child.childForFieldName('value')), loc: loc(child) });
            }
            return declarations;
        }
        fail(`Unsupported declaration '${node.text}'`, loc(node));
    }
    let tree = parseSyntax(source, language);
    try {
        const nodes = tree.rootNode.namedChildren;
        const firstMember = nodes.find(node => !['comment', 'preproc_include', 'preproc_def', 'type_definition', 'alias_declaration', 'struct_specifier'].includes(node.type) &&
            !(node.type === 'declaration' && node.namedChildren.some(child => child.type === 'type_qualifier' && child.text === 'constexpr')));
        if (firstMember) {
            insertion = firstMember.startIndex;
            inserted = '\nstruct __protocol_fields {\n';
            tree.delete();
            tree = null;
            tree = parseSyntax(source.slice(0, insertion) + inserted + source.slice(insertion) + '\n};', language);
        }
        validate(tree.rootNode);
        const declarations = tree.rootNode.namedChildren.flatMap(topLevel);
        if (inserted) {
            const wrapper = declarations.at(-1);
            if (wrapper?.kind !== 'record' || wrapper.name !== '__protocol_fields') fail('Invalid bare field declarations');
            wrapper.name = undefined;
            wrapper.bare = true;
        }
        return layoutDeclarations(declarations, platform, root, fail, language);
    } finally {
        tree?.delete();
    }
}

export const platforms = ['ILP32', 'LP64', 'LLP64'];
const common = { shortBits: 16, intBits: 32, longLongBits: 64, boolBits: 8, charSigned: false };
export const platformPresets = {
    ILP32: { ...common, longBits: 32, pointerBits: 32 },
    LP64: { ...common, longBits: 64, pointerBits: 64 },
    LLP64: { ...common, longBits: 32, pointerBits: 64 }
};

export function normalizePlatform(input = 'LP64') {
    if (typeof input === 'string') {
        if (!Object.hasOwn(platformPresets, input)) throw new Error(`Unknown C platform '${input}'`);
        return { ...platformPresets[input] };
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('C platform must be a preset or configuration object');
    const result = { ...platformPresets.LP64 };
    for (const [key, value] of Object.entries(input)) {
        if (!Object.hasOwn(result, key)) throw new Error(`Unknown C platform setting '${key}'`);
        if (key === 'charSigned') {
            if (typeof value !== 'boolean') throw new Error('charSigned must be a boolean');
        } else if (![8, 16, 32, 64].includes(value)) throw new Error(`${key} must be 8, 16, 32 or 64`);
        result[key] = value;
    }
    if (result.shortBits < 16 || result.intBits < result.shortBits || result.longBits < Math.max(32, result.intBits) ||
        result.longLongBits < Math.max(64, result.longBits) || result.pointerBits < 16) {
        throw new Error('C platform widths must satisfy 16 ≤ short ≤ int ≤ long ≤ long long, long ≥ 32, long long ≥ 64, pointer ≥ 16');
    }
    return result;
}

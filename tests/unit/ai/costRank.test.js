"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const vitest_1 = require("vitest");
const CopilotProvider_1 = require("../../../src/ai/CopilotProvider");
// @group TestHelpers : Build a minimal LanguageModelChat-shaped object for testing
function makeModel(opts) {
    return {
        id: opts.id ?? 'test-model',
        name: opts.id ?? 'test-model',
        vendor: 'copilot',
        family: opts.id ?? 'test-model',
        version: '1',
        maxInputTokens: 128000,
        sendRequest: async () => ({ text: (async function* () { })() }),
        countTokens: async () => 0,
        ...opts,
    };
}
// @group UnitTests : costRank — price category (most granular signal)
(0, vitest_1.describe)('costRank — modelPickerPriceCategory', () => {
    (0, vitest_1.it)('ranks "low" as 0', () => {
        (0, vitest_1.expect)((0, CopilotProvider_1.costRank)(makeModel({ modelPickerPriceCategory: 'low' }))).toBe(0);
    });
    (0, vitest_1.it)('ranks "medium" as 1', () => {
        (0, vitest_1.expect)((0, CopilotProvider_1.costRank)(makeModel({ modelPickerPriceCategory: 'medium' }))).toBe(1);
    });
    (0, vitest_1.it)('ranks "high" as 2', () => {
        (0, vitest_1.expect)((0, CopilotProvider_1.costRank)(makeModel({ modelPickerPriceCategory: 'high' }))).toBe(2);
    });
    (0, vitest_1.it)('ranks "very_high" as 3', () => {
        (0, vitest_1.expect)((0, CopilotProvider_1.costRank)(makeModel({ modelPickerPriceCategory: 'very_high' }))).toBe(3);
    });
    (0, vitest_1.it)('priceCategory takes precedence over pickerCategory', () => {
        // "low" price but "powerful" picker → should still be 0
        (0, vitest_1.expect)((0, CopilotProvider_1.costRank)(makeModel({ modelPickerPriceCategory: 'low', modelPickerCategory: 'powerful' }))).toBe(0);
    });
});
// @group UnitTests : costRank — picker category (fallback signal)
(0, vitest_1.describe)('costRank — modelPickerCategory fallback', () => {
    (0, vitest_1.it)('ranks "lightweight" as 0 when no priceCategory', () => {
        (0, vitest_1.expect)((0, CopilotProvider_1.costRank)(makeModel({ modelPickerCategory: 'lightweight' }))).toBe(0);
    });
    (0, vitest_1.it)('ranks "versatile" as 1 when no priceCategory', () => {
        (0, vitest_1.expect)((0, CopilotProvider_1.costRank)(makeModel({ modelPickerCategory: 'versatile' }))).toBe(1);
    });
    (0, vitest_1.it)('ranks "powerful" as 2 when no priceCategory', () => {
        (0, vitest_1.expect)((0, CopilotProvider_1.costRank)(makeModel({ modelPickerCategory: 'powerful' }))).toBe(2);
    });
});
// @group UnitTests : costRank — unknown model
(0, vitest_1.describe)('costRank — unknown model', () => {
    (0, vitest_1.it)('returns 1 (neutral) when neither property is present', () => {
        (0, vitest_1.expect)((0, CopilotProvider_1.costRank)(makeModel({}))).toBe(1);
    });
    (0, vitest_1.it)('returns 1 for an unrecognised priceCategory string', () => {
        (0, vitest_1.expect)((0, CopilotProvider_1.costRank)(makeModel({ modelPickerPriceCategory: 'ultra_high' }))).toBe(1);
    });
});
// @group UnitTests : sortByCost — ordering
(0, vitest_1.describe)('sortByCost', () => {
    (0, vitest_1.it)('returns cheapest model first', () => {
        const models = [
            makeModel({ id: 'expensive', modelPickerPriceCategory: 'very_high' }),
            makeModel({ id: 'cheap', modelPickerPriceCategory: 'low' }),
            makeModel({ id: 'medium', modelPickerPriceCategory: 'medium' }),
        ];
        const sorted = (0, CopilotProvider_1.sortByCost)(models);
        (0, vitest_1.expect)(sorted.map(m => m.id)).toEqual(['cheap', 'medium', 'expensive']);
    });
    (0, vitest_1.it)('mixes price and picker categories correctly', () => {
        const models = [
            makeModel({ id: 'powerful', modelPickerCategory: 'powerful' }),
            makeModel({ id: 'lightweight', modelPickerCategory: 'lightweight' }),
            makeModel({ id: 'versatile', modelPickerCategory: 'versatile' }),
        ];
        const sorted = (0, CopilotProvider_1.sortByCost)(models);
        (0, vitest_1.expect)(sorted.map(m => m.id)).toEqual(['lightweight', 'versatile', 'powerful']);
    });
    (0, vitest_1.it)('places unknown models in the middle (rank 1)', () => {
        const models = [
            makeModel({ id: 'unknown', }),
            makeModel({ id: 'expensive', modelPickerPriceCategory: 'high' }),
            makeModel({ id: 'cheap', modelPickerPriceCategory: 'low' }),
        ];
        const sorted = (0, CopilotProvider_1.sortByCost)(models);
        (0, vitest_1.expect)(sorted[0].id).toBe('cheap');
        (0, vitest_1.expect)(sorted[1].id).toBe('unknown');
        (0, vitest_1.expect)(sorted[2].id).toBe('expensive');
    });
    (0, vitest_1.it)('does not mutate the original array', () => {
        const models = [
            makeModel({ id: 'b', modelPickerPriceCategory: 'high' }),
            makeModel({ id: 'a', modelPickerPriceCategory: 'low' }),
        ];
        const original = [...models];
        (0, CopilotProvider_1.sortByCost)(models);
        (0, vitest_1.expect)(models[0].id).toBe(original[0].id);
        (0, vitest_1.expect)(models[1].id).toBe(original[1].id);
    });
    (0, vitest_1.it)('handles an empty array', () => {
        (0, vitest_1.expect)((0, CopilotProvider_1.sortByCost)([])).toEqual([]);
    });
    (0, vitest_1.it)('returns a single-element array unchanged', () => {
        const m = makeModel({ id: 'solo', modelPickerPriceCategory: 'low' });
        (0, vitest_1.expect)((0, CopilotProvider_1.sortByCost)([m])[0].id).toBe('solo');
    });
});
//# sourceMappingURL=costRank.test.js.map
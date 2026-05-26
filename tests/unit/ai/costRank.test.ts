import { describe, it, expect } from 'vitest';
import { sortByCost, costRank } from '../../../src/ai/CopilotProvider';
import type * as vscode from 'vscode';

// @group TestHelpers : Build a minimal LanguageModelChat-shaped object for testing
function makeModel(opts: {
  id?: string;
  modelPickerPriceCategory?: string;
  modelPickerCategory?: string;
}): vscode.LanguageModelChat {
  return {
    id: opts.id ?? 'test-model',
    name: opts.id ?? 'test-model',
    vendor: 'copilot',
    family: opts.id ?? 'test-model',
    version: '1',
    maxInputTokens: 128_000,
    sendRequest: async () => ({ text: (async function* () {})() }),
    countTokens: async () => 0,
    ...opts,
  } as unknown as vscode.LanguageModelChat;
}

// @group UnitTests : costRank — price category (most granular signal)
describe('costRank — modelPickerPriceCategory', () => {
  it('ranks "low" as 0', () => {
    expect(costRank(makeModel({ modelPickerPriceCategory: 'low' }))).toBe(0);
  });

  it('ranks "medium" as 1', () => {
    expect(costRank(makeModel({ modelPickerPriceCategory: 'medium' }))).toBe(1);
  });

  it('ranks "high" as 2', () => {
    expect(costRank(makeModel({ modelPickerPriceCategory: 'high' }))).toBe(2);
  });

  it('ranks "very_high" as 3', () => {
    expect(costRank(makeModel({ modelPickerPriceCategory: 'very_high' }))).toBe(3);
  });

  it('priceCategory takes precedence over pickerCategory', () => {
    // "low" price but "powerful" picker → should still be 0
    expect(costRank(makeModel({ modelPickerPriceCategory: 'low', modelPickerCategory: 'powerful' }))).toBe(0);
  });
});

// @group UnitTests : costRank — picker category (fallback signal)
describe('costRank — modelPickerCategory fallback', () => {
  it('ranks "lightweight" as 0 when no priceCategory', () => {
    expect(costRank(makeModel({ modelPickerCategory: 'lightweight' }))).toBe(0);
  });

  it('ranks "versatile" as 1 when no priceCategory', () => {
    expect(costRank(makeModel({ modelPickerCategory: 'versatile' }))).toBe(1);
  });

  it('ranks "powerful" as 2 when no priceCategory', () => {
    expect(costRank(makeModel({ modelPickerCategory: 'powerful' }))).toBe(2);
  });
});

// @group UnitTests : costRank — unknown model
describe('costRank — unknown model', () => {
  it('returns 1 (neutral) when neither property is present', () => {
    expect(costRank(makeModel({}))).toBe(1);
  });

  it('returns 1 for an unrecognised priceCategory string', () => {
    expect(costRank(makeModel({ modelPickerPriceCategory: 'ultra_high' }))).toBe(1);
  });
});

// @group UnitTests : sortByCost — ordering
describe('sortByCost', () => {
  it('returns cheapest model first', () => {
    const models = [
      makeModel({ id: 'expensive', modelPickerPriceCategory: 'very_high' }),
      makeModel({ id: 'cheap',     modelPickerPriceCategory: 'low' }),
      makeModel({ id: 'medium',    modelPickerPriceCategory: 'medium' }),
    ];
    const sorted = sortByCost(models);
    expect(sorted.map(m => m.id)).toEqual(['cheap', 'medium', 'expensive']);
  });

  it('mixes price and picker categories correctly', () => {
    const models = [
      makeModel({ id: 'powerful',    modelPickerCategory: 'powerful' }),
      makeModel({ id: 'lightweight', modelPickerCategory: 'lightweight' }),
      makeModel({ id: 'versatile',   modelPickerCategory: 'versatile' }),
    ];
    const sorted = sortByCost(models);
    expect(sorted.map(m => m.id)).toEqual(['lightweight', 'versatile', 'powerful']);
  });

  it('places unknown models in the middle (rank 1)', () => {
    const models = [
      makeModel({ id: 'unknown',   }),
      makeModel({ id: 'expensive', modelPickerPriceCategory: 'high' }),
      makeModel({ id: 'cheap',     modelPickerPriceCategory: 'low' }),
    ];
    const sorted = sortByCost(models);
    expect(sorted[0].id).toBe('cheap');
    expect(sorted[1].id).toBe('unknown');
    expect(sorted[2].id).toBe('expensive');
  });

  it('does not mutate the original array', () => {
    const models = [
      makeModel({ id: 'b', modelPickerPriceCategory: 'high' }),
      makeModel({ id: 'a', modelPickerPriceCategory: 'low' }),
    ];
    const original = [...models];
    sortByCost(models);
    expect(models[0].id).toBe(original[0].id);
    expect(models[1].id).toBe(original[1].id);
  });

  it('handles an empty array', () => {
    expect(sortByCost([])).toEqual([]);
  });

  it('returns a single-element array unchanged', () => {
    const m = makeModel({ id: 'solo', modelPickerPriceCategory: 'low' });
    expect(sortByCost([m])[0].id).toBe('solo');
  });
});

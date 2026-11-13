import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { BASELINE } from '../../src/baseline';

describe('toolchain baseline', () => {
  it('imports app source through the TS pipeline', () => {
    expect(BASELINE.stage).toBe('01-discover');
    expect(BASELINE.features).toEqual([]);
  });

  it('runs fast-check properties', () => {
    fc.assert(fc.property(fc.integer(), fc.integer(), (a, b) => Math.min(a, b) <= Math.max(a, b)));
  });
});

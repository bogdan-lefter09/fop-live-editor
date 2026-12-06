import { describe, expect, it } from 'vitest';
import { DEFAULTS, normalize } from '../../src/main/generationSettings';

describe('generationSettings.normalize', () => {
  it('uses the defaults for missing or invalid values', () => {
    expect(normalize(undefined)).toEqual(DEFAULTS);
    expect(normalize({ timeoutSeconds: 'abc', heapMb: NaN })).toEqual(DEFAULTS);
    // Number('') and Number(null) are 0, which would otherwise become the minimum
    expect(normalize({ timeoutSeconds: '', heapMb: null })).toEqual(DEFAULTS);
    expect(normalize({ timeoutSeconds: '  ' })).toEqual(DEFAULTS);
  });

  it('keeps values in range and rounds them', () => {
    expect(normalize({ timeoutSeconds: 1, heapMb: 64 })).toEqual({ timeoutSeconds: 5, heapMb: 128 });
    expect(normalize({ timeoutSeconds: 99999, heapMb: 99999 })).toEqual({ timeoutSeconds: 3600, heapMb: 16384 });
    expect(normalize({ timeoutSeconds: 30.4, heapMb: '1024' })).toEqual({ timeoutSeconds: 30, heapMb: 1024 });
  });
});

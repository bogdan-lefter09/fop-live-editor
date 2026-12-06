// App-wide settings for PDF generation, stored under 'generation' in the settings store.

export interface GenerationSettings {
  // A generation running longer than this is stopped by restarting the FOP server
  timeoutSeconds: number;
  // The FOP server's maximum Java heap (-Xmx)
  heapMb: number;
}

export const DEFAULTS: GenerationSettings = { timeoutSeconds: 60, heapMb: 512 };

export const LIMITS = {
  timeoutSeconds: { min: 5, max: 3600 },
  heapMb: { min: 128, max: 16384 },
};

function clampInt(value: unknown, fallback: number, { min, max }: { min: number; max: number }): number {
  // Number('') and Number(null) are 0: treat them as missing, not as a value to raise to the minimum
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) return fallback;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** Fills in missing values and keeps each one in its range */
export function normalize(value: unknown): GenerationSettings {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<Record<keyof GenerationSettings, unknown>>;
  return {
    timeoutSeconds: clampInt(v.timeoutSeconds, DEFAULTS.timeoutSeconds, LIMITS.timeoutSeconds),
    heapMb: clampInt(v.heapMb, DEFAULTS.heapMb, LIMITS.heapMb),
  };
}

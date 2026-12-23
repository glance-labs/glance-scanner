/** A parsed value as an object, or null when it is not one. A leaf module, so any module can import it. */
export function asObject(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

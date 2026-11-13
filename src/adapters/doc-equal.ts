/** JSON with object keys sorted, so two equal documents compare equal whatever their key order (jsonb reorders keys). */
export function canonicalJson(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    x !== null && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : x,
  );
}

/**
 * Same document content, revision number aside. Equality is not last-write-wins: two copies that are
 * identical lose nothing whichever is kept, so neither needs the user to choose.
 */
export function sameDocContent(a: unknown, b: unknown): boolean {
  const strip = (d: unknown) => (d !== null && typeof d === 'object' ? { ...(d as Record<string, unknown>), revision: null } : d);
  return canonicalJson(strip(a)) === canonicalJson(strip(b));
}

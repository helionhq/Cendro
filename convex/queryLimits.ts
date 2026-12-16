export const DEFAULT_QUERY_LIMIT = 500;

export async function scanUntil<T>(
  docs: AsyncIterable<T>,
  budget: number,
  target: number,
  keep: (doc: T) => Promise<boolean>,
): Promise<{ kept: T[]; exhausted: boolean }> {
  const kept: T[] = [];
  let scanned = 0;
  for await (const doc of docs) {
    if (kept.length >= target || scanned >= budget) return { kept, exhausted: false };
    scanned += 1;
    if (await keep(doc)) kept.push(doc);
  }
  return { kept, exhausted: true };
}

export async function takeWithOverflow<T>(
  take: (limit: number) => Promise<T[]>,
  limit = DEFAULT_QUERY_LIMIT,
) {
  const rows = await take(limit + 1);
  return {
    rows: rows.slice(0, limit),
    isTruncated: rows.length > limit,
  };
}

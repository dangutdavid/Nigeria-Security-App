/** One page of a list read from the server. No nextCursor: the list is complete. */
export type PageResult<T> = { ok: true; items: T[]; nextCursor?: string } | { ok: false; error: string };

/** Add a page to a list, leaving out anything already in it (same id). */
export function appendPage<T extends { id: string }>(current: T[], page: T[]): T[] {
  const seen = new Set(current.map((item) => item.id));
  const added: T[] = [];
  for (const item of page) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    added.push(item);
  }
  return added.length ? [...current, ...added] : current;
}

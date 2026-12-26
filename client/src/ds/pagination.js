/** 1 … 4 5 6 … 12 — at most seven slots. Exported for tests. */
export function paginationRange(page, pageCount) {
  if (pageCount <= 7) return Array.from({ length: pageCount }, (_, i) => i + 1);
  const out = [1];
  const start = Math.max(2, Math.min(page - 1, pageCount - 4));
  const end = Math.min(pageCount - 1, Math.max(page + 1, 5));
  if (start > 2) out.push('…');
  for (let p = start; p <= end; p += 1) out.push(p);
  if (end < pageCount - 1) out.push('…');
  out.push(pageCount);
  return out;
}

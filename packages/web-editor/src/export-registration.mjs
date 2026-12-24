/**
 * render-cut は書き出しに成功すると、MP4 を edit.json の sources[] へ 1 件足す（作品の中身は変わらない）。
 * after が before にその追記だけをしたものなら true。
 */
export function onlyRegistersExport(before, after) {
  const known = before?.sources ?? [];
  const next = after?.sources ?? [];
  if (next.length !== known.length + 1) return false;
  return /^exports\//u.test(next.at(-1)?.path ?? '')
    && JSON.stringify({ ...after, sources: next.slice(0, -1) }) === JSON.stringify(before);
}

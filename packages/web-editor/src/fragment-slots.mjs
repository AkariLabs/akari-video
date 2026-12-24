const SLOT_TAG = /<([a-z][\w-]*)\b[^>]*\bdata-akari-slot\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>/giu;
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

/** 断片の文字の枠（data-akari-slot）を、出てくる順に { slot, fallback } で返す。表示用の読み取りだけに使う。 */
export function fragmentSlots(html) {
  if (typeof html !== 'string') return [];
  const source = html.replace(/<!--[\s\S]*?-->/gu, '');
  const slots = [];
  for (const match of source.matchAll(SLOT_TAG)) {
    const slot = match[2] ?? match[3];
    if (slots.some(entry => entry.slot === slot)) continue;
    const start = match.index + match[0].length;
    const end = source.toLowerCase().indexOf(`</${match[1].toLowerCase()}`, start);
    const fallback = (end < 0 ? '' : source.slice(start, end))
      .replace(/<[^>]*>/gu, '')
      .replace(/&(amp|lt|gt|quot|apos|nbsp);/gu, (_all, name) => ENTITIES[name])
      .trim();
    slots.push({ slot, fallback });
  }
  return slots;
}

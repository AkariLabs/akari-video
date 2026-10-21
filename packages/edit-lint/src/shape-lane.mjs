const visualKinds = new Set(['media', 'html', 'shape', 'telop', 'filter', 'group', 'captions', 'caption', 'slot']);

export function isSourceCompatibleWithLane(lane, kind) {
  return lane === 'audio' ? kind === 'media' || kind === 'slot' : lane === 'visual' && visualKinds.has(kind);
}

export function isInlineOverlayHtml(value) {
  return typeof value === 'string' && value.trimStart().startsWith('<');
}

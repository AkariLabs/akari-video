// 裏返しカード（B の形）の判定 — 純関数。HTML / CSS を走査するだけで、
// DOM もブラウザ API も使わない。`detectFlipCard(html)` は 8 条をすべて満たすときだけ
// `{ ok: true, cards }` を返し、1 つでも外れたら `{ ok: false, reason }` を返す（fail-closed）。
//
// 背景（内部 lab/backface-authoring/FINDINGS.md）: backface-visibility を使わず、表と裏を
// 別要素にして 90 度で visibility を離散に切り替える形（B）は、GPU の DOM 層で OSR と
// 矩形 MAD 0.2088・裏漏れ 0 だった。判定を緩めるのはこの形だけで、A（backface 指定あり）は
// 従来どおり degraded。判定は保守的に: 読めない書き方（@media / WAAPI / 疑似要素の 3D など）は
// ok にしない。

const VOID_ELEMENTS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta",
  "param", "source", "track", "wbr",
]);
const SELF_DRIVING_CLOCK = /requestAnimationFrame\s*\(|setTimeout\s*\(|setInterval\s*\(|Date\.now\s*\(|performance\.now\s*\(/iu;
const DEPTH_TRANSFORM_FUNCTION = /\b(?:translateZ|translate3d|rotateX|rotateY|rotateZ|rotate3d|matrix3d|perspective|scaleZ)\s*\(/iu;
const FORBIDDEN_FACE_EFFECT = /(?:^|[;{\s])(?:mix-blend-mode|backdrop-filter|filter)\s*:/iu;
const BACKFACE_DECLARATION = /(?:^|[;{\s])(?:-webkit-)?backface-visibility\s*:/iu;
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/giu;
const EXTERNAL_REFERENCE = /^(?:https?:)?\/\//iu;

function fail(reason) {
  return { ok: false, reason };
}

function round(value, digits = 4) {
  return Number(value.toFixed(digits));
}

// ---------------------------------------------------------------- CSS scanning

// コメントだけを落とす。引用符の中の `/*` はコメントではない。
function stripCssComments(css) {
  const parts = [];
  let copied = 0;
  let index = 0;
  while (index < css.length) {
    const char = css[index];
    if (char === '"' || char === "'") {
      index += 1;
      while (index < css.length) {
        if (css[index] === "\\") index += 2;
        else if (css[index] === char) { index += 1; break; }
        else index += 1;
      }
      continue;
    }
    if (char === "/" && css[index + 1] === "*") {
      parts.push(css.slice(copied, index));
      const end = css.indexOf("*/", index + 2);
      index = end < 0 ? css.length : end + 2;
      copied = index;
      continue;
    }
    index += 1;
  }
  parts.push(css.slice(copied));
  return parts.join("");
}

// `source[open] === "{"` の対応する `}` の位置。引用符と入れ子を数える。
function matchingBrace(source, open) {
  let depth = 1;
  let quote = null;
  for (let index = open + 1; index < source.length; index += 1) {
    const char = source[index];
    if (quote) {
      if (char === "\\") index += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === "{") depth += 1;
    else if (char === "}" && --depth === 0) return index;
  }
  return -1;
}

function firstTopLevelColon(segment) {
  let depth = 0;
  let quote = null;
  for (let index = 0; index < segment.length; index += 1) {
    const char = segment[index];
    if (quote) {
      if (char === "\\") index += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === "(") depth += 1;
    else if (char === ")") depth = Math.max(0, depth - 1);
    else if (char === ":" && depth === 0) return index;
  }
  return -1;
}

function splitTopLevel(source, separator) {
  const parts = [];
  let start = 0;
  let depth = 0;
  let quote = null;
  for (let index = 0; index <= source.length; index += 1) {
    const char = source[index];
    if (quote) {
      if (char === "\\") index += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === "(") depth += 1;
    else if (char === ")") depth = Math.max(0, depth - 1);
    else if ((char === separator || char === undefined) && depth === 0) {
      parts.push(source.slice(start, index));
      start = index + 1;
    }
  }
  return parts;
}

function parseDeclarations(body) {
  const declarations = [];
  for (const raw of splitTopLevel(body, ";")) {
    const segment = raw.trim();
    if (segment === "") continue;
    const colon = firstTopLevelColon(segment);
    if (colon < 0) continue;
    const property = segment.slice(0, colon).trim().toLowerCase();
    const value = segment.slice(colon + 1).trim();
    if (property === "") continue;
    declarations.push({ property, value });
  }
  return declarations;
}

function parseKeyframeBlock(body) {
  const blocks = [];
  let index = 0;
  while (index < body.length) {
    while (index < body.length && /\s/u.test(body[index])) index += 1;
    if (index >= body.length) break;
    let cursor = index;
    let quote = null;
    while (cursor < body.length) {
      const char = body[cursor];
      if (quote) {
        if (char === "\\") cursor += 1;
        else if (char === quote) quote = null;
      } else if (char === '"' || char === "'") quote = char;
      else if (char === "{" || char === "}") break;
      cursor += 1;
    }
    if (body[cursor] !== "{") break;
    const prelude = body.slice(index, cursor).trim();
    const close = matchingBrace(body, cursor);
    if (close < 0) break;
    const declarations = parseDeclarations(body.slice(cursor + 1, close));
    for (const part of splitTopLevel(prelude, ",")) {
      const offset = parseOffset(part.trim());
      if (offset !== null) blocks.push({ offset, declarations });
    }
    index = close + 1;
  }
  blocks.sort((left, right) => left.offset - right.offset);
  return blocks;
}

function parseOffset(token) {
  if (token === "from") return 0;
  if (token === "to") return 100;
  const match = /^(-?(?:\d+|\d*\.\d+))%$/u.exec(token);
  return match ? Number(match[1]) : null;
}

function parseStylesheet(css) {
  const rules = [];
  const keyframes = new Map();
  let unsupportedAtRule = null;
  let index = 0;
  while (index < css.length) {
    while (index < css.length && /\s/u.test(css[index])) index += 1;
    if (index >= css.length) break;
    const start = index;
    if (css[index] === "@") {
      let cursor = index;
      let quote = null;
      while (cursor < css.length) {
        const char = css[cursor];
        if (quote) {
          if (char === "\\") cursor += 1;
          else if (char === quote) quote = null;
        } else if (char === '"' || char === "'") quote = char;
        else if (char === "{" || char === ";" || char === "}") break;
        cursor += 1;
      }
      const prelude = css.slice(start, cursor).trim();
      if (css[cursor] === ";") { index = cursor + 1; unsupportedAtRule = prelude; continue; }
      if (css[cursor] !== "{") { index = cursor < css.length ? cursor + 1 : css.length; continue; }
      const close = matchingBrace(css, cursor);
      if (close < 0) { unsupportedAtRule = prelude; break; }
      const keyframesMatch = /^@(?:-[a-z]+-)?keyframes\s+([\w-]+)/iu.exec(prelude);
      if (keyframesMatch) keyframes.set(keyframesMatch[1], parseKeyframeBlock(css.slice(cursor + 1, close)));
      else unsupportedAtRule = prelude;
      index = close + 1;
      continue;
    }
    let cursor = index;
    let quote = null;
    while (cursor < css.length) {
      const char = css[cursor];
      if (quote) {
        if (char === "\\") cursor += 1;
        else if (char === quote) quote = null;
      } else if (char === '"' || char === "'") quote = char;
      else if (char === "{" || char === "}") break;
      cursor += 1;
    }
    if (cursor >= css.length) break;
    if (css[cursor] === "}") { index = cursor + 1; continue; }
    const selector = css.slice(index, cursor).trim();
    const close = matchingBrace(css, cursor);
    if (close < 0) break;
    if (selector !== "") rules.push({ selector, declarations: parseDeclarations(css.slice(cursor + 1, close)) });
    index = close + 1;
  }
  return { rules, keyframes, unsupportedAtRule };
}

// ---------------------------------------------------------------- HTML scanning

function findTagEnd(html, from) {
  let quote = null;
  for (let index = from + 1; index < html.length; index += 1) {
    const char = html[index];
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === ">") return index;
  }
  return -1;
}

function parseAttributes(text) {
  const attributes = new Map();
  const pattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/gu;
  for (const match of text.matchAll(pattern)) {
    const name = match[1].toLowerCase();
    if (name.startsWith("/")) continue;
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    if (!attributes.has(name)) attributes.set(name, value);
  }
  return attributes;
}

function stripHtmlComments(html) {
  return html.replace(/<!--[\s\S]*?(?:-->|$)/gu, "");
}

function parseHtml(html) {
  const roots = [];
  const stack = [];
  const elements = [];
  let index = 0;
  while (index < html.length) {
    const open = html.indexOf("<", index);
    if (open < 0) break;
    if (html.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open + 4);
      index = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html[open + 1] === "!" || html[open + 1] === "?") {
      const end = html.indexOf(">", open + 2);
      index = end < 0 ? html.length : end + 1;
      continue;
    }
    if (html[open + 1] === "/") {
      const end = html.indexOf(">", open + 2);
      const name = html.slice(open + 2, end < 0 ? html.length : end).trim().toLowerCase();
      for (let cursor = stack.length - 1; cursor >= 0; cursor -= 1) {
        if (stack[cursor].tag === name) { stack.length = cursor; break; }
      }
      index = end < 0 ? html.length : end + 1;
      continue;
    }
    const opener = /^<([a-zA-Z][\w:-]*)/u.exec(html.slice(open));
    if (!opener) { index = open + 1; continue; }
    const end = findTagEnd(html, open);
    if (end < 0) break;
    const tag = opener[1].toLowerCase();
    const attributeText = html.slice(open + opener[0].length, end);
    const element = {
      tag,
      attributes: parseAttributes(attributeText),
      children: [],
      parent: null,
      body: null,
    };
    elements.push(element);
    const parent = stack.at(-1) ?? null;
    element.parent = parent;
    (parent ? parent.children : roots).push(element);
    if (tag === "style" || tag === "script") {
      const close = new RegExp(`</${tag}\\s*>`, "giu");
      close.lastIndex = end + 1;
      const closing = close.exec(html);
      element.body = html.slice(end + 1, closing ? closing.index : html.length);
      index = closing ? closing.index + closing[0].length : html.length;
      continue;
    }
    if (!VOID_ELEMENTS.has(tag) && !/\/\s*$/u.test(attributeText)) stack.push(element);
    index = end + 1;
  }
  return { roots, elements };
}

function classList(element) {
  return new Set((element.attributes.get("class") ?? "").split(/\s+/u).filter(Boolean));
}

function ancestors(element) {
  const chain = [];
  for (let node = element.parent; node; node = node.parent) chain.push(node);
  return chain;
}

// セレクタの右端の複合子だけを見る（祖先条件は読まない）。読めない書き方は
// 「当たらない」ではなく「当たる」側へ倒し、宣言を取りこぼさない（保守的）。
function rightmostCompound(selector) {
  let depth = 0;
  let last = 0;
  for (let index = 0; index < selector.length; index += 1) {
    const char = selector[index];
    if (char === "(" || char === "[") depth += 1;
    else if (char === ")" || char === "]") depth = Math.max(0, depth - 1);
    else if (depth === 0 && (/\s/u.test(char) || char === ">" || char === "+" || char === "~")) last = index + 1;
  }
  return selector.slice(last).trim();
}

function simpleSelectorMatches(element, compound) {
  if (compound === "" || compound === "*") return true;
  const tag = /^([a-zA-Z][\w-]*)/u.exec(compound);
  if (tag && tag[1].toLowerCase() !== element.tag) return false;
  for (const match of compound.matchAll(/\.([A-Za-z_][\w-]*)/gu)) {
    if (!classList(element).has(match[1])) return false;
  }
  const id = /#([A-Za-z_][\w-]*)/u.exec(compound);
  if (id && element.attributes.get("id") !== id[1]) return false;
  const classes = classList(element);
  for (const match of compound.matchAll(/\[([\w:-]+)(?:[~|^$*]?=\s*(?:"[^"]*"|'[^']*'|[^\]]*))?\]/gu)) {
    const name = match[1].toLowerCase();
    if (!element.attributes.has(name)) return false;
    if (name === "class") {
      const expected = /class\s*=\s*(?:"([^"]*)"|'([^']*)')/iu.exec(match[0]);
      if (expected) {
        for (const token of (expected[1] ?? expected[2] ?? "").split(/\s+/u).filter(Boolean)) {
          if (!classes.has(token)) return false;
        }
      }
    }
  }
  return true;
}

function selectorMatches(element, selector) {
  for (const part of splitTopLevel(selector, ",")) {
    const trimmed = part.trim();
    if (trimmed === "") return false;
    if (simpleSelectorMatches(element, rightmostCompound(trimmed))) return true;
  }
  return false;
}

function computedDeclarations(elements, rules) {
  const declarations = new Map();
  for (const element of elements) declarations.set(element, new Map());
  for (const rule of rules) {
    for (const element of elements) {
      if (!selectorMatches(element, rule.selector)) continue;
      const target = declarations.get(element);
      for (const { property, value } of rule.declarations) target.set(property, value);
    }
  }
  for (const element of elements) {
    const style = element.attributes.get("style");
    if (!style) continue;
    const target = declarations.get(element);
    for (const { property, value } of parseDeclarations(style)) target.set(property, value);
  }
  return declarations;
}

// ---------------------------------------------------------------- value readers

function normalize(value) {
  return value.trim().replace(/\s+/gu, " ").toLowerCase();
}

function parseTime(text) {
  const match = /^(-?(?:\d+|\d*\.\d+))(ms|s)$/u.exec(text.trim().toLowerCase());
  if (!match) return null;
  const amount = Number(match[1]);
  return match[2] === "ms" ? amount / 1000 : amount;
}

function animationTokens(value) {
  const tokens = [];
  let current = "";
  let depth = 0;
  for (const char of value) {
    if (char === "(") depth += 1;
    if (char === ")") depth = Math.max(0, depth - 1);
    if (depth === 0 && /\s/u.test(char)) {
      if (current) tokens.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (current) tokens.push(current);
  return tokens;
}

// `animation` の 1 リストから、必要な値だけを読む。読めない・複数あるときは null。
function readAnimationList(value, keyframes) {
  const list = splitTopLevel(value, ",").map((part) => part.trim()).filter(Boolean);
  if (list.length !== 1) return { error: "multiple-animations" };
  const tokens = animationTokens(list[0]);
  const names = tokens.filter((token) => keyframes.has(token));
  const times = tokens.map(parseTime).filter((time) => time !== null);
  const timing = tokens.find((token) => /^(?:linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end|steps\(|cubic-bezier\()/iu.test(token)) ?? "ease";
  const iterations = tokens.find((token) => token === "infinite" || /^(?:\d+|\d*\.\d+)$/u.test(token)) ?? "1";
  const direction = tokens.find((token) => /^(?:reverse|alternate|alternate-reverse)$/iu.test(token)) ?? "normal";
  return {
    name: names.length === 1 ? names[0] : null,
    multipleNames: names.length > 1,
    duration: times.length >= 1 ? times[0] : null,
    delay: times.length >= 2 ? times[1] : 0,
    timing,
    iterations,
    direction,
  };
}

function animationSpec(declarations, keyframes) {
  const longhand = declarations.get("animation-name");
  const shorthand = declarations.get("animation");
  if (longhand === undefined && shorthand === undefined) return { error: "missing-animation" };
  if (shorthand !== undefined) {
    const parsed = readAnimationList(shorthand, keyframes);
    if (parsed.error) return parsed;
    if (longhand !== undefined) return { ...parsed, name: longhand.trim() };
    if (!parsed.name) return { error: "unresolved-animation-name" };
    return parsed;
  }
  const times = animationTokens(longhand ?? "").map(parseTime).filter((time) => time !== null);
  return {
    name: longhand?.trim() || null,
    duration: times[0] ?? null,
    delay: 0,
    timing: "ease",
    iterations: "1",
    direction: "normal",
  };
}

function parseAngle(text) {
  const match = /^(-?(?:\d+|\d*\.\d+))(deg|rad|grad|turn)?$/u.exec(text.trim());
  if (!match) return null;
  const amount = Number(match[1]);
  switch (match[2] ?? "deg") {
    case "rad": return (amount * 180) / Math.PI;
    case "grad": return amount * 0.9;
    case "turn": return amount * 360;
    default: return amount;
  }
}

const SINGLE_AXIS_ROTATION = /^rotate([XY])\(\s*([^)]*?)\s*\)$/iu;

// wrapper の keyframes が「1 軸の rotateX/Y だけ・0 度 → ±180 度」であること。
function analyzeRotation(keyframes) {
  if (!Array.isArray(keyframes) || keyframes.length < 2) return { error: "rotation-keyframes-missing" };
  const first = keyframes[0];
  const last = keyframes.at(-1);
  if (first.offset !== 0 || last.offset !== 100) return { error: "rotation-keyframes-span" };
  let axis = null;
  for (const block of keyframes) {
    const transform = block.declarations.filter((entry) => entry.property === "transform");
    if (transform.length !== 1) return { error: "rotation-transform-missing" };
    const match = SINGLE_AXIS_ROTATION.exec(transform[0].value.trim());
    if (!match) return { error: "rotation-not-single-axis" };
    const blockAxis = match[1].toUpperCase();
    if (axis === null) axis = blockAxis;
    else if (axis !== blockAxis) return { error: "rotation-multiple-axes" };
    if (parseAngle(match[2]) === null) return { error: "rotation-angle-unreadable" };
  }
  const startAngle = parseAngle(SINGLE_AXIS_ROTATION.exec(first.declarations.find((entry) => entry.property === "transform").value)[2]);
  const endAngle = parseAngle(SINGLE_AXIS_ROTATION.exec(last.declarations.find((entry) => entry.property === "transform").value)[2]);
  if (startAngle === null || endAngle === null) return { error: "rotation-angle-unreadable" };
  if (Math.abs(startAngle) > 1e-6) return { error: "rotation-start-not-zero" };
  if (Math.abs(Math.abs(endAngle) - 180) > 1e-6) return { error: "rotation-end-not-180" };
  return { axis, startAngle, endAngle };
}

// 面の不透明度 / visibility の切り替え。B のように hidden 区間を 50% 直前まで維持するか、
// steps(1, end) で離散化したものだけを受け付ける。線形補間の opacity は不可。
function analyzeFaceSwitch(keyframes, { kind, role }) {
  if (!Array.isArray(keyframes) || keyframes.length < 2) return { error: "face-keyframes-missing" };
  const property = kind === "visibility" ? "visibility" : "opacity";
  const points = [];
  for (const block of keyframes) {
    const values = block.declarations.filter((entry) => entry.property === property);
    if (values.length === 0) return { error: "face-keyframe-property-missing" };
    if (values.length > 1) return { error: "face-keyframe-property-duplicated" };
    const raw = values[0].value.trim().toLowerCase();
    let value;
    if (kind === "visibility") {
      if (raw !== "visible" && raw !== "hidden") return { error: "face-visibility-not-discrete" };
      value = raw;
    } else {
      const number = Number(raw);
      if (!Number.isFinite(number) || (number !== 0 && number !== 1)) return { error: "face-opacity-not-discrete" };
      value = number === 1 ? "visible" : "hidden";
    }
    points.push({ offset: block.offset, value, block });
  }
  // steps(1, end) は「そのブロックから次のブロックまで値を保持する」なので、切り替えの
  // 直前のブロックに付いているときだけ離散化の根拠になる（後のブロックに付けても効かない）。
  const steps = (block) => block.declarations.some((entry) => entry.property === "animation-timing-function"
    && /^(?:steps\(\s*1\s*(?:,\s*(?:end|jump-end))?\s*\)|step-end)$/iu.test(entry.value.trim()));
  if (points[0].offset !== 0) return { error: "face-keyframes-span" };
  const transitions = [];
  for (let index = 1; index < points.length; index += 1) {
    if (points[index].value !== points[index - 1].value) transitions.push(index);
  }
  if (transitions.length !== 1) return { error: "face-switch-not-single" };
  const at = transitions[0];
  const before = points[at - 1];
  const after = points[at];
  const stepped = steps(before.block);
  if (points.at(-1).offset !== 100 && !(stepped && points.at(-1).offset >= 50)) return { error: "face-keyframes-span" };
  const expectedBefore = role === "front" ? "visible" : "hidden";
  const expectedAfter = role === "front" ? "hidden" : "visible";
  if (before.value !== expectedBefore || after.value !== expectedAfter) return { error: "face-switch-direction" };
  // 離散化の根拠: 遷移の直前の点が 50% 近傍（49.5% 以上）か、steps(1, end) を持つこと。
  if (kind === "opacity" && !stepped) return { error: "face-opacity-linear" };
  const switchOffset = after.offset;
  const previousOffset = before.offset;
  const discrete = stepped || (previousOffset >= 49.5 && previousOffset < 50 && switchOffset >= 50 && switchOffset <= 50.5);
  if (!discrete) return { error: "face-switch-not-discrete" };
  return { kind, switchOffset: round(switchOffset, 3), previousOffset: round(previousOffset, 3), stepped };
}

// ---------------------------------------------------------------- element / style helpers

function rectSignature(declarations) {
  const position = declarations.get("position");
  if (position !== "absolute" && position !== "fixed") return null;
  const value = (name) => {
    const found = declarations.get(name);
    return found === undefined ? null : normalize(found);
  };
  const inset = value("inset");
  if (inset !== null) return `position:${position};inset:${inset}`;
  const top = value("top");
  const right = value("right");
  const bottom = value("bottom");
  const left = value("left");
  if (top !== null && right !== null && bottom !== null && left !== null) {
    return `position:${position};top:${top};right:${right};bottom:${bottom};left:${left}`;
  }
  const width = value("width");
  const height = value("height");
  if (top !== null && left !== null && width !== null && height !== null) {
    return `position:${position};top:${top};left:${left};width:${width};height:${height}`;
  }
  return null;
}

function colorAlphaIsOpaque(value) {
  const text = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,8})$/iu.exec(text);
  if (hex) {
    const digits = hex[1];
    if (digits.length === 3 || digits.length === 6) return true;
    if (digits.length === 4) return digits[3] === "f";
    if (digits.length === 8) return digits.slice(6) === "ff";
    return false;
  }
  const functional = /^(rgba?|hsla?)\(([^)]*)\)$/iu.exec(text);
  if (functional) {
    const body = functional[2];
    if (functional[1].toLowerCase().startsWith("rgb")) {
      const slash = body.split("/");
      if (slash.length > 1) return slash[1].trim() === "1" || slash[1].trim() === "1.0";
      const parts = body.split(",").map((part) => part.trim());
      return parts.length < 4 || parts[3] === "1" || parts[3] === "1.0";
    }
    const slash = body.split("/");
    if (slash.length > 1) return slash[1].trim() === "1" || slash[1].trim() === "1.0";
    const parts = body.split(",").map((part) => part.trim());
    return parts.length < 4 || parts[3] === "1" || parts[3] === "1.0";
  }
  return false;
}

function findColorToken(value) {
  const text = value.trim();
  const hex = /(?:^|[\s(])#([0-9a-f]{3,8})(?=$|[\s)])/iu.exec(text);
  if (hex) return `#${hex[1]}`;
  const functional = /(?:^|[\s(])((?:rgba?|hsla?)\([^)]*\))(?=$|[\s)])/iu.exec(text);
  if (functional) return functional[1];
  return null;
}

// 面の背景が不透明か。`background` の shorthand も読み、画像・グラデーションは不可（保守的）。
function opaqueBackground(declarations) {
  const color = declarations.get("background-color");
  if (color !== undefined) return colorAlphaIsOpaque(color);
  const shorthand = declarations.get("background");
  if (shorthand === undefined) return false;
  if (/\b(?:url|linear-gradient|radial-gradient|conic-gradient|image-set)\s*\(/iu.test(shorthand)) return false;
  const token = findColorToken(shorthand);
  return token !== null && colorAlphaIsOpaque(token);
}

function hasDepthTransformValue(value) {
  if (value === undefined || normalize(value) === "none") return false;
  return DEPTH_TRANSFORM_FUNCTION.test(value);
}

function hasDepthTransform(declarations) {
  return hasDepthTransformValue(declarations.get("transform"));
}

function transformIsZeroRotation(declarations, axis) {
  const value = declarations.get("transform");
  if (value === undefined || normalize(value) === "none") return true;
  const match = SINGLE_AXIS_ROTATION.exec(value.trim());
  if (!match || match[1].toUpperCase() !== axis) return false;
  const angle = parseAngle(match[2]);
  return angle !== null && Math.abs(angle) <= 1e-6;
}

function transformIsHalfTurn(declarations, axis) {
  const value = declarations.get("transform");
  if (value === undefined) return false;
  const match = SINGLE_AXIS_ROTATION.exec(value.trim());
  if (!match || match[1].toUpperCase() !== axis) return false;
  const angle = parseAngle(match[2]);
  return angle !== null && Math.abs(Math.abs(angle) - 180) <= 1e-6;
}

function perspectiveIsPresent(declarations) {
  const value = declarations.get("perspective");
  return value !== undefined && normalize(value) !== "none" && value.trim() !== "";
}

function hasForbiddenExternalReference(html, elements) {
  for (const element of elements) {
    for (const [name, value] of element.attributes) {
      if (!/^(?:src|href|xlink:href|poster|data)$/iu.test(name)) continue;
      if (value === "" || value.startsWith("#") || /^data:/iu.test(value)) continue;
      return `${element.tag}:${name}`;
    }
  }
  for (const match of html.matchAll(CSS_URL)) {
    const value = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    if (value === "" || value.startsWith("#") || /^data:/iu.test(value)) continue;
    return "css:url";
  }
  return null;
}

function hasDisallowedMedia(elements) {
  for (const element of elements) {
    if (/^(?:video|audio|canvas|iframe|object|embed)$/u.test(element.tag)) return element.tag;
  }
  return null;
}

function hasScriptRuntime(elements) {
  for (const element of elements) {
    if (element.tag !== "script") continue;
    const type = (element.attributes.get("type") ?? "").trim().toLowerCase();
    if (type === "application/json") continue;
    return "script";
  }
  return null;
}

function styleBodies(elements) {
  return elements.filter((element) => element.tag === "style").map((element) => element.body ?? "");
}

// ---------------------------------------------------------------- detection

/**
 * B の形（backface を使わない裏返しカード）を 8 条で判定する。
 * @param {string} html overlay の HTML（埋め込み済みでもよい）
 * @returns {{ok: true, cards: object[]} | {ok: false, reason: string}}
 */
export function detectFlipCard(html) {
  if (typeof html !== "string" || html.trim() === "") return fail("flip-card-empty");
  const source = stripHtmlComments(html);

  // 条 1: backface-visibility が 1 つも無い（全 CSS / inline style）。
  if (BACKFACE_DECLARATION.test(source.replace(/<!--[\s\S]*?-->/gu, ""))) return fail("flip-card-backface-present");

  const { roots, elements } = parseHtml(source);

  // 条 7 / 8: script ランタイム・自走時計・メディア・外部参照を先に落とす。
  if (hasScriptRuntime(elements)) return fail("flip-card-script-runtime");
  if (SELF_DRIVING_CLOCK.test(source)) return fail("flip-card-self-driving-clock");
  const media = hasDisallowedMedia(elements);
  if (media) return fail(`flip-card-media-element:${media}`);
  const external = hasForbiddenExternalReference(source, elements);
  if (external) return fail(`flip-card-external-reference:${external}`);

  const css = styleBodies(elements).map(stripCssComments).join("\n");
  const stylesheet = parseStylesheet(css);
  if (stylesheet.unsupportedAtRule) return fail("flip-card-unsupported-at-rule");
  if (FORBIDDEN_FACE_EFFECT.test(css)) return fail("flip-card-face-effect");
  const declarations = computedDeclarations(elements, stylesheet.rules);

  const keyframesHasDepth = (name) => {
    const blocks = stylesheet.keyframes.get(name);
    if (!blocks) return false;
    return blocks.some((block) => block.declarations.some((entry) => entry.property === "transform" && hasDepthTransformValue(entry.value)));
  };

  // 条 2: 動く depth transform は 1 軸 rotateX/Y の wrapper だけ。
  const animatedDepth = elements.filter((element) => {
    const spec = animationSpec(declarations.get(element), stylesheet.keyframes);
    if (!spec.name || spec.error) return false;
    return keyframesHasDepth(spec.name);
  });

  const wrappers = [];
  for (const element of animatedDepth) {
    const spec = animationSpec(declarations.get(element), stylesheet.keyframes);
    if (spec.error) return fail(`flip-card-${spec.error}`);
    if (spec.multipleNames) return fail("flip-card-multiple-animations");
    if (spec.delay !== 0) return fail("flip-card-animation-delay");
    if (spec.iterations !== "1") return fail("flip-card-animation-iterations");
    if (spec.direction !== "normal") return fail("flip-card-animation-direction");
    if (normalize(spec.timing) !== "linear") return fail("flip-card-animation-timing");
    const rotation = analyzeRotation(stylesheet.keyframes.get(spec.name));
    if (rotation.error) return fail(`flip-card-${rotation.error}`);
    if (declarations.get(element).get("transform-style") !== "preserve-3d") return fail("flip-card-wrapper-preserve-3d");
    wrappers.push({ element, spec, rotation });
  }
  if (wrappers.length === 0) return fail("flip-card-wrapper-missing");
  if (animatedDepth.length !== wrappers.length) return fail("flip-card-depth-animation-unsupported");

  // 条 3 / 4 / 5 / 6: 各 wrapper の表裏を読む。
  const cards = [];
  const allowedDepthElements = new Set();
  const allowedPreserveElements = new Set();
  for (const wrapper of wrappers) {
    const { element, spec, rotation } = wrapper;
    const wrapperDeclarations = declarations.get(element);
    const axis = rotation.axis;

    if (perspectiveIsPresent(wrapperDeclarations)) return fail("flip-card-perspective-on-wrapper");
    const parent = element.parent;
    if (!parent) return fail("flip-card-perspective-missing");
    if (!perspectiveIsPresent(declarations.get(parent))) return fail("flip-card-perspective-missing");
    for (const ancestor of ancestors(element)) {
      const ancestorDeclarations = declarations.get(ancestor);
      if (ancestor !== parent && perspectiveIsPresent(ancestorDeclarations)) return fail("flip-card-nested-perspective");
      if (ancestorDeclarations.get("transform-style") === "preserve-3d") return fail("flip-card-nested-preserve-3d");
      if (hasDepthTransform(ancestorDeclarations)) return fail("flip-card-nested-depth-transform");
    }
    if (element.children.length !== 2) return fail("flip-card-face-count");

    const faces = element.children.map((child) => {
      const faceDeclarations = declarations.get(child);
      return {
        element: child,
        declarations: faceDeclarations,
        rect: rectSignature(faceDeclarations),
        enabled: false,
      };
    });
    if (faces.some((face) => face.rect === null)) return fail("flip-card-face-rect-missing");
    if (faces[0].rect !== faces[1].rect) return fail("flip-card-face-rect-differs");

    let front = null;
    let back = null;
    for (const face of faces) {
      if (transformIsHalfTurn(face.declarations, axis)) {
        if (back !== null) return fail("flip-card-back-duplicated");
        back = face;
      } else if (transformIsZeroRotation(face.declarations, axis)) {
        front = face;
      } else {
        return fail("flip-card-face-transform");
      }
      if (face.element.children.length > 0) return fail("flip-card-face-nested-element");
      if (!opaqueBackground(face.declarations)) return fail("flip-card-face-transparent");
    }
    if (front === null || back === null) return fail("flip-card-back-missing");

    for (const [role, face] of [["front", front], ["back", back]]) {
      const faceSpec = animationSpec(face.declarations, stylesheet.keyframes);
      if (faceSpec.error) return fail(`flip-card-face-${role}-${faceSpec.error}`);
      if (faceSpec.multipleNames) return fail("flip-card-face-multiple-animations");
      if (faceSpec.duration === null || spec.duration === null) return fail("flip-card-face-duration-missing");
      if (Math.abs(faceSpec.duration - spec.duration) > 1e-6) return fail("flip-card-face-duration-mismatch");
      if (faceSpec.delay !== 0) return fail("flip-card-face-animation-delay");
      if (faceSpec.iterations !== "1") return fail("flip-card-face-animation-iterations");
      if (faceSpec.direction !== "normal") return fail("flip-card-face-animation-direction");
      const blocks = stylesheet.keyframes.get(faceSpec.name);
      if (!blocks) return fail("flip-card-face-keyframes-missing");
      const visibility = blocks.some((block) => block.declarations.some((entry) => entry.property === "visibility"));
      const opacity = blocks.some((block) => block.declarations.some((entry) => entry.property === "opacity"));
      if (visibility && opacity) return fail("flip-card-face-switch-ambiguous");
      if (!visibility && !opacity) return fail("flip-card-face-switch-missing");
      const switched = analyzeFaceSwitch(blocks, { kind: visibility ? "visibility" : "opacity", role });
      if (switched.error) return fail(`flip-card-${switched.error}`);
      face.switch = switched;
    }
    // 表裏の切り替えは同じコマ（同じアニメーション時刻）で起きること。
    if (Math.abs(front.switch.switchOffset - back.switch.switchOffset) > 1e-3) return fail("flip-card-switch-not-aligned");

    allowedDepthElements.add(element);
    allowedDepthElements.add(front.element);
    allowedDepthElements.add(back.element);
    allowedPreserveElements.add(element);
    cards.push({
      axis: axis.toLowerCase(),
      durationSeconds: round(spec.duration, 4),
      switchOffset: front.switch.switchOffset,
      faces: ["front", "back"],
    });
  }

  // 条 2 / 6 / 8: wrapper 以外の depth 変形・preserve-3d が同居しない。
  for (const element of elements) {
    const elementDeclarations = declarations.get(element);
    if (hasDepthTransform(elementDeclarations) && !allowedDepthElements.has(element)) {
      return fail("flip-card-other-depth-transform");
    }
    if (elementDeclarations.get("transform-style") === "preserve-3d" && !allowedPreserveElements.has(element)) {
      return fail("flip-card-other-preserve-3d");
    }
  }

  return { ok: true, cards };
}

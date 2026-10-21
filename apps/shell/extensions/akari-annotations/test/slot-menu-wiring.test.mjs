// 「＋ 仮枠」の配線（contract-2026-10-21-placeholder-v1.md §10）。
// 純関数（common/slot-creation.ts・common/slot-panel.ts）は実物を読み、ウィジェット・コマンド・
// メニュー・CSS はソースの結線だけを見る（headless。画面の確認はオーナー）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { SLOT_MENU_ENTRIES, newSlotMenuItemId } = require('../lib/common/slot-creation.js');
const commands = require('../lib/browser/akari-annotations-commands.js');

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const widget = () => read('../src/browser/akari-annotations-widget.ts');
const sourceBetween = (source, start, end) => {
  const from = source.indexOf(start);
  assert.ok(from >= 0, `start anchor not found: ${start}`);
  const to = source.indexOf(end, from + start.length);
  assert.ok(to >= 0, `end anchor not found: ${end}`);
  return source.slice(from, to);
};

test('コマンドはモックの 5 列ぶんで、id は common/slot-creation.ts が決める', () => {
  assert.deepEqual(commands.NEW_SLOT_COMMANDS.map(entry => [entry.route, entry.command.id]), [
    ['shoot', 'akari.timeline.newSlot.shoot'],
    ['author', 'akari.timeline.newSlot.author'],
    ['generate', 'akari.timeline.newSlot.generate'],
    ['external', 'akari.timeline.newSlot.external'],
    ['undecided', 'akari.timeline.newSlot.undecided']
  ]);
  assert.deepEqual(commands.NEW_SLOT_COMMANDS.map(entry => entry.command.label),
    ['撮る・手持ち', 'コードで書く', 'AI で作る', '外のソフト', '未定']);
});

test('コントリビューションが 5 コマンドを widget.insertSlotAt へ結び、メニューにサブメニューを立てる', () => {
  const source = read('../src/browser/akari-annotations-contribution.ts');
  const registration = sourceBetween(source, 'for (const entry of NEW_SLOT_COMMANDS) {', 'commands.registerCommand({ id: \'akari.timeline.isMaterialSwapActive\' }');
  assert.match(registration, /commands\.registerCommand\(entry\.command, \{/u);
  assert.match(registration, /execute: \(request: unknown\) => this\.insertSlot\(entry\.route, request\)/u);
  const insertSlot = sourceBetween(source, 'protected async insertSlot(route: SlotRoute, request: unknown)', '/**\n     * 注釈パネルのタブを');
  assert.match(insertSlot, /widget\.insertSlotAt\(\{ \.\.\.detail, route \}\)/u);
  const menus = sourceBetween(source, 'registerMenus(menus: MenuModelRegistry)', 'reconcileRightPanelOrder');
  assert.match(menus, /menus\.registerSubmenu\(NEW_SLOT_MENU, t\('annotations\.slotPanel\.label\.menu'\)\)/u);
  assert.match(menus, /NEW_SLOT_COMMANDS\.forEach\(\(entry, index\) => \{\s*menus\.registerMenuAction\(NEW_SLOT_MENU,/u);
});

test('タイムラインの空白の右クリックに「＋ 仮枠」の 5 項目が並び、選ぶと insertSlotAt へ行く', () => {
  const source = widget();
  const menu = sourceBetween(source, 'protected openEmptyTimelineCanvasMenu', 'protected async openTimelineClipContextMenu');
  assert.match(menu, /SLOT_MENU_ENTRIES\.map\(entry => \(\{\s*id: newSlotMenuItemId\(entry\.route\), label: t\(entry\.labelKey\)/u);
  assert.match(menu, /const slotRoute = menuRouteForMenuItemId\(id\);[\s\S]*?void this\.insertSlotAt\(\{ route: slotRoute, t: this\.playheadT \}\)/u);
  // 5 項目であること（並びはモックの順）。
  assert.deepEqual(SLOT_MENU_ENTRIES.map(entry => newSlotMenuItemId(entry.route)), [
    'new-slot-shoot', 'new-slot-author', 'new-slot-generate', 'new-slot-external', 'new-slot-undecided'
  ]);
});

test('insertSlotAt は空の仮枠を 1 回の commit で置き、選んだ 1 枚を開く', () => {
  const method = sourceBetween(widget(), 'async insertSlotAt(request: unknown)', 'protected applySlotChip(');
  assert.match(method, /const options = parseNewSlotRequest\(request\)/u);
  assert.match(method, /await this\.commitEditMutation\(t\('annotations\.slotPanel\.text\.placePlaceholder'\)/u);
  assert.match(method, /const item = buildSlotItem\(\{/u);
  assert.match(method, /expectsKind: options\.expectsKind \?\? entry\?\.expectsKind/u);
  assert.match(method, /const inserted = insertSlotItem\(doc, item, \{/u);
  assert.match(method, /await this\.focusTimelineItem\(placed\.id, \{ seek: true, reveal: true, pulse: true \}\)/u);
});

test('パネルの書き込みは slot.* のパスを 1 本の純関数へ渡す', () => {
  const source = widget();
  const branch = sourceBetween(source, "if (request.path.startsWith('slot.')) {", "} else if (request.path.startsWith('transform.')) {");
  assert.match(branch, /patch = \{ slot: slotPanelPatch\(raw, request\.path, request\.value\) \}/u);
  assert.match(branch, /if \(error instanceof SlotFieldError\) throw new Error\(t\(error\.key\)\)/u);
  // 選択のスナップショットが slot 欄をインスペクターへ運ぶ。
  const snapshot = sourceBetween(source, 'protected treeItemSnapshot(', 'protected snapshotForSelection(');
  assert.match(snapshot, /raw\.slot && typeof raw\.slot === 'object' && !Array\.isArray\(raw\.slot\)/u);
  assert.match(snapshot, /\{ slot: raw\.slot as Record<string, unknown> \}/u);
});

test('タイムラインの葉は点線で、route ごとの色は CSS が持つ', () => {
  const source = widget();
  const chip = sourceBetween(source, 'protected applySlotChip(', 'protected updateTextStyleDropGhost');
  assert.match(chip, /const chip = slotChip\(raw\)/u);
  assert.match(chip, /element\.classList\.toggle\('akari-timeline-slot-chip', chip\.isSlot\)/u);
  assert.match(chip, /element\.dataset\.akariSlotRoute = chip\.route/u);
  assert.match(chip, /element\.dataset\.akariSlotState = chip\.state/u);
  const render = sourceBetween(source, "element.dataset.akariTreeTrackId = row.trackId;", 'element.setAttribute(\'data-akari-ui\'');
  assert.match(render, /this\.applySlotChip\(element, raw\)/u);

  const style = read('../src/browser/style/annotations-widget-style.ts');
  assert.match(style, /\.akari-timeline-slot-chip\[data-akari-slot-route\] \{\s*background: transparent;\s*opacity: 1;\s*border: 1\.5px dashed var\(--akari-slot-route-color/u);
  for (const color of ['#a8b4c3', '#4fd39a', '#b28dff', '#ff9f3d', '#ffcf5c']) {
    assert.ok(style.includes(`--akari-slot-route-color: ${color}`), color);
  }
  assert.match(style, /\[data-akari-slot-state="filled"\],\s*\.akari-annotations-widget \.akari-timeline-slot-chip\[data-akari-slot-state="locked"\] \{\s*border-style: solid;/u);
});

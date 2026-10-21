import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const examplesRoot = join(packageRoot, "examples");
const schema = JSON.parse(readFileSync(join(packageRoot, "edit.schema.json"), "utf8"));
const validate = new Ajv2020({ allErrors: true, strict: false }).compile(schema);

test('v2 sync_groups accepts source offsets and rejects malformed members', () => {
  const value = fixture('edit-v2-valid');
  value.sync_groups = [{ id: 'take', members: [
    { source: value.sources[0].id, offset_sec: 0 },
    { source: value.sources[1].id, offset_sec: -0.25 },
  ] }];
  assert.equal(validate(value), true, JSON.stringify(validate.errors));
  for (const member of [{ source: value.sources[1].id },
    { source: value.sources[1].id, offset_sec: '0' },
    { source: value.sources[1].id, offset_sec: 0, extra: true }]) {
    const invalid = structuredClone(value);
    invalid.sync_groups[0].members[1] = member;
    assert.equal(validate(invalid), false);
  }
});

test('audio cut_edge is optional and has closed source edges and integer placement', () => {
  const value = fixture('edit-v2-cut-audio-split-valid');
  assert.equal(validate(value), true, JSON.stringify(validate.errors));
  const audio = value.tracks[1].items[0];
  audio.cut_edge = { in: 0, out: 3, at: -2 };
  assert.equal(validate(value), true, JSON.stringify(validate.errors));
  for (const edge of [
    { in: -1, out: 3, at: 0 }, { in: 0, out: -1, at: 0 },
    { in: 0, out: 3, at: 0.5 }, { in: 0, out: 3, at: 0, extra: 1 },
  ]) {
    audio.cut_edge = edge;
    assert.equal(validate(value), false, JSON.stringify(edge));
  }
});

test('photo crop rotation and inside frame accept bounded values', () => {
  const value = fixture('edit-v2-valid');
  const item = value.tracks[3].items[0];
  item.crop = { x: .1, y: .1, w: .8, h: .8, rotate: 5 };
  item.frame = { stroke: { color: '#ff8040', width: 8 }, cornerRadius: 40 };
  assert.equal(validate(value), true, JSON.stringify(validate.errors));
  for (const bad of [
    { crop: { ...item.crop, rotate: 46 } },
    { frame: { stroke: { color: 'red', width: 8 } } },
    { frame: { cornerRadius: 101 } },
  ]) {
    const rejected = structuredClone(value);
    Object.assign(rejected.tracks[3].items[0], bad);
    assert.equal(validate(rejected), false);
  }
});

function fixture(name) {
  return JSON.parse(readFileSync(join(examplesRoot, name, "edit.json"), "utf8"));
}

function slotFixture() {
  return JSON.parse(readFileSync(join(packageRoot, "test/fixtures/edit-v2-slot-valid.json"), "utf8"));
}

test('キャンバス v0 は空でも有効で、背景色と性質を閉じて検証する', () => {
  const value = fixture('edit-v2-valid');
  const canvas = { id: 'canvas-1', name: '導入', at: 300, duration: 150,
    source: { kind: 'group', canvas: { origin: 'user', durationMode: 'fixed', intent: '導入',
      background: { type: 'color', color: '#142644' } } }, items: [] };
  value.tracks[3].items.push(canvas);
  assert.equal(validate(value), true, JSON.stringify(validate.errors));
  for (const change of [
    { durationMode: 'content' }, { origin: 'automatic' }, { background: { type: 'color', color: 'navy' } },
    { background: { type: 'none', color: '#142644' } }
  ]) {
    const bad = structuredClone(value);
    Object.assign(bad.tracks[3].items.at(-1).source.canvas, change);
    assert.equal(validate(bad), false, JSON.stringify(change));
  }
});

test("track muted accepts booleans and rejects other types in both items and content branches", () => {
  for (const trackIndex of [0, 3, 4]) {
    for (const muted of [true, false, 1, "yes", null]) {
      const value = fixture("edit-v2-valid");
      value.tracks[trackIndex].muted = muted;
      assert.equal(validate(value), typeof muted === "boolean", JSON.stringify(validate.errors));
      if (typeof muted !== "boolean") {
        assert.ok(validate.errors.some(error => error.instancePath === `/tracks/${trackIndex}/muted`
          && error.keyword === "type"));
      }
    }
  }
});

test('track target and sync are optional booleans in both track branches', () => {
  for (const trackIndex of [0, 3, 4]) {
    for (const key of ['target', 'sync']) {
      for (const value of [true, false, 1, 'yes', null]) {
        const edit = fixture('edit-v2-valid');
        edit.tracks[trackIndex][key] = value;
        assert.equal(validate(edit), typeof value === 'boolean', JSON.stringify(validate.errors));
      }
    }
  }
});

test("visual media source validates embedded speech gain and mute", () => {
  const value = fixture("edit-v2-valid");
  Object.assign(value.tracks[3].items[0].source, { gain_db: -12, mute: true });
  assert.equal(validate(value), true, JSON.stringify(validate.errors));
  for (const [key, invalid] of [['gain_db', -61], ['gain_db', 13], ['gain_db', '0'], ['mute', 'true']]) {
    const rejected = structuredClone(value);
    rejected.tracks[3].items[0].source[key] = invalid;
    assert.equal(validate(rejected), false);
    assert.ok(validate.errors.some(error => error.instancePath === `/tracks/3/items/0/source/${key}`));
  }
});

test("media items and legacy cut/layer projections accept only captions on/off", () => {
  const value = fixture("edit-v2-valid");
  const media = value.tracks[3].items[0];
  for (const captions of ["on", "off"]) {
    media.captions = captions;
    assert.equal(validate(value), true, JSON.stringify(validate.errors, null, 2));
  }
  media.captions = true;
  assert.equal(validate(value), false);
  assert.ok(validate.errors?.some(error => error.instancePath === "/tracks/3/items/0/captions"));
  delete media.captions;
  const html = value.tracks.find(track => track.items?.some(item => item.source.kind === "html")).items[0];
  html.captions = "off";
  assert.equal(validate(value), false, "captions belongs only to visual media items");

  const legacy = {
    version: 1,
    output: { width: 1920, height: 1080, fps: 30 },
    sources: [{ id: "s1", path: "main.mp4", proxy: null }],
    cuts: [{ src: "s1", in: 0, out: 1, captions: "off" }],
    layers: [{ id: "pip", t: 0, duration: 1, kind: "video", src: "main.mp4", captions: "on" }],
  };
  assert.equal(validate(legacy), true, JSON.stringify(validate.errors, null, 2));
  legacy.cuts[0].captions = "sometimes";
  assert.equal(validate(legacy), false);
  assert.ok(validate.errors?.some(error => error.instancePath === "/cuts/0/captions"));
});

test("editV2 is the third root branch and keeps v2 timing/output definitions separate", () => {
  assert.equal(schema.$id, "urn:akari-video:schema:edit:v1");
  assert.match(schema.title, /v0\/v1\/v2/);
  assert.match(schema.description, /整数フレーム/);
  assert.deepEqual(schema.oneOf, [
    { $ref: "#/$defs/editV0" },
    { $ref: "#/$defs/editV1" },
    { $ref: "#/$defs/editV2" },
  ]);
  assert.deepEqual(schema.$defs.frames.type, "integer");
  assert.equal(schema.$defs.frames.minimum, 0);
  assert.deepEqual(schema.$defs.output.properties.fps, { $ref: "#/$defs/positiveNumber" });
  assert.deepEqual(schema.$defs.outputV2.properties.fps, { type: "integer", minimum: 1 });
  assert.equal(schema.$defs.itemV2.oneOf.length, 8);
  assert.match(schema.$defs.itemV2.$comment, /子の at/);
  assert.match(schema.$defs.itemAtV2.$comment, /oneOf/);
});

test("hand-written v2 fixture accepts four visual source kinds, audio media items, captions content, and z-order", () => {
  const value = fixture("edit-v2-valid");
  assert.equal(validate(value), true, JSON.stringify(validate.errors, null, 2));
  assert.deepEqual(
    value.tracks.map((track) => track.id),
    ["a-sfx", "a-narration", "a-bgm", "v-main", "captions", "v-filter", "v-html", "v-telop"],
  );
  assert.deepEqual(value.tracks.slice(0, 3).map((track) => track.items[0].role ?? "sfx"), ["sfx", "narration", "bgm"]);
  assert.deepEqual(
    value.tracks.flatMap((track) => (track.items ?? []).map((item) => item.source.kind)),
    ["media", "media", "media", "media", "filter", "html", "telop"],
  );
  assert.deepEqual(value.tracks[4].content, { from: "captions.json" });
});

test("audio lane accepts itemV2AudioMedia", () => {
  const valid = fixture("edit-v2-audio-track-valid");
  assert.equal(validate(valid), true, JSON.stringify(validate.errors, null, 2));
});

test("audio lane rejects visual-only item fields", () => {
  const value = fixture("edit-v2-audio-track-valid");
  value.tracks[0].items[0].transform = { scale: 1 };
  assert.equal(validate(value), false);
  assert.ok(validate.errors?.some(error => error.instancePath === "/tracks/0/items/0"
    && error.keyword === "additionalProperties"), JSON.stringify(validate.errors, null, 2));
});

test("visual lane rejects audio-only item fields", () => {
  const value = fixture("edit-v2-valid");
  value.tracks[3].items[0].gain_db = -6;
  assert.equal(validate(value), false);
  assert.ok(validate.errors?.some(error => error.instancePath === "/tracks/3/items/0"
    && error.keyword === "additionalProperties"), JSON.stringify(validate.errors, null, 2));
});

test("audio mix fields belong to the item, not its media source", () => {
  const valid = fixture("edit-v2-audio-track-valid");
  const value = structuredClone(valid);
  value.tracks[0].items[0].source.gain_db = value.tracks[0].items[0].gain_db;
  delete value.tracks[0].items[0].gain_db;
  assert.equal(validate(value), false);
  assert.ok(validate.errors?.some(error => error.instancePath === "/tracks/0/items/0/source"
    && error.keyword === "additionalProperties"), JSON.stringify(validate.errors, null, 2));
});

test("audio lane accepts duration: 0 as the unresolved-duration sentinel", () => {
  const value = fixture("edit-v2-audio-track-valid");
  assert.equal(value.tracks[0].items[0].duration, 0);
  assert.equal(validate(value), true, JSON.stringify(validate.errors, null, 2));
});

test("audio lane accepts an omitted role (runtime default: sfx)", () => {
  const value = fixture("edit-v2-audio-track-valid");
  assert.equal("role" in value.tracks[0].items[0], false);
  assert.equal(validate(value), true, JSON.stringify(validate.errors, null, 2));
});

test("v2 audio item fields are typed and closed", () => {
  const valid = fixture("edit-v2-audio-track-valid");
  for (const [mutate, expectedPath] of [
    [(value) => { value.tracks[1].items[0].role = "dialogue"; }, "/tracks/1/items/0/role"],
    [(value) => { value.tracks[2].items[0].fade_in = -1; }, "/tracks/2/items/0/fade_in"],
    [(value) => { value.tracks[2].items[0].ducking = "yes"; }, "/tracks/2/items/0/ducking"],
    [(value) => { value.tracks[0].items[0].source.framing = {}; }, "/tracks/0/items/0/source"],
  ]) {
    const value = structuredClone(valid);
    mutate(value);
    assert.equal(validate(value), false, expectedPath);
    assert.ok(validate.errors?.some(error => error.instancePath === expectedPath), JSON.stringify(validate.errors, null, 2));
  }
});

test("v2 narration audio item accepts script, reading, and provenance with optional credit", () => {
  const withCredit = fixture("edit-v2-audio-track-valid");
  Object.assign(withCredit.tracks[1].items[0], {
    script: "表示原稿",
    reading: "よみげんこう",
    provenance: {
      provider: "voicevox", engine: "voicevox-0.25.2", voice: "speaker:13",
      credit: "VOICEVOX:青山龍星", generated_at: "2026-08-03T08:37:37.627Z",
    },
  });
  assert.equal(validate(withCredit), true, JSON.stringify(validate.errors, null, 2));

  const withoutCredit = structuredClone(withCredit);
  withoutCredit.tracks[1].items[0].provenance = {
    provider: "human", engine: "studio", voice: "owner", generated_at: "2026-08-04T00:00:00Z",
  };
  assert.equal(validate(withoutCredit), true, JSON.stringify(validate.errors, null, 2));

  const invalid = structuredClone(withCredit);
  invalid.tracks[1].items[0].provenance.provider = 13;
  assert.equal(validate(invalid), false);
  assert.ok(validate.errors?.some(error => error.instancePath.endsWith("/provenance/provider")));
});

test("minimum v2 fixture is valid", () => {
  assert.equal(validate(fixture("edit-v2-minimal-valid")), true, JSON.stringify(validate.errors, null, 2));
});

test("clip adjust v0 is closed, typed, and available on the seven contracted visual item definitions", () => {
  assert.equal(validate(fixture("edit-v2-adjust-valid")), true, JSON.stringify(validate.errors, null, 2));
  for (const name of [
    "itemV2Media", "itemV2Html", "itemV2Telop", "itemV2Filter",
    "itemV2Group", "itemV2Captions", "itemV2Caption",
  ]) {
    assert.deepEqual(schema.$defs[name].properties.adjust, { $ref: "#/$defs/adjustV1" }, name);
  }
  assert.equal(Object.hasOwn(schema.$defs.itemV2Shape.properties, "adjust"), false);
  assert.equal(Object.hasOwn(schema.$defs.itemV2AudioMedia.properties, "adjust"), false);
  for (const name of [
    "edit-v2-adjust-range-invalid",
    "edit-v2-adjust-unknown-key-invalid",
    "edit-v2-adjust-lut-empty-invalid",
  ]) {
    assert.equal(validate(fixture(name)), false, name);
    assert.ok(validate.errors?.length > 0, name);
  }
});

test("shape source accepts the minimal and fully parameterized v0 vocabulary", () => {
  for (const name of ["edit-v2-shape-minimal-valid", "edit-v2-shape-params-valid"]) {
    assert.equal(validate(fixture(name)), true, `${name}: ${JSON.stringify(validate.errors, null, 2)}`);
  }
});

test("shape v1 accepts copied paths, line parts, bubbles, and gradients with closed ranges", () => {
  const edit=fixture('edit-v2-shape-minimal-valid');
  const item=edit.tracks.find(t=>t.lane==='visual').items[0];
  item.source={kind:'shape',shape:'path',params:{path:{d:'M0 0L100 0L100 100L0 100Z',vb:[100,100]},preset:'basic-square',cornerRadius:40,dash:'dot',fill:{type:'linear',angle:90,stops:[{color:'#ff000080',offset:0},{color:'#0000ff',offset:1}]},strokeWidth:20}};
  assert.equal(validate(edit),true,JSON.stringify(validate.errors));
  item.source={kind:'shape',shape:'line',params:{dash:'dot',startCap:'triangle',endCap:'diamond',startCapFilled:true,endCapFilled:false,lineCap:'round',strokeWidth:4}};
  assert.equal(validate(edit),true,JSON.stringify(validate.errors));
  item.source={kind:'shape',shape:'bubble',params:{style:'burst',count:48,depth:60,jitter:70,seed:7,tail:'dots',tailAngle:360,tailLength:40,tailWidth:30,tailCurve:-50}};
  assert.equal(validate(edit),true,JSON.stringify(validate.errors));
  for (const invalid of [
    {kind:'shape',shape:'path',params:{}},
    {kind:'shape',shape:'path',params:{path:{d:'M0 0Q10 10 20 20',vb:[100,100]}}},
    {kind:'shape',shape:'bubble',params:{count:49}},
    {kind:'shape',shape:'line',params:{dash:'dots'}},
    {kind:'shape',shape:'path',params:{path:{d:'M0 0L10 10',vb:[100,100]},fill:{type:'radial',stops:[{color:'#000000',offset:0}]}}},
  ]) { item.source=invalid; assert.equal(validate(edit),false,JSON.stringify(invalid)); }
});

test("line cap scales are optional and bounded independently", () => {
  const edit = fixture('edit-v2-shape-minimal-valid');
  const item = edit.tracks.find(t => t.lane === 'visual').items[0];
  item.source = { kind: 'shape', shape: 'line', params: { strokeWidth: 10 } };
  assert.equal(validate(edit), true, JSON.stringify(validate.errors));
  item.source.params.startCapScale = .5;
  item.source.params.endCapScale = 3;
  assert.equal(validate(edit), true, JSON.stringify(validate.errors));
  for (const [key, bad] of [['startCapScale', .49], ['endCapScale', 3.01], ['startCapScale', '2']]) {
    const copy = structuredClone(edit);
    copy.tracks.find(t => t.lane === 'visual').items[0].source.params[key] = bad;
    assert.equal(validate(copy), false, `${key}=${bad}`);
  }
});

test("v0 shape corner radius remains readable while path radius stops at 100", () => {
  const edit=fixture('edit-v2-shape-minimal-valid');
  const item=edit.tracks[0].items[0];
  item.source.params={strokeWidth:150};
  assert.equal(validate(edit),true,JSON.stringify(validate.errors));
  item.source.params.cornerRadius=150;
  assert.equal(validate(edit),true,'rect keeps its unused v0 corner radius');
  item.source.shape='rounded-rect';
  assert.equal(validate(edit),true,'rounded-rect keeps the v0 pixel radius');
  item.source.params.preset='basic-square';
  assert.equal(validate(edit),false);
  assert.ok(validate.errors.some(e=>e.instancePath.endsWith('/strokeWidth')));
  delete item.source.params.strokeWidth;
  assert.equal(validate(edit),true,'rounded-rect pixel radius also survives other v1 fields');
  item.source.shape='rect';
  assert.equal(validate(edit),true,'rect radius stays ignored with a v1 marker');
  item.source={kind:'shape',shape:'path',params:{path:{d:'M0 0L100 0L100 100L0 100Z',vb:[100,100]},cornerRadius:100}};
  assert.equal(validate(edit),true,JSON.stringify(validate.errors));
  item.source.params.cornerRadius=101;
  assert.equal(validate(edit),false,'path radius is a v1 percentage');
  assert.ok(validate.errors.some(e=>e.instancePath.endsWith('/cornerRadius')));
});

for (const [name, expectedPath, expectedKeyword] of [
  ["edit-v2-shape-unknown-invalid", "/source/shape", "enum"],
  ["edit-v2-shape-param-key-invalid", "/source/params", "additionalProperties"],
  ["edit-v2-shape-negative-stroke-invalid", "/source/params/strokeWidth", "minimum"],
]) {
  test(`${name} is rejected by the closed shape source schema`, () => {
    assert.equal(validate(fixture(name)), false, name);
    assert.ok(validate.errors?.some(error => error.instancePath.endsWith(expectedPath)
      && error.keyword === expectedKeyword), JSON.stringify(validate.errors, null, 2));
  });
}

test("HTML source params accepts arbitrary slot names but only string values", () => {
  const valid = fixture("edit-v2-html-params-valid");
  assert.equal(validate(valid), true, JSON.stringify(validate.errors, null, 2));

  const invalid = fixture("edit-v2-html-params-invalid");
  assert.equal(validate(invalid), false);
  assert.ok(validate.errors?.some(error =>
    error.instancePath.endsWith("/source/params/title") && error.keyword === "type"
  ), JSON.stringify(validate.errors, null, 2));
});

test("visual item accepts a caption anchor with a source-second range", () => {
  const value = fixture("edit-v2-valid");
  const item = value.tracks.find(track => track.items?.some(candidate => candidate.source.kind === "html"))
    .items.find(candidate => candidate.source.kind === "html");
  item.anchor = {
    caption: "c-0002",
    range: { start: 1.2, end: 1.8 },
    offset: -3,
    duration: "caption",
  };
  assert.equal(validate(value), true, JSON.stringify(validate.errors, null, 2));
});

test("item anchor stays closed to additional properties", () => {
  const value = fixture("edit-v2-valid");
  const item = value.tracks.find(track => track.items?.some(candidate => candidate.source.kind === "html"))
    .items.find(candidate => candidate.source.kind === "html");
  item.anchor = { caption: "c-0002", index: 1 };
  assert.equal(validate(value), false);
  assert.ok(validate.errors?.some(error => error.instancePath.endsWith("/anchor")
    && error.keyword === "additionalProperties"), JSON.stringify(validate.errors, null, 2));
});

test("captions item cannot declare an anchor", () => {
  const value = fixture("edit-v2-minimal-valid");
  value.tracks.push({
    id: "captions", lane: "visual", items: [{
      id: "captions", at: 0, duration: 30,
      source: { kind: "captions", path: "captions.json" },
      anchor: { caption: "c-0001" },
    }],
  });
  assert.equal(validate(value), false);
  assert.ok(validate.errors?.some(error => error.instancePath === "/tracks/0/items/0"
    && error.keyword === "additionalProperties"), JSON.stringify(validate.errors, null, 2));
});

test("editV2 rejects removed top-level vocabulary as additional properties", () => {
  for (const [key, extension] of [
    ["beats", []],
    ["emphasis_words", []],
    ["direction", {}],
  ]) {
    const value = { ...fixture("edit-v2-valid"), [key]: extension };
    assert.equal(validate(value), false, key);
    assert.ok(
      validate.errors?.some(
        (error) => error.keyword === "additionalProperties"
          && error.params.additionalProperty === key,
      ),
      JSON.stringify(validate.errors, null, 2),
    );
  }
});

test("v2 keyframe t is an integer frame while legacy layerKeyframe stays in seconds", () => {
  assert.deepEqual(schema.$defs.layerKeyframe.properties.t, { $ref: "#/$defs/seconds" });
  assert.deepEqual(schema.$defs.keyframeV2.properties.t, { $ref: "#/$defs/frames" });
  for (const definition of ["itemV2Media", "itemV2Html", "itemV2Shape", "itemV2Telop", "itemV2Filter"]) {
    assert.deepEqual(schema.$defs[definition].properties.keyframes.oneOf[0].items, { $ref: "#/$defs/keyframeV2" });
  }

  const value = fixture("edit-v2-valid");
  value.tracks[3].items[0].keyframes = [{ t: 0 }, { t: 1.5 }];
  assert.equal(validate(value), false);
  assert.ok(validate.errors?.some(error => error.instancePath.endsWith("/keyframes/1/t")));
});

for (const name of [
  "edit-v2-html-in-out-invalid",
  "edit-v2-telop-in-out-invalid",
  "edit-v2-item-kind-field-invalid",
  "edit-v2-fractional-fps-invalid",
  "edit-v2-items-content-invalid",
]) {
  test(`${name} is rejected by the v2 schema`, () => {
    assert.equal(validate(fixture(name)), false, name);
    assert.ok(validate.errors?.length > 0);
  });
}

test('placeholder v1 slot sources and item-level slot fields validate', () => {
  const value = slotFixture();
  assert.equal(validate(value), true, JSON.stringify(validate.errors));
  const items = value.tracks[1].items;
  assert.equal(items[0].source.kind, 'slot');
  assert.equal(items[0].slot.expects.kind, 'video');
  assert.equal(items[1].source.standin, 'assets/standin.png');
  assert.equal(items[2].source.kind, 'media');
  assert.equal(items[2].slot.expects.kind, 'video');
  assert.equal(value.tracks[0].items[0].slot.expects.kind, 'audio');
});

test('placeholder v1 rejects broken frame, route, unknown keys and kinds', () => {
  const cases = [
    edit => { edit.tracks[1].items[0].slot.frame = { x: 1.2, y: 0, w: 0.2, h: 0.2 }; },
    edit => { edit.tracks[1].items[0].slot.frame = { x: 0, y: 0, w: 0, h: 0.2 }; },
    edit => { edit.tracks[1].items[0].slot.route = 'teleport'; },
    edit => { edit.tracks[1].items[0].slot.expects.min_px = [1920]; },
    edit => { edit.tracks[1].items[0].slot.expects.alpha = 'yes'; },
    edit => { edit.tracks[1].items[0].slot.depends[0].as = 'third_frame'; },
    edit => { edit.tracks[1].items[0].slot.notes[0].by = 'robot'; },
    edit => { edit.tracks[1].items[0].slot.unknown_key = 1; },
    edit => { edit.tracks[1].items[0].source.unknown_key = 1; },
    edit => { edit.tracks[0].items[0].slot.audio_defaults.gain_db = 13; },
  ];
  for (const change of cases) {
    const value = slotFixture();
    change(value);
    assert.equal(validate(value), false, JSON.stringify(change.toString()));
  }
});

test('placeholder v1 slot leaves accept transition_out with the media definition', () => {
  const value = slotFixture();
  value.tracks[1].items[0].source.transition_out = { type: 'dissolve', duration: 0.5 };
  value.tracks[1].items[1].source.transition_out = null;
  assert.equal(validate(value), true, JSON.stringify(validate.errors));
});

test('placeholder v1 slot transition_out rejects a broken transition and unknown keys', () => {
  const cases = [
    { type: 'dissolve', duration: 0 },
    { type: 'dissolve', duration: -1 },
    { duration: 0.5 },
    { type: '', duration: 0.5 },
    { type: 'dissolve' },
  ];
  for (const transition of cases) {
    const value = slotFixture();
    value.tracks[1].items[0].source.transition_out = transition;
    assert.equal(validate(value), false, JSON.stringify(transition));
  }
});

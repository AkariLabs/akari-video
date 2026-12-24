import { t } from '../../i18n/index.mjs';
import { findItem, isTitle, mainTrack } from './operations.mjs';

const text = (key, values) => t(`artifact-editor.ui.${key}`, values);
const BACKGROUNDS = { band: 'rgb(12 16 24 / 82%)', light: 'rgb(255 255 255 / 88%)', accent: 'rgb(255 138 0 / 92%)', none: 'transparent' };
const hex = value => (/^#[0-9a-f]{6}$/iu.test(value ?? '') ? value : '#ffffff');

/** 選んだ項目の設定欄。項目が変わったときだけ作り直し、それ以外は値だけを合わせる（入力中の欄は触らない）。 */
export class Inspector {
  constructor(root, { onEdit, onOutput, onAddTitle, playhead }) {
    Object.assign(this, { root, onEdit, onOutput, onAddTitle, playhead });
    this.shape = null;
    this.sync = [];
  }

  render(edit, media, selectedId) {
    const found = selectedId ? findItem(edit, selectedId) : null;
    const shape = found ? `${selectedId}:${found.track === mainTrack(edit)}:${media[found.item.source.src]?.hasAudio}` : 'output';
    if (shape !== this.shape) {
      this.shape = shape;
      this.sync = [];
      this.root.replaceChildren(...(found ? this.item(found, edit, media) : this.output()));
    }
    this.edit = edit;
    for (const update of this.sync) update(edit, found?.item);
  }

  field(id, label, input, { read, write, show }) {
    const wrap = document.createElement('div');
    wrap.className = 'field';
    const caption = document.createElement('label');
    caption.htmlFor = input.id = `f-${id}`;
    caption.textContent = text(label);
    const shown = document.createElement('output');
    if (show) caption.append(shown);
    wrap.append(caption, input);
    input.addEventListener(input.tagName === 'SELECT' || input.type === 'number' ? 'change' : 'input', () => {
      const value = ['range', 'number'].includes(input.type) ? Number(input.value) : input.value;
      if (input.type === 'number' && !Number.isFinite(value)) return;
      write(value);
    });
    this.sync.push((edit, item) => {
      const value = read(edit, item);
      if (document.activeElement !== input || input.type !== 'textarea' && input.type !== 'number') input.value = String(value);
      if (show) shown.textContent = show(value);
    });
    return wrap;
  }

  input(type, attributes = {}) {
    const input = document.createElement(type === 'textarea' ? 'textarea' : 'input');
    if (type !== 'textarea') input.type = type;
    Object.assign(input, attributes);
    return input;
  }

  choices(options) {
    const select = document.createElement('select');
    for (const [value, label] of options) select.add(new Option(label, value));
    return select;
  }

  pair(...fields) {
    const wrap = document.createElement('div');
    wrap.className = 'pair';
    wrap.append(...fields);
    return wrap;
  }

  heading(value) {
    const heading = document.createElement('h2');
    this.sync.push((edit, item) => { heading.textContent = value(edit, item); });
    return heading;
  }

  output() {
    const sizes = [['1280x720', text('output.wide')], ['1920x1080', text('output.wideHd')], ['1080x1920', text('output.tall')], ['720x1280', text('output.tallLight')], ['1080x1080', text('output.square')]];
    const select = this.choices(sizes);
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'primary wide';
    add.textContent = text('tool.title');
    add.addEventListener('click', () => this.onAddTitle());
    this.sync.push(edit => { add.hidden = !mainTrack(edit); });
    const hint = document.createElement('p');
    hint.className = 'muted';
    hint.textContent = text('inspector.empty');
    return [
      add,
      this.heading(() => text('output.heading')),
      this.field('size', 'output.size', select, {
        read: edit => {
          const value = `${edit.output.width}x${edit.output.height}`;
          if (![...select.options].some(option => option.value === value)) select.add(new Option(value, value));
          return value;
        },
        write: value => { const [width, height] = value.split('x').map(Number); this.onOutput(width, height); },
      }),
      hint,
    ];
  }

  item({ item, track }, edit, media) {
    const { id } = item;
    const { fps } = edit.output;
    const audio = track.lane === 'audio';
    const title = isTitle(item);
    const isMain = track === mainTrack(edit);
    const info = media[item.source.src];
    const set = (patch, key) => this.onEdit([{ type: 'set', id, ...patch }], { note: text('note.set'), key: `set:${id}:${key}` });
    const seconds = value => Math.round(value * fps);
    const fields = [this.heading((_edit, current) => (title ? text('inspector.title') : current.name ?? info?.name ?? id))];
    if (title) {
      fields.push(this.field('text', 'inspector.text', this.input('textarea', { rows: 3, maxLength: 2000 }), {
        read: (_edit, current) => current.source.params?.title ?? '',
        write: value => this.onEdit([{ type: 'set-text', id, text: value }], { note: text('note.text'), key: `text:${id}` }),
      }));
    }
    const length = this.field('length', 'inspector.length', this.input('number', { min: 0.1, step: 0.1 }), {
      read: (_edit, current) => (current.duration / fps).toFixed(2),
      write: value => this.onEdit([{ type: 'trim', id, duration: Math.max(1, seconds(value)) }], { note: text('note.trim') }),
    });
    fields.push(isMain ? length : this.pair(this.field('start', 'inspector.start', this.input('number', { min: 0, step: 0.1 }), {
      read: (_edit, current) => (current.at / fps).toFixed(2),
      write: value => this.onEdit([{ type: 'move', id, at: Math.max(0, seconds(value)) }], { note: text('note.move') }),
    }), length));
    if (title) {
      const whole = document.createElement('button');
      whole.type = 'button';
      whole.textContent = text('inspector.whole');
      whole.addEventListener('click', () => {
        const current = this.edit;
        const end = Math.max(0, ...(mainTrack(current)?.items ?? []).map(other => other.at + other.duration));
        if (end) this.onEdit([{ type: 'move', id, at: 0 }, { type: 'trim', id, duration: end }], { note: text('note.trim') });
      });
      fields.push(whole);
      const vars = current => current.source.vars ?? {};
      const backgrounds = this.choices(Object.keys(BACKGROUNDS).map(key => [BACKGROUNDS[key], text(`background.${key}`)]));
      fields.push(
        this.field('font', 'inspector.fontSize', this.input('range', { min: 16, max: Math.round(edit.output.height / 4), step: 1 }), {
          read: (_edit, current) => parseFloat(vars(current)['--font-size']) || Math.round(edit.output.height * 0.064),
          write: value => set({ vars: { '--font-size': `${value}px` } }, 'font'), show: value => `${value}px`,
        }),
        this.pair(
          this.field('color', 'inspector.color', this.input('color'), { read: (_edit, current) => hex(vars(current)['--color']), write: value => set({ vars: { '--color': value } }, 'color') }),
          this.field('background', 'inspector.background', backgrounds, {
            read: (_edit, current) => {
              const value = vars(current)['--background'] ?? BACKGROUNDS.band;
              if (![...backgrounds.options].some(option => option.value === value)) backgrounds.add(new Option(text('background.custom'), value));
              return value;
            },
            write: value => set({ vars: { '--background': value } }, 'background'),
          }),
        ),
      );
    }
    if (!audio) {
      const slider = (key, label, min, max, step, fallback, show) => this.field(key, label, this.input('range', { min, max, step }), {
        read: (_edit, current) => current.transform?.[key] ?? fallback, write: value => set({ transform: { [key]: value } }, key), show,
      });
      const { width, height } = edit.output;
      if (!title) fields.push(slider('scale', 'inspector.scale', 0.1, 4, 0.01, 1, value => `${Math.round(value * 100)}%`));
      fields.push(slider('x', 'inspector.x', -width, width, 1, 0, value => `${Math.round(value)}px`), slider('y', 'inspector.y', -height, height, 1, 0, value => `${Math.round(value)}px`));
      fields.push(slider('rotate', 'inspector.rotate', -180, 180, 1, 0, value => `${Math.round(value)}°`));
      fields.push(this.field('opacity', 'inspector.opacity', this.input('range', { min: 0, max: 1, step: 0.01 }), {
        read: (_edit, current) => current.opacity ?? 1, write: value => set({ opacity: value }, 'opacity'), show: value => `${Math.round(value * 100)}%`,
      }));
      const reset = document.createElement('button');
      reset.type = 'button';
      reset.textContent = text('inspector.reset');
      reset.addEventListener('click', () => set({ transform: null, opacity: null }, 'reset'));
      fields.push(reset);
    }
    if (audio || info?.hasAudio) {
      const sound = current => (audio ? current : current.source);
      fields.push(this.field('gain', 'inspector.volume', this.input('range', { min: -40, max: 12, step: 1 }), {
        read: (_edit, current) => sound(current).gain_db ?? 0, write: value => set({ gain_db: value }, 'gain'), show: value => `${value > 0 ? '+' : ''}${value} dB`,
      }));
      const label = document.createElement('label');
      label.className = 'check';
      const mute = this.input('checkbox', { id: 'f-mute' });
      mute.addEventListener('change', () => set({ mute: mute.checked || null }, 'mute'));
      this.sync.push((_edit, current) => { mute.checked = Boolean(sound(current).mute); });
      label.append(mute, text('inspector.mute'));
      fields.push(label);
    }
    if (audio) {
      const fade = (key, name) => this.field(key, name, this.input('range', { min: 0, max: 10, step: 0.1 }), {
        read: (_edit, current) => current[key] ?? 0, write: value => set({ [key]: value || null }, key), show: value => text('unit.seconds', { value }),
      });
      fields.push(fade('fade_in', 'inspector.fadeIn'), fade('fade_out', 'inspector.fadeOut'));
    }
    return fields;
  }
}

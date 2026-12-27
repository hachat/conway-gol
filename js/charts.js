// Small canvas charts, plus the theme and tooltip helpers that they share.

let theme = null;
export function colours() {
  if (theme) return theme;
  const css = getComputedStyle(document.documentElement);
  const get = (name) => css.getPropertyValue(name).trim();
  theme = Object.fromEntries(['surface', 'ink', 'ink-2', 'grid', 'axis', 'accent', 'seq-low', 'seq-high',
    'pos', 'mid', 'neg', 'arrow', 's1', 's2', 's3', 's4', 's5', 's6'].map((name) => [name, get(`--${name}`)]));
  theme.regions = [1, 2, 3, 4, 5, 6].map((i) => theme[`s${i}`]);
  return theme;
}
export function onThemeChange(callback) {
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    theme = null;
    callback();
  });
}

export const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
export const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));

/** Blue for rising, grey for no change, red for falling. `limit` is full colour. */
export function diverging(value, limit) {
  const c = colours();
  const t = Math.min(1, Math.abs(value) / limit);
  return mix(rgb(c.mid), rgb(value < 0 ? c.neg : c.pos), t);
}

const FONT = '12px system-ui, -apple-system, "Segoe UI", sans-serif';

/** Matches the canvas to its displayed size. Returns null while it is hidden. */
export function prepare(canvas) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return null;
  const ratio = window.devicePixelRatio || 1;
  const w = Math.round(width * ratio);
  const h = Math.round(height * ratio);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.font = FONT;
  return { ctx, width, height };
}

const tooltip = () => document.getElementById('tooltip');
export function showTooltip(event, title, rows) {
  const box = tooltip();
  box.replaceChildren();
  const head = document.createElement('div');
  head.textContent = title;
  box.append(head);
  for (const { name, value, colour } of rows) {
    const row = document.createElement('div');
    if (colour) {
      const key = document.createElement('span');
      key.className = 'key';
      key.style.background = colour;
      row.append(key);
    }
    const strong = document.createElement('b');
    strong.textContent = value;
    row.append(strong, ` ${name}`);
    box.append(row);
  }
  box.hidden = false;
  const { width, height } = box.getBoundingClientRect();
  const x = event.clientX + 14 + width > innerWidth ? event.clientX - 14 - width : event.clientX + 14;
  box.style.left = `${Math.max(4, x)}px`;
  box.style.top = `${Math.max(4, Math.min(innerHeight - height - 4, event.clientY + 14))}px`;
}
export const hideTooltip = () => { tooltip().hidden = true; };

function niceStep(range, target) {
  const raw = range / target;
  const power = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((m) => m * power).find((s) => s >= raw);
}

/**
 * Line chart with an optional band, event lines and a strip of negative marks.
 * data: { from, series: [{ name, short, colour, values, dash }], band: { low, high, colour },
 *         events: [{ at, label }], strips: [{ short, flags }], min, max, format }
 */
export class LineChart {
  constructor(canvas) {
    this.canvas = canvas;
    this.data = null;
    this.hover = null;
    canvas.addEventListener('pointermove', (event) => {
      this.pointer = event;
      this.draw();
    });
    canvas.addEventListener('pointerleave', () => {
      this.pointer = null;
      this.draw();
      hideTooltip();
    });
    new ResizeObserver(() => this.draw()).observe(canvas);
  }

  set(data) {
    this.data = data;
    this.draw();
  }

  draw() {
    const { data, canvas } = this;
    const frame = data && prepare(canvas);
    if (!frame) return;
    const { ctx, width, height } = frame;
    const c = colours();
    const { from, series, band, events = [], strips = [], format = (v) => v.toFixed(3) } = data;
    const count = Math.max(...series.map((s) => s.values.length));
    const stripHeight = strips.length ? strips.length * 12 + 6 : 0;
    const names = [...series, ...strips].map((s) => (s.short ? ctx.measureText(s.short).width : 0));
    const box = { left: 44, right: width - Math.max(34, ...names.map((w) => w + 10)), top: 18, bottom: height - 36 - stripHeight };
    const last = Math.max(1, count - 1);
    const { min = 0, max } = data;
    const X = (i) => box.left + (i / last) * (box.right - box.left);
    const Y = (v) => box.bottom - ((v - min) / (max - min)) * (box.bottom - box.top);

    ctx.lineWidth = 1;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    for (let k = 0; k <= 4; k++) {
      const v = min + ((max - min) * k) / 4;
      ctx.strokeStyle = v ? c.grid : c.axis;
      ctx.beginPath();
      ctx.moveTo(box.left, Math.round(Y(v)) + 0.5);
      ctx.lineTo(box.right, Math.round(Y(v)) + 0.5);
      ctx.stroke();
      ctx.fillStyle = c['ink-2'];
      ctx.fillText(data.tick ? data.tick(v) : v.toFixed(2), box.left - 8, Y(v));
    }
    ctx.textAlign = 'center';
    const step = Math.max(1, niceStep(last, 7));
    for (let g = Math.ceil(from / step) * step; g <= from + last; g += step) {
      ctx.fillText(g.toLocaleString('en'), X(g - from), box.bottom + stripHeight + 13);
    }
    ctx.fillText('Generation', (box.left + box.right) / 2, height - 7);

    for (const { at, label } of events) {
      if (at < from || at > from + last) continue;
      const x = Math.round(X(at - from)) + 0.5;
      ctx.strokeStyle = c['ink-2'];
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(x, box.top);
      ctx.lineTo(x, box.bottom);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = c['ink-2'];
      if (label) ctx.fillText(label, Math.min(box.right - 30, Math.max(box.left + 30, x)), 8);
    }

    if (band) {
      ctx.fillStyle = band.colour;
      ctx.globalAlpha = 0.16;
      ctx.beginPath();
      for (let i = 0; i < count; i++) ctx.lineTo(X(i), Y(band.high[i]));
      for (let i = count - 1; i >= 0; i--) ctx.lineTo(X(i), Y(band.low[i]));
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    ctx.lineJoin = 'round';
    ctx.lineWidth = 2;
    for (const s of series) {
      ctx.strokeStyle = s.colour;
      ctx.setLineDash(s.dash ? [5, 4] : []);
      ctx.beginPath();
      let open = false;
      for (let i = 0; i < s.values.length; i++) {
        const v = s.values[i];
        if (Number.isNaN(v)) open = false;
        else if (open) ctx.lineTo(X(i), Y(v));
        else {
          ctx.moveTo(X(i), Y(v));
          open = true;
        }
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Name each line at its end, skipping names that would overlap.
    ctx.textAlign = 'left';
    const used = [];
    for (const s of series) {
      const v = s.values[s.values.length - 1];
      if (!s.short || !Number.isFinite(v) || used.some((y) => Math.abs(y - Y(v)) < 13)) continue;
      used.push(Y(v));
      ctx.fillStyle = c.ink;
      ctx.fillText(s.short, box.right + 6, Y(v));
    }

    strips.forEach(({ short, flags }, row) => {
      const y = box.bottom + 6 + row * 12;
      ctx.fillStyle = c.grid;
      ctx.fillRect(box.left, y + 4, box.right - box.left, 1);
      ctx.fillStyle = c.neg;
      for (let i = 0; i < flags.length; i++) {
        if (!flags[i]) continue;
        let end = i;
        while (flags[end + 1]) end++;
        ctx.fillRect(X(i), y, Math.max(1.5, X(end) - X(i)), 8);
        i = end;
      }
      ctx.fillStyle = c['ink-2'];
      ctx.fillText(short, box.right + 6, y + 5);
    });

    if (!this.pointer) return;
    const at = this.pointer.clientX - canvas.getBoundingClientRect().left;
    const i = Math.max(0, Math.min(count - 1, Math.round(((at - box.left) / (box.right - box.left)) * last)));
    ctx.strokeStyle = c.axis;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(X(i)) + 0.5, box.top);
    ctx.lineTo(Math.round(X(i)) + 0.5, box.bottom + stripHeight);
    ctx.stroke();
    const rows = series.filter((s) => Number.isFinite(s.values[i]))
      .map((s) => ({ name: s.name, value: format(s.values[i]), colour: s.colour }));
    if (band) rows.push({ name: 'middle 80% of runs', value: `${format(band.low[i])} to ${format(band.high[i])}` });
    showTooltip(this.pointer, `Generation ${from + i}`, rows);
  }
}

/** The smallest round number that is at least `value`. */
export function roundUp(value) {
  if (!(value > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 4, 6, 8, 10].map((m) => m * power).find((s) => s >= value);
}

/** Mean of each value and the ones before it, up to `span` of them. */
export function smooth(values, span) {
  return Array.from(values, (_, i) => {
    let sum = 0;
    let count = 0;
    for (let j = Math.max(0, i - span + 1); j <= i; j++) {
      if (!Number.isFinite(values[j])) continue;
      sum += values[j];
      count++;
    }
    return count ? sum / count : NaN;
  });
}

export function legend(element, items) {
  element.replaceChildren(...items.map(({ name, colour, box }) => {
    const item = document.createElement('span');
    const key = document.createElement('i');
    key.className = box ? 'key box' : 'key';
    key.style.background = colour;
    item.append(key, name);
    return item;
  }));
}

export function tiles(element, items) {
  element.replaceChildren(...items.map(({ label, value, note }) => {
    const tile = document.createElement('div');
    tile.className = 'tile';
    const name = document.createElement('span');
    name.textContent = label;
    const strong = document.createElement('strong');
    strong.textContent = value;
    tile.append(name, strong);
    if (note) {
      const small = document.createElement('span');
      small.textContent = note;
      tile.append(small);
    }
    return tile;
  }));
}

export function scale(element, low, high, stops) {
  const bar = document.createElement('i');
  bar.style.background = `linear-gradient(90deg, ${stops.join(', ')})`;
  element.replaceChildren(low, bar, high);
}

export const signed = (v, digits = 3) => {
  const text = Math.abs(v).toFixed(digits);
  return Number(text) === 0 ? text : (v < 0 ? '−' : '+') + text;
};

export function download(name, rows) {
  const url = URL.createObjectURL(new Blob([rows.map((r) => r.join(',')).join('\n')], { type: 'text/csv' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

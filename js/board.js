// The interactive board: simulation, overlays, regions and live metrics.

import { Life, RULES, makeRandom, parseRule, scatter } from './engine.js';
import { PATTERNS, SOUPS, decode, fillSoup, stamp } from './patterns.js';
import { ChangeMap, InformationStorage, LAG, blockCodes, entropy, entropyMap } from './entropy.js';
import { matchRegions, rectangle, segmentClusters, segmentEntropy } from './segment.js';
import { LineChart, colours, download, diverging, legend, mix, onThemeChange, prepare, rgb, scale, signed, tiles } from './charts.js';

const $ = (id) => document.getElementById(id);
const MAX_FOUND = 5; // leaves one of the six regions free for drawing
const KEEP = 5000; // generations kept for the CSV
const SHOWN = 600; // generations drawn on the chart

export function fillRules(select, custom) {
  for (const { id, name } of RULES) select.add(new Option(`${name} (${id})`, id));
  if (custom) select.add(new Option('Custom…', 'custom'));
}

/** A number input's value, kept inside its own limits. */
export function number(id) {
  const input = $(id);
  const value = input.valueAsNumber;
  const safe = Number.isFinite(value) ? value : +input.defaultValue;
  return Math.round(Math.min(+input.max, Math.max(+input.min, safe)));
}

export function createBoard() {
  const canvas = $('board');
  const pixels = document.createElement('canvas');
  const chart = new LineChart($('timeline'));
  const state = {
    life: null, codes: null, map: null, change: null, storage: null,
    regions: [], global: [], first: 0, events: [], planned: null,
    playing: false, drag: null, pointer: null, opened: null,
  };

  const block = () => +$('block').value;
  const threshold = () => +$('threshold').value;

  // ---------- setup ----------

  function currentRule() {
    const chosen = $('rule').value;
    return chosen === 'custom' ? $('custom-rule').value.trim().toUpperCase() : chosen;
  }

  function resize(width, height) {
    const size = width * height;
    const rule = state.life ? state.life.rule : 'B3/S23';
    state.life = new Life(width, height, rule);
    state.codes = new Uint8Array(size);
    state.map = new Float32Array(size);
    state.change = new ChangeMap(size);
    state.storage = new InformationStorage(size);
    state.regions = [];
    pixels.width = width;
    pixels.height = height;
    canvas.style.aspectRatio = `${width} / ${height}`;
  }

  /** Clears measurements after the board has been replaced. */
  function beginHistory() {
    state.life.generation = 0;
    state.global = [];
    state.first = 0;
    state.events = [];
    for (const region of state.regions) region.values = [];
    state.change.reset();
    state.storage.reset();
    record();
  }

  function restart() {
    if (state.opened) {
      openRun(state.opened);
      return;
    }
    const { life } = state;
    life.cells.fill(0);
    const id = $('start').value;
    if (SOUPS.some((s) => s.id === id)) {
      fillSoup(life.cells, life.width, life.height, id, $('density').value / 100, Math.random);
    } else {
      const pattern = decode(PATTERNS.find((p) => p.id === id).rle);
      stamp(life.cells, life.width, life.height, pattern, life.width >> 1, life.height >> 1);
    }
    state.regions = state.regions.filter((r) => !r.found);
    beginHistory();
    listRegions();
    render();
  }

  /** Loads one run of an experiment, with its clicks waiting to be replayed. */
  function openRun(run) {
    state.opened = run;
    resize(run.size, run.size);
    state.life.setRule(run.rule);
    state.life.cells.set(run.cells);
    state.planned = run.clicks;
    const { x0, y0, x1, y1 } = run.probe;
    addRegion(rectangle(x0, y0, x1, y1, run.size), false);
    $('rule').value = run.rule;
    $('custom-rule-row').hidden = true;
    $('block').value = run.block;
    beginHistory();
    listRegions();
    render();
  }

  function leaveOpenedRun() {
    if (!state.opened) return;
    state.opened = null;
    state.planned = null;
    const [w, h] = $('grid').value.split('x').map(Number);
    resize(w, h);
    listRegions();
  }

  // ---------- measuring ----------

  function measure() {
    const { life, codes, map } = state;
    blockCodes(life.cells, life.width, life.height, block(), codes);
    entropyMap(codes, life.width, life.height, block(), +$('radius').value, map);
  }

  function record() {
    measure();
    state.change.push(state.map);
    state.storage.push(state.life.cells);
    state.global.push(entropy(state.codes, block()));
    for (const region of state.regions) {
      while (region.values.length < state.global.length - 1) region.values.push(NaN);
      region.values.push(entropy(state.codes, block(), region.indices));
    }
    if (state.global.length > KEEP) {
      state.global.shift();
      state.first++;
      for (const region of state.regions) region.values.shift();
    }
  }

  /** Measures again after an edit, without adding a generation. */
  function refresh() {
    measure();
    const at = state.global.length - 1;
    state.global[at] = entropy(state.codes, block());
    for (const region of state.regions) region.values[at] = entropy(state.codes, block(), region.indices);
  }

  function step() {
    state.life.step();
    const { planned, life } = state;
    if (planned && planned.generation === life.generation) {
      planned.apply(life.cells);
      state.events.push({ at: life.generation, label: 'Clicks' });
    }
    if ($('follow').checked && life.generation % 4 === 0 && state.regions.some((r) => r.found)) findRegions(false);
    record();
  }

  // ---------- regions ----------

  function addRegion(indices, found) {
    const slot = [0, 1, 2, 3, 4, 5].find((s) => !state.regions.some((r) => r.slot === s));
    if (slot === undefined) return null;
    const region = { slot, name: 'ABCDEF'[slot], indices, found, values: new Array(state.global.length).fill(NaN) };
    state.regions.push(region);
    state.regions.sort((a, b) => a.slot - b.slot);
    return region;
  }

  /** Updates found regions. New ones join only when `add` is set. */
  function findRegions(add) {
    const { life } = state;
    const { width, height } = life;
    let areas;
    if ($('segment-method').value === 'clusters') areas = segmentClusters(life.cells, width, height);
    else {
      measure();
      areas = segmentEntropy(state.map, width, height);
    }
    const drawn = state.regions.filter((r) => !r.found);
    const earlier = state.regions.filter((r) => r.found);
    // Earlier regions get first claim on their areas, then the largest areas fill the gaps.
    const matched = matchRegions(earlier, areas, width * height);
    state.regions = drawn;
    for (const { region, area } of matched) {
      if (!region) continue;
      region.indices = area;
      state.regions.push(region);
    }
    for (const { region, area } of add ? matched : []) {
      if (!region && state.regions.length < MAX_FOUND) addRegion(area, true);
    }
    state.regions.sort((a, b) => a.slot - b.slot);
    listRegions();
  }

  function listRegions() {
    const items = state.regions.map((region) => {
      const item = document.createElement('li');
      const key = document.createElement('i');
      key.className = 'key box';
      key.style.background = colours().regions[region.slot];
      const name = document.createElement('span');
      name.textContent = `${region.name} · ${region.indices.length.toLocaleString('en')} cells`;
      region.output = document.createElement('span');
      const remove = document.createElement('button');
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', `Remove region ${region.name}`);
      remove.onclick = () => {
        state.regions = state.regions.filter((r) => r !== region);
        listRegions();
        render();
      };
      item.append(key, name, region.output, remove);
      return item;
    });
    if (!items.length) {
      const item = document.createElement('li');
      item.className = 'hint';
      item.style.display = 'block';
      item.textContent = 'None yet. Drag one on the board, or find them automatically.';
      items.push(item);
    }
    $('regions').replaceChildren(...items);
    const c = colours();
    legend($('timeline-legend'), [
      { name: 'Whole board', colour: c.ink },
      ...state.regions.map((r) => ({ name: `Region ${r.name}`, colour: c.regions[r.slot] })),
      { name: 'Entropy falling', colour: c.neg, box: true },
    ]);
  }

  // ---------- drawing ----------

  function isNegative(kind) {
    if (kind === 'change' && state.change.ready) {
      const { change } = state.change;
      const limit = -threshold();
      return (i) => change[i] < limit - 1e-6;
    }
    if (kind === 'storage' && state.storage.ready) {
      const { values } = state.storage;
      return (i) => values[i] < 0;
    }
    return null;
  }

  function paintCells() {
    const { life, map } = state;
    const c = colours();
    const ctx = pixels.getContext('2d');
    const image = ctx.createImageData(life.width, life.height);
    const low = rgb(c['seq-low']);
    const high = rgb(c['seq-high']);
    const ink = rgb(c.ink);
    const surface = rgb(c.surface);
    const overlay = $('overlay').value;
    const ramp = [];
    if (overlay === 'entropy') for (let i = 0; i <= 64; i++) ramp.push(mix(low, high, i / 64));
    if (overlay === 'change' || overlay === 'storage') {
      for (let i = -64; i <= 64; i++) ramp.push(diverging(i, 64));
    }
    const { change } = state.change;
    const { values } = state.storage;
    for (let i = 0; i < life.cells.length; i++) {
      let colour = surface;
      if (life.cells[i]) colour = ink;
      else if (overlay === 'entropy') colour = ramp[Math.round(Math.min(1, map[i]) * 64)];
      else if (overlay === 'change') colour = ramp[64 + Math.round(Math.max(-1, Math.min(1, change[i] / 0.4)) * 64)];
      else if (overlay === 'storage') colour = ramp[64 + Math.round(Math.max(-1, Math.min(1, values[i] / 2)) * 64)];
      image.data[i * 4] = colour[0];
      image.data[i * 4 + 1] = colour[1];
      image.data[i * 4 + 2] = colour[2];
      image.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
  }

  /** Traces the border of a set of cells. */
  function outline(ctx, inside, unit, inset = 0) {
    const { width, height } = state.life;
    ctx.beginPath();
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        if (!inside(i)) continue;
        const l = x * unit + inset;
        const t = y * unit + inset;
        const r = (x + 1) * unit - inset;
        const b = (y + 1) * unit - inset;
        if (y === 0 || !inside(i - width)) { ctx.moveTo(l, t); ctx.lineTo(r, t); }
        if (y === height - 1 || !inside(i + width)) { ctx.moveTo(l, b); ctx.lineTo(r, b); }
        if (x === 0 || !inside(i - 1)) { ctx.moveTo(l, t); ctx.lineTo(l, b); }
        if (x === width - 1 || !inside(i + 1)) { ctx.moveTo(r, t); ctx.lineTo(r, b); }
      }
    }
    ctx.stroke();
  }

  function drawBoard() {
    const frame = prepare(canvas);
    if (!frame) return;
    const { ctx, width } = frame;
    const { life } = state;
    const c = colours();
    const unit = width / life.width;
    paintCells();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(pixels, 0, 0, width, life.height * unit);

    const negative = isNegative($('mark').value);
    if (negative) {
      ctx.strokeStyle = c.neg;
      ctx.lineWidth = 1.5;
      outline(ctx, negative, unit);
    }
    for (const region of state.regions) {
      const member = new Uint8Array(life.cells.length);
      let top = Infinity;
      for (const i of region.indices) {
        member[i] = 1;
        if (i < top) top = i;
      }
      const inside = (i) => member[i];
      ctx.strokeStyle = c.surface;
      ctx.lineWidth = 4;
      outline(ctx, inside, unit, 1);
      ctx.strokeStyle = c.regions[region.slot];
      ctx.lineWidth = 2;
      outline(ctx, inside, unit, 1);
      const x = (top % life.width) * unit;
      const y = Math.floor(top / life.width) * unit;
      const labelY = y >= 18 ? y - 18 : y;
      ctx.fillStyle = c.surface;
      ctx.fillRect(x, labelY, 18, 18);
      ctx.fillStyle = c.regions[region.slot];
      ctx.fillRect(x, labelY, 3, 18);
      ctx.fillStyle = c.ink;
      ctx.font = '600 13px system-ui, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText(region.name, x + 6, labelY + 9.5);
    }
    const { drag, pointer } = state;
    ctx.strokeStyle = c.accent;
    ctx.lineWidth = 2;
    if (drag && drag.tool === 'region') {
      const [x0, y0, x1, y1] = corners(drag);
      ctx.strokeRect(x0 * unit, y0 * unit, (x1 - x0 + 1) * unit, (y1 - y0 + 1) * unit);
    } else if (pointer && tool() === 'scatter') {
      ctx.beginPath();
      ctx.arc((pointer.x + 0.5) * unit, (pointer.y + 0.5) * unit, (number('scatter-radius') + 0.5) * unit, 0, 7);
      ctx.stroke();
    }
  }

  function drawMetrics() {
    const { life, global, regions } = state;
    const c = colours();
    const last = global.length - 1;
    const changeAt = (values, i) => (i >= LAG ? values[i] - values[i - LAG] : NaN);
    const now = changeAt(global, last);
    const kind = $('mark').value === 'storage' ? 'storage' : 'change';
    const negative = isNegative(kind);
    let marked = 0;
    if (negative) for (let i = 0; i < life.cells.length; i++) if (negative(i)) marked++;
    const lowest = negative ? (kind === 'storage' ? state.storage.values : state.change.change).reduce((a, b) => Math.min(a, b), 0) : 0;
    const population = life.population();
    tiles($('tiles'), [
      { label: 'Generation', value: life.generation.toLocaleString('en') },
      { label: 'Live cells', value: population.toLocaleString('en'), note: `${((100 * population) / life.cells.length).toFixed(1)}% of the board` },
      { label: 'Global entropy', value: global[last].toFixed(3), note: 'bits per cell' },
      { label: 'Global change', value: Number.isNaN(now) ? '–' : signed(now), note: `over ${LAG} generations` },
      {
        label: kind === 'storage' ? 'Board with negative storage' : 'Board with falling entropy',
        value: negative ? `${((100 * marked) / life.cells.length).toFixed(1)}%` : '–',
        note: negative ? `lowest local value ${signed(lowest)}` : `needs ${kind === 'storage' ? InformationStorage.HISTORY : LAG} generations`,
      },
    ]);
    for (const region of regions) {
      if (region.output) region.output.textContent = region.values[last] >= 0 ? region.values[last].toFixed(3) : '';
    }

    const skip = Math.max(0, global.length - SHOWN);
    const tracks = [
      { name: 'Whole board', short: 'All', colour: c.ink, values: global },
      ...regions.map((r) => ({ name: `Region ${r.name}`, short: r.name, colour: c.regions[r.slot], values: r.values })),
    ];
    chart.set({
      from: state.first + skip,
      max: 1,
      series: tracks.map((t) => ({ ...t, values: t.values.slice(skip) })),
      strips: tracks.map((t) => ({
        short: t.short,
        flags: t.values.slice(skip).map((_, i) => changeAt(t.values, i + skip) < -1e-6),
      })),
      events: state.events,
    });
  }

  function drawScale() {
    const c = colours();
    const kind = $('overlay').value;
    if (kind === 'none') $('scale').replaceChildren();
    else if (kind === 'entropy') scale($('scale'), '0', '1 bit per cell', [c['seq-low'], c['seq-high']]);
    else {
      const [low, high] = kind === 'change' ? ['−0.4 falling', 'rising +0.4'] : ['−2 misleading past', 'helpful past +2 bits'];
      scale($('scale'), low, high, [c.neg, c.mid, c.pos]);
    }
  }

  function readout() {
    const { pointer, life } = state;
    if (!pointer) return;
    const i = pointer.y * life.width + pointer.x;
    const parts = [`Cell ${pointer.x}, ${pointer.y}`, `entropy ${state.map[i].toFixed(3)}`];
    if (state.change.ready) parts.push(`change ${signed(state.change.change[i])}`);
    if (state.storage.ready) parts.push(`storage ${signed(state.storage.values[i], 2)}`);
    $('readout').textContent = parts.join(' · ');
  }

  function render() {
    drawBoard();
    drawMetrics();
    readout();
  }

  // ---------- playing ----------

  let previous = 0;
  let owed = 0;
  function tick(time) {
    if (!state.playing) return;
    owed += Math.min(200, time - previous) * (+$('speed').value / 1000);
    previous = time;
    if (owed >= 1) {
      // Drop the backlog when a slow device can't keep up.
      const started = performance.now();
      while (owed >= 1 && performance.now() - started < 30) {
        step();
        owed--;
      }
      owed = Math.min(owed, 1);
      render();
    }
    requestAnimationFrame(tick);
  }

  function setPlaying(on) {
    if (on && !state.playing) {
      previous = performance.now();
      owed = 0;
      requestAnimationFrame(tick);
    }
    state.playing = on;
    $('play').textContent = on ? 'Pause' : 'Play';
  }

  // ---------- pointer ----------

  const tool = () => document.querySelector('input[name=tool]:checked').value;
  const corners = ({ from, to }) => [
    Math.min(from.x, to.x), Math.min(from.y, to.y), Math.max(from.x, to.x), Math.max(from.y, to.y),
  ];

  function cellAt(event) {
    const box = canvas.getBoundingClientRect();
    const { width, height } = state.life;
    const x = Math.floor(((event.clientX - box.left - canvas.clientLeft) / canvas.clientWidth) * width);
    const y = Math.floor(((event.clientY - box.top - canvas.clientTop) / canvas.clientHeight) * height);
    return { x: Math.max(0, Math.min(width - 1, x)), y: Math.max(0, Math.min(height - 1, y)) };
  }

  function drawLine(from, to, value) {
    const steps = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y), 1);
    for (let i = 0; i <= steps; i++) {
      const x = Math.round(from.x + ((to.x - from.x) * i) / steps);
      const y = Math.round(from.y + ((to.y - from.y) * i) / steps);
      state.life.cells[y * state.life.width + x] = value;
    }
  }

  canvas.addEventListener('pointerdown', (event) => {
    if (event.button) return;
    canvas.setPointerCapture(event.pointerId);
    const { life } = state;
    const at = cellAt(event);
    state.pointer = at;
    const kind = tool();
    if (kind === 'scatter') {
      const added = scatter(life.cells, life.width, life.height, at.x, at.y,
        number('scatter-count'), number('scatter-radius'), Math.random);
      state.events.push({ at: life.generation, label: `+${added.length}` });
    } else if (kind === 'stamp') {
      const pattern = decode(PATTERNS.find((p) => p.id === $('stamp-pattern').value).rle);
      stamp(life.cells, life.width, life.height, pattern, at.x, at.y);
    } else {
      state.drag = { tool: kind, from: at, to: at };
      if (kind === 'draw') {
        state.drag.value = life.cells[at.y * life.width + at.x] ? 0 : 1;
        drawLine(at, at, state.drag.value);
      }
    }
    refresh();
    render();
  });

  canvas.addEventListener('pointermove', (event) => {
    const at = cellAt(event);
    state.pointer = at;
    const { drag } = state;
    if (drag) {
      if (drag.tool === 'draw') {
        drawLine(drag.to, at, drag.value);
        refresh();
      }
      drag.to = at;
    }
    if (drag && drag.tool === 'draw') render();
    else if (!state.playing) drawBoard();
    readout();
  });

  function endDrag(finished) {
    const { drag } = state;
    state.drag = null;
    if (drag && drag.tool === 'region' && finished) {
      const [x0, y0, x1, y1] = corners(drag);
      if (x1 - x0 < 2 || y1 - y0 < 2) $('readout').textContent = 'Drag across at least 3 × 3 cells to make a region.';
      else if (!addRegion(rectangle(x0, y0, x1, y1, state.life.width), false)) {
        $('readout').textContent = 'All six regions are in use. Remove one first.';
      } else {
        state.pointer = null;
        refresh();
        listRegions();
      }
    }
    drawBoard();
    drawMetrics();
  }
  canvas.addEventListener('pointerup', () => endDrag(true));
  canvas.addEventListener('pointercancel', () => endDrag(false));
  canvas.addEventListener('pointerleave', () => {
    state.pointer = null;
    if (!state.playing) drawBoard();
  });

  // ---------- controls ----------

  fillRules($('rule'), true);
  const addGroups = (select) => {
    for (const group of [...new Set(PATTERNS.map((p) => p.group))]) {
      const element = document.createElement('optgroup');
      element.label = group;
      for (const p of PATTERNS.filter((q) => q.group === group)) element.append(new Option(p.name, p.id));
      select.append(element);
    }
  };
  const random = document.createElement('optgroup');
  random.label = 'Random';
  random.append(...SOUPS.map((s) => new Option(s.name, s.id)));
  $('start').append(random);
  addGroups($('start'));
  addGroups($('stamp-pattern'));
  $('stamp-pattern').value = 'glider';

  function applyRule() {
    $('custom-rule-row').hidden = $('rule').value !== 'custom';
    try {
      parseRule(currentRule());
      state.life.setRule(currentRule());
      state.change.reset();
      state.storage.reset();
      $('rule-error').textContent = '';
    } catch (error) {
      $('rule-error').textContent = error.message;
    }
    render();
  }
  $('rule').onchange = applyRule;
  $('custom-rule').oninput = applyRule;

  function newStart() {
    $('density-row').hidden = !SOUPS.some((s) => s.id === $('start').value);
    leaveOpenedRun();
    restart();
  }
  $('start').onchange = newStart;
  $('density').onchange = newStart;
  $('grid').onchange = () => {
    state.opened = null;
    state.planned = null;
    const [w, h] = $('grid').value.split('x').map(Number);
    resize(w, h);
    restart();
  };

  const showOutputs = () => {
    $('speed-out').textContent = `${$('speed').value}/s`;
    $('density-out').textContent = `${$('density').value}%`;
    $('threshold-out').textContent = (+$('threshold').value).toFixed(2);
  };
  for (const id of ['speed', 'density', 'threshold']) $(id).addEventListener('input', showOutputs);
  $('threshold').addEventListener('input', render);

  $('play').onclick = () => setPlaying(!state.playing);
  $('step').onclick = () => {
    setPlaying(false);
    step();
    render();
  };
  $('restart').onclick = restart;
  $('clear').onclick = () => {
    setPlaying(false);
    leaveOpenedRun();
    state.life.cells.fill(0);
    state.regions = state.regions.filter((r) => !r.found);
    beginHistory();
    listRegions();
    render();
  };
  $('overlay').onchange = () => {
    drawScale();
    render();
  };
  $('mark').onchange = render;

  // A different measure can't be compared with earlier values, so history restarts.
  const remeasure = () => {
    const { generation } = state.life;
    state.global = [];
    state.first = generation;
    for (const region of state.regions) region.values = [];
    state.change.reset();
    state.storage.reset();
    record();
    render();
  };
  $('block').onchange = remeasure;
  $('radius').onchange = remeasure;

  $('segment').onclick = () => {
    findRegions(true);
    refresh();
    render();
  };
  $('segment-method').onchange = () => { state.regions = state.regions.filter((r) => !r.found); listRegions(); render(); };
  $('clear-regions').onclick = () => {
    state.regions = [];
    listRegions();
    render();
  };
  for (const input of document.querySelectorAll('input[name=tool]')) {
    input.onchange = () => {
      for (const options of document.querySelectorAll('.tool-options')) options.hidden = options.dataset.tool !== tool();
    };
  }
  $('export-timeline').onclick = () => {
    const rows = [['generation', 'whole_board', ...state.regions.map((r) => `region_${r.name}`)]];
    state.global.forEach((value, i) => {
      const cell = (v) => (v >= 0 ? v.toFixed(5) : '');
      rows.push([state.first + i, cell(value), ...state.regions.map((r) => cell(r.values[i]))]);
    });
    download('entropy-over-time.csv', rows);
  };
  document.addEventListener('keydown', (event) => {
    if (event.key !== ' ' || $('view-board').hidden) return;
    if (event.target.closest('button, input, select, summary, a')) return;
    event.preventDefault();
    setPlaying(!state.playing);
  });
  new ResizeObserver(drawBoard).observe(canvas);
  onThemeChange(() => {
    listRegions();
    drawScale();
    render();
  });

  showOutputs();
  resize(160, 100);
  drawScale();
  restart();
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) setPlaying(true);

  return { openRun, pause: () => setPlaying(false), render, threshold };
}

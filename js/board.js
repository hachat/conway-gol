// The interactive board: simulation, overlays, regions and live metrics.

import { Life, RULES, makeRandom, parseRule, scatter } from './engine.js';
import { PATTERNS, SOUPS, decode, fillSoup, stamp } from './patterns.js';
import { ChangeMap, InformationStorage, LAG, blockCodes, entropy, entropyMap, negentropy } from './entropy.js';
import { TransferEntropy, boundaryFlow, boundaryOf } from './flow.js';
import { maskOf, matchRegions, nest, quarters, rectangle, segmentClusters, segmentEntropy } from './segment.js';
import { LineChart, colours, download, diverging, legend, mix, onThemeChange, prepare, rgb, roundUp, scale, signed, smooth, tiles } from './charts.js';

const $ = (id) => document.getElementById(id);
const MAX_CHILDREN = 6; // one per series colour, inside each region and at the top level
const MAX_FOUND = 5; // leaves one free for drawing
const MAX_REGIONS = 60;
const KEEP = 5000; // generations kept for the CSV
const SERIES = ['values', 'entering', 'leaving']; // kept for every region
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
  const flowChart = new LineChart($('flow-chart'));
  const state = {
    life: null, codes: null, map: null, change: null, storage: null,
    regions: [], focus: null, // the region whose level is shown, or null for the whole board
    global: [], first: 0, events: [], planned: null,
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
    state.transfer = new TransferEntropy(width, height);
    state.trace = new Float32Array(size); // recent flow, positive where it enters a region
    state.regions = [];
    state.focus = null;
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
    clearSeries();
    state.change.reset();
    state.storage.reset();
    state.transfer.reset();
    record();
  }

  function clearSeries() {
    for (const region of state.regions) for (const name of SERIES) region[name] = [];
    state.trace.fill(0);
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
    removeRegions((r) => r.found);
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
    addRegion(rectangle(x0, y0, x1, y1, run.size));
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
      for (const name of SERIES) while (region[name].length < state.global.length - 1) region[name].push(NaN);
      region.values.push(entropy(state.codes, block(), region.indices));
      const { flow } = region;
      region.flow = null;
      region.entering.push(flow ? flow.entering : NaN);
      region.leaving.push(flow ? flow.leaving : NaN);
    }
    if (state.global.length > KEEP) {
      state.global.shift();
      state.first++;
      for (const region of state.regions) for (const name of SERIES) region[name].shift();
    }
  }

  /** Measures again after an edit, without adding a generation. */
  function refresh() {
    measure();
    const at = state.global.length - 1;
    state.global[at] = entropy(state.codes, block());
    for (const region of state.regions) region.values[at] = entropy(state.codes, block(), region.indices);
  }

  /** Works out what crossed each region's boundary in the last step. */
  function measureFlow() {
    const { life, transfer, trace, regions } = state;
    transfer.observe(life.next, life.cells); // life.next still holds the previous generation
    for (let i = 0; i < trace.length; i++) trace[i] *= 0.9;
    for (const region of regions) {
      region.flow = boundaryFlow(transfer, region.boundary, (i, bits, enters) => {
        trace[i] += enters ? bits : -bits;
      });
    }
  }

  function step() {
    state.life.step();
    measureFlow();
    const { planned, life } = state;
    if (planned && planned.generation === life.generation) {
      planned.apply(life.cells);
      state.events.push({ at: life.generation, label: 'Clicks' });
    }
    if ($('follow').checked && life.generation % 4 === 0 && state.regions.some((r) => r.found)) followRegions();
    record();
  }

  // ---------- regions ----------

  const childrenOf = (parent) => state.regions.filter((r) => r.parent === parent).sort((a, b) => a.slot - b.slot);
  const colourOf = (region) => colours().regions[region.slot] || colours()['ink-2'];

  /** Regions in tree order, each parent followed by what it contains. */
  function inOrder(parent = null) {
    return childrenOf(parent).flatMap((region) => [region, ...inOrder(region)]);
  }

  /** Works out nesting, then gives each region a colour slot and a path name. */
  function arrange() {
    const before = new Map(state.regions.map((r) => [r, r.parent]));
    nest(state.regions);
    for (const region of state.regions) if (before.get(region) !== region.parent) region.slot = undefined;
    for (const region of state.regions) {
      if (region.slot !== undefined) continue;
      const taken = state.regions.filter((r) => r.parent === region.parent).map((r) => r.slot);
      region.slot = 0;
      while (taken.includes(region.slot)) region.slot++;
    }
    for (const region of inOrder()) {
      region.name = region.parent
        ? `${region.parent.name}.${region.slot + 1}`
        : String.fromCharCode(65 + (region.slot % 26));
    }
    if (!state.regions.includes(state.focus)) state.focus = null;
  }

  /** Adds a region, or returns a message that says why it can't. */
  function addRegion(indices, options = {}) {
    if (state.regions.length >= MAX_REGIONS) return `There are already ${MAX_REGIONS} regions. Remove some first.`;
    const region = { found: false, scope: null, flow: null, ...options };
    for (const name of SERIES) region[name] = new Array(state.global.length).fill(NaN);
    setArea(region, indices);
    state.regions.push(region);
    arrange();
    if (childrenOf(region.parent).length > MAX_CHILDREN) {
      const where = region.parent ? `Region ${region.parent.name}` : 'The board';
      state.regions.pop();
      arrange();
      return `${where} already has ${MAX_CHILDREN} regions directly inside it. Remove one, or draw inside one of them.`;
    }
    return null;
  }

  function setArea(region, indices) {
    const { width, height } = state.life;
    region.indices = indices;
    region.member = maskOf(indices, width * height);
    region.boundary = boundaryOf(indices, width, height);
  }

  function removeRegions(test) {
    state.regions = state.regions.filter((r) => !test(r));
    for (const r of state.regions) if (r.scope && !state.regions.includes(r.scope)) r.found = false;
    arrange();
  }

  /** Finds areas inside a region, or on the whole board when it is null. */
  function areasIn(scope) {
    const { cells, width, height } = state.life;
    const within = (values) => (scope ? values.map((v, i) => (scope.member[i] ? v : 0)) : values);
    if ($('segment-method').value !== 'clusters') {
      measure();
      return segmentEntropy(within(state.map), width, height)
        .filter((area) => !scope || area.length < scope.indices.length);
    }
    const areas = segmentClusters(within(cells), width, height);
    if (!scope) return areas;
    return areas.map((area) => area.filter((i) => scope.member[i]))
      .filter((area) => area.length < scope.indices.length);
  }

  /** Updates the regions found inside `scope`. New ones join only when `add` is set. */
  function findRegions(scope, add) {
    const earlier = state.regions.filter((r) => r.found && r.scope === scope);
    // Earlier regions get first claim on their areas, then the largest areas fill the gaps.
    const matched = matchRegions(earlier, areasIn(scope), state.life.cells.length);
    const kept = new Set();
    for (const { region, area } of matched) {
      if (!region) continue;
      setArea(region, area);
      kept.add(region);
    }
    removeRegions((r) => earlier.includes(r) && !kept.has(r));
    let count = kept.size;
    if (add) count = Math.max(count, childrenOf(scope).length);
    for (const { region, area } of add ? matched : []) {
      if (region || count >= MAX_FOUND) continue;
      if (addRegion(area, { found: true, scope })) break;
      count++;
    }
    listRegions();
    return count;
  }

  function followRegions() {
    const scopes = new Set(state.regions.filter((r) => r.found).map((r) => r.scope));
    for (const scope of [...scopes].sort((a, b) => (a ? a.depth + 1 : 0) - (b ? b.depth + 1 : 0))) {
      if (!scope || state.regions.includes(scope)) findRegions(scope, false);
    }
  }

  function split(region) {
    const parts = quarters(region.indices, state.life.width);
    let problem = parts.length < 2 ? `Region ${region.name} is too small to split.` : null;
    if (!problem && childrenOf(region).length + parts.length > MAX_CHILDREN) {
      problem = `Region ${region.name} already has regions inside it. Remove some before you split it.`;
    }
    for (const part of problem ? [] : parts) problem = addRegion(part) || problem;
    refresh();
    listRegions();
    render();
    $('region-message').textContent = problem || '';
  }

  function listRegions() {
    const { focus } = state;
    const c = colours();
    const row = (region) => {
      const item = document.createElement('li');
      const pick = document.createElement('button');
      pick.className = 'pick';
      pick.style.paddingLeft = `${6 + (region ? region.depth + 1 : 0) * 12}px`;
      pick.setAttribute('aria-pressed', focus === region);
      const key = document.createElement('i');
      key.className = 'key box';
      key.style.background = region ? colourOf(region) : c.ink;
      pick.append(key, region ? region.name : 'Whole board');
      if (region) pick.title = `${region.indices.length.toLocaleString('en')} cells`;
      pick.onclick = () => {
        state.focus = region;
        listRegions();
        render();
      };
      const outputs = [0, 1, 2].map(() => document.createElement('span'));
      item.append(pick, ...outputs);
      if (!region) {
        state.rootOutputs = outputs;
        return item;
      }
      region.outputs = outputs;
      return item;
    };
    const head = document.createElement('li');
    head.className = 'head';
    for (const text of ['Region', 'Negentropy', 'In', 'Out']) {
      const cell = document.createElement('span');
      cell.textContent = text;
      head.append(cell);
    }
    // Rebuilding the list would drop keyboard focus, so put it back on the same row.
    const active = $('regions').contains(document.activeElement)
      ? [...$('regions').querySelectorAll('.pick')].indexOf(document.activeElement) : -1;
    $('regions').replaceChildren(head, row(null), ...inOrder().map(row));
    if (active >= 0) $('regions').querySelectorAll('.pick')[active]?.focus();

    const shown = childrenOf(focus);
    $('region-actions').hidden = !focus;
    if (focus) {
      $('split-region').textContent = `Split ${focus.name} into four`;
      $('remove-region').textContent = `Remove ${focus.name}`;
    }
    $('region-message').textContent = '';
    $('segment').textContent = focus ? `Find inside ${focus.name}` : 'Find regions';
    $('level').textContent = focus
      ? `Showing region ${focus.name}${shown.length ? ' and the regions directly inside it' : ''}.`
      : `Showing the whole board${shown.length ? ' and its top-level regions' : ''}.`;
    $('flow-empty').hidden = state.regions.length > 0;
    $('flow-chart').hidden = !state.regions.length;
    const items = shown.map((r) => ({ name: `Region ${r.name}`, colour: colourOf(r) }));
    const top = { name: focus ? `Region ${focus.name}` : 'Whole board', colour: c.ink };
    legend($('flow-legend'), focus ? [top, ...items] : items);
    legend($('timeline-legend'), [top, ...items, { name: 'Entropy falling', colour: c.neg, box: true }]);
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

  /** Traces the border of a set of cells. `list` holds every cell that may be inside. */
  function outline(ctx, list, inside, unit, inset = 0) {
    const { width, height } = state.life;
    ctx.beginPath();
    for (const i of list) {
      if (inside(i)) {
        const x = i % width;
        const y = (i - x) / width;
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

  /** Draws an arrow for each stretch of boundary, pointing the way that more information goes. */
  function drawArrows(ctx, region, unit) {
    const { life, trace } = state;
    const stretch = Math.max(5, Math.round(life.width / 22));
    const groups = new Map();
    const collect = (list, isInside) => {
      for (const { i, sources, nx, ny } of list) {
        // Both sides of the edge group by the inside cell, so they share an arrow.
        const at = isInside ? i : sources[0];
        const x = i % life.width;
        const y = (i - x) / life.width;
        const side = Math.abs(nx) > Math.abs(ny) ? (nx > 0 ? 'e' : 'w') : (ny > 0 ? 's' : 'n');
        const key = `${side}${Math.floor((at % life.width) / stretch)},${Math.floor(at / life.width / stretch)}`;
        const group = groups.get(key) || { x: 0, y: 0, nx: 0, ny: 0, count: 0, net: 0 };
        group.x += x + 0.5;
        group.y += y + 0.5;
        group.nx += nx;
        group.ny += ny;
        group.count++;
        group.net += trace[i];
        groups.set(key, group);
      }
    };
    collect(region.boundary.inside, true);
    collect(region.boundary.outside, false);
    const c = colours();
    for (const { x, y, nx, ny, count, net } of groups.values()) {
      const size = Math.hypot(nx, ny);
      if (Math.abs(net) < 3 || size < 1e-6) continue;
      const length = Math.min(30, 10 + Math.abs(net) * 0.4);
      const sign = net > 0 ? 1 : -1;
      const dx = (sign * nx) / size;
      const dy = (sign * ny) / size;
      const cx = (x / count) * unit;
      const cy = (y / count) * unit;
      const tip = [cx + (dx * length) / 2, cy + (dy * length) / 2];
      ctx.beginPath();
      ctx.moveTo(cx - (dx * length) / 2, cy - (dy * length) / 2);
      ctx.lineTo(...tip);
      ctx.moveTo(tip[0] - 6 * dx + 5 * dy, tip[1] - 6 * dy - 5 * dx);
      ctx.lineTo(...tip);
      ctx.lineTo(tip[0] - 6 * dx - 5 * dy, tip[1] - 6 * dy + 5 * dx);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = c.surface;
      ctx.lineWidth = 6;
      ctx.stroke();
      ctx.strokeStyle = c.arrow;
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }
    ctx.lineCap = 'butt';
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
      outline(ctx, life.cells.keys(), negative, unit);
    }
    // The level in focus is drawn strongly, and the rest of the tree faintly.
    const { focus } = state;
    const regions = [...(focus ? [focus] : []), ...childrenOf(focus)];
    for (const region of state.regions) {
      if (regions.includes(region)) continue;
      ctx.strokeStyle = c['ink-2'];
      ctx.lineWidth = 1;
      outline(ctx, region.indices, (i) => region.member[i], unit, 1);
    }
    for (const region of regions) {
      const inside = (i) => region.member[i];
      const colour = region === focus ? c.ink : colourOf(region);
      ctx.strokeStyle = c.surface;
      ctx.lineWidth = 4;
      outline(ctx, region.indices, inside, unit, 1);
      ctx.strokeStyle = colour;
      ctx.lineWidth = 2;
      outline(ctx, region.indices, inside, unit, 1);
      ctx.font = '600 13px system-ui, sans-serif';
      ctx.textBaseline = 'middle';
      const top = region.indices[0];
      const w = ctx.measureText(region.name).width + 10;
      const x = Math.min((top % life.width) * unit, width - w);
      const y = Math.floor(top / life.width) * unit;
      // Names sit above their region, but inside it when the parent's name is there.
      const labelY = y >= 18 && !(focus && region !== focus) ? y - 18 : y + 2;
      ctx.fillStyle = c.surface;
      ctx.fillRect(x, labelY, w, 18);
      ctx.fillStyle = colour;
      ctx.fillRect(x, labelY, 3, 18);
      ctx.fillStyle = c.ink;
      ctx.fillText(region.name, x + 6, labelY + 9.5);
    }
    if ($('arrows').checked) for (const region of regions) drawArrows(ctx, region, unit);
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
    const { life, global, regions, focus } = state;
    const shownRegions = [...(focus ? [focus] : []), ...childrenOf(focus).slice(0, MAX_CHILDREN)];
    const paint = (r) => (r === focus ? colours().ink : colourOf(r));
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
    const order = negentropy(state.codes, block());
    tiles($('tiles'), [
      { label: 'Generation', value: life.generation.toLocaleString('en') },
      { label: 'Live cells', value: population.toLocaleString('en'), note: `${((100 * population) / life.cells.length).toFixed(1)}% of the board` },
      { label: 'Global entropy', value: global[last].toFixed(3), note: 'bits per cell' },
      { label: 'Global negentropy', value: order.total.toFixed(3), note: `${order.density.toFixed(3)} density + ${order.arrangement.toFixed(3)} arrangement` },
      { label: 'Entropy change', value: Number.isNaN(now) ? '–' : signed(now), note: `over ${LAG} generations` },
      {
        label: kind === 'storage' ? 'Board with negative storage' : 'Board with falling entropy',
        value: negative ? `${((100 * marked) / life.cells.length).toFixed(1)}%` : '–',
        note: negative ? `lowest local value ${signed(lowest)}` : `needs ${kind === 'storage' ? InformationStorage.HISTORY : LAG} generations`,
      },
    ]);
    if (state.rootOutputs) {
      state.rootOutputs[0].textContent = order.total.toFixed(3);
    }
    for (const region of regions) {
      if (!region.outputs) continue;
      const recent = (name) => smooth(region[name].slice(-LAG), LAG).pop();
      const shown = [1 - region.values[last], recent('entering'), recent('leaving')];
      region.outputs.forEach((output, i) => {
        output.textContent = Number.isFinite(shown[i]) ? shown[i].toFixed(i ? 1 : 3) : '–';
      });
    }

    const skip = Math.max(0, global.length - SHOWN);
    const tracks = [
      ...(focus ? [] : [{ name: 'Whole board', short: 'All', colour: c.ink, values: global }]),
      ...shownRegions.map((r) => ({ name: `Region ${r.name}`, short: r.name, colour: paint(r), values: r.values })),
    ];
    chart.set({
      from: state.first + skip,
      max: 1,
      series: tracks.map((t) => ({
        ...t, values: t.values.slice(skip).map((v) => ($('quantity').value === 'negentropy' ? 1 - v : v)),
      })),
      strips: tracks.map((t) => ({
        short: t.short,
        flags: t.values.slice(skip).map((_, i) => changeAt(t.values, i + skip) < -1e-6),
      })),
      events: state.events,
    });

    if (!shownRegions.length) return;
    const nets = shownRegions.map((r) => {
      const net = r.entering.map((v, i) => v - r.leaving[i]);
      return smooth(net.slice(Math.max(0, skip - LAG)), LAG).slice(skip ? Math.min(skip, LAG) : 0);
    });
    const limit = roundUp(nets.flat().reduce((a, b) => (Number.isFinite(b) ? Math.max(a, Math.abs(b)) : a), 0));
    flowChart.set({
      from: state.first + skip,
      min: -limit,
      max: limit,
      series: shownRegions.map((r, i) => ({ name: `Region ${r.name}`, short: r.name, colour: paint(r), values: nets[i] })),
      events: state.events,
      format: (v) => signed(v, 2),
      tick: (v) => (v ? signed(v, limit < 4 ? 1 : 0) : '0'),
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
      else {
        const problem = addRegion(rectangle(x0, y0, x1, y1, state.life.width));
        refresh();
        listRegions();
        // Show the level that the new region was added to.
        if (!problem) {
          state.focus = state.regions[state.regions.length - 1].parent;
          listRegions();
        }
        $('region-message').textContent = problem || '';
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
      state.transfer.reset();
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
    removeRegions((r) => r.found);
    beginHistory();
    listRegions();
    render();
  };
  $('overlay').onchange = () => {
    drawScale();
    render();
  };
  $('mark').onchange = render;
  $('quantity').onchange = render;
  $('arrows').onchange = render;

  // A different measure can't be compared with earlier values, so history restarts.
  const remeasure = () => {
    const { generation } = state.life;
    state.global = [];
    state.first = generation;
    clearSeries();
    state.change.reset();
    state.storage.reset();
    record();
    render();
  };
  $('block').onchange = remeasure;
  $('radius').onchange = remeasure;

  $('segment').onclick = () => {
    const scope = state.focus;
    const count = findRegions(scope, true);
    refresh();
    render();
    if (!count) $('region-message').textContent = `Nothing to separate in ${scope ? `region ${scope.name}` : 'the board'}.`;
  };
  $('segment-method').onchange = () => {
    removeRegions((r) => r.found);
    listRegions();
    render();
  };
  $('split-region').onclick = () => split(state.focus);
  $('remove-region').onclick = () => {
    const { focus } = state;
    state.focus = focus.parent;
    removeRegions((r) => r === focus);
    listRegions();
    render();
  };
  $('clear-regions').onclick = () => {
    removeRegions(() => true);
    listRegions();
    render();
  };
  for (const input of document.querySelectorAll('input[name=tool]')) {
    input.onchange = () => {
      for (const options of document.querySelectorAll('.tool-options')) options.hidden = options.dataset.tool !== tool();
    };
  }
  $('export-timeline').onclick = () => {
    const rows = [['generation', 'whole_board_entropy', ...inOrder().flatMap((r) => ['entropy', 'inflow_bits', 'outflow_bits'].map((n) => `region_${r.name}_${n}`))]];
    state.global.forEach((value, i) => {
      const cell = (v) => (Number.isFinite(v) ? v.toFixed(5) : '');
      rows.push([state.first + i, cell(value), ...inOrder().flatMap((r) => SERIES.map((name) => cell(r[name][i])))]);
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

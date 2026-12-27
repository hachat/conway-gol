// The Experiments view: settings, parallel runs and their charts.

import { PATTERNS } from './patterns.js';
import { LAG } from './entropy.js';
import { applyClicks, hasClicks, startingCells, summarise } from './experiment.js';
import { LineChart, colours, diverging, download, hideTooltip, legend, onThemeChange, prepare, roundUp, scale, showTooltip, signed, tiles } from './charts.js';
import { fillRules, number } from './board.js';

const $ = (id) => document.getElementById(id);
const percent = (v) => `${Math.round(v * 100)}%`;
const FULL = 0.4; // change in entropy that gets the strongest colour

export function createLab({ threshold, openRun }) {
  const lines = new LineChart($('lab-lines'));
  const flow = new LineChart($('lab-flow'));
  const falling = new LineChart($('lab-falling'));
  const map = $('lab-map');
  // Positions are fractions of the grid, so they survive a change of grid size.
  let probe = { x0: 0.25, y0: 0.25, x1: 0.75, y1: 0.75 };
  let spots = [[0.5, 0.5]];
  let drag = null;
  let workers = [];
  let result = null;

  fillRules($('lab-rule'), false);
  for (const { id, name } of PATTERNS) {
    const label = document.createElement('label');
    label.className = 'check';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = id;
    input.checked = ['r-pentomino', 'acorn', 'glider', 'lwss'].includes(id);
    label.append(input, name);
    $('lab-patterns').append(label);
  }

  function readConfig() {
    const size = +$('lab-size').value;
    const generations = number('lab-generations');
    const mode = $('lab-mode').value;
    const patterns = [...$('lab-patterns').querySelectorAll('input:checked')].map((i) => i.value);
    if (mode === 'patterns' && !patterns.length) throw new Error('Choose at least one pattern.');
    const low = number('lab-min') / 100;
    const high = number('lab-max') / 100;
    if (mode === 'varied' && low > high) throw new Error('The lowest density is above the highest one.');
    const generation = number('lab-when');
    if (spots.length && generation >= generations) {
      throw new Error('Add the points before the last generation.');
    }
    const cell = (v) => Math.min(size - 1, Math.floor(v * size));
    return {
      seed: number('lab-seed'),
      rule: $('lab-rule').value,
      size,
      generations,
      runs: number('lab-runs'),
      block: +$('block').value,
      start: { mode, density: number('lab-density') / 100, min: low, max: high, patterns, copies: number('lab-copies') },
      probe: { x0: cell(probe.x0), y0: cell(probe.y0), x1: cell(probe.x1), y1: cell(probe.y1) },
      clicks: { points: number('lab-points'), radius: number('lab-radius'), generation, spots: spots.map(([x, y]) => [cell(x), cell(y)]) },
    };
  }

  // ---------- map ----------

  function drawMap() {
    const frame = prepare(map);
    if (!frame) return;
    const { ctx, width } = frame;
    const c = colours();
    const size = +$('lab-size').value;
    try {
      const cells = startingCells(readConfig(), 0);
      ctx.fillStyle = c.axis;
      cells.forEach((alive, i) => {
        if (alive) ctx.fillRect(((i % size) * width) / size, (Math.floor(i / size) * width) / size, width / size, width / size);
      });
    } catch { /* The settings are incomplete, so show an empty map. */ }
    const shown = drag && drag.moved ? drag.box : probe;
    ctx.strokeStyle = c.s1;
    ctx.lineWidth = 2;
    ctx.strokeRect(shown.x0 * width, shown.y0 * width, (shown.x1 - shown.x0) * width, (shown.y1 - shown.y0) * width);
    ctx.strokeStyle = c.s2;
    const radius = ((number('lab-radius') + 0.5) / size) * width;
    for (const [x, y] of spots) {
      ctx.beginPath();
      ctx.arc(x * width, y * width, radius, 0, 7);
      ctx.stroke();
    }
  }

  const place = (event) => {
    const box = map.getBoundingClientRect();
    const clamp = (v) => Math.max(0, Math.min(1, v));
    return [clamp((event.clientX - box.left) / box.width), clamp((event.clientY - box.top) / box.height)];
  };
  map.addEventListener('pointerdown', (event) => {
    map.setPointerCapture(event.pointerId);
    drag = { from: place(event), moved: false };
  });
  map.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const [x, y] = place(event);
    const [fx, fy] = drag.from;
    drag.box = { x0: Math.min(x, fx), y0: Math.min(y, fy), x1: Math.max(x, fx), y1: Math.max(y, fy) };
    if (Math.hypot(x - fx, y - fy) > 0.04) drag.moved = true;
    drawMap();
  });
  map.addEventListener('pointerup', () => {
    if (!drag) return;
    if (!drag.moved) spots.push(drag.from);
    else if (drag.box.x1 - drag.box.x0 > 0.08 && drag.box.y1 - drag.box.y0 > 0.08) probe = drag.box;
    drag = null;
    drawMap();
  });
  map.addEventListener('pointercancel', () => {
    drag = null;
    drawMap();
  });
  $('lab-clear-clicks').onclick = () => {
    spots = [];
    drawMap();
  };

  // ---------- running ----------

  function stop() {
    for (const worker of workers) worker.terminate();
    workers = [];
    $('lab-run').textContent = 'Run experiment';
    $('lab-progress').hidden = true;
    $('lab-results').style.opacity = 1;
  }

  function start() {
    let config;
    try {
      config = readConfig();
    } catch (error) {
      $('lab-status').textContent = error.message;
      return;
    }
    const runs = [];
    let nextRun = 0;
    const progress = $('lab-progress');
    progress.value = 0;
    progress.hidden = false;
    $('lab-run').textContent = 'Stop';
    $('lab-results').style.opacity = 0.5;
    const count = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
    const slice = Math.max(1, Math.min(20, Math.ceil(config.runs / count / 5)));

    const feed = (worker) => {
      if (nextRun >= config.runs) return;
      const to = Math.min(config.runs, nextRun + slice);
      worker.postMessage({ config, from: nextRun, to });
      nextRun = to;
    };
    for (let i = 0; i < count; i++) {
      const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
      workers.push(worker);
      worker.onmessage = ({ data }) => {
        runs.push(...data);
        progress.value = runs.length / config.runs;
        $('lab-status').textContent = `${runs.length.toLocaleString('en')} of ${config.runs.toLocaleString('en')} runs`;
        if (runs.length < config.runs) {
          feed(worker);
          return;
        }
        stop();
        $('lab-status').textContent = `Finished ${config.runs.toLocaleString('en')} runs.`;
        runs.sort((a, b) => a.run - b.run);
        result = { config, runs };
        show();
      };
      worker.onerror = () => {
        stop();
        $('lab-status').textContent = 'The experiment could not run in this browser. Try a current version of Chrome, Edge, Firefox or Safari.';
      };
      feed(worker);
    }
  }

  $('lab-form').onsubmit = (event) => {
    event.preventDefault();
    if (workers.length) {
      stop();
      $('lab-status').textContent = 'Stopped.';
    } else start();
  };

  // ---------- results ----------

  function show() {
    if (!result) return;
    const { config, runs } = result;
    const limit = threshold();
    const s = summarise(config, runs, limit);
    result.summary = s;
    $('lab-empty').hidden = true;
    $('lab-results').hidden = false;
    $('lab-open-run').max = config.runs;
    const c = colours();
    const clicked = hasClicks(config);

    const list = [
      { label: 'Runs with falling entropy', value: percent(s.everFell), note: `at least once, by more than ${limit.toFixed(2)}` },
      {
        label: 'Largest fall', value: signed(s.deepest.change),
        note: s.deepest.run === null ? 'no run fell' : `run ${s.deepest.run + 1}, generation ${s.deepest.generation}`,
      },
    ];
    if (clicked) {
      list.push(
        { label: 'Effect of clicks on negentropy', value: signed(-s.effect), note: 'average over 50 generations' },
        { label: 'Runs where clicks lowered entropy', value: percent(s.lowered), note: 'compared with the untouched twin' },
        { label: 'Effect of clicks on net flow', value: signed(s.netEffect, 2), note: s.netEffect < 0 ? 'bits per generation, outward' : 'bits per generation, inward' },
      );
    }
    tiles($('lab-tiles'), list);

    const events = clicked ? [{ at: config.clicks.generation, label: 'Clicks' }] : [];
    const series = [{ name: clicked ? 'Median with clicks' : 'Median', colour: c.s1, values: s.median }];
    if (clicked) series.push({ name: 'Median without clicks', colour: c.s2, values: s.untouched, dash: true });
    const negative = $('lab-quantity').value === 'negentropy';
    const turn = (values) => (negative ? values.map((v) => 1 - v) : values);
    const band = { low: turn(negative ? s.high : s.low), high: turn(negative ? s.low : s.high), colour: c.s1 };
    const shown = series.map((line) => ({ ...line, values: turn(line.values) }));
    let top = 0;
    for (const v of band.high) top = Math.max(top, v);
    lines.set({ from: 0, max: top > 0.6 ? 1 : top > 0.3 ? 0.6 : 0.4, series: shown, events, band });
    legend($('lab-legend'), [...series, { name: 'Middle 80% of runs', colour: `color-mix(in srgb, ${c.s1} 25%, transparent)`, box: true }]);
    const flows = [
      { name: 'Flowing in', short: 'In', colour: c.s1, values: s.entering },
      { name: 'Flowing out', short: 'Out', colour: c.s2, values: s.leaving },
    ];
    const most = [...s.entering, ...s.leaving].reduce((a, b) => (b > a ? b : a), 0);
    flow.set({ from: 0, max: roundUp(most), events, series: flows, format: (v) => v.toFixed(2), tick: (v) => String(+v.toFixed(2)) });
    legend($('lab-flow-legend'), flows);
    falling.set({
      from: 0, max: 1, events, format: percent, tick: percent,
      series: [{ name: 'of runs falling', colour: c.neg, values: s.falling }],
    });
    drawHeat();
  }

  /** The runs that the heatmap's rows stand for, ordered by final entropy. */
  function heatRows(limit) {
    const last = result.config.generations;
    const ordered = [...result.runs].sort((a, b) => b.clicked[last] - a.clicked[last]);
    if (ordered.length <= limit) return ordered;
    return Array.from({ length: limit }, (_, i) => ordered[Math.floor((i * ordered.length) / limit)]);
  }

  const heat = $('lab-heat');
  const heatBox = () => ({ left: 44, right: heat.clientWidth - 34, top: 4, bottom: heat.clientHeight - 36 });
  let rows = [];

  function drawHeat() {
    const frame = result && prepare(heat);
    if (!frame) return;
    const { ctx, height } = frame;
    const c = colours();
    const box = heatBox();
    const { config } = result;
    const columns = config.generations + 1;
    rows = heatRows(Math.floor(box.bottom - box.top));
    const image = new ImageData(columns, rows.length);
    const ramp = Array.from({ length: 129 }, (_, i) => diverging(i - 64, 64));
    rows.forEach((r, y) => {
      for (let g = LAG; g < columns; g++) {
        const change = r.clicked[g] - r.clicked[g - LAG];
        const colour = ramp[64 + Math.round(Math.max(-1, Math.min(1, change / FULL)) * 64)];
        const at = (y * columns + g) * 4;
        image.data[at] = colour[0];
        image.data[at + 1] = colour[1];
        image.data[at + 2] = colour[2];
        image.data[at + 3] = 255;
      }
    });
    const buffer = document.createElement('canvas');
    buffer.width = columns;
    buffer.height = rows.length;
    buffer.getContext('2d').putImageData(image, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(buffer, box.left, box.top, box.right - box.left, box.bottom - box.top);
    ctx.fillStyle = c['ink-2'];
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const step = config.generations <= 100 ? 20 : config.generations <= 400 ? 50 : 200;
    for (let g = 0; g <= config.generations; g += step) {
      ctx.fillText(g, box.left + (g / config.generations) * (box.right - box.left), box.bottom + 13);
    }
    ctx.fillText('Generation', (box.left + box.right) / 2, height - 7);
    ctx.save();
    ctx.translate(14, (box.top + box.bottom) / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Runs', 0, 0);
    ctx.restore();
    const sampled = rows.length < result.runs.length ? ` Showing ${rows.length} evenly spaced runs of ${result.runs.length.toLocaleString('en')}.` : '';
    $('lab-heat-note').textContent = `Red means negative. Runs that end with the highest entropy are at the top. Click a run to watch it on the board.${sampled}`;
    scale($('lab-scale'), `−${FULL} falling`, `rising +${FULL}`, [c.neg, c.mid, c.pos]);
  }

  function heatAt(event) {
    const bounds = heat.getBoundingClientRect();
    const box = heatBox();
    const x = (event.clientX - bounds.left - box.left) / (box.right - box.left);
    const y = (event.clientY - bounds.top - box.top) / (box.bottom - box.top);
    if (!result || x < 0 || x > 1 || y < 0 || y >= 1) return null;
    return { row: rows[Math.floor(y * rows.length)], generation: Math.min(result.config.generations, Math.floor(x * (result.config.generations + 1))) };
  }
  heat.addEventListener('pointermove', (event) => {
    const at = heatAt(event);
    if (!at) {
      hideTooltip();
      return;
    }
    const { row, generation: g } = at;
    const values = [{ name: 'entropy', value: row.clicked[g].toFixed(3) }];
    if (g >= LAG) values.push({ name: `change over ${LAG} generations`, value: signed(row.clicked[g] - row.clicked[g - LAG]) });
    showTooltip(event, `Run ${row.run + 1}, generation ${g}`, values);
  });
  heat.addEventListener('pointerleave', hideTooltip);
  heat.addEventListener('click', (event) => {
    const at = heatAt(event);
    if (at) open(at.row.run);
  });

  function open(run) {
    const { config } = result;
    hideTooltip();
    openRun({
      cells: startingCells(config, run),
      size: config.size,
      rule: config.rule,
      block: config.block,
      probe: config.probe,
      clicks: hasClicks(config)
        ? { generation: config.clicks.generation, apply: (cells) => applyClicks(config, run, cells) }
        : null,
    });
  }
  $('lab-open').onclick = () => open(number('lab-open-run') - 1);
  $('lab-quantity').onchange = show;
  $('lab-export').onclick = () => {
    const { config, summary: s } = result;
    const table = [['generation', 'median', 'percentile_10', 'percentile_90', 'median_without_clicks', 'share_of_runs_falling', 'mean_inflow_bits', 'mean_outflow_bits']];
    for (let g = 0; g <= config.generations; g++) {
      const values = [s.median, s.low, s.high, s.untouched, s.falling, s.entering, s.leaving].map((v) => (Number.isNaN(v[g]) ? '' : v[g].toFixed(5)));
      table.push([g, ...values]);
    }
    download('experiment.csv', table);
  };

  $('lab-form').addEventListener('input', () => {
    for (const part of document.querySelectorAll('[data-mode]')) part.hidden = part.dataset.mode !== $('lab-mode').value;
    drawMap();
  });
  new ResizeObserver(drawMap).observe(map);
  new ResizeObserver(drawHeat).observe(heat);
  onThemeChange(() => {
    drawMap();
    show();
  });
  return { show };
}

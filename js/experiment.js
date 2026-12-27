// One run of a batch experiment. Used by the worker, the page and the tests.

import { Life, makeRandom, scatter } from './engine.js';
import { PATTERNS, decode, fillSoup, orient, stamp } from './patterns.js';
import { blockCodes, entropy, LAG } from './entropy.js';
import { TransferEntropy, boundaryFlow, boundaryOf, HISTORY } from './flow.js';
import { rectangle } from './segment.js';

const seedFor = (config, run, stream) =>
  (Math.imul(config.seed + 1, 0x9e3779b1) ^ Math.imul(run + 1, 0x85ebca6b) ^ Math.imul(stream, 0xc2b2ae35)) >>> 0;

/** Builds the starting grid of a run. The same config and run always match. */
export function startingCells(config, run) {
  const { size, start } = config;
  const cells = new Uint8Array(size * size);
  const random = makeRandom(seedFor(config, run, 1));
  if (start.mode === 'patterns') {
    for (let i = 0; i < start.copies; i++) {
      const id = start.patterns[Math.floor(random() * start.patterns.length)];
      const pattern = decode(PATTERNS.find((p) => p.id === id).rle);
      const turned = orient(pattern, Math.floor(random() * 4), random() < 0.5);
      stamp(cells, size, size, turned, Math.floor(random() * size), Math.floor(random() * size));
    }
    return cells;
  }
  const density = start.mode === 'varied'
    ? start.min + random() * (start.max - start.min)
    : start.density;
  fillSoup(cells, size, size, 'soup', density, random);
  return cells;
}

/** Adds the experiment's clicks to a grid. */
export function applyClicks(config, run, cells) {
  const random = makeRandom(seedFor(config, run, 2));
  const { points, radius, spots } = config.clicks;
  for (const [x, y] of spots) scatter(cells, config.size, config.size, x, y, points, radius, random);
}

export const hasClicks = (config) => config.clicks.points > 0 && config.clicks.spots.length > 0;

/**
 * Runs one starting condition twice: once with the clicks and once untouched.
 * Returns the entropy inside the probe at every generation of both, and the
 * information that entered and left it during the step into each generation.
 */
export function simulateRun(config, run) {
  const { size, generations, block, probe } = config;
  const indices = rectangle(probe.x0, probe.y0, probe.x1, probe.y1, size);
  const codes = new Uint8Array(size * size);
  const measure = (life) => entropy(blockCodes(life.cells, size, size, block, codes), block, indices);

  const life = new Life(size, size, config.rule);
  life.cells.set(startingCells(config, run));
  const clicked = new Float32Array(generations + 1);
  const untouched = new Float32Array(generations + 1);
  const boundary = boundaryOf(indices, size, size);
  const makeFlow = () => ({ entering: new Float32Array(generations + 1).fill(NaN), leaving: new Float32Array(generations + 1).fill(NaN) });
  const flow = makeFlow();
  const untouchedFlow = makeFlow();
  const advance = (automaton, transfer, into, g) => {
    automaton.step();
    transfer.observe(automaton.next, automaton.cells); // next still holds the previous generation
    const crossed = boundaryFlow(transfer, boundary);
    if (!crossed) return;
    into.entering[g] = crossed.entering;
    into.leaving[g] = crossed.leaving;
  };
  const transfer = new TransferEntropy(size, size);
  let twinTransfer = null;
  const fork = hasClicks(config) ? config.clicks.generation : Infinity;

  let twin = null;
  for (let g = 0; g <= generations; g++) {
    if (g) {
      advance(life, transfer, flow, g);
      if (twin) advance(twin, twinTransfer, untouchedFlow, g);
    }
    if (g === fork) {
      twin = new Life(size, size, config.rule);
      twin.cells.set(life.cells);
      twinTransfer = transfer.copy();
      applyClicks(config, run, life.cells);
    }
    clicked[g] = measure(life);
    untouched[g] = twin ? measure(twin) : clicked[g];
    if (!twin || g === fork) {
      untouchedFlow.entering[g] = flow.entering[g];
      untouchedFlow.leaving[g] = flow.leaving[g];
    }
  }
  return { run, clicked, untouched, flow, untouchedFlow };
}

export function quantile(sorted, q) {
  const at = (sorted.length - 1) * q;
  const low = Math.floor(at);
  const high = Math.ceil(at);
  return sorted[low] + (sorted[high] - sorted[low]) * (at - low);
}

/** Combines finished runs into the numbers that the page plots. */
export function summarise(config, runs, threshold) {
  const length = config.generations + 1;
  const make = () => new Float32Array(length).fill(NaN);
  const out = { median: make(), low: make(), high: make(), untouched: make(), falling: make() };
  const column = new Float32Array(runs.length);
  let deepest = { change: 0, run: null, generation: null };
  let everFell = 0;
  const fell = new Uint8Array(runs.length);
  for (let g = 0; g < length; g++) {
    runs.forEach((r, i) => { column[i] = r.clicked[g]; });
    column.sort();
    out.median[g] = quantile(column, 0.5);
    out.low[g] = quantile(column, 0.1);
    out.high[g] = quantile(column, 0.9);
    runs.forEach((r, i) => { column[i] = r.untouched[g]; });
    column.sort();
    out.untouched[g] = quantile(column, 0.5);
    if (g < LAG) continue;
    let count = 0;
    runs.forEach((r, i) => {
      const change = r.clicked[g] - r.clicked[g - LAG];
      if (change < -threshold) {
        count++;
        fell[i] = 1;
      }
      if (change < deepest.change) deepest = { change, run: r.run, generation: g };
    });
    out.falling[g] = count / runs.length;
  }
  for (const f of fell) everFell += f;

  // Mean flow over the last LAG generations, averaged over the runs.
  const meanFlow = (pick) => {
    const mean = make();
    for (let g = LAG + HISTORY - 1; g < length; g++) {
      let sum = 0;
      for (const r of runs) {
        const values = pick(r);
        for (let k = 0; k < LAG; k++) sum += values[g - k];
      }
      mean[g] = sum / (LAG * runs.length);
    }
    return mean;
  };
  const entering = meanFlow((r) => r.flow.entering);
  const leaving = meanFlow((r) => r.flow.leaving);

  let effect = null;
  let netEffect = null;
  let lowered = null;
  if (hasClicks(config)) {
    const from = config.clicks.generation;
    const to = Math.min(length, from + 50);
    let total = 0;
    let below = 0;
    let net = 0;
    for (const r of runs) {
      let difference = 0;
      for (let g = from; g < to; g++) difference += r.clicked[g] - r.untouched[g];
      difference /= to - from;
      let count = 0;
      let change = 0;
      for (let g = from + 1; g < to; g++) {
        if (Number.isNaN(r.flow.entering[g])) continue;
        change += r.flow.entering[g] - r.flow.leaving[g] - r.untouchedFlow.entering[g] + r.untouchedFlow.leaving[g];
        count++;
      }
      net += count ? change / count : 0;
      total += difference;
      if (difference < 0) below++;
    }
    effect = total / runs.length;
    lowered = below / runs.length;
    netEffect = net / runs.length;
  }
  return { ...out, deepest, everFell: everFell / runs.length, effect, lowered, entering, leaving, netEffect };
}

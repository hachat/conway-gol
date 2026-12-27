import test from 'node:test';
import assert from 'node:assert/strict';
import { Life, RULES, makeRandom, parseRule, scatter } from '../js/engine.js';
import { PATTERNS, decode, fillSoup, orient, stamp } from '../js/patterns.js';
import { ChangeMap, InformationStorage, LAG, blockCodes, entropy, entropyMap, negentropy } from '../js/entropy.js';
import { maskOf, matchRegions, nest, quarters, rectangle, segmentClusters, segmentEntropy } from '../js/segment.js';
import { HISTORY, TransferEntropy, boundaryFlow, boundaryOf } from '../js/flow.js';
import { simulateRun, startingCells, summarise } from '../js/experiment.js';

const load = (id, w, h, rule) => {
  const life = new Life(w, h, rule);
  stamp(life.cells, w, h, decode(PATTERNS.find((p) => p.id === id).rle), w >> 1, h >> 1);
  return life;
};
const run = (life, n) => { for (let i = 0; i < n; i++) life.step(); return life; };
const near = (a, b, e = 1e-5) => assert.ok(Math.abs(a - b) < e, `${a} is not ${b}`);

test('all listed rules parse, and bad ones are refused', () => {
  for (const r of RULES) parseRule(r.id);
  assert.throws(() => parseRule('23/3'));
  assert.throws(() => parseRule('B03/S23'));
});

test('step agrees with counting neighbours directly', () => {
  const life = new Life(17, 11, 'B36/S125');
  fillSoup(life.cells, 17, 11, 'soup', 0.4, makeRandom(1));
  for (let n = 0; n < 20; n++) {
    const before = life.cells.slice();
    life.step();
    for (let y = 0; y < 11; y++) for (let x = 0; x < 17; x++) {
      let c = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (dx || dy) c += before[((y + dy + 11) % 11) * 17 + ((x + dx + 17) % 17)];
      }
      assert.equal(life.cells[y * 17 + x], life.table[before[y * 17 + x] * 9 + c]);
    }
  }
});

test('repeating patterns repeat with their known periods', () => {
  for (const [id, period] of [['block', 1], ['blinker', 2], ['toad', 2], ['beacon', 2], ['pulsar', 3], ['pentadecathlon', 15]]) {
    const life = load(id, 40, 40);
    const start = life.cells.slice();
    for (let p = 1; p <= period; p++) {
      life.step();
      assert.equal(Buffer.compare(life.cells, start) === 0, p === period, `${id} at ${p}`);
    }
  }
});

test('ships travel around the grid and return', () => {
  let life = load('glider', 20, 20);
  let start = life.cells.slice();
  assert.deepEqual(run(life, 80).cells, start);
  life = load('lwss', 20, 20);
  start = life.cells.slice();
  assert.deepEqual(run(life, 40).cells, start);
});

test('famous patterns meet their known fates', () => {
  const r = run(load('r-pentomino', 700, 700), 1103);
  assert.equal(r.population(), 116);
  const d = load('diehard', 200, 200);
  assert.ok(run(d, 129).population() > 0);
  assert.equal(run(d, 1).population(), 0);
  const gun = load('gosper', 200, 200);
  assert.equal(run(gun, 30).population(), 36 + 5);
  assert.equal(run(gun, 30).population(), 36 + 10);
  assert.ok(run(load('infinite', 700, 700), 1400).population() > 200);
  const h = load('replicator', 80, 80, 'B36/S23');
  const size = h.population();
  assert.equal(run(h, 12).population(), size * 2);
});

test('acorn has its seven cells and keeps growing', () => {
  const life = load('acorn', 600, 600);
  assert.equal(life.population(), 7);
  assert.ok(run(life, 1000).population() > 200);
});

test('turning a pattern four times restores it', () => {
  const p = decode(PATTERNS[1].rle);
  const sort = (q) => q.points.map(String).sort();
  assert.deepEqual(sort(orient(p, 4, false)), sort(p));
  assert.equal(orient(p, 1, true).width, p.height);
});

test('entropy has the expected limits', () => {
  const n = 64;
  const cells = new Uint8Array(n * n);
  assert.equal(entropy(blockCodes(cells, n, n, 2), 2), 0);
  for (let i = 0; i < cells.length; i++) cells[i] = i & 1;
  near(entropy(blockCodes(cells, n, n, 1), 1), 1);
  near(entropy(blockCodes(cells, n, n, 2), 2), 0.25);
  fillSoup(cells, n, n, 'soup', 0.5, makeRandom(2));
  assert.ok(entropy(blockCodes(cells, n, n, 2), 2) > 0.99);
});

test('the sliding entropy map agrees with measuring each window', () => {
  const [w, h, r] = [23, 17, 3];
  const cells = new Uint8Array(w * h);
  fillSoup(cells, w, h, 'soup', 0.3, makeRandom(3));
  for (const block of [1, 2]) {
    const codes = blockCodes(cells, w, h, block);
    const map = entropyMap(codes, w, h, block, r);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const window = [];
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        window.push(((y + dy + h) % h) * w + ((x + dx + w) % w));
      }
      near(map[y * w + x], entropy(codes, block, window));
    }
  }
});

test('change map compares with LAG generations earlier', () => {
  const c = new ChangeMap(1);
  for (let i = 0; i <= LAG + 3; i++) c.push([i * i]);
  assert.ok(c.ready);
  assert.equal(c.change[0], (LAG + 3) ** 2 - 9);
});

test('information storage goes negative in an active grid', () => {
  const life = new Life(64, 64);
  fillSoup(life.cells, 64, 64, 'soup', 0.35, makeRandom(4));
  const s = new InformationStorage(64 * 64);
  s.push(life.cells);
  for (let i = 0; i < 30; i++) { life.step(); s.push(life.cells); }
  assert.ok(s.ready && s.values.some((v) => v < 0) && s.values.some((v) => v > 0));
  assert.ok(s.values.every(Number.isFinite));
});

test('segmentation separates clusters, joins across edges and keeps names', () => {
  const [w, h] = [40, 30];
  const cells = new Uint8Array(w * h);
  const glider = decode(PATTERNS.find((p) => p.id === 'glider').rle);
  stamp(cells, w, h, glider, 0, 0);
  stamp(cells, w, h, glider, 20, 15);
  const areas = segmentClusters(cells, w, h);
  assert.equal(areas.length, 2);
  const matched = matchRegions([{ name: 'A', indices: areas[1] }], areas, w * h);
  assert.equal(matched.find((m) => m.region).area, areas[1]);
  const map = entropyMap(blockCodes(cells, w, h, 2), w, h, 2, 3);
  assert.equal(segmentEntropy(map, w, h).length, 2);
  assert.deepEqual(segmentEntropy(new Float32Array(9), 3, 3), []);
});

test('scatter adds the requested number of new cells in range', () => {
  const cells = new Uint8Array(400);
  assert.equal(scatter(cells, 20, 20, 0, 0, 10, 3, makeRandom(5)).length, 10);
  assert.equal(cells.reduce((a, b) => a + b), 10);
  assert.equal(scatter(cells, 20, 20, 0, 0, 999, 1, makeRandom(5)).length <= 5, true);
});

const config = {
  seed: 7, size: 32, generations: 60, rule: 'B3/S23', block: 2,
  start: { mode: 'soup', density: 0.3 },
  probe: { x0: 8, y0: 8, x1: 23, y1: 23 },
  clicks: { points: 12, radius: 4, generation: 20, spots: [[16, 16]] },
};

test('runs repeat exactly, and twins part only at the click', () => {
  const a = simulateRun(config, 3);
  assert.deepEqual(a, simulateRun(config, 3));
  assert.deepEqual(a.clicked.slice(0, 20), a.untouched.slice(0, 20));
  assert.notDeepEqual(a.clicked.slice(20), a.untouched.slice(20));
  assert.notDeepEqual(startingCells(config, 1), startingCells(config, 2));
});

test('every start mode works and the summary is consistent', () => {
  for (const start of [config.start, { mode: 'varied', min: 0.1, max: 0.6 }, { mode: 'patterns', patterns: ['glider', 'acorn'], copies: 5 }]) {
    const c = { ...config, start };
    const runs = Array.from({ length: 20 }, (_, i) => simulateRun(c, i));
    const s = summarise(c, runs, 0.02);
    for (let g = 0; g <= 60; g++) assert.ok(s.low[g] <= s.median[g] && s.median[g] <= s.high[g]);
    assert.ok(Number.isNaN(s.falling[LAG - 1]) && s.falling[LAG] >= 0);
    assert.ok(s.lowered >= 0 && s.lowered <= 1);
  }
});

test('negentropy is order below the maximum, split into two parts', () => {
  const n = 64;
  const cells = new Uint8Array(n * n);
  const measure = (block, area) => negentropy(blockCodes(cells, n, n, block), block, area);
  assert.deepEqual(measure(2), { total: 1, density: 1, arrangement: 0 });
  for (let i = 0; i < cells.length; i++) cells[i] = i & 1; // stripes: half alive, fully arranged
  near(measure(2).density, 0);
  near(measure(2).arrangement, 0.75);
  near(measure(1).arrangement, 0);
  fillSoup(cells, n, n, 'soup', 0.3, makeRandom(6));
  const area = rectangle(5, 5, 40, 30, n);
  const { total, density, arrangement } = measure(2, area);
  near(total, 1 - entropy(blockCodes(cells, n, n, 2), 2, area));
  near(total, density + arrangement);
  assert.ok(arrangement < 0.02);
});

test('boundary lists both sides of an edge, and the whole board has none', () => {
  const b = boundaryOf(rectangle(3, 3, 6, 6, 20), 20, 20);
  assert.equal(b.inside.length, 12);
  assert.equal(b.outside.length, 20);
  assert.equal(boundaryOf(rectangle(0, 0, 19, 19, 20), 20, 20).inside.length, 0);
});

test('transfer entropy matches a direct count over neighbour pairs', () => {
  const [w, h] = [40, 30];
  const life = new Life(w, h);
  fillSoup(life.cells, w, h, 'soup', 0.35, makeRandom(8));
  const transfer = new TransferEntropy(w, h);
  const frames = [life.cells.slice()];
  for (let g = 0; g < HISTORY; g++) {
    life.step();
    transfer.counts.fill(0); // count the last step alone
    transfer.observe(life.next, life.cells);
    frames.push(life.cells.slice());
  }
  const before = frames[HISTORY - 1];
  const tally = new Map();
  const add = (key) => tally.set(key, (tally.get(key) || 0) + 1);
  const pairs = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    if (!dx && !dy) continue;
    const i = y * w + x;
    const j = ((y + dy + h) % h) * w + ((x + dx + w) % w);
    const past = frames.slice(0, HISTORY).map((f) => f[i]).join('');
    const pair = { i, j, past, source: before[j], next: life.cells[i] };
    pairs.push(pair);
    add(past);
    add(`${past}|${pair.source}`);
    add(`${past}>${pair.next}`);
    add(`${past}|${pair.source}>${pair.next}`);
  }
  const area = rectangle(5, 5, 20, 18, w);
  const member = maskOf(area, w * h);
  const expected = { entering: 0, leaving: 0 };
  for (const { i, j, past, source, next } of pairs) {
    if (member[i] === member[j]) continue;
    const bits = Math.log2((tally.get(`${past}|${source}>${next}`) / tally.get(`${past}|${source}`))
      / (tally.get(`${past}>${next}`) / tally.get(past)));
    expected[member[i] ? 'entering' : 'leaving'] += bits;
  }
  const flow = boundaryFlow(transfer, boundaryOf(area, w, h));
  near(flow.entering, expected.entering, 1e-3);
  near(flow.leaving, expected.leaving, 1e-3);
});

test('net flow follows a glider into a region and out of it, in every direction', () => {
  const [w, h] = [60, 60];
  for (let turns = 0; turns < 4; turns++) {
    const life = new Life(w, h);
    const glider = orient(decode(PATTERNS.find((p) => p.id === 'glider').rle), turns, false);
    const start = [[10, 10], [49, 10], [49, 49], [10, 49]][turns];
    stamp(life.cells, w, h, glider, ...start);
    const boundary = boundaryOf(rectangle(20, 20, 39, 39, w), w, h);
    const transfer = new TransferEntropy(w, h);
    const net = (to) => {
      let sum = 0;
      while (life.generation < to) {
        life.step();
        transfer.observe(life.next, life.cells);
        const flow = boundaryFlow(transfer, boundary);
        if (flow) sum += flow.entering - flow.leaving;
      }
      return sum;
    };
    const parts = [net(24), net(64), net(90), net(150)];
    assert.ok(parts[1] > 20 && parts[3] < -20, parts.join(' '));
    assert.ok(Math.abs(parts[0]) < 2 && Math.abs(parts[2]) < 2, parts.join(' '));
  }
});

test('regions nest by containment, and overlapping ones do not', () => {
  const make = (...box) => {
    const indices = rectangle(...box, 40);
    return { indices, member: maskOf(indices, 1600) };
  };
  const [inner, middle, outer, crossing] = [make(5, 5, 8, 8), make(4, 4, 12, 12), make(2, 2, 20, 20), make(10, 10, 30, 30)];
  const twin = make(5, 5, 8, 8);
  nest([inner, middle, outer, crossing, twin]);
  assert.equal(inner.parent, middle);
  assert.equal(middle.parent, outer);
  assert.equal(outer.parent, null);
  assert.equal(crossing.parent, null);
  assert.equal(twin.parent, inner);
  assert.equal(inner.depth, 2);
});

test('quarters cover a region exactly once', () => {
  const area = rectangle(3, 4, 13, 17, 40);
  const parts = quarters(area, 40);
  assert.equal(parts.length, 4);
  assert.deepEqual(parts.flatMap((p) => [...p]).sort((a, b) => a - b), [...area]);
  assert.equal(quarters(rectangle(0, 0, 2, 2, 40), 40).length, 0);
});

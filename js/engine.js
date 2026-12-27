// Life-like cellular automaton on a grid whose edges wrap around.

export const RULES = [
  { id: 'B3/S23', name: "Conway's Life" },
  { id: 'B36/S23', name: 'HighLife' },
  { id: 'B3678/S34678', name: 'Day & Night' },
  { id: 'B2/S', name: 'Seeds' },
  { id: 'B3/S012345678', name: 'Life without Death' },
  { id: 'B3/S12345', name: 'Maze' },
  { id: 'B1357/S1357', name: 'Replicator' },
  { id: 'B36/S125', name: '2×2' },
  { id: 'B35678/S5678', name: 'Diamoeba' },
  { id: 'B368/S245', name: 'Morley' },
  { id: 'B4678/S35678', name: 'Anneal' },
  { id: 'B34/S34', name: '34 Life' },
];

/** Turns "B3/S23" into a lookup table indexed by alive * 9 + neighbours. */
export function parseRule(text) {
  const match = /^\s*B([0-8]*)\s*\/\s*S([0-8]*)\s*$/i.exec(text);
  if (!match) throw new Error('Write the rule as B…/S…, for example B3/S23.');
  if (match[1].includes('0')) {
    throw new Error('Rules with B0 are not supported, because empty space would flash.');
  }
  const table = new Uint8Array(18);
  for (const digit of match[1]) table[+digit] = 1;
  for (const digit of match[2]) table[9 + +digit] = 1;
  return table;
}

export class Life {
  constructor(width, height, rule = 'B3/S23') {
    this.width = width;
    this.height = height;
    this.cells = new Uint8Array(width * height);
    this.next = new Uint8Array(width * height);
    this.generation = 0;
    this.setRule(rule);
  }

  setRule(rule) {
    this.table = parseRule(rule);
    this.rule = rule;
  }

  step() {
    const { width: w, height: h, cells, next, table } = this;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      const up = (y ? y - 1 : h - 1) * w;
      const down = (y < h - 1 ? y + 1 : 0) * w;
      // Sums of three vertically adjacent cells, slid along the row.
      let left = cells[up + w - 1] + cells[row + w - 1] + cells[down + w - 1];
      let mid = cells[up] + cells[row] + cells[down];
      const first = mid;
      for (let x = 0; x < w; x++) {
        const right = x < w - 1
          ? cells[up + x + 1] + cells[row + x + 1] + cells[down + x + 1]
          : first;
        const alive = cells[row + x];
        next[row + x] = table[alive * 9 + left + mid + right - alive];
        left = mid;
        mid = right;
      }
    }
    this.cells = next;
    this.next = cells;
    this.generation++;
  }

  population() {
    let total = 0;
    for (const cell of this.cells) total += cell;
    return total;
  }
}

/** Small seeded generator (mulberry32), so every run can be repeated. */
export function makeRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Brings up to `count` dead cells to life within `radius` of a point.
 * Returns the indices that changed.
 */
export function scatter(cells, width, height, x, y, count, radius, random) {
  const candidates = new Set();
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      if (dx * dx + dy * dy > radius * radius) continue;
      const i = ((y + dy + height) % height) * width + ((x + dx + width) % width);
      if (!cells[i]) candidates.add(i);
    }
  }
  const pool = [...candidates];
  const added = [];
  while (added.length < count && pool.length) {
    const pick = Math.floor(random() * pool.length);
    const i = pool[pick];
    pool[pick] = pool[pool.length - 1];
    pool.pop();
    cells[i] = 1;
    added.push(i);
  }
  return added;
}

// Entropy measures. All Shannon entropies are in bits per cell, from 0 to 1.
//
// Shannon entropy itself is never negative. Two related quantities can be:
//   - the change in entropy over time, which is negative where order increases
//   - local active information storage, which is negative where a cell's own
//     recent past pointed towards the wrong next state
//     (Lizier, Prokopenko and Zomaya, https://arxiv.org/abs/0811.2690)

/**
 * Generations between the two entropies that a change compares. Twelve is a
 * multiple of 2, 3, 4 and 6, so common oscillators do not register as change.
 */
export const LAG = 12;

const BINS = { 1: 2, 2: 16 };
const MAX_BITS = { 1: 1, 2: 4 };

let nLogN = new Float64Array(0);
function logTable(size) {
  if (nLogN.length <= size) {
    nLogN = new Float64Array(size + 1);
    for (let i = 2; i <= size; i++) nLogN[i] = i * Math.log2(i);
  }
  return nLogN;
}

/** Gives each cell the number of the block (1×1 or 2×2) that starts at it. */
export function blockCodes(cells, width, height, block, out = new Uint8Array(cells.length)) {
  if (block === 1) {
    out.set(cells);
    return out;
  }
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const below = (y < height - 1 ? y + 1 : 0) * width;
    for (let x = 0; x < width; x++) {
      const r = x < width - 1 ? x + 1 : 0;
      out[row + x] = cells[row + x] | (cells[row + r] << 1)
        | (cells[below + x] << 2) | (cells[below + r] << 3);
    }
  }
  return out;
}

/** Entropy of the blocks at `indices`, or over the whole grid without them. */
export function entropy(codes, block, indices = null) {
  const counts = new Uint32Array(BINS[block]);
  const total = indices ? indices.length : codes.length;
  if (!total) return 0;
  if (indices) for (let i = 0; i < total; i++) counts[codes[indices[i]]]++;
  else for (let i = 0; i < total; i++) counts[codes[i]]++;
  let sum = 0;
  for (const c of counts) if (c > 1) sum += c * Math.log2(c);
  return Math.max(0, (Math.log2(total) - sum / total) / MAX_BITS[block]);
}

/**
 * Negentropy: how far entropy is below its maximum of 1 bit per cell. It splits
 * exactly into order from density (cells are mostly dead, or mostly alive) and
 * order from arrangement (cells depend on their neighbours).
 */
export function negentropy(codes, block, indices = null) {
  const total = 1 - entropy(codes, block, indices);
  const size = indices ? indices.length : codes.length;
  if (!size) return { total: 0, density: 0, arrangement: 0 };
  const bits = block === 1 ? 1 : 4;
  let alive = 0;
  for (let n = 0; n < size; n++) {
    for (let code = codes[indices ? indices[n] : n]; code; code >>= 1) alive += code & 1;
  }
  const p = alive / (size * bits);
  const single = p && p < 1 ? -p * Math.log2(p) - (1 - p) * Math.log2(1 - p) : 0;
  const density = 1 - single;
  return { total, density, arrangement: Math.max(0, total - density) };
}

/** Entropy in a square window of the given radius around every cell. */
export function entropyMap(codes, width, height, block, radius, out = new Float32Array(codes.length)) {
  const size = 2 * radius + 1;
  const total = size * size;
  const table = logTable(total);
  const logTotal = Math.log2(total);
  const counts = new Uint32Array(BINS[block]);
  const rows = new Int32Array(size);
  for (let y = 0; y < height; y++) {
    for (let k = 0; k < size; k++) rows[k] = ((y + k - radius + height * size) % height) * width;
    counts.fill(0);
    for (let k = 0; k < size; k++) {
      for (let dx = -radius; dx <= radius; dx++) {
        counts[codes[rows[k] + ((dx + width * size) % width)]]++;
      }
    }
    let sum = 0;
    for (const c of counts) sum += table[c];
    for (let x = 0; x < width; x++) {
      out[y * width + x] = Math.max(0, (logTotal - sum / total) / MAX_BITS[block]);
      const leaving = (x - radius + width * size) % width;
      const entering = (x + radius + 1) % width;
      for (let k = 0; k < size; k++) {
        const a = codes[rows[k] + leaving];
        const b = codes[rows[k] + entering];
        if (a === b) continue;
        sum += table[counts[a] - 1] - table[counts[a]];
        counts[a]--;
        sum += table[counts[b] + 1] - table[counts[b]];
        counts[b]++;
      }
    }
  }
  return out;
}

/** Remembers recent entropy maps and gives the change over LAG generations. */
export class ChangeMap {
  constructor(size) {
    this.size = size;
    this.reset();
  }

  reset() {
    this.past = [];
    this.change = new Float32Array(this.size);
    this.ready = false;
  }

  push(map) {
    const recycled = this.past.length > LAG ? this.past.shift() : new Float32Array(this.size);
    recycled.set(map);
    this.past.push(recycled);
    this.ready = this.past.length === LAG + 1;
    if (!this.ready) return;
    const old = this.past[0];
    for (let i = 0; i < this.size; i++) this.change[i] = map[i] - old[i];
  }
}

/** Local active information storage, using each cell's last four states. */
export class InformationStorage {
  static HISTORY = 4;

  constructor(size) {
    this.size = size;
    this.reset();
  }

  reset() {
    this.past = new Uint8Array(this.size);
    this.values = new Float32Array(this.size);
    this.counts = new Float64Array(32); // [history * 2 + next state]
    this.seen = 0;
    this.ready = false;
  }

  push(cells) {
    const { past, counts, values, size } = this;
    const k = InformationStorage.HISTORY;
    if (this.seen >= k) {
      // Older generations fade out, so the estimate follows the current regime.
      for (let i = 0; i < 32; i++) counts[i] *= 0.98;
      for (let i = 0; i < size; i++) counts[past[i] * 2 + cells[i]]++;
      let dead = 0;
      let alive = 0;
      for (let h = 0; h < 16; h++) {
        dead += counts[h * 2];
        alive += counts[h * 2 + 1];
      }
      const total = dead + alive;
      const table = new Float64Array(32);
      for (let h = 0; h < 16; h++) {
        const seen = counts[h * 2] + counts[h * 2 + 1];
        for (let s = 0; s < 2; s++) {
          const joint = counts[h * 2 + s];
          if (joint) table[h * 2 + s] = Math.log2((joint / seen) / ((s ? alive : dead) / total));
        }
      }
      for (let i = 0; i < size; i++) values[i] = table[past[i] * 2 + cells[i]];
      this.ready = true;
    }
    for (let i = 0; i < size; i++) past[i] = ((past[i] << 1) | cells[i]) & 15;
    this.seen++;
  }
}

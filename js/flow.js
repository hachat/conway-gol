// Information crossing a region's boundary, measured as transfer entropy
// (Schreiber's measure, taken cell by cell as in Lizier, Prokopenko and Zomaya,
// https://arxiv.org/abs/0809.3275).
//
// For a neighbour Y of a cell X, one step transfers
//   log2 p(next X | past of X, Y) / p(next X | past of X)   bits.
// Inflow adds this over every pair with Y outside the region and X inside it.
// Outflow adds the pairs that point the other way. A pair can be negative when
// the neighbour is misleading. Information shared by several neighbours is
// counted for each, so totals compare regions and times but are not a budget.

/** Past states of a cell that are taken into account. */
export const HISTORY = 6;
const PASTS = 1 << HISTORY;

export class TransferEntropy {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.past = new Uint8Array(width * height);
    this.counts = new Float64Array(PASTS * 4); // [past * 4 + neighbour * 2 + next]
    this.table = new Float32Array(PASTS * 4);
    this.reset();
  }

  get ready() {
    return this.seen >= HISTORY;
  }

  reset() {
    this.past.fill(0);
    this.counts.fill(0);
    this.seen = 0;
  }

  copy() {
    const twin = new TransferEntropy(this.width, this.height);
    twin.past.set(this.past);
    twin.counts.set(this.counts);
    twin.seen = this.seen;
    return twin;
  }

  /** Learns from one step, given the whole board before and after it. */
  observe(before, after) {
    const { width: w, height: h, past, counts, table } = this;
    this.before = before;
    this.after = after;
    this.seen++;
    // Older generations fade out, so the estimate follows the current regime.
    for (let i = 0; i < counts.length; i++) counts[i] = counts[i] < 1e-4 ? 0 : counts[i] * 0.98;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      const up = (y ? y - 1 : h - 1) * w;
      const down = (y < h - 1 ? y + 1 : 0) * w;
      let left = before[up + w - 1] + before[row + w - 1] + before[down + w - 1];
      let mid = before[up] + before[row] + before[down];
      const first = mid;
      for (let x = 0; x < w; x++) {
        const i = row + x;
        const right = x < w - 1 ? before[up + x + 1] + before[i + 1] + before[down + x + 1] : first;
        const alive = left + mid + right - before[i];
        past[i] = ((past[i] << 1) | before[i]) & (PASTS - 1);
        // All eight neighbours share one table, because the rule treats them alike.
        const at = past[i] * 4 + after[i];
        counts[at] += 8 - alive;
        counts[at + 2] += alive;
        left = mid;
        mid = right;
      }
    }
    for (let p = 0; p < PASTS * 4; p += 4) {
      const next = [counts[p] + counts[p + 2], counts[p + 1] + counts[p + 3]];
      const total = next[0] + next[1];
      for (let y = 0; y < 2; y++) {
        const seen = counts[p + y * 2] + counts[p + y * 2 + 1];
        for (let x = 0; x < 2; x++) {
          const joint = counts[p + y * 2 + x];
          table[p + y * 2 + x] = joint ? Math.log2((joint / seen) / (next[x] / total)) : 0;
        }
      }
    }
  }
}

/**
 * Lists the cells on both sides of a region's edge. Each has `sources`, its
 * neighbours across the edge, and `nx, ny`, which points into the region.
 */
export function boundaryOf(indices, width, height) {
  const member = new Uint8Array(width * height);
  for (const i of indices) member[i] = 1;
  const inside = [];
  const outside = new Map();
  for (const i of indices) {
    const x = i % width;
    const y = (i - x) / width;
    const cell = { i, sources: [], nx: 0, ny: 0 };
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const j = ((y + dy + height) % height) * width + ((x + dx + width) % width);
        if (member[j]) continue;
        cell.sources.push(j);
        cell.nx -= dx;
        cell.ny -= dy;
        if (!outside.has(j)) outside.set(j, { i: j, sources: [], nx: 0, ny: 0 });
        const other = outside.get(j);
        other.sources.push(i);
        other.nx -= dx;
        other.ny -= dy;
      }
    }
    if (cell.sources.length) inside.push(cell);
  }
  return { inside, outside: [...outside.values()] };
}

/**
 * Bits that entered and left in the step last observed, or null while the
 * history is too short. `visit(cell, bits, entering)` sees each edge cell.
 */
export function boundaryFlow(transfer, boundary, visit) {
  if (!transfer.ready) return null;
  const { past, table, before, after } = transfer;
  const add = (cells, entering) => {
    let sum = 0;
    for (const { i, sources } of cells) {
      const at = past[i] * 4 + after[i];
      let bits = 0;
      for (const j of sources) bits += table[at + before[j] * 2];
      sum += bits;
      if (visit) visit(i, bits, entering);
    }
    return sum;
  };
  return { entering: add(boundary.inside, true), leaving: add(boundary.outside, false) };
}

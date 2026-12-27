// Finds regions automatically. Both methods run in the browser without training.

/** Groups touching marked cells (8 neighbours, wrapping) into index lists. */
export function components(mask, width, height) {
  const seen = new Uint8Array(mask.length);
  const found = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const members = [start];
    seen[start] = 1;
    for (let at = 0; at < members.length; at++) {
      const x = members[at] % width;
      const y = (members[at] - x) / width;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const i = ((y + dy + height) % height) * width + ((x + dx + width) % width);
          if (mask[i] && !seen[i]) {
            seen[i] = 1;
            members.push(i);
          }
        }
      }
    }
    found.push(Int32Array.from(members));
  }
  return found.sort((a, b) => b.length - a.length);
}

/** Clusters of live cells: cells closer than about 2 × reach join together. */
export function segmentClusters(cells, width, height, reach = 2) {
  const mask = new Uint8Array(cells.length);
  for (let i = 0; i < cells.length; i++) {
    if (!cells[i]) continue;
    const x = i % width;
    const y = (i - x) / width;
    for (let dy = -reach; dy <= reach; dy++) {
      for (let dx = -reach; dx <= reach; dx++) {
        mask[((y + dy + height) % height) * width + ((x + dx + width) % width)] = 1;
      }
    }
  }
  return components(mask, width, height);
}

/** Otsu's threshold: the cut that best separates low values from high ones. */
export function otsu(values) {
  const bins = new Float64Array(128);
  let max = 0;
  for (const v of values) if (v > max) max = v;
  if (!max) return 0;
  for (const v of values) bins[Math.min(127, Math.floor((v / max) * 128))]++;
  let sum = 0;
  for (let i = 0; i < 128; i++) sum += i * bins[i];
  let below = 0;
  let belowSum = 0;
  let best = -1;
  let cut = 0;
  for (let i = 0; i < 127; i++) {
    below += bins[i];
    belowSum += i * bins[i];
    const above = values.length - below;
    if (!below || !above) continue;
    const gap = belowSum / below - (sum - belowSum) / above;
    const score = below * above * gap * gap;
    if (score > best) {
      best = score;
      cut = i;
    }
  }
  return ((cut + 1) / 128) * max;
}

/** Areas whose local entropy is above Otsu's threshold. */
export function segmentEntropy(map, width, height) {
  const cut = otsu(map);
  if (!cut) return [];
  const areas = components(Uint8Array.from(map, (v) => (v >= cut ? 1 : 0)), width, height);
  return areas.filter((area) => area.length >= 16);
}

/**
 * Pairs earlier regions with the new areas they overlap most, so a region keeps
 * its name while it moves. Returns [{ region, area }] with null for no partner.
 */
export function matchRegions(regions, areas, size) {
  const label = new Int16Array(size).fill(-1);
  areas.forEach((area, n) => { for (const i of area) label[i] = n; });
  const pairs = [];
  regions.forEach((region, r) => {
    const overlap = new Map();
    for (const i of region.indices) {
      if (label[i] >= 0) overlap.set(label[i], (overlap.get(label[i]) || 0) + 1);
    }
    for (const [n, count] of overlap) pairs.push({ r, n, count });
  });
  pairs.sort((a, b) => b.count - a.count);
  const usedRegions = new Set();
  const usedAreas = new Set();
  const result = [];
  for (const { r, n } of pairs) {
    if (usedRegions.has(r) || usedAreas.has(n)) continue;
    usedRegions.add(r);
    usedAreas.add(n);
    result.push({ region: regions[r], area: areas[n] });
  }
  areas.forEach((area, n) => { if (!usedAreas.has(n)) result.push({ region: null, area }); });
  return result;
}

export function rectangle(x0, y0, x1, y1, width) {
  const indices = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) indices.push(y * width + x);
  return Int32Array.from(indices);
}

/** Marks a region's cells in a mask, for quick membership checks. */
export function maskOf(indices, size) {
  const mask = new Uint8Array(size);
  for (const i of indices) mask[i] = 1;
  return mask;
}

/**
 * Nests regions by containment: a region's parent is the smallest other region
 * that holds all of its cells. Each region needs `indices` and `member`, and
 * gets `parent` (null at the top) and `depth`. Of two equal regions, the
 * earlier one is the parent.
 */
export function nest(regions) {
  const order = new Map(regions.map((r, i) => [r, i]));
  const sorted = [...regions].sort((a, b) => b.indices.length - a.indices.length || order.get(a) - order.get(b));
  sorted.forEach((region, i) => {
    region.parent = null;
    region.depth = 0;
    for (let k = i - 1; k >= 0; k--) {
      const { member } = sorted[k];
      if (!region.indices.every((cell) => member[cell])) continue;
      region.parent = sorted[k];
      region.depth = sorted[k].depth + 1;
      break;
    }
  });
}

/** Cuts a region into four at the middle of its bounding box. */
export function quarters(indices, width) {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -1, -1];
  for (const i of indices) {
    const x = i % width;
    const y = (i - x) / width;
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  const mx = (x0 + x1 + 1) / 2;
  const my = (y0 + y1 + 1) / 2;
  const parts = [[], [], [], []];
  for (const i of indices) {
    const x = i % width;
    const y = (i - x) / width;
    parts[(y >= my ? 2 : 0) + (x >= mx ? 1 : 0)].push(i);
  }
  return parts.filter((part) => part.length >= 9).map((part) => Int32Array.from(part));
}

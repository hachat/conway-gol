// Starting patterns, stored as run-length encoded (RLE) strings.

export const PATTERNS = [
  { id: 'r-pentomino', name: 'R-pentomino', group: 'Long-lived', rle: 'b2o$2o$bo!' },
  { id: 'acorn', name: 'Acorn', group: 'Long-lived', rle: 'bo$3bo$2o2b3o!' },
  { id: 'diehard', name: 'Diehard', group: 'Long-lived', rle: '6bo$2o$bo3b3o!' },
  { id: 'infinite', name: 'Infinite growth', group: 'Long-lived', rle: '6bo$4bob2o$4bobo$4bo$2bo$obo!' },
  { id: 'glider', name: 'Glider', group: 'Moving', rle: 'bo$2bo$3o!' },
  { id: 'lwss', name: 'Lightweight spaceship', group: 'Moving', rle: 'bo2bo$o$o3bo$4o!' },
  { id: 'gosper', name: 'Gosper glider gun', group: 'Moving', rle: '24bo$22bobo$12b2o6b2o12b2o$11bo3bo4b2o12b2o$2o8bo5bo3b2o$2o8bo3bob2o4bobo$10bo5bo7bo$11bo3bo$12b2o!' },
  { id: 'blinker', name: 'Blinker', group: 'Repeating', rle: '3o!' },
  { id: 'toad', name: 'Toad', group: 'Repeating', rle: 'b3o$3o!' },
  { id: 'beacon', name: 'Beacon', group: 'Repeating', rle: '2o$2o$2b2o$2b2o!' },
  { id: 'pulsar', name: 'Pulsar', group: 'Repeating', rle: '2b3o3b3o2$o4bobo4bo$o4bobo4bo$o4bobo4bo$2b3o3b3o2$2b3o3b3o$o4bobo4bo$o4bobo4bo$o4bobo4bo2$2b3o3b3o!' },
  { id: 'pentadecathlon', name: 'Pentadecathlon', group: 'Repeating', rle: '2bo4bo$2ob4ob2o$2bo4bo!' },
  { id: 'block', name: 'Block', group: 'Still', rle: '2o$2o!' },
  { id: 'replicator', name: 'HighLife replicator', group: 'Other rules', rle: '2b3o$bo2bo$o3bo$o2bo$3o!' },
];

/** Decodes RLE into { width, height, points: [[x, y], …] }. */
export function decode(rle) {
  const points = [];
  let x = 0;
  let y = 0;
  let width = 0;
  for (const [, digits, symbol] of rle.matchAll(/(\d*)([bo$!])/g)) {
    const count = digits ? +digits : 1;
    if (symbol === '!') break;
    if (symbol === '$') {
      y += count;
      x = 0;
      continue;
    }
    if (symbol === 'o') for (let i = 0; i < count; i++) points.push([x + i, y]);
    x += count;
    width = Math.max(width, x);
  }
  return { width, height: y + 1, points };
}

/** Rotates by quarter turns and optionally mirrors a decoded pattern. */
export function orient(pattern, turns, mirror) {
  let { width, height, points } = pattern;
  if (mirror) points = points.map(([x, y]) => [width - 1 - x, y]);
  for (let i = 0; i < turns; i++) {
    const h = height;
    points = points.map(([x, y]) => [h - 1 - y, x]);
    [width, height] = [height, width];
  }
  return { width, height, points };
}

/** Writes a pattern centred on (cx, cy), wrapping at the edges. */
export function stamp(cells, width, height, pattern, cx, cy) {
  const left = cx - Math.floor(pattern.width / 2);
  const top = cy - Math.floor(pattern.height / 2);
  for (const [px, py] of pattern.points) {
    const x = (((left + px) % width) + width) % width;
    const y = (((top + py) % height) + height) % height;
    cells[y * width + x] = 1;
  }
}

export const SOUPS = [
  { id: 'soup', name: 'Random soup' },
  { id: 'soup-centre', name: 'Random patch in the centre' },
  { id: 'soup-symmetric', name: 'Mirrored random soup' },
];

export function fillSoup(cells, width, height, kind, density, random) {
  const centre = kind === 'soup-centre';
  const x0 = centre ? Math.floor(width * 0.35) : 0;
  const x1 = centre ? Math.ceil(width * 0.65) : width;
  const y0 = centre ? Math.floor(height * 0.35) : 0;
  const y1 = centre ? Math.ceil(height * 0.65) : height;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) cells[y * width + x] = random() < density ? 1 : 0;
  }
  if (kind !== 'soup-symmetric') return;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sx = Math.min(x, width - 1 - x);
      const sy = Math.min(y, height - 1 - y);
      cells[y * width + x] = cells[sy * width + sx];
    }
  }
}

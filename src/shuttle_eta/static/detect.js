// Finds the stops on a screenshot of the shuttle app. Pure code without DOM access, so it
// also runs in Node for the tests.
//
// What the app draws (light map theme):
// - black dots from the rider's own stop onwards, dark gray dots for the stops before it;
// - a black or gray route line, about half as wide as a dot;
// - labels and icons on top, which can hide part of a dot or of the line.

const DETECT_WIDTH = 920; // Scale screenshots to this width first; sizes below depend on it.
const RADII = [11, 11.5, 12, 12.5, 13, 13.5, 14, 14.5, 15, 15.5, 16];
const ANGLES = Array.from({ length: 48 }, (_, i) => (i * Math.PI) / 24);
// Share of a dot's outline that must be visible. Bends in the line and parts of icons also look
// round for up to half a turn, so a lower share is only accepted in one unbroken piece of a
// separate small shape, which is what remains of a dot when an icon covers part of it.
const MIN_VISIBLE = 0.62;
const MIN_VISIBLE_COVERED = 0.52;
const MAX_GAP = 130; // Longest stretch of route a label or icon may hide.
const OFF_ROUTE_COST = 4;
const CELL = 2; // The route is traced on a grid of 2x2 pixel cells.

const OTHER = 0, BLACK = 1, GRAY = 2, LINE = 3;

function classify(data, count) {
  const kinds = new Uint8Array(count);
  const luma = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    const high = Math.max(r, g, b), low = Math.min(r, g, b);
    luma[i] = (r * 3 + g * 6 + b) / 10;
    if (high <= 24) kinds[i] = BLACK;
    else if (r <= 24 && g <= 24 && b <= 80) kinds[i] = LINE; // Under the blue location circle.
    else if (high - low > 16) continue;
    else if (luma[i] >= 95 && luma[i] <= 130) kinds[i] = GRAY;
    else if (luma[i] > 130 && luma[i] <= 170) kinds[i] = LINE;
  }
  return { kinds, luma };
}

/**
 * Share of the circle's outline that has the dot color inside and something lighter outside,
 * in total and in the longest unbroken piece.
 */
function visibleOutline({ kinds, luma }, width, height, x, y, radius, kind) {
  const reach = Math.ceil(radius) + 3;
  if (x < reach || y < reach || x >= width - reach || y >= height - reach) return { score: 0, unbroken: 0 };
  const light = kind === BLACK ? 70 : 173;
  const at = (angle, r) =>
    Math.round(y + r * Math.sin(angle)) * width + Math.round(x + r * Math.cos(angle));
  const hits = [];
  let total = 0;
  for (const angle of ANGLES) {
    const hit = kinds[at(angle, radius - 2)] === kind &&
      (luma[at(angle, radius + 1)] >= light || luma[at(angle, radius + 2)] >= light);
    hits.push(hit);
    if (hit) total++;
    // Most positions are not dots: stop as soon as too much of the outline is missing.
    else if (hits.length - total > ANGLES.length * (1 - MIN_VISIBLE_COVERED)) return { score: 0, unbroken: 0 };
  }
  let run = 0, longest = 0;
  for (const hit of [...hits, ...hits]) { // Twice around, because a piece can cross angle 0.
    run = hit ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  return { score: total / ANGLES.length, unbroken: Math.min(longest, total) / ANGLES.length };
}

/** Whether the connected shape of the dot's color stays within the circle of the dot. */
function isSmallShape(kinds, width, { x, y, kind }, radius) {
  const fromCenter = (cell) => Math.hypot((cell % width) - x, Math.floor(cell / width) - y);
  // Skip thin strokes, because the outline of the covering icon touches the dot.
  const solid = (cell) => [-2, 0, 2].every((dy) =>
    [-2, 0, 2].every((dx) => kinds[cell + dy * width + dx] === kind)
  );
  // The center itself may be covered: start from the nearest solid pixel.
  let start = -1;
  for (let dy = -8; dy <= 8; dy++) {
    for (let dx = -8; dx <= 8; dx++) {
      const cell = (y + dy) * width + x + dx;
      if (solid(cell) && (start < 0 || fromCenter(cell) < fromCenter(start))) start = cell;
    }
  }
  if (start < 0) return false;
  const seen = new Set([start]);
  for (const cell of seen) {
    if (fromCenter(cell) > radius) return false;
    for (const next of [cell - 1, cell + 1, cell - width, cell + width]) {
      if (solid(next)) seen.add(next);
    }
  }
  return true;
}

function findDots(pixels, width, height, radius) {
  const candidates = [];
  for (const kind of [BLACK, GRAY]) {
    // An icon may cover the center, so also try pixels right next to the dot color.
    const near = new Uint8Array(width * height);
    for (let y = 4; y < height - 4; y++) {
      for (let x = 4; x < width - 4; x++) {
        if (pixels.kinds[y * width + x] !== kind) continue;
        for (const dy of [-4, 0, 4]) for (const dx of [-4, 0, 4]) near[(y + dy) * width + x + dx] = 1;
      }
    }
    for (let i = 0; i < near.length; i++) {
      if (!near[i]) continue;
      const x = i % width, y = (i - x) / width;
      const { score, unbroken } = visibleOutline(pixels, width, height, x, y, radius, kind);
      if (score >= MIN_VISIBLE || unbroken >= MIN_VISIBLE_COVERED) candidates.push({ x, y, kind, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const dots = [];
  for (const c of candidates) {
    const clash = dots.find((d) => Math.hypot(d.x - c.x, d.y - c.y) < radius * 1.2);
    if (!clash) dots.push({ ...c, peers: [c] });
    // Equally good neighbors: the middle of them is the best center.
    else if (c.score === clash.score && c.kind === clash.kind) clash.peers.push(c);
  }
  const real = dots.filter(
    (dot) => dot.score >= MIN_VISIBLE || isSmallShape(pixels.kinds, width, dot, radius)
  );
  const mean = (list, key) => list.reduce((sum, item) => sum + item[key], 0) / list.length;
  return real.map(({ peers, kind, score }) => ({ x: mean(peers, "x"), y: mean(peers, "y"), kind, score }));
}

/** Walking distance from one dot to every cell; following the route is cheaper than leaving it. */
function traceFrom(start, onRoute, columns, rows) {
  const cost = new Float32Array(columns * rows).fill(Infinity);
  const buckets = [[]];
  const push = (cell, value) => {
    if (value >= cost[cell]) return;
    cost[cell] = value;
    (buckets[Math.floor(value)] ??= []).push(cell);
  };
  push(Math.floor(start.y / CELL) * columns + Math.floor(start.x / CELL), 0);
  for (let b = 0; b < buckets.length; b++) {
    for (let n = 0; n < (buckets[b]?.length ?? 0); n++) {
      const cell = buckets[b][n];
      if (Math.floor(cost[cell]) < b) continue;
      const x = cell % columns, y = (cell - x) / columns;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= columns || ny >= rows) continue;
          const next = ny * columns + nx;
          push(next, cost[cell] + Math.hypot(dx, dy) * (onRoute[next] ? 1 : OFF_ROUTE_COST));
        }
      }
    }
    buckets[b] = undefined;
  }
  return (dot) => cost[Math.floor(dot.y / CELL) * columns + Math.floor(dot.x / CELL)] * CELL;
}

/** Drop round shapes far from the route, such as parts of the status bar. */
function keepRoute(dots, pixels, width, height) {
  // Label each connected route area, then link areas and dots that are close together.
  const { kinds } = pixels;
  const area = new Int32Array(width * height).fill(-1);
  const areas = [];
  for (let i = 0; i < kinds.length; i++) {
    if (kinds[i] === OTHER || area[i] >= 0) continue;
    const id = areas.length, stack = [i], cells = [];
    area[i] = id;
    while (stack.length) {
      const cell = stack.pop();
      cells.push(cell);
      const x = cell % width;
      for (const next of [x > 0 ? cell - 1 : -1, x < width - 1 ? cell + 1 : -1, cell - width, cell + width]) {
        if (next >= 0 && next < kinds.length && kinds[next] !== OTHER && area[next] < 0) {
          area[next] = id;
          stack.push(next);
        }
      }
    }
    areas.push(cells);
  }
  // Areas that touch a dot (across its thin outline) are pieces of the route.
  const pieces = dots.map((dot) => {
    const ids = new Set();
    for (const angle of ANGLES) {
      for (const r of [0, 6, 12, 16, 18]) {
        const x = Math.round(dot.x + r * Math.cos(angle)), y = Math.round(dot.y + r * Math.sin(angle));
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        const id = area[y * width + x];
        if (id >= 0 && areas[id].length >= 60) ids.add(id);
      }
    }
    const points = [[dot.x, dot.y]];
    for (const id of ids) {
      for (let n = 0; n < areas[id].length; n += 25) {
        const x = areas[id][n] % width;
        points.push([x, (areas[id][n] - x) / width]);
      }
    }
    return points;
  });
  const linked = (a, b) => a.some(([ax, ay]) => b.some(([bx, by]) => Math.hypot(ax - bx, ay - by) <= MAX_GAP));
  let best = [];
  const left = new Set(dots.keys());
  while (left.size) {
    const [first] = left;
    left.delete(first);
    const group = [first];
    for (const member of group) {
      for (const other of [...left]) {
        if (!linked(pieces[member], pieces[other])) continue;
        left.delete(other);
        group.push(other);
      }
    }
    if (group.length > best.length) best = group;
  }
  return best.map((i) => dots[i]);
}

/**
 * Return the stops in route order with their positions in the given image.
 *
 * `mine` is the index of the rider's own stop: the black dot next to the gray part of the
 * route. It is null when there is no gray part, and the order is then only a guess.
 */
function detectStops({ data, width, height }) {
  const pixels = classify(data, width * height);
  // Dots with a complete outline decide the size; the power keeps weak matches from adding up.
  let dots = [], bestScore = 0;
  for (const radius of RADII) {
    const found = findDots(pixels, width, height, radius);
    const score = found.reduce((sum, dot) => sum + dot.score ** 4, 0);
    if (score > bestScore) [dots, bestScore] = [found, score];
  }
  dots = keepRoute(dots, pixels, width, height);
  if (!dots.length) return { stops: [], mine: null };

  const columns = Math.ceil(width / CELL), rows = Math.ceil(height / CELL);
  const onRoute = new Uint8Array(columns * rows);
  for (let i = 0; i < pixels.kinds.length; i++) {
    if (pixels.kinds[i] === OTHER) continue;
    const x = i % width;
    onRoute[Math.floor((i - x) / width / CELL) * columns + Math.floor(x / CELL)] = 1;
  }

  const passed = dots.filter((dot) => dot.kind === GRAY);
  const ahead = dots.filter((dot) => dot.kind === BLACK);
  const closest = (list, distance) => list.reduce((a, b) => (distance(b) < distance(a) ? b : a));
  let own;
  if (passed.length && ahead.length) {
    const traces = passed.map((dot) => traceFrom(dot, onRoute, columns, rows));
    own = closest(ahead, (dot) => Math.min(...traces.map((distance) => distance(dot))));
  } else {
    own = closest(dots, (dot) => dot.y);
  }
  const distance = traceFrom(own, onRoute, columns, rows);
  const byDistance = (a, b) => distance(a) - distance(b);
  const ordered = own.kind === BLACK
    ? [...passed.sort(byDistance).reverse(), ...ahead.sort(byDistance)]
    : passed.sort(byDistance);
  return {
    stops: ordered.map(({ x, y }) => ({ x, y })),
    mine: passed.length && ahead.length ? ordered.indexOf(own) : null,
  };
}

/**
 * Work out where screenshot positions are on the map from two places marked on both.
 *
 * Both maps are north-up Mercator, so only one scale and a shift are unknown. `pairs` holds
 * two {shot, world} items with {x, y} points. Returns null if the two places do not line up.
 */
function alignScreenshot([a, b]) {
  const dx = b.shot.x - a.shot.x, dy = b.shot.y - a.shot.y;
  const wx = b.world.x - a.world.x, wy = b.world.y - a.world.y;
  const length = dx * dx + dy * dy;
  const scale = (wx * dx + wy * dy) / length;
  const mismatch = Math.hypot(wx - scale * dx, wy - scale * dy) / (Math.abs(scale) * Math.sqrt(length));
  if (!(scale > 0) || !(mismatch < 0.08)) return null;
  // Split the remaining error evenly between the two places.
  const shiftX = (a.world.x + b.world.x - scale * (a.shot.x + b.shot.x)) / 2;
  const shiftY = (a.world.y + b.world.y - scale * (a.shot.y + b.shot.y)) / 2;
  return ({ x, y }) => ({ x: scale * x + shiftX, y: scale * y + shiftY });
}

if (typeof module !== "undefined") module.exports = { DETECT_WIDTH, detectStops, alignScreenshot };

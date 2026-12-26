// The drawings below imitate the shuttle app. Real screenshots show where the rider lives,
// so they must not be added to the repository.
const test = require("node:test");
const assert = require("node:assert");
const { detectStops, alignScreenshot } = require("../src/shuttle_eta/static/detect.js");

const WIDTH = 920, HEIGHT = 1400;
const BLACK = [0, 0, 0], GRAY = [112, 117, 120], LINE = [155, 156, 158], WHITE = [255, 255, 255];
const LABEL = [28, 32, 38];

function drawing() {
  const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(246);
  const paint = (x0, y0, x1, y1, color, covers) => {
    for (let y = Math.floor(y0); y <= y1; y++) {
      for (let x = Math.floor(x0); x <= x1; x++) {
        if (covers(x, y)) data.set(color, (y * WIDTH + x) * 4);
      }
    }
  };
  const disc = (cx, cy, r, color) =>
    paint(cx - r, cy - r, cx + r, cy + r, color, (x, y) => Math.hypot(x - cx, y - cy) <= r);
  return {
    image: { data, width: WIDTH, height: HEIGHT },
    disc,
    box: (x0, y0, x1, y1, color) => paint(x0, y0, x1, y1, color, () => true),
    line(points, color) {
      for (let i = 1; i < points.length; i++) {
        const [[ax, ay], [bx, by]] = [points[i - 1], points[i]];
        const steps = Math.ceil(Math.hypot(bx - ax, by - ay));
        for (let s = 0; s <= steps; s++) disc(ax + ((bx - ax) * s) / steps, ay + ((by - ay) * s) / steps, 6.5, color);
      }
    },
    dot(x, y, color) {
      disc(x, y, 14.5, WHITE);
      disc(x, y, 13, color);
    },
  };
}

const PASSED = [[200, 150], [420, 220], [300, 400]];
const AHEAD = [[500, 600], [450, 800], [250, 1000], [520, 1150]];

function route() {
  const d = drawing();
  d.line([...PASSED, AHEAD[0]], LINE);
  d.line(AHEAD, BLACK);
  for (const [x, y] of PASSED) d.dot(x, y, GRAY);
  for (const [x, y] of AHEAD) d.dot(x, y, BLACK);
  return d;
}

function assertStops(actual, expected) {
  assert.equal(actual.length, expected.length, JSON.stringify(actual));
  actual.forEach((stop, i) => {
    const off = Math.hypot(stop.x - expected[i][0], stop.y - expected[i][1]);
    assert.ok(off <= 3, `stop ${i + 1} is ${off.toFixed(1)} px off`);
  });
}

test("finds all stops in route order and the rider's own stop", () => {
  const { stops, mine } = detectStops(route().image);
  assertStops(stops, [...PASSED, ...AHEAD]);
  assert.equal(mine, PASSED.length);
});

test("ignores labels, icons and the status bar, and finds a partly covered stop", () => {
  const d = route();
  d.box(400, 520, 600, 575, LABEL); // Label across the route.
  d.disc(535, 610, 36, BLACK); // Home icon over the right half of the own stop.
  d.disc(535, 610, 33.5, WHITE);
  d.box(514, 594, 556, 628, BLACK);
  d.disc(820, 60, 13, BLACK); // Round shape in the status bar.
  const { stops, mine } = detectStops(d.image);
  assertStops(stops, [...PASSED, ...AHEAD]);
  assert.equal(mine, PASSED.length);
});

test("does not guess the own stop without a gray part", () => {
  const d = drawing();
  d.line(AHEAD, BLACK);
  for (const [x, y] of AHEAD) d.dot(x, y, BLACK);
  const { stops, mine } = detectStops(d.image);
  assertStops(stops, AHEAD);
  assert.equal(mine, null);
});

test("finds nothing on an empty image", () => {
  assert.deepEqual(detectStops(drawing().image), { stops: [], mine: null });
});

test("aligns the screenshot from two places", () => {
  const world = ({ x, y }) => ({ x: 0.01 * x + 140, y: 0.01 * y + 90 });
  const pair = (x, y) => ({ shot: { x, y }, world: world({ x, y }) });
  const place = alignScreenshot([pair(100, 100), pair(700, 1200)])({ x: 400, y: 300 });
  assert.ok(Math.hypot(place.x - 144, place.y - 93) < 1e-9);
});

test("rejects two places that do not line up", () => {
  const a = { shot: { x: 0, y: 0 }, world: { x: 0, y: 0 } };
  assert.equal(alignScreenshot([a, { shot: { x: 500, y: 0 }, world: { x: 0, y: 5 } }]), null);
  assert.equal(alignScreenshot([a, { shot: { x: 500, y: 0 }, world: { x: -5, y: 0 } }]), null);
  assert.equal(alignScreenshot([a, { shot: { x: 500, y: 0 }, world: { x: 0, y: 0 } }]), null);
});

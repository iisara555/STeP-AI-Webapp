// The assistant's duck: poses and geometry, no DOM. One flat fill with no outline and no shading. It reads as solid
// because the eyes, bill and feet are placed on a round head and body and projected as those turn.

export type MascotActivity = 'idle' | 'greeting' | 'thinking' | 'working' | 'success' | 'sleep' | 'alert';

const REST = {
  /** Head centre and radius. */
  hx: 130,
  hy: 88,
  hr: 49,
  /** Body centre, radii and lean (degrees). */
  bx: 130,
  by: 168,
  rx: 84,
  ry: 59,
  lean: 0,
  /** How softly the head melts into the body. */
  blend: 46,
  /** Where the head looks (degrees): right, up, tipped. */
  yaw: 16,
  pitch: 0,
  roll: 0,
  /** Which way the body faces. */
  turn: 12,
  /** Wings: angle from hanging down, and how far they stick out. */
  leftWing: 8,
  rightWing: 8,
  wing: 24,
  /** Which foot is lifted, -1 to 1. */
  step: 0,
  /** 1 = lying down. */
  lie: 0,
  /** Whole duck: hop height and tilt. */
  y: 0,
  tilt: 0,
  /** 1 = the head stretches away on a long neck. */
  neck: 0,
};
export type DuckPose = typeof REST;
export const POSE_KEYS = Object.keys(REST) as (keyof DuckPose)[];

const FLOOR = 222;
const WING_Y = 146;
const WING_R = 13;
const sin = Math.sin;
const cos = Math.cos;
const rad = (degrees: number) => (degrees * Math.PI) / 180;
const mix = (from: number, to: number, by: number) => from + (to - from) * by;

/** The moment of each mood that says it best in one still picture. */
const STILL: Record<MascotActivity, number> = {
  idle: 0,
  greeting: 0.17,
  thinking: 0.4,
  working: 0.2,
  success: 0.62,
  sleep: 1.2,
  alert: 0.1,
};
/** These say something once and then settle. A flapping duck that never stops is noise beside the task list. */
const GESTURE: Partial<Record<MascotActivity, number>> = { greeting: 2.2, success: 2.6, alert: 1.4 };

/** Resting moods, and gestures that are over. At icon size the duck then holds still. */
export function isSettled(mood: MascotActivity, t: number) {
  return mood === 'idle' || mood === 'sleep' || t > (GESTURE[mood] ?? Infinity);
}

/** The pose a mood asks for `t` seconds after it began. `lookX`/`lookY` (-1 to 1) turn an idle head to the pointer. */
export function duckPose(mood: MascotActivity, t: number, lookX = 0, lookY = 0): DuckPose {
  const p = { ...REST };
  const breath = sin(t * 2.4);
  p.by -= breath * 1.2;
  p.hy -= breath * 2.2;
  p.rx += breath * 1.4;
  const over = t > (GESTURE[mood] ?? Infinity);
  switch (over && mood !== 'alert' ? 'idle' : mood) {
    case 'idle':
      p.yaw = lookX ? 24 * lookX : 14 + 12 * sin(t * 0.9);
      p.pitch = lookY ? -14 * lookY : 2 * sin(t * 1.3);
      break;
    case 'greeting':
      p.yaw = -16;
      p.roll = -9;
      p.hx = 122;
      p.rightWing = 128 + 16 * sin(t * 9);
      p.wing = 34;
      p.tilt = -4;
      break;
    case 'thinking':
      p.hx = 168;
      p.hy = 84 - breath * 2;
      p.hr = 46;
      p.bx = 116;
      p.rx = 72;
      p.by = 166;
      p.yaw = 24 + 3 * breath;
      p.pitch = 4;
      p.roll = 30;
      p.turn = 24;
      p.blend = 24;
      p.neck = 1;
      break;
    case 'working': {
      const beat = sin(t * 8);
      p.yaw = -26;
      p.pitch = -10;
      p.turn = -34;
      p.hx = 116 + beat * 3;
      p.hy = 96 + Math.abs(beat) * 3;
      p.tilt = -5 + beat * 5;
      p.step = beat;
      p.leftWing = 10;
      p.rightWing = 70 - 16 * beat;
      p.wing = 22;
      break;
    }
    case 'success': {
      const hop = (t % 1.3) / 1.3;
      const up = Math.max(0, 1 - ((hop - 0.5) / 0.34) ** 2);
      const land =
        Math.max(0, 1 - Math.abs(hop - 0.06) / 0.16) + Math.max(0, 1 - Math.abs(hop - 0.92) / 0.12);
      p.y = -34 * up;
      p.yaw = 0;
      p.pitch = 10;
      p.turn = 0;
      p.hy = 84 - 8 * up + 10 * land;
      p.by = 166 + 2 * land;
      p.rx = 80 - 8 * up + 8 * land;
      p.leftWing = p.rightWing = 30 + 100 * up;
      p.wing = 32;
      break;
    }
    case 'sleep': {
      const slow = sin(t * 1.3);
      p.lie = 1;
      p.hx = 64;
      p.hy = 180;
      p.hr = 42;
      p.bx = 166;
      p.by = 174 - slow * 2;
      p.rx = 70;
      p.ry = 50 + slow * 2;
      p.lean = -6;
      p.blend = 44;
      p.yaw = -20;
      p.pitch = -10;
      p.roll = -22;
      p.turn = 90;
      p.wing = 0;
      break;
    }
    case 'alert':
      p.hy = 68 + 2 * breath;
      p.hr = 46;
      p.by = 162;
      p.rx = 72;
      p.ry = 64;
      p.blend = 52;
      p.yaw = 0;
      p.turn = 0;
      p.pitch = 6;
      p.leftWing = p.rightWing = over ? 44 : 62 + 6 * sin(t * 14);
      p.wing = 30;
      break;
  }
  return p;
}

/** One still picture of a mood, for reduced motion and for an icon at rest. It stands on the floor. */
export const stillPose = (mood: MascotActivity): DuckPose => ({ ...duckPose(mood, STILL[mood]), y: 0 });

/** How an icon-size duck holds still once it has said its piece: an alert one stays standing tall. */
export function restPose(mood: MascotActivity): DuckPose {
  if (mood === 'alert') return { ...stillPose('alert'), leftWing: 44, rightWing: 44 };
  return stillPose(mood === 'sleep' ? 'sleep' : 'idle');
}

// Math.hypot is several times slower, and the outline asks for thousands of distances a frame.
const length = (x: number, y: number) => Math.sqrt(x * x + y * y);

type Point = [x: number, y: number];
type Ellipse = { x: number; y: number; rx: number; ry: number };
type Capsule = { x1: number; y1: number; x2: number; y2: number; r1: number; r2: number };

/** Smallest of two distances, rounded where they meet, so parts melt together. */
function meld(a: number, b: number, soft: number) {
  const h = Math.max(soft - Math.abs(a - b), 0) / soft;
  return Math.min(a, b) - h * h * soft * 0.25;
}
function toEllipse(x: number, y: number, e: Ellipse, angle = 0) {
  const c = cos(angle),
    s = sin(angle);
  const px = (x - e.x) * c + (y - e.y) * s;
  const py = -(x - e.x) * s + (y - e.y) * c;
  const near = length(px / e.rx, py / e.ry);
  const slope = length(px / e.rx ** 2, py / e.ry ** 2);
  return slope < 1e-6 ? -Math.min(e.rx, e.ry) : (near * (near - 1)) / slope;
}
function toCapsule(x: number, y: number, w: Capsule) {
  const bx = w.x2 - w.x1,
    by = w.y2 - w.y1;
  const along = ((x - w.x1) * bx + (y - w.y1) * by) / (bx * bx + by * by + 1e-6);
  const h = Math.max(0, Math.min(1, along));
  return length(x - w.x1 - bx * h, y - w.y1 - by * h) - mix(w.r1, w.r2, h);
}

const CELL = 5;
const COLUMNS = 52;
const ROWS = 47;
const ACROSS = COLUMNS + 1;
/** Cell corners inside the shape (1 top left, 2 top right, 4 bottom right, 8 bottom left) → sides the edge joins. */
const TOP = 0,
  RIGHT = 1,
  BOTTOM = 2,
  LEFT = 3;
const JOINS: [from: number, to: number][][] = [
  [],
  [[LEFT, TOP]],
  [[TOP, RIGHT]],
  [[LEFT, RIGHT]],
  [[RIGHT, BOTTOM]],
  [
    [LEFT, TOP],
    [RIGHT, BOTTOM],
  ],
  [[TOP, BOTTOM]],
  [[LEFT, BOTTOM]],
  [[BOTTOM, LEFT]],
  [[BOTTOM, TOP]],
  [
    [TOP, RIGHT],
    [BOTTOM, LEFT],
  ],
  [[BOTTOM, RIGHT]],
  [[RIGHT, LEFT]],
  [[RIGHT, TOP]],
  [[TOP, LEFT]],
  [],
];

/** Walk the zero line of a distance field and return it as one closed, evenly spaced loop. */
function trace(distance: (x: number, y: number) => number): Point[] {
  const field = new Float64Array(ACROSS * (ROWS + 1));
  for (let j = 0; j <= ROWS; j++)
    for (let i = 0; i <= COLUMNS; i++) field[j * ACROSS + i] = distance(i * CELL, j * CELL);
  const points = new Map<number, Point>();
  const next = new Map<number, number>();
  // A crossing is named by its corner and direction, so neighbouring cells share it.
  const crossing = (i: number, j: number, down: 0 | 1) => {
    const corner = j * ACROSS + i;
    const key = corner * 2 + down;
    if (!points.has(key)) {
      const a = field[corner],
        b = field[corner + (down ? ACROSS : 1)];
      const t = a / (a - b);
      points.set(key, down ? [i * CELL, (j + t) * CELL] : [(i + t) * CELL, j * CELL]);
    }
    return key;
  };
  const side = (i: number, j: number, which: number) =>
    which === TOP
      ? crossing(i, j, 0)
      : which === RIGHT
        ? crossing(i + 1, j, 1)
        : which === BOTTOM
          ? crossing(i, j + 1, 0)
          : crossing(i, j, 1);
  for (let j = 0; j < ROWS; j++)
    for (let i = 0; i < COLUMNS; i++) {
      const at = j * ACROSS + i;
      const inside =
        Number(field[at] < 0) |
        (Number(field[at + 1] < 0) << 1) |
        (Number(field[at + ACROSS + 1] < 0) << 2) |
        (Number(field[at + ACROSS] < 0) << 3);
      for (const [from, to] of JOINS[inside]) next.set(side(i, j, from), side(i, j, to));
    }
  let loop: Point[] = [];
  for (const start of next.keys()) {
    const found: Point[] = [];
    for (let key: number | undefined = start; key !== undefined && next.has(key);) {
      found.push(points.get(key)!);
      const following: number = next.get(key)!;
      next.delete(key);
      key = following;
    }
    if (found.length > loop.length) loop = found;
  }
  return evenly(loop, 56);
}

function evenly(loop: Point[], count: number): Point[] {
  const after = (i: number) => loop[(i + 1) % loop.length];
  const lengths = loop.map((a, i) => length(after(i)[0] - a[0], after(i)[1] - a[1]));
  const total = lengths.reduce((sum, part) => sum + part, 0);
  const out: Point[] = [];
  let i = 0,
    passed = 0;
  for (let n = 0; n < count && loop.length; n++) {
    const target = (total * n) / count;
    while (i < loop.length - 1 && passed + lengths[i] < target) passed += lengths[i++];
    const t = Math.min(1, (target - passed) / (lengths[i] || 1));
    out.push([mix(loop[i][0], after(i)[0], t), mix(loop[i][1], after(i)[1], t)]);
  }
  return out;
}

const n1 = (value: number) => value.toFixed(1);

/** A smooth closed curve through the points. */
function curve(points: Point[]) {
  const at = (i: number) => points[(i + points.length) % points.length];
  let d = `M${n1(points[0][0])} ${n1(points[0][1])}`;
  for (let i = 0; i < points.length; i++) {
    const [a, b, c, e] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    d +=
      'C' +
      [
        b[0] + (c[0] - a[0]) / 6,
        b[1] + (c[1] - a[1]) / 6,
        c[0] - (e[0] - b[0]) / 6,
        c[1] - (e[1] - b[1]) / 6,
        c[0],
        c[1],
      ]
        .map(n1)
        .join(' ');
  }
  return d + 'Z';
}

/** The rounded shape that wraps a few ellipses, turned by `angle` about the head centre. */
function wrap(parts: Ellipse[], angle: number, cx: number, cy: number) {
  const points: Point[] = parts.flatMap((e) =>
    Array.from({ length: 28 }, (_, i): Point => {
      const a = (i / 28) * Math.PI * 2;
      return [e.x + cos(a) * e.rx, e.y + sin(a) * e.ry];
    }),
  );
  points.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const turn = (o: Point, p: Point, q: Point) =>
    (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const half = (sorted: Point[]) => {
    const hull: Point[] = [];
    for (const point of sorted) {
      while (hull.length > 1 && turn(hull[hull.length - 2], hull[hull.length - 1], point) <= 0) hull.pop();
      hull.push(point);
    }
    return hull.slice(0, -1);
  };
  const c = cos(angle),
    s = sin(angle);
  const hull = [...half(points), ...half(points.reverse())];
  return `M${hull.map(([x, y]) => `${n1(cx + x * c - y * s)} ${n1(cy + x * s + y * c)}`).join('L')}Z`;
}

export type DuckFoot = Ellipse & { angle: number; front: boolean };
export type DuckFrame = {
  body: string;
  bill: string;
  /** Always two round dots of `eyeRadius`: the owner's rule is one eye for every mood. */
  eyes: [Point, Point];
  eyeRadius: number;
  feet: [DuckFoot, DuckFoot];
  shadow: { x: number; rx: number };
};

/** Turn a pose into the shapes to draw, in a 260-wide box with the floor at y 222. */
export function duckFrame(p: DuckPose, compact: boolean): DuckFrame {
  const facing = rad(p.turn);
  const upright = 1 - p.lie;
  const head: Ellipse = { x: p.hx, y: p.hy, rx: p.hr, ry: p.hr * 0.98 };
  const trunk: Ellipse = { x: p.bx, y: p.by, rx: p.rx, ry: p.ry };
  const limbs: { shape: Capsule; soft: number }[] = [];
  if (p.neck > 0.05)
    limbs.push({
      shape: { x1: p.bx - 22, y1: 140, x2: p.hx - 34, y2: p.hy - 2, r1: 40 * p.neck, r2: 38 * p.neck },
      soft: 30,
    });
  // Wings are joined at the sides, so they slide round the body as it turns.
  if (p.wing > 1)
    for (const side of [-1, 1]) {
      const angle = rad(side < 0 ? p.leftWing : p.rightWing);
      const x = p.bx + cos(facing) * side * p.rx * 0.72;
      const reach = p.wing + 10;
      limbs.push({
        shape: {
          x1: x,
          y1: WING_Y,
          x2: x + side * sin(angle) * reach,
          y2: WING_Y + cos(angle) * reach - 4,
          r1: WING_R,
          r2: WING_R - 1,
        },
        soft: 14,
      });
    }
  if (upright > 0.1)
    limbs.push({
      shape: {
        x1: p.bx - sin(facing) * p.rx * 0.5,
        y1: 186,
        x2: p.bx - sin(facing) * (p.rx + 20),
        y2: 172,
        r1: 20 * upright,
        r2: 9 * upright,
      },
      soft: 22,
    });
  const lean = rad(p.lean);
  const body = curve(
    trace((x, y) => {
      let d = meld(toEllipse(x, y, head), toEllipse(x, y, trunk, lean), p.blend);
      for (const { shape, soft } of limbs) d = meld(d, toCapsule(x, y, shape), soft);
      // Flat where it sits on the floor, with soft corners.
      return -meld(-d, FLOOR - y, 26);
    }),
  );

  // A point on the round head, `out` radii from its centre, before the head tips.
  const onHead = (yaw: number, pitch: number, out: number) => {
    const a = rad(p.yaw + yaw),
      e = rad(p.pitch + pitch);
    return {
      x: sin(a) * cos(e) * p.hr * out,
      y: -sin(e) * p.hr * out,
      toward: Math.max(0, cos(a) * cos(e)),
    };
  };
  const tip = rad(p.roll);
  const eye = (yaw: number): Point => {
    const q = onHead(yaw, 6, 0.87);
    return [p.hx + q.x * cos(tip) - q.y * sin(tip), p.hy + q.x * sin(tip) + q.y * cos(tip)];
  };
  // The bill is wide on the face and comes to a tip that stands out in front of it.
  const wide = compact ? 1.22 : 1;
  const billPart = (yaw: number, pitch: number, out: number, r: number): Ellipse => {
    const q = onHead(yaw * wide, pitch, out);
    return { x: q.x, y: q.y, rx: r * wide * (0.8 + 0.2 * q.toward), ry: r * wide };
  };
  const bill = wrap(
    [
      billPart(0, 2, 0.98, 8),
      billPart(-11, -11, 0.95, 9),
      billPart(11, -11, 0.95, 9),
      billPart(-3, -13, 1.24, 9.5),
      billPart(3, -13, 1.24, 9.5),
    ],
    tip,
    p.hx,
    p.hy,
  );

  // Feet stand round the front of the body: the nearer one is lower and bigger. Lying down they stick out behind.
  const footSize = compact ? 1.2 : 1;
  const foot = (index: 0 | 1): DuckFoot => {
    const angle = rad(p.turn * upright + (index ? 38 : -38));
    const near = cos(angle);
    const lift = Math.max(0, (index ? -1 : 1) * p.step) * 12;
    return {
      x: mix(p.bx + sin(angle) * p.rx * 0.82, p.bx + p.rx + index, p.lie),
      y: mix(211 + near * 8 - lift, index ? 200 : 154, p.lie),
      rx: mix((13 + 4.5 * near) * footSize, 9.5, p.lie),
      ry: mix((8 + 3 * near) * footSize, 14, p.lie),
      angle: mix(0, index ? -6 : 14, p.lie),
      front: p.lie <= 0.5 && near >= 0,
    };
  };
  return {
    body,
    bill,
    eyes: [eye(-40), eye(40)],
    eyeRadius: compact ? 9.5 : 7.4,
    feet: [foot(0), foot(1)],
    shadow: { x: mix(p.bx, 134, p.lie), rx: (p.rx + 6 + 32 * p.lie) * Math.max(0.5, 1 + p.y / 90) },
  };
}

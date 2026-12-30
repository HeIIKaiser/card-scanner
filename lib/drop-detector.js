// Decides when a new card has landed. Feed it small greyscale frames of the
// tray. It has no browser dependencies, so it can be tested on its own.
//
// Events returned by push():
//   "ready"     first still picture after start (the tray before any card)
//   "moving"    something started to move
//   "card"      movement stopped and the picture is different
//   "unchanged" movement stopped but the picture is practically the same:
//               a hand passed by, or an identical card landed exactly in place
//
// "covered" then says whether something passed in front of the camera during
// the last movement. A shaking phone or slide only shifts the picture, so every
// frame still looks like the picture before or after it.

export class DropDetector {
  constructor({ moveLevel = 5, stillLevel = 2.2, stillMs = 260, changeLevel = 2.6, coverLevel = 0.75, width = 48 } = {}) {
    Object.assign(this, { moveLevel, stillLevel, stillMs, changeLevel, coverLevel, width });
    this.reset();
  }

  reset() {
    this.previous = null;
    this.still = null;
    this.covered = false;
    this.settled = false;
    this.frames = [];
    this.reference = null;
    this.moving = false;
    this.stillSince = null;
  }

  push(frame, now) {
    const current = withoutBrightness(frame);
    const step = this.previous ? difference(current, this.previous) : Infinity;
    this.previous = current;

    if (step > this.stillLevel && this.still) {
      if (this.settled) this.frames = []; // a new movement starts
      this.settled = false;
      this.frames.push(halve(current, this.width));
      if (this.frames.length > 60) this.frames.shift();
    }
    if (step > this.moveLevel) {
      this.stillSince = null;
      if (!this.moving && this.reference) {
        this.moving = true;
        return "moving";
      }
      return null;
    }
    if (step > this.stillLevel) {
      this.stillSince = null;
      return null;
    }
    this.stillSince ??= now;
    if (now - this.stillSince < this.stillMs) return null;
    if (!this.settled) {
      this.settled = true;
      const before = this.still;
      const after = halve(current, this.width);
      const passed = (frame) => hidden(before, frame) > this.coverLevel && hidden(after, frame) > this.coverLevel;
      this.covered = Boolean(before) && this.frames.some(passed);
      this.still = after;
      this.frames = [];
    }

    if (!this.reference) {
      this.reference = current;
      return "ready";
    }
    const changed = difference(current, this.reference) > this.changeLevel;
    if (!this.moving && !changed) return null;
    this.moving = false;
    if (!changed) return "unchanged";
    this.reference = current;
    return "card";
  }
}

// Cameras adjust exposure when a bright card lands; remove the overall level.
function withoutBrightness(frame) {
  let sum = 0;
  for (const value of frame) sum += value;
  const mean = sum / frame.length;
  return Float32Array.from(frame, (value) => value - mean);
}

function difference(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

function halve(frame, width) {
  const w = width >> 1;
  const h = Math.floor(frame.length / width) >> 1;
  const data = new Float32Array(w * h);
  for (let y = 0; y < h * 2; y += 1) for (let x = 0; x < w * 2; x += 1) data[(y >> 1) * w + (x >> 1)] += frame[y * width + x] / 4;
  return { data, w, h };
}

// Lines the two pictures up as well as a shift allows and returns how much the
// worst part still differs. In replays made from photos of real cards, shaking
// gave up to 0.75 and a card in the air 1.26 or more.
const REACH = 3;
function hidden(a, b) {
  const columns = a.w - 2 * REACH;
  const rows = a.h - 2 * REACH;
  const cut = (picture, dx, dy) => {
    const part = new Float32Array(columns * rows);
    let sum = 0;
    let squares = 0;
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < columns; x += 1) {
        const v = picture.data[(y + REACH + dy) * picture.w + x + REACH + dx];
        part[y * columns + x] = v;
        sum += v;
        squares += v * v;
      }
    }
    const mean = sum / part.length;
    const spread = Math.sqrt(Math.max(1e-6, squares / part.length - mean * mean));
    return part.map((v) => (v - mean) / spread);
  };
  const before = cut(a, 0, 0);
  let best;
  let bestScore = -Infinity;
  for (let dy = -REACH; dy <= REACH; dy += 1) {
    for (let dx = -REACH; dx <= REACH; dx += 1) {
      const part = cut(b, dx, dy);
      let score = 0;
      for (let i = 0; i < part.length; i += 1) score += part[i] * before[i];
      if (score > bestScore) { bestScore = score; best = part; }
    }
  }
  let worst = 0;
  for (let top = 0; top + 5 <= rows; top += 5) {
    for (let left = 0; left + 6 <= columns; left += 6) {
      let sum = 0;
      for (let y = top; y < top + 5; y += 1) for (let x = left; x < left + 6; x += 1) sum += Math.abs(best[y * columns + x] - before[y * columns + x]);
      worst = Math.max(worst, sum / 30);
    }
  }
  return worst;
}

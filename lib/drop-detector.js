// Decides when a new card has landed. Feed it small greyscale frames of the
// tray. It has no browser dependencies, so it can be tested on its own.
//
// Events returned by push():
//   "ready"     first still picture after start (the tray before any card)
//   "moving"    something started to move
//   "card"      movement stopped and the picture is different
//   "unchanged" movement stopped but the picture is practically the same:
//               a hand passed by, or an identical card landed exactly in place

export class DropDetector {
  constructor({ moveLevel = 5, stillLevel = 2.2, stillMs = 260, changeLevel = 2.6 } = {}) {
    Object.assign(this, { moveLevel, stillLevel, stillMs, changeLevel });
    this.reset();
  }

  reset() {
    this.previous = null;
    this.reference = null;
    this.moving = false;
    this.stillSince = null;
  }

  push(frame, now) {
    const current = withoutBrightness(frame);
    const step = this.previous ? difference(current, this.previous) : Infinity;
    this.previous = current;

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

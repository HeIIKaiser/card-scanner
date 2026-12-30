// Tells "the camera moved over the card that was already there" apart from
// "another copy of the same card landed on top". The two photos are lined up by
// the picture on the card. If the pile and tray around it then line up as well,
// it is the same card; if they have shifted, a new card lies on top of them.
// No browser dependencies, so it can be tested on its own.

const HALF = 7; // patches are 15 x 15 pixels

// grey: brightness 0..255, width x height. Returns a picture of edges and
// detail that hardly depends on the light.
export function prepare(grey, width, height) {
  const log = Float32Array.from(grey, (v) => Math.log(v + 6));
  const mean = blur(log, width, height, 6);
  const detail = log.map((v, i) => v - mean[i]);
  const spread = blur(detail.map((v) => v * v), width, height, 6);
  return { width, height, data: detail.map((v, i) => v / Math.sqrt(spread[i] + 0.004)), spread };
}

// Compares two prepared pictures of the same kind of card. margin is how many
// pixels around the card they show. Returns { aligned, checked, moved }: the
// patches around the card that show something, and how many of those shifted.
export function compare(before, after, margin = 0) {
  const { width, height } = after;
  const left = margin + (width - 2 * margin) * 0.14;
  const top = margin + (height - 2 * margin) * 0.1;
  const pairs = [];
  for (let row = 0; row < 9; row += 1) {
    for (let column = 0; column < 6; column += 1) {
      const x = Math.round(left + ((width - 2 * left) * column) / 5);
      const y = Math.round(top + ((height - 2 * top) * row) / 8);
      if (after.spread[y * width + x] < 0.0015) continue;
      const coarse = seek(after, x, y, before, x, y, 24, 2);
      const fine = seek(after, x, y, before, coarse.x, coarse.y, 2, 1);
      if (fine.score > 0.6) pairs.push([x, y, fine.x, fine.y]);
    }
  }
  const map = fit(pairs);
  if (!map) return { aligned: 0, checked: 0, moved: 0 };

  let checked = 0;
  let moved = 0;
  const insetX = margin + (width - 2 * margin) * 0.09;
  const insetY = margin + (height - 2 * margin) * 0.065;
  for (let y = HALF + 1; y < height - HALF - 1; y += 8) {
    for (let x = HALF + 1; x < width - HALF - 1; x += 8) {
      if (x > insetX && x < width - insetX && y > insetY && y < height - insetY) continue;
      const [u, v] = project(map, x, y).map(Math.round);
      if (u < HALF + 4 || v < HALF + 4 || u >= width - HALF - 4 || v >= height - HALF - 4) continue;
      if (Math.max(after.spread[y * width + x], before.spread[v * width + u]) < 0.01) continue;
      checked += 1;
      if (seek(after, x, y, before, u, v, 3, 1).score < 0.5) moved += 1;
    }
  }
  return { aligned: map.inliers, checked, moved };
}

function seek(a, ax, ay, b, bx, by, reach, step) {
  const best = { score: -1, x: bx, y: by };
  const w = a.width;
  for (let dy = -reach; dy <= reach; dy += step) {
    for (let dx = -reach; dx <= reach; dx += step) {
      const x = bx + dx;
      const y = by + dy;
      if (x < HALF || y < HALF || x >= b.width - HALF || y >= b.height - HALF) continue;
      if (ax < HALF || ay < HALF || ax >= w - HALF || ay >= a.height - HALF) continue;
      let sa = 0, sb = 0, aa = 0, bb = 0, ab = 0, n = 0;
      for (let j = -HALF; j <= HALF; j += step) {
        for (let i = -HALF; i <= HALF; i += step) {
          const p = a.data[(ay + j) * w + ax + i];
          const q = b.data[(y + j) * b.width + x + i];
          sa += p; sb += q; aa += p * p; bb += q * q; ab += p * q; n += 1;
        }
      }
      const score = (ab - (sa * sb) / n) / Math.sqrt((aa - (sa * sa) / n) * (bb - (sb * sb) / n) + 1e-6);
      if (score > best.score) Object.assign(best, { score, x, y });
    }
  }
  return best;
}

// Best projective map through the pairs, ignoring pairs that disagree.
function fit(pairs) {
  if (pairs.length < 8) return null;
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let best = [];
  for (let round = 0; round < 300; round += 1) {
    const map = solve([0, 1, 2].map(() => pairs[Math.floor(random() * pairs.length)]), false);
    if (!map) continue;
    const inliers = near(map, pairs, 4);
    if (inliers.length > best.length) best = inliers;
  }
  if (best.length < 8) return null;
  let map = solve(best, false);
  for (const limit of [3, 2, 2]) {
    if (!map) return null;
    best = near(map, pairs, limit);
    if (best.length < 8) return null;
    map = solve(best, best.length >= 12);
  }
  return map && Object.assign(map, { inliers: best.length });
}

const near = (map, pairs, limit) => pairs.filter(([x, y, u, v]) => {
  const [pu, pv] = project(map, x, y);
  return Math.hypot(pu - u, pv - v) < limit;
});

function project(m, x, y) {
  const d = m[6] * x + m[7] * y + 1;
  return [(m[0] * x + m[1] * y + m[2]) / d, (m[3] * x + m[4] * y + m[5]) / d];
}

// Least squares; six unknowns, or eight with perspective.
function solve(pairs, perspective) {
  const size = perspective ? 8 : 6;
  const rows = Array.from({ length: size }, () => new Float64Array(size + 1));
  const S = 200; // keeps the numbers near 1
  for (const [x0, y0, u0, v0] of pairs) {
    const [x, y, u, v] = [x0 / S, y0 / S, u0 / S, v0 / S];
    for (const line of [[x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]]) {
      if (!perspective) line.splice(6, 2);
      for (let r = 0; r < size; r += 1) for (let c = 0; c <= size; c += 1) rows[r][c] += line[r] * line[c];
    }
  }
  for (let c = 0; c < size; c += 1) {
    let pivot = c;
    for (let r = c + 1; r < size; r += 1) if (Math.abs(rows[r][c]) > Math.abs(rows[pivot][c])) pivot = r;
    if (Math.abs(rows[pivot][c]) < 1e-7) return null;
    [rows[c], rows[pivot]] = [rows[pivot], rows[c]];
    for (let r = 0; r < size; r += 1) {
      if (r === c) continue;
      const factor = rows[r][c] / rows[c][c];
      for (let k = c; k <= size; k += 1) rows[r][k] -= factor * rows[c][k];
    }
  }
  const m = rows.map((row, i) => row[size] / row[i]);
  if (!perspective) m.push(0, 0);
  return [m[0], m[1], m[2] * S, m[3], m[4], m[5] * S, m[6] / S, m[7] / S];
}

function blur(source, width, height, radius) {
  const pass = (from, stride, length, lines, jump) => {
    const to = new Float32Array(from.length);
    for (let line = 0; line < lines; line += 1) {
      const start = line * jump;
      let sum = 0;
      let count = 0;
      for (let i = 0; i < Math.min(radius, length); i += 1) { sum += from[start + i * stride]; count += 1; }
      for (let i = 0; i < length; i += 1) {
        if (i + radius < length) { sum += from[start + (i + radius) * stride]; count += 1; }
        if (i - radius - 1 >= 0) { sum -= from[start + (i - radius - 1) * stride]; count -= 1; }
        to[start + i * stride] = sum / count;
      }
    }
    return to;
  };
  return pass(pass(source, 1, width, height, width), width, height, width, 1);
}

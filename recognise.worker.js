// Finds the card in a photo, straightens it and looks it up in the catalog.
// Adapted from CollectorVision's scanner.worker.mjs (AGPL-3.0).
//
// in:  { type: "load", game } · { type: "identify", id, bitmap, set, mode, covered } · { type: "find", id, text } · { type: "sets", text } · { type: "undo", number }
// out: progress · ready · identified · found · setsFound · error

import * as ort from "./vendor/ort.wasm.min.js";
import { BrowserCatalogV2 } from "./lib/catalog-v2.js";
import { compare, prepare } from "./lib/same-card.js";

const DETECT = 384;
const EMBED = 448;
const PHOTO_W = 500;
const PHOTO_H = 698;
const MIN_SHARPNESS = 0.02;
// Set from a test run with real cards. Two photos of one kind of card scored 0.78
// or more against each other, two different cards 0.70 or less.
const SAME_KIND = 0.74;
const MOVED = 0.055; // share of the surroundings that shifted: 0.07 or more for a new copy, 0.03 or less otherwise
const POOR = 0.5; // best match below this: take another photo
const FLAT = 5.5; // an empty dark tray has less contrast than this, cards had 7.9 or more
const PLAIN = 0.15; // the same relative to its brightness: a lit tray had 0.09, cards 0.21 or more
const LOOK = { width: 282, height: 381, margin: 16 }; // small picture used to compare photos
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

// The .mjs file is renamed to .js because some web hosts serve .mjs with a type browsers refuse.
ort.env.wasm.wasmPaths = {
  mjs: new URL("./vendor/ort-wasm-simd-threaded.js", import.meta.url).href,
  wasm: new URL("./vendor/ort-wasm-simd-threaded.wasm", import.meta.url).href,
};
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(navigator.hardwareConcurrency || 1, 4) : 1;

let detector;
let embedder;
let catalog;
const half = Float32Array.from({ length: 65536 }, (_, v) => {
  const sign = v & 0x8000 ? -1 : 1;
  const exponent = (v >>> 10) & 31;
  const fraction = (v & 1023) / 1024;
  return exponent ? sign * 2 ** (exponent - 15) * (1 + fraction) : sign * 2 ** -14 * fraction;
});

// Messages are handled strictly one after another.
let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(() => handle(data)).catch((error) => {
    self.postMessage({ type: "error", request: data.type, id: data.id, message: error?.message ?? String(error) });
  });
};

async function handle(data) {
  if (data.type === "load") {
    self.postMessage({ type: "progress", text: "Loading the card reader" });
    detector ??= await session("models/cornelius.onnx");
    embedder ??= await session("models/milo.onnx");
    if (catalog?.game !== data.game) {
      catalog = null;
      self.postMessage({ type: "progress", text: "Loading the card list. The first time takes a while." });
      catalog = await loadCatalog(data.game);
    }
    self.postMessage({ type: "ready", game: data.game, cards: catalog.cards.length });
  } else if (data.type === "identify") {
    self.postMessage({ type: "identified", id: data.id, ...(await identify(data.bitmap, data.set, data.mode, data.covered, data.id)) });
  } else if (data.type === "undo") {
    undo(data.number);
  } else if (data.type === "sets") {
    self.postMessage({ type: "setsFound", sets: findSets(data.text) });
  } else if (data.type === "find") {
    self.postMessage({ type: "found", id: data.id, cards: find(data.text) });
  }
}

async function session(path) {
  const response = await fetch(new URL(path, import.meta.url));
  if (!response.ok) throw new Error(`Could not load ${path}`);
  return ort.InferenceSession.create(await response.arrayBuffer(), { executionProviders: ["wasm"] });
}

async function loadCatalog(game) {
  const source = await BrowserCatalogV2.forGame(game);
  return {
    game,
    embeddings: source.embeddings,
    size: source.dimension,
    cards: source.records.map(({ id, name, metadata }) => ({
      id,
      name,
      set: metadata?.set_name ?? metadata?.set ?? "",
      code: metadata?.set_name ? metadata.set : "",
      number: metadata?.collector_number ?? "",
      rarity: metadata?.rarity ?? "",
    })),
  };
}

// Photos of the card that was counted last (or of the tray at the start), newest
// first. A new photo that shows the same thing is not another card.
let seen = [];
let seenNumber = null; // the photo in which that card was counted
let provisional = false; // that card was hard to read
let below = []; // the same for the cards counted before it, newest last
let undone = []; // cards the person took back since the last count

// The person took back a counted card. It may still be on top, may be dropped
// again, or may be lifted off so that the card below it shows.
function undo(number) {
  if (seen.length && seenNumber === number) {
    undone.push({ seen, provisional });
    ({ seen, seenNumber, provisional } = below.pop() ?? { seen: [], seenNumber: null, provisional: false });
  } else below = below.filter((card) => card.seenNumber !== number);
}

function onTop(looks, number, unclear) {
  if (seen.length) below = [...below, { seen, seenNumber, provisional }].slice(-20);
  seen = looks;
  seenNumber = number;
  provisional = unclear;
  undone = [];
}

function atStart(looks) {
  below = [];
  undone = [];
  seen = looks;
  seenNumber = null;
  provisional = false;
}

// mode: "tray"  remember what is there, count nothing
//       "drop"  something may have landed
//       "force" the person asked for this photo: always count it
// covered: whether something passed in front of the camera before this photo.
// The result's kind is "new", "same", "none" (no card) or "tray". With "same", unsure means
// that it may be another copy after all. poor asks for another photo.
async function identify(bitmap, set, mode, covered, number) {
  const started = performance.now();
  const frame = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = frame.getContext("2d", { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0);
  bitmap.close();

  const corners = await findCard(frame);
  if (!corners) {
    if (mode === "tray") atStart([]);
    if (mode !== "force") return { kind: mode === "tray" ? "tray" : "none" };
    const photo = await jpeg(frame, Math.min(1, 800 / Math.max(frame.width, frame.height)));
    onTop([], number, false);
    return { kind: "new", found: false, matches: [], photo, ms: Math.round(performance.now() - started) };
  }
  const pixels = context.getImageData(0, 0, frame.width, frame.height);
  const crop = straighten(pixels, corners, EMBED, EMBED);
  const uprightCode = await embed(crop, false);
  const turnedCode = await embed(crop, true);
  let upright = search(uprightCode);
  let turned = search(turnedCode);
  const flip = (turned[0]?.score ?? -1) > (upright[0]?.score ?? -1);
  const score = Math.max(upright[0]?.score ?? -1, turned[0]?.score ?? -1);
  const best = (flip ? turned : upright)[0]?.id;
  const look = { best, code: uprightCode, turnedCode, ...smallPicture(pixels, corners) };
  if (mode === "tray") {
    atStart([look]);
    return { kind: "tray" };
  }
  let kind = "new";
  let unsure = false;
  if (mode !== "force") {
    if ((look.contrast < FLAT || look.contrast < PLAIN * look.brightness) && score < 0.55) return { kind: "none" };
    // The card that was taken back is still there: leave it out. If it is dropped
    // again, something falls past the camera and it counts.
    if (!covered && undone.some((card) => card.provisional || card.seen.some((old) => sameKind(old, look, covered)))) return { kind: "none", quiet: true };
    // Another copy has to fall past the camera and shift against the pile below it.
    // A shaking phone or slide does only one of the two, so then the page asks.
    const alike = seen.filter((old) => sameKind(old, look, covered));
    if (alike.length) {
      const shifted = alike.every((old) => hasShifted(old, look));
      // Lifting a card off also moves the pile, so after an undo this only asks.
      if (!(shifted && covered) || undone.length) kind = "same";
      unsure = shifted || covered;
    }
    // A second look at a card that was hard to read the first time.
    if (kind === "new" && !covered && provisional && seen.length) kind = "same";
  }
  if (kind === "same") seen = [look, ...seen].slice(0, 4);
  else onTop([look], number, score < POOR);
  if (score >= POOR) provisional = false;
  // With a set chosen, offer only its cards, but report a better match elsewhere.
  let outside = null;
  if (set) {
    const [best] = flip ? turned : upright;
    if (best && !inSet(best, set)) outside = best;
    upright = flip ? [] : search(uprightCode, set);
    turned = flip ? search(turnedCode, set) : [];
  }
  const straight = straighten(pixels, flip ? [corners[2], corners[3], corners[0], corners[1]] : corners, PHOTO_W, PHOTO_H);
  return {
    kind,
    unsure,
    poor: kind === "new" && provisional,
    found: true,
    matches: flip ? turned : upright,
    outside,
    photo: await jpeg(straight, 1),
    ms: Math.round(performance.now() - started),
  };
}

const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);

function sameKind(old, look, covered) {
  const alike = dot(old.code, look.code);
  // Reflections move when the slide shakes, so ask for less if nothing fell past.
  const enough = covered || old.best !== look.best ? SAME_KIND : 0.6;
  return alike >= enough && dot(old.code, look.turnedCode) <= alike;
}

function hasShifted(old, look) {
  const there = compare(old.picture, look.picture, LOOK.margin);
  const back = compare(look.picture, old.picture, LOOK.margin);
  const checked = there.checked + back.checked;
  return checked > 0 && (there.moved + back.moved) / checked >= MOVED;
}

// The card and a little of what surrounds it, in grey.
function smallPicture(pixels, corners) {
  const { width, height, margin } = LOOK;
  const cx = corners.reduce((n, p) => n + p[0], 0) / 4;
  const cy = corners.reduce((n, p) => n + p[1], 0) / 4;
  const wider = 1 + (2 * margin) / (width - 2 * margin);
  const taller = 1 + (2 * margin) / (height - 2 * margin);
  const grow = (wider + taller) / 2;
  const around = corners.map(([x, y]) => [cx + (x - cx) * grow, cy + (y - cy) * grow]);
  const { data } = straighten(pixels, around, width * 2, height * 2).getContext("2d").getImageData(0, 0, width * 2, height * 2);
  const grey = new Float32Array(width * height);
  for (let y = 0; y < height * 2; y += 1) {
    for (let x = 0; x < width * 2; x += 1) {
      const i = (y * width * 2 + x) * 4;
      grey[(y >> 1) * width + (x >> 1)] += (data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11) / 4;
    }
  }
  let n = 0, sum = 0, squares = 0;
  for (let y = Math.round(height * 0.21); y < height * 0.79; y += 1) {
    for (let x = Math.round(width * 0.2); x < width * 0.8; x += 1) {
      const v = grey[y * width + x];
      n += 1; sum += v; squares += v * v;
    }
  }
  return { picture: prepare(grey, width, height), brightness: sum / n, contrast: Math.sqrt(Math.max(0, squares / n - (sum / n) ** 2)) };
}

function tensor(canvas, size) {
  const { data } = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, size, size);
  const plane = size * size;
  const values = new Float32Array(plane * 3);
  for (let i = 0; i < plane; i += 1) {
    for (let c = 0; c < 3; c += 1) values[plane * c + i] = (data[i * 4 + c] / 255 - MEAN[c]) / STD[c];
  }
  return new ort.Tensor("float32", values, [1, 3, size, size]);
}

async function findCard(frame) {
  const small = new OffscreenCanvas(DETECT, DETECT);
  small.getContext("2d", { willReadFrequently: true }).drawImage(frame, 0, 0, DETECT, DETECT);
  const output = await detector.run({ [detector.inputNames[0]]: tensor(small, DETECT) });
  const [cornerName, presenceName, sharpnessName] = detector.outputNames;
  const sharpness = output[sharpnessName]?.data[0] ?? 1 / (1 + Math.exp(-output[presenceName].data[0]));
  if (sharpness < MIN_SHARPNESS) return null;
  const raw = output[cornerName].data;
  const points = [0, 2, 4, 6].map((i) => [clamp(raw[i]) * frame.width, clamp(raw[i + 1]) * frame.height]);
  return orderCorners(points, frame.width * frame.height);
}

const clamp = (value) => Math.min(Math.max(value, 0), 1);

// Clockwise, starting so that the first edge is a short one (the card's top or bottom).
function orderCorners(points, frameArea) {
  const cx = points.reduce((n, p) => n + p[0], 0) / 4;
  const cy = points.reduce((n, p) => n + p[1], 0) / 4;
  const sorted = [...points].sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  const area = Math.abs(sorted.reduce((n, [x, y], i) => {
    const [u, v] = sorted[(i + 1) % 4];
    return n + x * v - u * y;
  }, 0)) / 2;
  if (area < frameArea * 0.02) return null;
  const turns = sorted.map((p, i) => {
    const before = sorted[(i + 3) % 4];
    const after = sorted[(i + 1) % 4];
    return Math.sign((p[0] - before[0]) * (after[1] - p[1]) - (p[1] - before[1]) * (after[0] - p[0]));
  });
  if (new Set(turns).size !== 1) return null;
  const edge = (i) => Math.hypot(sorted[i][0] - sorted[(i + 1) % 4][0], sorted[i][1] - sorted[(i + 1) % 4][1]);
  const start = edge(0) + edge(2) <= edge(1) + edge(3) ? 0 : 1;
  // Of the two short edges, begin with the upper one.
  const y = (i) => sorted[i][1] + sorted[(i + 1) % 4][1];
  const first = y(start) <= y((start + 2) % 4) ? start : (start + 2) % 4;
  return [0, 1, 2, 3].map((i) => sorted[(first + i) % 4]);
}

function straighten(source, corners, width, height) {
  const m = homography([[0, 0], [width - 1, 0], [width - 1, height - 1], [0, height - 1]], corners);
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const target = context.createImageData(width, height);
  const { data, width: sw, height: sh } = source;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const d = m[6] * x + m[7] * y + 1;
      const sx = Math.min(Math.max((m[0] * x + m[1] * y + m[2]) / d, 0), sw - 1);
      const sy = Math.min(Math.max((m[3] * x + m[4] * y + m[5]) / d, 0), sh - 1);
      const x0 = sx | 0;
      const y0 = sy | 0;
      const tx = sx - x0;
      const ty = sy - y0;
      const a = (y0 * sw + x0) * 4;
      const b = a + (x0 < sw - 1 ? 4 : 0);
      const down = y0 < sh - 1 ? sw * 4 : 0;
      const o = (y * width + x) * 4;
      for (let c = 0; c < 3; c += 1) {
        target.data[o + c] =
          (data[a + c] * (1 - tx) + data[b + c] * tx) * (1 - ty) +
          (data[a + down + c] * (1 - tx) + data[b + down + c] * tx) * ty;
      }
      target.data[o + 3] = 255;
    }
  }
  context.putImageData(target, 0, 0);
  return canvas;
}

function homography(from, to) {
  const rows = [];
  from.forEach(([x, y], i) => {
    const [u, v] = to[i];
    rows.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  });
  for (let c = 0; c < 8; c += 1) {
    let pivot = c;
    for (let r = c + 1; r < 8; r += 1) if (Math.abs(rows[r][c]) > Math.abs(rows[pivot][c])) pivot = r;
    [rows[c], rows[pivot]] = [rows[pivot], rows[c]];
    for (let r = 0; r < 8; r += 1) {
      if (r === c) continue;
      const factor = rows[r][c] / rows[c][c];
      for (let k = c; k < 9; k += 1) rows[r][k] -= factor * rows[c][k];
    }
  }
  return rows.map((row, i) => row[8] / row[i]);
}

async function embed(crop, turn) {
  let canvas = crop;
  if (turn) {
    canvas = new OffscreenCanvas(EMBED, EMBED);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.translate(EMBED, EMBED);
    context.rotate(Math.PI);
    context.drawImage(crop, 0, 0);
  }
  const output = await embedder.run({ [embedder.inputNames[0]]: tensor(canvas, EMBED) });
  const values = Float32Array.from(output[embedder.outputNames[0]].data);
  const length = Math.hypot(...values) || 1;
  return values.map((value) => value / length);
}

// Some cards of a set are listed elsewhere, with the set in the name:
// "Basic Fire Energy - 010 (30th Celebration)".
const inSet = (card, set) => `${card.set} (${card.code}) ${(card.name.match(/\(.*?\)|\[.*?\]/g) ?? []).join(" ")}`.toLowerCase().includes(set.toLowerCase());

function findSets(text) {
  const sets = new Map();
  for (const card of catalog.cards) if (inSet(card, text)) sets.set(card.set, (sets.get(card.set) ?? 0) + 1);
  return [...sets].map(([name, cards]) => ({ name, cards }));
}

function search(query, set = "", count = 6) {
  const { embeddings, cards, size } = catalog;
  const best = [];
  for (let row = 0; row < cards.length; row += 1) {
    if (set && !inSet(cards[row], set)) continue;
    let score = 0;
    const offset = row * size;
    for (let i = 0; i < size; i += 1) score += half[embeddings[offset + i]] * query[i];
    if (best.length === count && score <= best[count - 1].score) continue;
    const same = best.findIndex((match) => match.id === cards[row].id); // another face or photo of the same card
    if (same >= 0) {
      if (best[same].score >= score) continue;
      best.splice(same, 1);
    }
    let at = best.length;
    while (at > 0 && best[at - 1].score < score) at -= 1;
    best.splice(at, 0, { ...cards[row], score });
    best.length = Math.min(best.length, count);
  }
  return best;
}

function find(text) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const results = new Map();
  if (!words.length) return [];
  for (const card of catalog.cards) {
    const haystack = `${card.name} ${card.set} ${card.code} ${card.number}`.toLowerCase();
    if (words.every((word) => haystack.includes(word))) results.set(card.id, card);
    if (results.size >= 40) break;
  }
  return [...results.values()];
}

async function jpeg(canvas, scale) {
  let output = canvas;
  if (scale < 1) {
    output = new OffscreenCanvas(Math.round(canvas.width * scale), Math.round(canvas.height * scale));
    output.getContext("2d").drawImage(canvas, 0, 0, output.width, output.height);
  }
  return (await output.convertToBlob({ type: "image/jpeg", quality: 0.85 })).arrayBuffer();
}

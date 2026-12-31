import { DropDetector } from "./lib/drop-detector.js";
import { makeSmallXlsx, makeXlsx } from "./lib/xlsx.js";
import { zip } from "./lib/zip.js";
import * as store from "./lib/store.js";
import * as drive from "./lib/drive.js";
import { GOOGLE_CLIENT_ID } from "./config.js";

const $ = (id) => document.getElementById(id);
const LANGUAGES = ["English", "German", "French", "Italian", "Spanish", "Portuguese", "Dutch", "Polish", "Czech", "Hungarian", "Russian", "Japanese", "Korean", "Chinese", "Other"];
const CONDITIONS = ["Mint", "Near Mint", "Excellent", "Good", "Light Played", "Played", "Poor"];
const FINISHES = ["Normal", "Foil or holo", "Reverse holo"];
const GAMES = { pokemon: "Pokémon", "pokemon-japan": "Pokémon (Japanese)", yugioh: "Yu-Gi-Oh!", mtg: "Magic" };

// Set from a first test run of 40 real cards in dim light.
const SURE_SCORE = 0.7; // from here on a match is good
const FAIR_SCORE = 0.6; // from here on it is good if nothing else comes close
const FAIR_LEAD = 0.1;
const FAIR_SCORE_IN_SET = 0.5; // with a set chosen there are far fewer cards to mix up
const SURE_LEAD = 0.05; // smaller lead over the next printing means they look alike
const REPRINT_LEAD = 0.12; // the same, when the next printing has the same name

const detector = new DropDetector();
const probe = Object.assign(document.createElement("canvas"), { width: 48, height: 64 });
const probeContext = probe.getContext("2d", { willReadFrequently: true });
let worker;
let scans = [];
let batch;
let stream;
let wakeLock;
let sound;
let scanning = false;
let capturing = false;
let shown = 60;
const waiting = new Map();

/* ---------- start ---------- */

for (const [ids, values, chosen] of [[["language", "eLanguage"], LANGUAGES, "English"], [["condition", "eCondition"], CONDITIONS, "Near Mint"], [["finish", "eFinish"], FINISHES, "Normal"]]) {
  for (const id of ids) $(id).replaceChildren(...values.map((v) => new Option(v, v, v === chosen, v === chosen)));
}
try {
  const last = JSON.parse(localStorage.getItem("batch") ?? "{}");
  for (const id of ["name", "game", "set", "language", "condition", "finish"]) if (last[id]) $(id).value = last[id];
  $("first").checked = Boolean(last.first);
} catch { /* no remembered batch */ }

store.allScans().then((saved) => {
  scans = saved;
  // A card whose recognition was cut off (page closed) still needs checking.
  // (Older versions saved cards before they were read.)
  for (const scan of scans) if (scan.status === "reading") Object.assign(scan, { status: "check", why: "Reading was interrupted" });
  $("total").textContent = scans.length;
}).catch(fail);

function show(view) {
  for (const id of ["setup", "scan", "list"]) $(id).hidden = id !== view;
  $("total").textContent = scans.length;
  scrollTo(0, 0);
}

let toastTimer;
function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 6000);
}
function fail(error) {
  console.error(error);
  toast(error?.message ?? String(error));
}

/* ---------- recognition worker ---------- */

function ask(message, transfer = []) {
  if (!worker) {
    worker = new Worker("recognise.worker.js", { type: "module" });
    worker.onerror = (event) => {
      const error = new Error(event.message || "The card reader stopped");
      for (const { reject } of waiting.values()) reject(error);
      waiting.clear();
      worker = undefined;
    };
    worker.onmessage = ({ data }) => {
      if (data.type === "progress") return setStatus("busy", data.text);
      const key = `${data.type === "error" ? data.request : { ready: "load", identified: "identify", found: "find", setsFound: "sets" }[data.type]}:${data.id ?? ""}`;
      const entry = waiting.get(key);
      waiting.delete(key);
      if (data.type === "error") entry?.reject(new Error(data.message));
      else entry?.resolve(data);
    };
  }
  return new Promise((resolve, reject) => {
    waiting.set(`${message.type}:${message.id ?? ""}`, { resolve, reject });
    worker.postMessage(message, transfer);
  });
}

/* ---------- scanning ---------- */

$("batch").addEventListener("submit", async (event) => {
  event.preventDefault();
  batch = Object.fromEntries(["name", "game", "set", "language", "condition", "finish"].map((id) => [id, $(id).value.trim()]));
  batch.first = $("first").checked;
  counted = [];
  lastCounted = undefined;
  showUndo();
  try { localStorage.setItem("batch", JSON.stringify(batch)); } catch { /* private mode */ }
  sound ??= new (window.AudioContext ?? window.webkitAudioContext)();
  sound.resume();
  show("scan");
  setStatus("busy", "Starting the camera");
  $("pause").textContent = "Pause";
  updateCount();
  try {
    await startCamera();
    await ask({ type: "load", game: batch.game });
    if (batch.set) {
      const { sets } = await ask({ type: "sets", text: batch.set });
      if (!sets.length) throw new Error(`No set called "${batch.set}" in the ${GAMES[batch.game]} card list. Check the name or leave it empty.`);
      toast(`Looking only in: ${sets.slice(0, 4).map((set) => `${set.name} (${set.cards} cards)`).join(", ")}${sets.length > 4 ? ` and ${sets.length - 4} more` : ""}`);
    }
    navigator.storage?.persist?.();
    resume();
  } catch (error) {
    stopCamera();
    show("setup");
    fail(error);
  }
});

async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("The camera only works when this page is opened over https.");
  stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
  });
  $("video").srcObject = stream;
  await $("video").play();
  const [track] = stream.getVideoTracks();
  const zoom = track.getCapabilities?.().zoom;
  $("zoomRow").hidden = !zoom;
  if (zoom) {
    Object.assign($("zoom"), { min: zoom.min, max: Math.min(zoom.max, 4), value: track.getSettings().zoom ?? 1 });
    $("zoom").oninput = () => adjustCamera().catch(fail);
  }
  const torch = track.getCapabilities?.().torch;
  $("light").hidden = !(Array.isArray(torch) ? torch.includes(true) : torch);
  if (!$("light").hidden && light) await adjustCamera().catch(fail);
  showLight();
  track.onended = () => {
    if (!scanning) return;
    scanning = false;
    setStatus("busy", "The camera stopped. Tap Done and start again.");
  };
  await keepAwake();
}

// The phone's light stays on until it is switched off or scanning ends.
let light = false;
try { light = localStorage.getItem("light") === "on"; } catch { /* private mode */ }

// Each call replaces the earlier settings, so zoom and light always go together.
function adjustCamera() {
  const settings = {};
  if (!$("zoomRow").hidden) settings.zoom = Number($("zoom").value);
  if (!$("light").hidden) settings.torch = light;
  return stream.getVideoTracks()[0].applyConstraints({ advanced: [settings] });
}
function showLight() {
  $("light").textContent = light ? "Light on" : "Light off";
  $("light").setAttribute("aria-pressed", light);
}
$("light").onclick = async () => {
  if (!stream) return;
  light = !light;
  try {
    await adjustCamera();
    try { localStorage.setItem("light", light ? "on" : "off"); } catch { /* private mode */ }
  } catch (error) {
    light = !light;
    fail(error);
  }
  showLight();
};

async function keepAwake() {
  try { wakeLock = await navigator.wakeLock?.request("screen"); } catch { /* not supported */ }
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (scanning) pause();
  } else if (stream) {
    keepAwake();
    $("video").play().catch(() => {});
    if (light && !$("light").hidden) adjustCamera().catch(() => {}); // phones switch it off in the background
  }
});

function stopCamera() {
  scanning = false;
  for (const track of stream?.getTracks() ?? []) track.stop();
  stream = undefined;
  wakeLock?.release?.();
  wakeLock = undefined;
}

function setStatus(state, text) {
  $("scan").dataset.state = state;
  $("status").textContent = text;
}

function resume() {
  detector.reset();
  scanning = true;
  again = false;
  covered = false;
  $("repeat").hidden = true;
  $("pause").textContent = "Pause";
  setStatus("busy", "Hold still, looking at the tray");
  watch();
}
function pause() {
  scanning = false;
  $("pause").textContent = "Resume";
  setStatus("busy", "Paused. You can empty the tray.");
}
$("pause").onclick = () => (scanning ? pause() : stream && batch && resume());
$("shoot").onclick = () => stream && batch && capture("force").catch(fail);
$("finish-scan").onclick = () => {
  stopCamera();
  openList();
};

let watcher = 0;
function watch() {
  const mine = ++watcher;
  const video = $("video");
  const tick = () => {
    if (!scanning || mine !== watcher) return;
    if (!capturing) look(video);
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(tick);
    else requestAnimationFrame(tick);
  };
  tick();
}

function look(video) {
  if (!video.videoWidth) return;
  probeContext.drawImage(video, 0, 0, probe.width, probe.height);
  const event = detector.push(grey(probeContext, probe.width, probe.height), performance.now());
  if (event === "ready") capture("tray").catch(fail);
  else if (event === "moving") setStatus("busy", "Wait");
  else if (event === "card") {
    covered ||= detector.covered;
    capture().catch(fail);
  } else if (event === "unchanged") {
    if (detector.covered) offerCopy();
    ready();
  }
}

function ready() {
  if (scanning && !capturing) setStatus("drop", "Drop a card");
}

// The same card is still on top, or an identical one landed on it. A moving
// phone causes this again and again, so the sound comes once per counted card.
let counted = []; // in this session, so that they can be undone one by one
let lastCounted;
let offeredFor;
function offerCopy() {
  if (!lastCounted || !scans.includes(lastCounted)) return;
  $("repeat").hidden = false;
  if (offeredFor === lastCounted) return;
  offeredFor = lastCounted;
  beep(240, 0.25);
}

function grey(context, width, height) {
  const { data } = context.getImageData(0, 0, width, height);
  const out = new Uint8Array(width * height);
  for (let i = 0; i < out.length; i += 1) out[i] = data[i * 4] * 0.3 + data[i * 4 + 1] * 0.59 + data[i * 4 + 2] * 0.11;
  return out;
}

// Takes three frames in a row, keeps the sharpest and sends it to be read.
let captures = 0;
let reading = 0;
let again = false;
let covered = false; // something fell past the camera since the last photo
async function capture(mode = "drop") {
  if (capturing) return;
  if (reading >= 3 && mode !== "force") { // slow phone: look again when it has caught up
    again = true;
    return;
  }
  capturing = true;
  const passed = covered;
  covered = false;
  try {
    let best;
    for (let i = 0; i < 3; i += 1) {
      if (i) await new Promise((resolve) => setTimeout(resolve, 60));
      const bitmap = await createImageBitmap($("video"));
      const score = sharpness(bitmap);
      if (!best || score > best.score) {
        best?.bitmap.close();
        best = { bitmap, score };
      } else bitmap.close();
    }
    const scan = { batch: batch.name, game: batch.game, set: batch.set, language: batch.language, condition: batch.condition, finish: batch.finish, first: batch.first, time: Date.now(), status: "check", why: "", card: null, matches: [], score: null };
    captures += 1;
    recognise(scan, best.bitmap, mode, captures, passed); // carries on while the next card falls
  } finally {
    capturing = false;
    ready();
  }
}

const sharpCanvas = document.createElement("canvas");
const sharpContext = sharpCanvas.getContext("2d", { willReadFrequently: true });
function sharpness(bitmap) {
  const width = 480;
  const height = Math.round((bitmap.height / bitmap.width) * width);
  if (sharpCanvas.width !== width || sharpCanvas.height !== height) Object.assign(sharpCanvas, { width, height });
  sharpContext.drawImage(bitmap, 0, 0, width, height);
  const pixels = grey(sharpContext, width, height);
  let sum = 0;
  for (let y = 1; y < height - 1; y += 2) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x;
      const edge = 4 * pixels[i] - pixels[i - 1] - pixels[i + 1] - pixels[i - width] - pixels[i + width];
      sum += edge * edge;
    }
  }
  return sum;
}

// Decisions are made in the order the photos were taken.
let decided = Promise.resolve();
function recognise(scan, bitmap, mode, number, passed) {
  reading += 1;
  const answer = ask({ type: "identify", id: number, set: scan.set, mode, covered: passed, bitmap }, [bitmap]);
  answer.catch(() => {}); // handled below
  decided = decided.then(async () => {
    let result;
    try {
      result = await answer;
    } catch (error) {
      result = { kind: mode === "tray" ? "tray" : "new", error };
    }
    await decide(scan, result, mode, number, passed);
  }).catch(fail).finally(() => {
    reading -= 1;
    if (again && scanning) {
      again = false;
      capture().catch(fail);
    }
  });
}

async function decide(scan, result, mode, number, passed) {
  if (result.kind === "tray") return;
  if (result.quiet) return;
  if (result.kind === "none") {
    // A hand in the way or an empty tray.
    covered ||= passed; // the next photo still has to know
    if (mode === "drop") return lookAgain(number, "last");
    $("lastInfo").textContent = "No card seen. If there is one, tap Take photo now.";
    return;
  }
  scan.matches = (result.matches ?? []).map((match) => ({ ...match, score: Math.round(match.score * 1000) / 1000 }));
  Object.assign(scan, result.error ? { why: `Reading failed: ${result.error.message}` } : judge(result.found, scan.matches, result.outside, scan.set));

  if (result.kind === "same") {
    const last = lastCounted;
    if (!last || !scans.includes(last)) return;
    // A clearer photo of the card that was already counted replaces the first one.
    if (last.status !== "confirmed" && scan.score > (last.score ?? 0)) {
      Object.assign(last, { card: scan.card, score: scan.score, status: scan.status, why: scan.why, matches: scan.matches });
      await store.savePhoto(last.id, result.photo);
      await store.saveScan(last);
      showLatest(last);
    }
    if (result.unsure) offerCopy();
    return;
  }
  scan.id = await store.addScan(scan);
  if (result.photo) await store.savePhoto(scan.id, result.photo);
  await count(scan, number);
  if (scan.status === "check") beep(330, 0.2, 0.12);
  if (result.poor) lookAgain(number, "drop"); // a better photo replaces this one
}

// Takes another photo a moment later, unless a newer one exists by then.
function lookAgain(number, mode) {
  setTimeout(() => {
    if (scanning && !capturing && number === captures) capture(mode).catch(fail);
  }, 500);
}

async function count(scan, number = null) {
  scans.push(scan);
  counted.push({ scan, number });
  lastCounted = scan;
  showUndo();
  $("repeat").hidden = true;
  updateCount();
  beep(880, 0.08);
  await showLatest(scan);
  if (!$("list").hidden) drawList();
}

// Card lists write names like "Pikachu - 005/128" or "Pikachu (Staff)".
const plainName = (card) => card.name.replace(/\s*(\(.*\)|\[.*\]|- [\w/]*\d[\w/]*)\s*/g, " ").trim().toLowerCase();

function judge(found, matches, outside, set) {
  if (!found) return { status: "check", why: "No card found in the photo", card: null, score: null };
  const [first, second] = matches;
  const base = { card: first ?? null, score: first?.score ?? null };
  if (!first || first.score < (set ? FAIR_SCORE_IN_SET : FAIR_SCORE) || (first.score < SURE_SCORE && first.score - (second?.score ?? 0) < FAIR_LEAD)) return { ...base, status: "check", why: "Weak match, or the card is face down" };
  if (outside && outside.score - first.score >= SURE_LEAD) return { ...base, status: "check", why: `Looks more like ${outside.name} from ${outside.set || "another set"}` };
  if (matches.slice(1).some((match) => plainName(match) === plainName(first) && first.score - match.score < REPRINT_LEAD)) return { ...base, status: "check", why: "This card has other printings that look alike" };
  if (second && first.score - second.score < SURE_LEAD) return { ...base, status: "check", why: "Several printings look alike" };
  return { ...base, status: "ok", why: "" };
}

function showUndo() {
  $("undo").disabled = !counted.some(({ scan }) => scans.includes(scan));
}

// Takes back the card shown at the bottom; again for the one before it.
$("undo").onclick = async () => {
  $("undo").disabled = true;
  counted = counted.filter(({ scan }) => scans.includes(scan));
  const last = counted.pop();
  if (!last) return;
  try {
    await removeScans([last.scan]);
    if (last.number !== null) worker?.postMessage({ type: "undo", number: last.number });
    $("repeat").hidden = true;
    lastCounted = counted.at(-1)?.scan;
    if (lastCounted) await showLatest(lastCounted);
    else {
      $("lastPhoto").hidden = true;
      $("lastName").textContent = "No cards yet";
      $("lastInfo").textContent = "Drop a card and wait for the beep.";
    }
    updateCount();
    toast(`Removed: ${last.scan.card?.name ?? "Unknown card"}. If it was a real card, drop it again.`);
  } catch (error) {
    counted.push(last);
    fail(error);
  }
  showUndo();
};

async function removeScans(gone) {
  for (const scan of gone) {
    await store.deleteScan(scan.id);
    scans = scans.filter((other) => other !== scan);
  }
}

$("countSame").onclick = async () => {
  $("repeat").hidden = true;
  if (!lastCounted || !scans.includes(lastCounted)) return;
  try {
    const { id, ...copy } = structuredClone(lastCounted);
    copy.time = Date.now();
    copy.id = await store.addScan(copy);
    const photo = await store.getPhoto(id);
    if (photo) await store.savePhoto(copy.id, photo);
    await count(copy);
  } catch (error) { fail(error); }
};

function updateCount() {
  $("count").textContent = scans.filter((scan) => scan.batch === batch.name).length;
}

async function showLatest(scan) {
  $("lastName").textContent = scan.card?.name ?? "Unknown card";
  $("lastInfo").textContent = scan.status === "check" ? `To check: ${scan.why}` : describe(scan.card);
  await setPhoto($("lastPhoto"), scan.id);
  $("lastPhoto").hidden = false;
}

const describe = (card) => (card ? [card.set, card.number, card.rarity].filter(Boolean).join(" · ") : "");

async function setPhoto(image, id) {
  const bytes = await store.getPhoto(id);
  if (image.src.startsWith("blob:")) URL.revokeObjectURL(image.src);
  if (bytes) image.src = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
  else image.removeAttribute("src");
}

function beep(pitch, seconds, wait = 0) {
  if (!sound) return;
  const start = sound.currentTime + wait;
  const tone = sound.createOscillator();
  const volume = sound.createGain();
  tone.frequency.value = pitch;
  volume.gain.setValueAtTime(0.25, start);
  volume.gain.exponentialRampToValueAtTime(0.001, start + seconds);
  tone.connect(volume).connect(sound.destination);
  tone.start(start);
  tone.stop(start + seconds);
}

/* ---------- list and checking ---------- */

$("toList").onclick = openList;
$("back").onclick = () => show("setup");
$("filter").onchange = () => { shown = 60; if (selected) selected = new Set(); drawList(); };
$("more").onclick = () => { shown += 60; drawList(); };

// Cards ticked for removal, or null when not selecting.
let selected = null;
$("select").onclick = () => {
  selected = selected ? null : new Set();
  drawList();
};
$("selectAll").onclick = () => {
  const all = listed();
  selected = new Set(all.every((scan) => selected.has(scan)) ? [] : all);
  drawList();
};
$("removeSelected").onclick = () => {
  const gone = [...selected].filter((scan) => scans.includes(scan));
  const cards = gone.length === 1 ? "this card" : `these ${gone.length} cards`;
  confirmDelete(`Remove ${cards} and the photos from the list? The Excel file will not have them either.`, async () => {
    await removeScans(gone);
    selected = null;
  });
};
const listed = () => ($("filter").value === "check" ? scans.filter((scan) => scan.status === "check") : [...scans].reverse());

function drawSelection() {
  $("select").textContent = selected ? "Cancel" : "Select cards to remove";
  $("select").disabled = sending || (!selected && !scans.length);
  $("selection").hidden = !selected;
  $("removeSelected").textContent = `Remove ${selected?.size ?? 0}`;
  $("removeSelected").disabled = !selected?.size || sending;
}

function openList() {
  selected = null;
  $("filter").value = scans.some((scan) => scan.status === "check") ? "check" : "all";
  shown = 60;
  $("drive").hidden = !GOOGLE_CLIENT_ID;
  if (GOOGLE_CLIENT_ID) drive.loadGoogle().catch(() => {}); // ready before the button is tapped
  show("list");
  drawList();
}

function drawList() {
  const toCheck = scans.filter((scan) => scan.status === "check");
  const visible = listed();
  const reading = scans.filter((scan) => scan.status === "reading").length;
  $("summary").textContent = `${scans.length} cards scanned, ${toCheck.length} to check${reading ? `, ${reading} still being read` : ""}.`;
  for (const image of $("rows").querySelectorAll("img")) if (image.src) URL.revokeObjectURL(image.src);
  $("rows").replaceChildren(...visible.slice(0, shown).map((scan) => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    const image = Object.assign(document.createElement("img"), { alt: "" });
    const text = document.createElement("div");
    const name = Object.assign(document.createElement("strong"), { textContent: scan.card?.name ?? "Unknown card" });
    const info = Object.assign(document.createElement("span"), { textContent: [describe(scan.card), scan.batch].filter(Boolean).join(" · ") });
    text.append(name, info);
    button.append(image, text, Object.assign(document.createElement("em"), { textContent: { check: "Check", reading: "Reading" }[scan.status] ?? "" }));
    if (selected) {
      button.setAttribute("aria-pressed", selected.has(scan));
      button.onclick = () => {
        if (!selected.delete(scan)) selected.add(scan);
        button.setAttribute("aria-pressed", selected.has(scan));
        drawSelection();
      };
    } else button.onclick = () => editScan(scan).catch(fail);
    setPhoto(image, scan.id);
    item.append(button);
    return item;
  }));
  $("more").hidden = visible.length <= shown;
  $("export").disabled = $("photos").disabled = !scans.length;
  $("drive").disabled = !canSend();
  drawSelection();
}

let editing;
async function editScan(scan) {
  if (scan.status === "reading") return toast("This card is still being read.");
  editing = scan;
  $("editWhy").textContent = scan.why;
  $("query").value = "";
  $("eLanguage").value = scan.language;
  $("eCondition").value = scan.condition;
  $("eFinish").value = scan.finish;
  $("eFirst").checked = scan.first;
  drawChoices(scan.card && !scan.matches.some((match) => match.id === scan.card.id) ? [scan.card, ...scan.matches] : scan.matches, scan.card?.id);
  await setPhoto($("editPhoto"), scan.id);
  $("edit").returnValue = "cancel";
  $("edit").showModal();
}

let choices = [];
function drawChoices(cards, chosen) {
  choices = cards;
  $("choices").querySelector("div").replaceChildren(...(cards.length ? cards.map((card) => {
    const label = document.createElement("label");
    const radio = Object.assign(document.createElement("input"), { type: "radio", name: "card", value: card.id, checked: card.id === chosen });
    const text = document.createElement("span");
    text.append(card.name, Object.assign(document.createElement("small"), { textContent: describe(card) }));
    label.append(radio, text);
    return label;
  }) : [Object.assign(document.createElement("p"), { className: "small", textContent: "Nothing found. Try the name or the number on the card." })]));
}

let searchTimer;
$("query").oninput = () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(async () => {
    const text = $("query").value.trim();
    const scan = editing;
    if (!text) return drawChoices(scan.matches, scan.card?.id);
    try {
      await ask({ type: "load", game: scan.game });
      const { cards } = await ask({ type: "find", id: scan.id, text });
      if (editing === scan && $("query").value.trim() === text) drawChoices(cards, scan.card?.id);
    } catch (error) { fail(error); }
  }, 350);
};
$("query").onkeydown = (event) => { if (event.key === "Enter") event.preventDefault(); };

$("edit").addEventListener("close", async () => {
  const scan = editing;
  const action = $("edit").returnValue;
  try {
    if (action === "remove") {
      await removeScans([scan]);
    } else if (action === "save") {
      const id = $("choices").querySelector("input:checked")?.value;
      const card = choices.find((choice) => choice.id === id);
      Object.assign(scan, { language: $("eLanguage").value, condition: $("eCondition").value, finish: $("eFinish").value, first: $("eFirst").checked });
      if (card) Object.assign(scan, { card, status: "confirmed", why: "" });
      else toast("Saved, but no card is chosen yet.");
      await store.saveScan(scan);
    }
  } catch (error) { fail(error); }
  drawList();
});

let onConfirm;
function confirmDelete(text, action) {
  onConfirm = action;
  $("askText").textContent = text;
  $("ask").returnValue = "no";
  $("ask").showModal();
}

$("clear").onclick = () => confirmDelete(`Delete all ${scans.length} scans and their photos from this phone? Save the Excel file first if you need it.`, async () => {
  await store.deleteAll();
  localStorage.removeItem("collection"); // the next cards get a new folder in Drive
  $("driveState").hidden = true;
  scans = [];
  selected = null;
});
$("ask").addEventListener("close", async () => {
  if ($("ask").returnValue !== "yes") return;
  try {
    await onConfirm();
    drawList();
  } catch (error) { fail(error); }
});

/* ---------- Excel ---------- */

function sheets() {
  const seen = new Map();
  const listings = new Map();
  const rows = scans.map((scan) => {
    const position = (seen.get(scan.batch) ?? 0) + 1;
    seen.set(scan.batch, position);
    const { card } = scan;
    const place = `${scan.batch}, card ${position}`;
    const details = [GAMES[scan.game], card?.name, card?.set, card?.number, card?.rarity, scan.language, scan.condition, scan.finish, scan.first ? "Yes" : "No"];
    if (card && (scan.status === "ok" || scan.status === "confirmed")) {
      const key = JSON.stringify([scan.game, card.id, scan.language, scan.condition, scan.finish, scan.first]);
      const entry = listings.get(key) ?? { details, places: [], photos: [], id: card.id };
      entry.places.push(place);
      entry.photos.push(photoName(scan));
      listings.set(key, entry);
    }
    return [scan.batch, position, ...details, { ok: "Recognised", confirmed: "Confirmed by you", check: "To check", reading: "To check" }[scan.status], scan.why, scan.score, scan.matches[1]?.score, photoName(scan), card?.id, new Date(scan.time).toLocaleString()];
  });
  const columns = ["Game", "Name", "Set", "Number", "Rarity", "Language", "Condition", "Finish", "First edition"];
  return [
    { name: "Listings", columns: [...columns, "Quantity", "Where", "Photos", "Card database ID"], rows: [...listings.values()].map(({ details, places, photos, id }) => [...details, places.length, places.join("; "), photos.join("; "), id]) },
    { name: "Scans", columns: ["Box", "Position", ...columns, "Status", "Reason to check", "Match score", "Next best score", "Photo", "Card database ID", "Scanned"], rows },
  ];
}

// Uses the scan's permanent number, so the name stays right if other scans are deleted.
function photoName(scan) {
  const box = scan.batch.replace(/[^\p{L}\p{N} _-]+/gu, "_").trim() || "Box";
  return `${box} - ${String(scan.id).padStart(5, "0")}.jpg`;
}

function today() {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
}

$("export").onclick = () => saveFile(makeXlsx(sheets()), `cards-${today()}.xlsx`).catch(fail);

async function saveFile(blob, name) {
  const file = new File([blob], name, { type: blob.type });
  if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (error) {
      if (error.name === "AbortError") return;
    }
  }
  const link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(file), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

/* ---------- photos ---------- */

// One zip per 200 photos, so that a phone can hold each one in memory.
const PHOTOS_PER_FILE = 200;

$("photos").onclick = () => {
  const boxes = Map.groupBy ? Map.groupBy(scans, (scan) => scan.batch) : scans.reduce((map, scan) => map.set(scan.batch, [...(map.get(scan.batch) ?? []), scan]), new Map());
  const buttons = [];
  for (const [box, cards] of boxes) {
    for (let from = 0; from < cards.length; from += PHOTOS_PER_FILE) {
      const part = cards.slice(from, from + PHOTOS_PER_FILE);
      const label = `${box}, cards ${from + 1} to ${from + part.length}`;
      const button = Object.assign(document.createElement("button"), { type: "button", textContent: label });
      button.onclick = () => preparePhotos(button, label, part).catch((error) => {
        button.disabled = false;
        button.textContent = label;
        fail(error);
      });
      buttons.push(button);
    }
  }
  $("photoFiles").replaceChildren(...buttons);
  $("photoBox").showModal();
};
$("photoBox").addEventListener("close", () => $("photoFiles").replaceChildren());

// Two taps: phones only open the share sheet straight after a tap, and packing takes a while.
async function preparePhotos(button, label, part) {
  button.disabled = true;
  button.textContent = `Packing ${label}`;
  const files = { "cards.xlsx": new Uint8Array(await makeXlsx(sheets()).arrayBuffer()) };
  for (const scan of part) {
    const bytes = await store.getPhoto(scan.id);
    if (bytes) files[photoName(scan)] = new Uint8Array(bytes);
  }
  const blob = zip(files);
  const name = `photos ${label.replace(/[^\p{L}\p{N} ,_-]+/gu, "_")}.zip`;
  button.disabled = false;
  button.textContent = `Save ${label} (${Math.max(1, Math.round(blob.size / 1e6))} MB)`;
  button.className = "main";
  button.onclick = () => saveFile(blob, name).catch(fail);
}

/* ---------- Google Drive ---------- */

let sending = false;

// With every card removed, sending still clears them from the folder in Drive.
const canSend = () => !sending && (scans.length > 0 || localStorage.getItem("collection") !== null);

// All cards scanned since the last "Delete all scans" share one Drive folder.
function collection() {
  let saved;
  try { saved = JSON.parse(localStorage.getItem("collection")); } catch { /* none yet */ }
  if (!saved?.key) {
    const time = new Date().toTimeString().slice(0, 5).replace(":", ".");
    saved = { key: crypto.randomUUID(), name: `Cards ${today()} ${time}` };
    localStorage.setItem("collection", JSON.stringify(saved));
  }
  return saved;
}

$("drive").onclick = async () => {
  if (sending) return;
  const state = $("driveState");
  const say = (text) => { state.hidden = false; state.textContent = text; };
  sending = true;
  selected = null;
  drawList();
  $("drive").disabled = $("clear").disabled = true;
  try {
    const signedIn = drive.signIn(GOOGLE_CLIENT_ID); // first, while the tap still counts
    say("Waiting for Google");
    await signedIn;
    await keepAwake();
    say("Sending the Excel file");
    const { link, trashed } = await drive.sendAll({
      ...collection(),
      excel: await makeSmallXlsx(sheets()),
      photos: scans.filter((scan) => scan.status !== "reading").map((scan) => ({ name: photoName(scan), read: () => store.getPhoto(scan.id) })),
      onProgress: (done, all) => say(`Sending photos: ${done} of ${all}. Keep this page open.`),
    });
    say(`Everything is in Google Drive. ${trashed ? `${trashed} removed ${trashed === 1 ? "photo is" : "photos are"} now in Drive's bin. ` : ""}`);
    state.append(Object.assign(document.createElement("a"), { href: link, target: "_blank", rel: "noopener", textContent: "Open the folder" }));
  } catch (error) {
    console.error(error);
    say(error.message);
  } finally {
    sending = false;
    $("clear").disabled = false;
    drawList();
    if (!stream) {
      wakeLock?.release?.();
      wakeLock = undefined;
    }
  }
};

// Uploads the Excel file and photos to the user's Google Drive. It asks only for
// the "drive.file" permission, so it can see nothing but the files it made itself.

const SCOPE = "https://www.googleapis.com/auth/drive.file";
const API = "https://www.googleapis.com/drive/v3/files";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const FOLDER = "application/vnd.google-apps.folder";

/* ---------- signing in ---------- */

let script;
export function loadGoogle() {
  script ??= new Promise((resolve, reject) => {
    const tag = document.createElement("script");
    tag.src = "https://accounts.google.com/gsi/client";
    tag.onload = resolve;
    tag.onerror = () => {
      script = undefined;
      tag.remove();
      reject(new Error("Google could not be reached. Check the connection and try again."));
    };
    document.head.append(tag);
  });
  return script;
}

let token;
// Call straight from a tap, otherwise the phone blocks Google's window.
export function signIn(clientId) {
  if (token && token.until > Date.now()) return Promise.resolve(token.value);
  const google = globalThis.google?.accounts?.oauth2;
  if (!google) {
    loadGoogle().catch(() => {});
    return Promise.reject(new Error("Google sign-in is still loading. Try again in a moment."));
  }
  return new Promise((resolve, reject) => {
    google.initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      prompt: "",
      callback: (answer) => {
        if (answer.error) return reject(new Error(answer.error === "access_denied" ? "Google Drive access was not allowed." : `Google sign-in failed: ${answer.error_description || answer.error}`));
        if (!google.hasGrantedAllScopes(answer, SCOPE)) return reject(new Error("Allow access to Google Drive files in Google's window, then try again."));
        token = { value: answer.access_token, until: Date.now() + (Number(answer.expires_in) - 120) * 1000 };
        resolve(token.value);
      },
      error_callback: ({ type }) => reject(new Error(type === "popup_failed_to_open" ? "The phone blocked Google's window. Allow pop-ups for this site and try again." : "Google's window was closed before signing in.")),
    }).requestAccessToken();
  });
}

/* ---------- requests ---------- */

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function call(url, options = {}, tries = 5) {
  for (let attempt = 1; ; attempt += 1) {
    let problem;
    let retry = true;
    try {
      const response = await fetch(url, { ...options, headers: { ...options.headers, Authorization: `Bearer ${token?.value}` } });
      if (response.ok) return await response.json();
      const { error } = await response.json().catch(() => ({}));
      const reason = error?.errors?.[0]?.reason ?? "";
      problem = new Error(response.status === 403 && reason === "storageQuotaExceeded" ? "Your Google Drive is full." : `Google Drive: ${error?.message ?? `error ${response.status}`}`);
      problem.status = response.status;
      retry = response.status >= 500 || response.status === 429 || (response.status === 403 && /rateLimit/i.test(reason));
      if (response.status === 401) {
        token = undefined;
        problem = new Error("Google signed you out, which happens after an hour. Tap the button again to carry on.");
      }
    } catch (error) {
      problem = new Error("The connection was lost. Tap the button again to carry on.", { cause: error });
    }
    if (!retry || attempt >= tries) throw problem;
    await pause(2 ** attempt * 250 * (1 + Math.random()));
  }
}

function send(metadata, body, { id, method = "POST" } = {}) {
  const boundary = `scanner-${crypto.randomUUID()}`;
  const content = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${body.type}\r\n\r\n`,
    body,
    `\r\n--${boundary}--`,
  ]);
  return call(`${UPLOAD}${id ? `/${id}` : ""}?uploadType=multipart&fields=id`, { method, body: content, headers: { "Content-Type": `multipart/related; boundary=${boundary}` } });
}

async function list(query) {
  const files = [];
  let page = "";
  do {
    const parameters = new URLSearchParams({ q: `${query} and trashed = false`, fields: "nextPageToken,files(id,name)", pageSize: "1000", orderBy: "createdTime" });
    if (page) parameters.set("pageToken", page);
    const answer = await call(`${API}?${parameters}`);
    files.push(...answer.files);
    page = answer.nextPageToken;
  } while (page);
  return files;
}

async function folder(key, name, parent) {
  const [found] = await list(`mimeType = '${FOLDER}' and appProperties has { key='scanner' and value='${key}' }`);
  if (found) return found.id;
  const made = await call(`${API}?fields=id`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, mimeType: FOLDER, appProperties: { scanner: key }, ...(parent && { parents: [parent] }) }),
  });
  return made.id;
}

/* ---------- sending ---------- */

// photos: [{ name, read: async () => ArrayBuffer | undefined }]. Photos that are
// already in Drive are skipped, so an interrupted upload simply carries on. Photos
// of cards that were removed since the last time go to Drive's bin.
export async function sendAll({ key, name, excel, photos, onProgress }) {
  const parent = await folder("main", "Card scanner");
  const target = await folder(key, name, parent);
  const present = await list(`'${target}' in parents`);
  const sheet = present.find((file) => file.name === "cards.xlsx");
  if (sheet) await send({}, excel, { id: sheet.id, method: "PATCH" });
  else await send({ name: "cards.xlsx", parents: [target] }, excel);

  const names = new Set(present.map((file) => file.name));
  const missing = photos.filter((photo) => !names.has(photo.name));
  let done = photos.length - missing.length;
  onProgress(done, photos.length);
  let failed;
  const ids = [];
  const next = async () => {
    while (missing.length && !failed) {
      const photo = missing.shift();
      const bytes = await photo.read();
      if (bytes) {
        // An id chosen beforehand means a repeated request cannot make a second copy.
        const id = ids.pop();
        try {
          await send({ id, name: photo.name, parents: [target] }, new Blob([bytes], { type: "image/jpeg" }));
        } catch (error) {
          if (error.status !== 409) throw error;
        }
      }
      done += 1;
      onProgress(done, photos.length);
    }
  };
  for (let left = missing.length; left > 0; left -= 1000) {
    ids.push(...(await call(`${API}/generateIds?count=${Math.min(left, 1000)}&space=drive`)).ids);
  }
  await Promise.all([1, 2, 3].map(() => next().catch((error) => { failed ??= error; })));
  if (failed) throw failed;

  const wanted = new Set(photos.map((photo) => photo.name));
  const removed = present.filter((file) => file.name.endsWith(".jpg") && !wanted.has(file.name));
  for (const { id } of removed) {
    await call(`${API}/${id}?fields=id`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trashed: true }) }).catch((error) => {
      if (error.status !== 404) throw error; // already gone
    });
  }
  return { link: `https://drive.google.com/drive/folders/${target}`, trashed: removed.length };
}

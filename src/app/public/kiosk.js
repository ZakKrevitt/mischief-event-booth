// The kiosk: consent, camera, style, code. One step shows at a time.
// The photo only ever comes from the live camera; there is no upload.

const $ = (id) => document.getElementById(id);
const STEPS = ["consent", "camera", "review", "done", "remove"];
const IDLE_RESET_MS = 60_000;

let config = null;
let stream = null;
let photo = null; // JPEG data URL, kept only until it is sent or discarded
let idleTimer = null;

function show(step) {
  for (const s of STEPS) $(s).hidden = s !== step;
  const heading = $(step).querySelector("h1");
  if (heading) {
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
  clearTimeout(idleTimer);
  if (step !== "consent") idleTimer = setTimeout(reset, IDLE_RESET_MS);
}

function reset() {
  stopCamera();
  photo = null;
  $("shot").replaceChildren();
  for (const id of ["camera-error", "send-error", "remove-status"]) $(id).hidden = true;
  $("remove-code").value = "";
  show("consent");
  loadConfig();
}

async function loadConfig() {
  try {
    const res = await fetch("/api/config");
    config = await res.json();
  } catch {
    config = null;
  }
  const accepting = !!config?.accepting && config.styles.length > 0;
  $("agree").disabled = !accepting;
  $("paused-note").hidden = accepting;
}

async function api(path, body) {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Something went wrong (${res.status}).`);
  return data;
}

// Camera

async function openCamera() {
  show("camera");
  $("camera-error").hidden = true;
  $("shoot").disabled = true;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, aspectRatio: { ideal: 16 / 9 }, facingMode: "user" },
      audio: false,
    });
    $("preview").srcObject = stream;
    await $("preview").play().catch(() => {});
    $("shoot").disabled = false;
  } catch (err) {
    const denied = err?.name === "NotAllowedError";
    $("camera-error").textContent = denied
      ? "The camera is blocked. Allow camera access for this page in the browser, then try again."
      : "The camera did not open. Check that one is connected and not used by another app.";
    $("camera-error").hidden = false;
  }
}

function stopCamera() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  $("preview").srcObject = null;
}

async function countdown() {
  $("shoot").disabled = true;
  for (const n of [3, 2, 1]) {
    $("count").textContent = String(n);
    await new Promise((r) => setTimeout(r, 800));
  }
  $("count").textContent = "";
}

/** Grabs the frame as a 1280x720 JPEG, center-cropped to 16:9 (mischief would crop the same way). */
function grab() {
  const v = $("preview");
  const w = v.videoWidth;
  const h = v.videoHeight;
  const target = 16 / 9;
  let sw = w, sh = h;
  if (w / h > target) sw = Math.round(h * target);
  else sh = Math.round(w / target);
  const c = $("grab");
  c.width = 1280;
  c.height = 720;
  c.getContext("2d").drawImage(v, (w - sw) / 2, (h - sh) / 2, sw, sh, 0, 0, 1280, 720);
  return c.toDataURL("image/jpeg", 0.9);
}

async function shoot() {
  await countdown();
  photo = grab();
  stopCamera();
  const img = new Image();
  img.alt = "Your photo";
  img.src = photo;
  $("shot").replaceChildren(img);
  renderStyles();
  show("review");
}

function renderStyles() {
  const box = $("styles");
  box.querySelectorAll(".style").forEach((n) => n.remove());
  (config?.styles ?? []).forEach((s, i) => {
    const label = document.createElement("label");
    label.className = "style";
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "style";
    input.value = s.id;
    input.checked = i === 0;
    const text = document.createElement("span");
    text.textContent = s.label;
    label.append(input, text);
    box.append(label);
  });
}

async function send() {
  const style = document.querySelector('input[name="style"]:checked')?.value;
  if (!photo || !style) return;
  $("send").disabled = true;
  $("send-error").hidden = true;
  try {
    const { code, waitS } = await api("/api/guests", { photo, style, consent: true });
    photo = null;
    $("shot").replaceChildren();
    $("code").textContent = code;
    $("done-wait").textContent = `Your loop plays on the wall in about ${waitS} seconds.`;
    show("done");
  } catch (err) {
    $("send-error").textContent = err.message;
    $("send-error").hidden = false;
  } finally {
    $("send").disabled = false;
  }
}

async function removeLoop(e) {
  e.preventDefault();
  const status = $("remove-status");
  status.hidden = false;
  status.classList.remove("error");
  try {
    await api("/api/remove", { code: $("remove-code").value });
    status.textContent = "Done. Your photo and loop are deleted.";
    $("remove-code").value = "";
  } catch (err) {
    status.textContent = err.message;
    status.classList.add("error");
  }
}

$("agree").addEventListener("click", openCamera);
$("shoot").addEventListener("click", shoot);
$("cancel-camera").addEventListener("click", reset);
$("retake").addEventListener("click", () => {
  photo = null;
  openCamera();
});
$("send").addEventListener("click", send);
$("finish").addEventListener("click", reset);
$("show-remove").addEventListener("click", () => show("remove"));
$("cancel-remove").addEventListener("click", reset);
$("remove-form").addEventListener("submit", removeLoop);
$("remove-code").addEventListener("input", (e) => {
  const raw = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
  e.target.value = raw.length > 3 ? `${raw.slice(0, 3)}-${raw.slice(3)}` : raw;
});

loadConfig();
setInterval(() => {
  if (!$("consent").hidden) loadConfig();
}, 10_000);

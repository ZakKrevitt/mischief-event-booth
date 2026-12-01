// The wall: newest loops first, a placeholder while a clip renders. Polls every 3 s.
// Tiles are kept by id, so a playing loop is never restarted by a refresh.

const grid = document.getElementById("grid");
const tiles = new Map(); // id -> element
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

function tileFor(t) {
  let el = tiles.get(t.id);
  if (!el) {
    el = document.createElement("figure");
    el.className = "tile";
    el.dataset.id = t.id;
    tiles.set(t.id, el);
  }
  const ready = el.dataset.ready === "1";
  if (t.ready && !ready) {
    const v = document.createElement("video");
    v.muted = true;
    v.loop = true;
    v.playsInline = true;
    v.autoplay = !reduceMotion;
    if (t.poster) v.poster = t.poster;
    v.src = t.loop;
    v.setAttribute("aria-label", "A guest's moving portrait");
    el.replaceChildren(v);
    el.dataset.ready = "1";
    el.classList.add("landed");
  } else if (!t.ready && !el.firstChild) {
    const wait = document.createElement("div");
    wait.className = "rendering";
    const label = document.createElement("span");
    label.textContent = "Making a portrait";
    wait.append(label);
    el.replaceChildren(wait);
  }
  return el;
}

async function refresh() {
  try {
    const res = await fetch("/api/wall", { cache: "no-store" });
    if (!res.ok) return;
    const { tiles: list, offline } = await res.json();
    document.getElementById("offline").hidden = !offline;
    const keep = new Set(list.map((t) => t.id));
    for (const [id, el] of tiles) {
      if (!keep.has(id)) {
        el.remove();
        tiles.delete(id);
      }
    }
    // Insert in order without detaching tiles that are already in place.
    list.forEach((t, i) => {
      const el = tileFor(t);
      if (grid.children[i] !== el) grid.insertBefore(el, grid.children[i] ?? null);
    });
    // A square-ish grid of 16:9 tiles fills a 16:9 screen: 1, 2 across, 3 across, 4 across, then 6 across.
    const n = Math.max(1, list.length);
    const cols = n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : n <= 16 ? 4 : 6;
    grid.style.setProperty("--cols", String(cols));
    document.getElementById("empty").hidden = list.length > 0;
  } catch {
    // Network blip: keep what is on screen and try again.
  }
}

refresh();
setInterval(refresh, 3000);

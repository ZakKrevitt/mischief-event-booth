// The operator page: the bill, the queue, pause, styles, remove, end the event.

const $ = (id) => document.getElementById(id);
const usd = (n) => `$${(n ?? 0).toFixed(3)}`;
let pin = "";
try {
  pin = sessionStorage.getItem("operator-pin") ?? "";
} catch {}
let view = null;

async function api(path, body) {
  const init = { headers: { "X-Operator-Pin": pin } };
  if (body !== undefined) Object.assign(init, { method: "POST", body: JSON.stringify(body), headers: { ...init.headers, "Content-Type": "application/json" } });
  const res = await fetch(path, init);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    showPin(pin ? "That PIN is not right." : null);
    throw new Error("PIN needed");
  }
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status}).`);
  return data;
}

function showPin(error) {
  $("pin-form").hidden = false;
  $("op").hidden = true;
  $("pin-error").hidden = !error;
  $("pin-error").textContent = error ?? "";
  $("pin").focus();
}

async function load() {
  try {
    view = await api("/api/operator");
    render();
  } catch {}
}

function render() {
  const v = view;
  $("pin-form").hidden = true;
  $("op").hidden = false;
  const b = v.bill;
  $("mode").textContent = `${v.offline ? "Mock mode, nothing billed" : "Live"} · ${v.duration} s at ${v.resolution} · event ${v.id}`;
  $("pause").disabled = false;
  $("pause").textContent = v.paused ? "Resume new photos" : "Pause new photos";
  $("pause").setAttribute("aria-pressed", String(v.paused));

  $("stopped").hidden = !v.stopped;
  $("stopped-text").textContent = v.stopped ? `Sending stopped: ${v.stopped}` : "";

  $("spent").textContent = v.offline ? "free (mock)" : `${usd(b.spentUsd)}${b.estimated ? " est." : ""}`;
  $("inflight").textContent = `${b.inFlight} of ${v.concurrency}${b.submitted ? ` · ${usd(b.inFlightUsd)} pending` : ""}`;
  $("waiting").textContent = String(b.planned);
  $("done").textContent = String(b.done);
  $("failed").textContent = String(b.failed);
  $("price").textContent = `Each clip costs ${usd(b.perClipUsd)}.${b.removed ? ` ${b.removed} guests removed their loops; their cost stays in the total.` : ""}`;

  $("styles").replaceChildren(...v.styles.map((s) => {
    const label = document.createElement("label");
    label.className = "check";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = s.on;
    input.addEventListener("change", async () => {
      const ids = v.styles.filter((x) => (x.id === s.id ? input.checked : x.on)).map((x) => x.id);
      try {
        view = await api("/api/operator/styles", { ids });
        render();
      } catch (err) {
        input.checked = !input.checked;
        alertLine(err.message);
      }
    });
    label.append(input, ` ${s.label}`);
    return label;
  }));

  $("no-guests").hidden = v.guests.length > 0;
  $("guests").replaceChildren(...v.guests.map((g) => {
    const tr = document.createElement("tr");
    const cell = (text) => {
      const td = document.createElement("td");
      td.textContent = text;
      return td;
    };
    const thumb = document.createElement("td");
    if (g.poster) {
      const img = document.createElement("img");
      img.src = g.poster;
      img.alt = "";
      img.width = 96;
      img.height = 54;
      thumb.append(img);
    }
    const state = g.removed ? "removed, collecting" : { planned: "waiting", submitted: "at OpenRouter", done: "on the wall", failed: "failed" }[g.status];
    const stateTd = cell(state);
    if (g.error && g.status !== "done") stateTd.title = g.error;
    if (g.status === "failed") stateTd.classList.add("bad");
    const cost = g.status === "done" || g.status === "failed" ? (view.offline ? "free" : `${usd(g.cost_usd)}${g.cost_estimated ? " est." : ""}`) : "";
    const remove = document.createElement("td");
    if (!g.removed) {
      const btn = document.createElement("button");
      btn.className = "quiet small";
      btn.type = "button";
      btn.textContent = "Remove";
      btn.addEventListener("click", async () => {
        try {
          view = await api("/api/operator/remove", { id: g.id });
          render();
        } catch (err) {
          alertLine(err.message);
        }
      });
      remove.append(btn);
    }
    tr.append(cell(new Date(g.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })), thumb, cell(v.styles.find((s) => s.id === g.style)?.label ?? g.style), stateTd, cell(cost), cell(g.wall_time_s ? `${g.wall_time_s} s` : ""), remove);
    if (g.error && g.status === "failed") {
      const err = document.createElement("tr");
      err.className = "error-row";
      const td = cell(g.error);
      td.colSpan = 7;
      err.append(td);
      return [tr, err];
    }
    return [tr];
  }).flat());
}

function alertLine(text) {
  $("end-status").hidden = false;
  $("end-status").textContent = text;
  $("end-status").classList.add("error");
}

$("pin-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  pin = $("pin").value;
  try {
    sessionStorage.setItem("operator-pin", pin);
  } catch {}
  await load();
});

$("pause").addEventListener("click", async () => {
  try {
    view = await api("/api/operator/pause", { paused: !view.paused });
    render();
  } catch (err) {
    alertLine(err.message);
  }
});

$("resume-submits").addEventListener("click", async () => {
  try {
    view = await api("/api/operator/resume-submits", {});
    render();
  } catch (err) {
    alertLine(err.message);
  }
});

$("end").addEventListener("click", () => {
  $("confirm").hidden = false;
  $("confirm-text").textContent = `This deletes ${view.guests.length} guests' photos and loops. It cannot be undone.`;
  $("end-yes").focus();
});
$("end-no").addEventListener("click", () => {
  $("confirm").hidden = true;
});
$("end-yes").addEventListener("click", async () => {
  $("confirm").hidden = true;
  try {
    const result = await api("/api/operator/end", { confirm: "END" });
    view = result;
    render();
    $("end-status").hidden = false;
    $("end-status").classList.remove("error");
    $("end-status").textContent = `Deleted ${result.ended.deleted} guests' files. The event cost ${result.offline ? "nothing (mock)" : usd(result.ended.spentUsd)}. A fresh event has started.`;
  } catch (err) {
    alertLine(err.message);
  }
});

load();
setInterval(load, 3000);

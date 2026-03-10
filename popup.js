const STORAGE_KEY = "pq_queue_v1";

async function loadQueue() {
  const data = await chrome.storage.local.get([STORAGE_KEY]);
  return Array.isArray(data[STORAGE_KEY]) ? data[STORAGE_KEY] : [];
}

async function saveQueue(queue) {
  await chrome.storage.local.set({ [STORAGE_KEY]: queue });
  try { chrome.runtime.sendMessage({ type: "PQ_BADGE_REFRESH" }); } catch {}
}

function fmtTime(ts) {
  try {
    return new Date(ts).toLocaleString();
  } catch {
    return String(ts);
  }
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs && tabs.length ? tabs[0] : null;
}

async function sendToContent(type, payload = {}) {
  const tab = await getActiveTab();
  if (!tab || !tab.id) return null;

  try {
    const res = await chrome.tabs.sendMessage(tab.id, { type, ...payload });
    return res || null;
  } catch {
    return null;
  }
}

async function render() {
  const list = document.getElementById("list");
  const subtitle = document.getElementById("subtitle");

  const queue = await loadQueue();

  let state = await sendToContent("PQ_GET_STATE");
  if (!state) state = { queueLength: queue.length, sendAvailable: null, busy: null };

  const sendText =
    state.sendAvailable === null
      ? "unknown"
      : state.sendAvailable
      ? "available"
      : "not available";

  const busyText =
    state.busy === null ? "" : state.busy ? ", streaming is active" : ", not streaming";

  subtitle.textContent = `${queue.length} queued, send is ${sendText}${busyText}`;

  list.innerHTML = "";

  if (!queue.length) {
    const div = document.createElement("div");
    div.className = "empty";
    div.textContent = "Queue is empty.";
    list.appendChild(div);
    return;
  }

  const tpl = document.getElementById("rowTpl");

  queue.forEach((item) => {
    const node = tpl.content.cloneNode(true);
    node.querySelector(".time").textContent = fmtTime(item.ts);
    node.querySelector(".text").textContent = item.text;

    node.querySelector(".delete").addEventListener("click", async () => {
      const q = await loadQueue();
      const next = q.filter((x) => x.id !== item.id);
      await saveQueue(next);
      await render();
    });

    list.appendChild(node);
  });
}

async function clearAll() {
  await saveQueue([]);
  await render();
}

async function flushNow() {
  const res = await sendToContent("PQ_FLUSH_NOW");
  if (res) {
    console.log("[PQ] FLUSH_NOW", res);
  } else {
    console.warn("[PQ] FLUSH_NOW: no response from content script");
  }
  await render();
}

document.getElementById("refresh").addEventListener("click", render);
document.getElementById("clearAll").addEventListener("click", clearAll);
document.getElementById("flushNow").addEventListener("click", flushNow);

render().catch(() => {});

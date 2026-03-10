const STORAGE_KEY = "pq_queue_v1";

async function getQueueLength() {
  const data = await chrome.storage.local.get([STORAGE_KEY]);
  const q = Array.isArray(data[STORAGE_KEY]) ? data[STORAGE_KEY] : [];
  return q.length;
}

async function updateBadge() {
  const len = await getQueueLength();
  const text = len > 0 ? String(len) : "";
  await chrome.action.setBadgeText({ text });

  // Keep it readable on most themes
  await chrome.action.setBadgeBackgroundColor({ color: "#111827" });
}

chrome.runtime.onInstalled.addListener(() => {
  updateBadge().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  updateBadge().catch(() => {});
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  if (changes[STORAGE_KEY]) updateBadge().catch(() => {});
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    if (!msg || typeof msg !== "object") return sendResponse({ ok: false });

    if (msg.type === "PQ_BADGE_REFRESH") {
      await updateBadge();
      return sendResponse({ ok: true });
    }

    return sendResponse({ ok: false });
  })().catch(() => sendResponse({ ok: false }));

  return true;
});

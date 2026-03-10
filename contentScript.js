// Prompt Queue Sender (content script)
// Key fix: registered at document_start to beat page listeners that may stop propagation.
//
// Detects:
// - Busy/streaming: button[data-testid="stop-button"] (aria-label often "Stop streaming")
// - Send: #composer-submit-button (when not stop-button) OR button[data-testid="send-button"]
// - Editor: #prompt-textarea (contenteditable) with fallbacks
//
// Behavior:
// - Hook Enter (not Shift+Enter) and queue only while stop-button/busy is present.
// - Stack prompts by splitting on 2+ newlines.
// - Every second, check for stop-button and advance queue:
//   stop current generation (if needed), then send oldest queued prompt.

const STORAGE_KEY = "pq_queue_v1";

let observer = null;
let flushTimer = null;
let isFlushing = false;
let lastEnterHandledAt = 0;

function now() { return Date.now(); }
function uid() { return `${Date.now()}_${Math.random().toString(16).slice(2)}`; }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function isVisible(el) {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;

  const style = window.getComputedStyle(el);
  if (!style) return true;
  if (style.display === "none") return false;
  if (style.visibility === "hidden" || style.visibility === "collapse") return false;
  if (Number.parseFloat(style.opacity || "1") === 0) return false;
  if (el.hidden) return false;
  if (el.getAttribute("aria-hidden") === "true") return false;

  const vw = window.innerWidth || document.documentElement.clientWidth || 0;
  const vh = window.innerHeight || document.documentElement.clientHeight || 0;
  if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) return false;

  return true;
}

function getEditor() {
  const direct = document.querySelector('#prompt-textarea[contenteditable="true"]');
  if (direct) return direct;

  const roleBox = document.querySelector('[contenteditable="true"][role="textbox"]');
  if (roleBox) return roleBox;

  const candidates = Array.from(document.querySelectorAll('[contenteditable="true"]')).filter(isVisible);
  if (!candidates.length) return null;

  candidates.sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom);
  return candidates[0];
}

function getStopButton() {
  const b = document.querySelector('button[data-testid="stop-button"]');
  return b && isVisible(b) ? b : null;
}

function hasStreamingComposerButton() {
  const b = document.querySelector('button#composer-submit-button[aria-label="Stop streaming"]');
  return !!(b && isVisible(b) && !isButtonDisabled(b));
}

function getSendButton() {
  const byId = document.querySelector("#composer-submit-button");
  if (byId && byId.getAttribute("data-testid") !== "stop-button") return byId;

  const byTestId = document.querySelector('button[data-testid="send-button"]');
  if (byTestId && isVisible(byTestId)) return byTestId;

  // New ChatGPT UI: view-transition-name for the submit button
  const byVT = document.querySelector('button[style*="--vt-composer-submit-button"]');
  if (byVT && isVisible(byVT) && !isButtonDisabled(byVT)) return byVT;

  // Fallback: composer-submit-button-color class with send-like aria-label
  const byClass = Array.from(document.querySelectorAll("button.composer-submit-button-color"))
    .find((b) => isVisible(b) && /send/i.test(b.getAttribute("aria-label") || ""));
  if (byClass) return byClass;

  const aria = Array.from(document.querySelectorAll("button[aria-label]"))
    .find((b) => isVisible(b) && /send/i.test(b.getAttribute("aria-label") || ""));
  return aria || null;
}

function getVoiceButton() {
  // New UI: "Dictate button" with class composer-btn
  const dictate = document.querySelector('button[aria-label="Dictate button"].composer-btn');
  if (dictate && isVisible(dictate)) return dictate;

  // view-transition-name for the speech button
  const byVT = document.querySelector('button[style*="--vt-composer-speech-button"]');
  if (byVT && isVisible(byVT)) return byVT;

  // Legacy: "Start Voice" aria-label
  const byAria = Array.from(document.querySelectorAll('button[aria-label]'))
    .find((b) => isVisible(b) && /start\s*voice|dictate/i.test(b.getAttribute("aria-label") || ""));
  if (byAria) return byAria;

  const byClass = Array.from(document.querySelectorAll("button.composer-submit-button-color"))
    .find((b) => isVisible(b) && /start\s*voice|dictate/i.test(b.getAttribute("aria-label") || ""));
  return byClass || null;
}

function isButtonDisabled(btn) {
  if (!btn) return true;
  const ariaDisabled = btn.getAttribute("aria-disabled");
  const disabledAttr = btn.hasAttribute("disabled");
  const className = (btn.className || "").toString().toLowerCase();
  if (disabledAttr) return true;
  if (ariaDisabled === "true") return true;
  if (className.includes("disabled")) return true;
  return false;
}

function isBusy() {
  if (hasStreamingComposerButton()) return true;
  const stop = getStopButton();
  return !!stop && !isButtonDisabled(stop);
}

function isSendAvailable() {
  const btn = getSendButton();
  return !!btn && !isButtonDisabled(btn);
}

function hasSendButton() {
  return !!getSendButton();
}

function hasSubmitLikeButton() {
  return !!getSendButton() || !!getVoiceButton();
}

function isVoiceAvailable() {
  const btn = getVoiceButton();
  return !!btn && !isButtonDisabled(btn);
}

function isSubmitActionAvailable() {
  return isSendAvailable() || isVoiceAvailable();
}

function readEditorText(editor) {
  // ProseMirror uses <p> blocks, innerText is reliable enough here.
  return (editor.innerText || "").trim();
}

function clearEditor(editor) {
  editor.focus();
  try {
    editor.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "deleteContentBackward", data: null }));
  } catch { }
  try {
    document.execCommand("selectAll", false, null);
    document.execCommand("delete", false, null);
  } catch {
    editor.textContent = "";
  }
  editor.textContent = "";
  editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
  editor.dispatchEvent(new Event("change", { bubbles: true }));
}

function setEditorTextDomFallback(editor, text) {
  // ProseMirror commonly stores text in <p> blocks.
  const lines = String(text).split("\n");
  editor.innerHTML = "";
  for (const line of lines) {
    const p = document.createElement("p");
    p.textContent = line || "";
    editor.appendChild(p);
  }
}

function placeCaretAtEnd(el) {
  try {
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  } catch { }
}

function setEditorText(editor, text) {
  editor.focus();
  try {
    editor.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: String(text) }));
  } catch { }
  let inserted = false;
  try {
    document.execCommand("selectAll", false, null);
    inserted = document.execCommand("insertText", false, text);
  } catch {
    inserted = false;
  }
  if (!inserted || readEditorText(editor) !== String(text).trim()) {
    setEditorTextDomFallback(editor, text);
  }
  if (readEditorText(editor) !== String(text).trim()) {
    editor.textContent = String(text);
  }
  placeCaretAtEnd(editor);
  editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: String(text) }));
  editor.dispatchEvent(new Event("change", { bubbles: true }));
  editor.dispatchEvent(new KeyboardEvent("keyup", { key: "a", bubbles: true }));
}

async function nudgeComposerState(editor) {
  if (!editor) return;
  editor.focus();
  try {
    // Mimic a real user keystroke cycle to wake React/ProseMirror state.
    document.execCommand("insertText", false, " ");
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: " " }));
    await sleep(10);
    document.execCommand("delete", false, null);
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward", data: null }));
  } catch { }
  editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", code: "Backspace", bubbles: true }));
  editor.dispatchEvent(new KeyboardEvent("keyup", { key: "Backspace", code: "Backspace", bubbles: true }));
}

function splitStackedPrompts(text) {
  return text
    .split(/\n{2,}/g)
    .map((s) => s.trim())
    .filter(Boolean);
}

async function loadQueue() {
  const data = await chrome.storage.local.get([STORAGE_KEY]);
  return Array.isArray(data[STORAGE_KEY]) ? data[STORAGE_KEY] : [];
}

async function saveQueue(queue) {
  await chrome.storage.local.set({ [STORAGE_KEY]: queue });
  try { chrome.runtime.sendMessage({ type: "PQ_BADGE_REFRESH" }); } catch { }
}

async function enqueueMany(texts) {
  const queue = await loadQueue();
  for (const t of texts) queue.push({ id: uid(), text: t, ts: now() });
  await saveQueue(queue);
}

async function dequeueOldest() {
  const queue = await loadQueue();
  const item = queue.shift();
  await saveQueue(queue);
  return item || null;
}

async function peekOldest() {
  const queue = await loadQueue();
  return queue.length ? queue[0] : null;
}

function scheduleFlush(reason) {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => flushQueue(reason).catch(() => { }), 250);
}

async function clickSendButton() {
  const btn = getSendButton();
  if (!btn || isButtonDisabled(btn)) return false;
  btn.click();
  return true;
}

async function clickSubmitLikeButton() {
  const sendBtn = getSendButton();
  if (sendBtn && !isButtonDisabled(sendBtn)) {
    sendBtn.click();
    return true;
  }
  return false;
}

async function submitByEnter(editor) {
  if (!editor) return false;
  editor.focus();
  const ev = new KeyboardEvent("keydown", {
    key: "Enter",
    code: "Enter",
    keyCode: 13,
    which: 13,
    bubbles: true,
    cancelable: true
  });
  return editor.dispatchEvent(ev);
}

async function waitUntilSendEnabled(timeoutMs = 4000, stepMs = 80) {
  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    if (isSendAvailable()) return true;
    await sleep(stepMs);
  }
  return isSendAvailable();
}

async function waitForSubmitEffect(editor, timeoutMs = 2500, stepMs = 80) {
  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    if (isBusy()) return true;
    if (!readEditorText(editor)) return true;
    await sleep(stepMs);
  }
  return isBusy() || !readEditorText(editor);
}

async function flushQueue(reason) {
  if (isFlushing) return;
  const oldest = await peekOldest();
  if (!oldest) return;

  const editor = getEditor();
  if (!editor) return;

  isFlushing = true;
  try {
    // If stop streaming is active, do not inject a new prompt yet.
    if (isBusy()) return;

    clearEditor(editor);
    await sleep(30);
    setEditorText(editor, oldest.text);
    if (readEditorText(editor) !== String(oldest.text).trim()) return;
    if (!isSendAvailable()) {
      await nudgeComposerState(editor);
    }
    const readyToSend = await waitUntilSendEnabled(4000, 80);
    if (!readyToSend) {
      const enterSent = await submitByEnter(editor);
      if (!enterSent) return;
      const submitEffect = await waitForSubmitEffect(editor, 2500, 80);
      if (!submitEffect) return;
      await dequeueOldest();
      scheduleFlush("post-send");
      return;
    }

    let clicked = await clickSendButton();
    if (!clicked) {
      clicked = await clickSubmitLikeButton();
    }
    if (!clicked) {
      const enterSent = await submitByEnter(editor);
      if (!enterSent) return;
    }
    const submitEffect = await waitForSubmitEffect(editor, 2500, 80);
    if (!submitEffect) return;

    await dequeueOldest();
    scheduleFlush("post-send");
  } finally {
    isFlushing = false;
  }
}

async function getDebugState() {
  const queue = await loadQueue();
  return {
    queueLength: queue.length,
    busy: isBusy(),
    hasEditor: !!getEditor(),
    hasSendButton: hasSendButton(),
    sendAvailable: isSendAvailable(),
    voiceAvailable: isVoiceAvailable(),
    submitReady: isSubmitActionAvailable()
  };
}

function shouldHandleEnter(e) {
  // Prefer key and code when available
  const isEnter = e.key === "Enter" || e.code === "Enter" || e.keyCode === 13;
  if (!isEnter) return false;
  if (e.shiftKey) return false;
  if (e.ctrlKey || e.metaKey || e.altKey) return false;

  const t = now();
  if (t - lastEnterHandledAt < 150) return false;
  lastEnterHandledAt = t;
  return true;
}

async function maybeQueueFromEditor(e) {
  const editor = getEditor();
  if (!editor) return false;

  const target = e.target;
  if (!(target === editor || editor.contains(target))) return false;

  const text = readEditorText(editor);
  if (!text) return false;

  const chunks = splitStackedPrompts(text);
  if (!chunks.length) return false;

  if (isBusy()) {
    try {
      e.preventDefault();
      e.stopPropagation();
      if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
    } catch { }
    await enqueueMany(chunks);
    clearEditor(editor);
    return true;
  }

  setTimeout(() => scheduleFlush("enter-send-available"), 450);
  return false;
}

async function onKeyDown(e) {
  if (!shouldHandleEnter(e)) return;
  if (!isBusy()) return;
  await maybeQueueFromEditor(e);
}

// Some editors trigger enter handling via beforeinput ("insertParagraph").
async function onBeforeInput(e) {
  // Only care about paragraph insertions
  if (e.inputType !== "insertParagraph" && e.inputType !== "insertLineBreak") return;
  // If user is holding shift, ProseMirror may use insertLineBreak, but we cannot read shift here reliably.
  // We'll avoid breaking Shift+Enter by only acting while stop-button/busy is present.
  if (!isBusy()) return;

  await maybeQueueFromEditor(e);
}

function attachKeyListeners() {
  // Capture phase, as early as possible.
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("beforeinput", onBeforeInput, true);
}

function startObserver() {
  if (observer) observer.disconnect();
  observer = new MutationObserver(() => scheduleFlush("mutation"));
  observer.observe(document.documentElement || document.body, { childList: true, subtree: true, attributes: true });
}

function startFallbackPolling() {
  setInterval(() => scheduleFlush("poll"), 1000);
}

function handleRuntimeMessages() {
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    (async () => {
      if (!msg || typeof msg !== "object") return sendResponse({ ok: false });

      if (msg.type === "PQ_GET_STATE") {
        const queue = await loadQueue();
        return sendResponse({ ok: true, queueLength: queue.length, busy: isBusy(), sendAvailable: isSubmitActionAvailable() });
      }

      if (msg.type === "PQ_FLUSH_NOW") {
        const before = await getDebugState();
        await flushQueue("popup-flush-now");
        const after = await getDebugState();
        return sendResponse({ ok: true, ...after, debugBefore: before, debugAfter: after });
      }

      return sendResponse({ ok: false });
    })().catch(() => sendResponse({ ok: false }));

    return true;
  });
}

(function init() {
  attachKeyListeners();
  // Delay observers until documentElement exists
  if (document.documentElement) startObserver();
  else window.addEventListener("DOMContentLoaded", startObserver, { once: true });

  startFallbackPolling();
  handleRuntimeMessages();
  scheduleFlush("init");
})();

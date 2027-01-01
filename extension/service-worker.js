// Starts and ends a session: tab capture, the offscreen document that does the work, and the Meet tab.
// The offscreen document only has chrome.runtime, so everything for Meet is relayed here.

import { LINES_KEY, LISTENING_KEY, mergeLine } from "../src/session/lines.mjs";
import { PROBLEM_KEY, SESSION_KEY } from "../src/session/keys.mjs";
import { isCallUrl, isMeetUrl } from "../src/session/meet.mjs";
import { SETTINGS_KEY, loadSettings, needsVoice } from "../src/settings.mjs";
import { loadWords, t } from "../src/ui/i18n.mjs";
import { MODELS_KEY } from "../src/voice/models.mjs";
import { modelsReady } from "../src/voice/ready.mjs";

const BADGE = { preparing: "…", running: "●", idle: "" };
const BADGE_COLOR = "#0f766e";

const quiet = (sent) => Promise.resolve(sent).catch(() => undefined);

// Until a choice is saved it follows the browser's language, as on both pages.
/** A sentence for the call. The browser can lose the words of an extension: then they come from the package. */
const word = async (api, key) => api.i18n.getMessage(key) || loadWords().then(() => t(key));
const loadChoice = (api) => loadSettings(api.storage.local, api.i18n.getUILanguage());

const readSession = async (api) => (await api.storage.session.get(SESSION_KEY))[SESSION_KEY] || null;

// One change at a time: "ready", "muted" and the answer to the start arrive close together.
let changes = Promise.resolve();
function changeSession(api, change) {
  const next = changes.then(async () => {
    const before = await readSession(api);
    const after = change(before);
    if (after && after !== before) await api.storage.session.set({ [SESSION_KEY]: after });
    if (!after && before) await api.storage.session.remove(SESSION_KEY);
    await showBadge(api, after ? after.state : "idle");
    return after;
  });
  changes = next.catch(() => undefined);
  return next;
}

async function showBadge(api, state) {
  await quiet(api.action.setBadgeBackgroundColor({ color: BADGE_COLOR }));
  await quiet(api.action.setBadgeText({ text: BADGE[state] }));
}

// "translating" and "sent" for the same sentence arrive close together too.
let linesWrite = Promise.resolve();
export function recordLine(line, api, now = Date.now()) {
  linesWrite = linesWrite.then(async () => {
    const lines = (await api.storage.session.get(LINES_KEY))[LINES_KEY];
    await api.storage.session.set({ [LINES_KEY]: mergeLine(lines, line, now) });
  }).catch(() => undefined);
  return linesWrite;
}

export const recordListening = (listening, api, now = Date.now()) =>
  quiet(api.storage.session.set({ [LISTENING_KEY]: { listening: listening === true, at: now } }));

// The start that is under way. A second click gets the same answer.
let starting = null;
// Grows with every stop, so a start can tell that it was stopped.
let stops = 0;

/** What the popup shows. A session whose work has vanished is cleaned up, so Meet gets its microphone back. */
export async function sessionStatus(api) {
  const session = await readSession(api);
  if (!session) return { state: "idle" };
  if (await isAlive(api)) return session;
  await stopSession(api, "problemStopped");
  return { state: "idle" };
}

const isAlive = async (api) => Boolean(starting) || api.offscreen.hasDocument();

// Meet gets its own microphone back first, then capture and translation stop.
// problem: why it ended by itself. The user looks at the call then, so the call says it too.
export async function stopSession(api, problem = null) {
  stops += 1;
  const session = await readSession(api);
  if (session) {
    await quiet(api.tabs.sendMessage(session.tabId, { type: "deactivate" }));
    if (problem) await quiet(api.tabs.sendMessage(session.tabId, { type: "caption", text: `MeetVoice: ${await word(api, problem)}` }));
  }
  if (await api.offscreen.hasDocument()) await quiet(api.offscreen.closeDocument());
  await changeSession(api, () => null);
  await api.storage.session.remove(LISTENING_KEY);
  if (problem) await api.storage.session.set({ [PROBLEM_KEY]: problem });
  return { ok: true };
}

export function startSession(message, api) {
  if (!starting) {
    starting = start(message, api).finally(() => {
      starting = null;
    });
  }
  return starting;
}

async function start({ tabId }, api) {
  const tab = tabId ? await api.tabs.get(tabId).catch(() => null) : null;
  if (!tab || !isMeetUrl(tab.url)) return { ok: false, problem: "problemNotMeet" };
  if (!isCallUrl(tab.url)) return { ok: false, problem: "problemNoCall" };
  // A tab that is already captured cannot be captured again. Start from a clean state.
  await stopSession(api);
  const before = stops;
  await api.storage.session.remove([LINES_KEY, PROBLEM_KEY]);
  const hello = await quiet(api.tabs.sendMessage(tabId, { type: "hello" }));
  if (!hello || !hello.ok) return { ok: false, problem: "problemReload" };

  const settings = await loadChoice(api);
  const models = (await api.storage.local.get(MODELS_KEY))[MODELS_KEY];
  const { speakOut, readAloud } = settings;
  await changeSession(api, () => ({ tabId, state: "preparing", mic: false, muted: false, speakOut, readAloud }));
  // From now on, so a call that ends while the models are loading ends the session as well.
  await quiet(api.tabs.sendMessage(tabId, { type: "watch" }));
  try {
    await api.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["USER_MEDIA"],
      justification: "Hear the captured Meet tab and the microphone, and translate both on this computer.",
    });
    const streamId = await api.tabCapture.getMediaStreamId({ targetTabId: tabId });
    const attached = await api.runtime.sendMessage({
      target: "offscreen",
      type: "attach-stream",
      streamId,
      tabId,
      settings,
      device: models && models.device,
    });
    if (!attached || !attached.ok) throw new Error((attached && attached.error) || "offscreen document");
    const session = await changeSession(api, (now) => now && { ...now, mic: attached.mic === true });
    // Stopped in the meantime: the document that was made after that must not go on listening.
    if (!session) await stopSession(api);
    return { ok: true, mic: attached.mic === true, audio: attached.audio };
  } catch (error) {
    const isStopped = stops !== before;
    await stopSession(api);
    // What the user asked for is not a problem.
    if (isStopped) return { ok: true, mic: false };
    console.warn("MeetVoice:", error);
    return { ok: false, problem: "problemStart" };
  }
}

/** The models are loaded: from now on the call is translated. */
export async function sessionReady({ mic }, api) {
  const session = await changeSession(api, (now) => now && { ...now, state: "running", mic: mic === true });
  if (session) await connectMeet(session, api);
}

async function connectMeet({ tabId, speakOut, mic }, api) {
  await quiet(api.tabs.sendMessage(tabId, { type: "watch" }));
  // The user's own voice leaves the call only when a translated one can take its place.
  if (speakOut && mic) await quiet(api.tabs.sendMessage(tabId, { type: "activate" }));
}

// The user's own voice is back in the call, and the call is still watched.
async function releaseMeet({ tabId }, api) {
  await quiet(api.tabs.sendMessage(tabId, { type: "deactivate" }));
  await quiet(api.tabs.sendMessage(tabId, { type: "watch" }));
}

/** Another choice on the setup page in the middle of a call: it counts from the next sentence on. */
export async function settingsChanged(api) {
  if (starting) await quiet(starting);
  if (!(await readSession(api))) return;
  const settings = await loadChoice(api);
  const { speakOut, readAloud } = settings;
  const session = await changeSession(api, (now) => now && { ...now, state: "preparing", speakOut, readAloud });
  if (!session) return;
  await releaseMeet(session, api);
  await quiet(api.runtime.sendMessage({ target: "offscreen", type: "settings", settings }));
}

/** The microphone was unplugged and there is no other one. Their side is still translated. */
export async function microphoneLost(api) {
  const session = await changeSession(api, (now) => now && { ...now, mic: false });
  if (session) await releaseMeet(session, api);
}

/** Muted in Meet means muted here; a call that is over ends the session. Told on every change and every few seconds. */
export async function callStatus({ muted, ended }, sender, api) {
  const session = await readSession(api);
  if (!sender.tab) return;
  // A page that is still being translated for, by nobody: it gets its own microphone back.
  if (!session || sender.tab.id !== session.tabId) {
    await quiet(api.tabs.sendMessage(sender.tab.id, { type: "deactivate" }));
    return;
  }
  if (ended) {
    await stopSession(api);
    return;
  }
  if (!(await isAlive(api))) {
    await stopSession(api, "problemStopped");
    return;
  }
  const isMuted = muted === true;
  await quiet(api.runtime.sendMessage({ target: "offscreen", type: "mute", muted: isMuted }));
  await changeSession(api, (now) => (now && now.muted !== isMuted ? { ...now, muted: isMuted } : now));
}

/** What a session cannot work without failed. Models that seem complete and are not: the setup page offers them again. */
export async function voiceFailed({ problem }, api, caches = globalThis.caches) {
  if (problem === "problemModels") {
    const { local } = api.storage;
    const { ok } = await modelsReady({ storage: local, caches, withVoice: needsVoice(await loadChoice(api)) });
    if (ok) await local.remove(MODELS_KEY);
  }
  await stopSession(api, problem);
}

/** The Meet tab was reloaded or went somewhere else. */
export async function tabChanged(tabId, change, tab, api) {
  if (change.status !== "complete" && !change.url) return;
  const session = await readSession(api);
  if (!session || session.tabId !== tabId) return;
  if (!isCallUrl(tab.url)) await stopSession(api);
  else if (change.status === "complete" && session.state === "running") await connectMeet(session, api);
}

/** Offscreen to Meet: captions and translated speech, for the tab of this session only. */
export async function relayToMeet({ tabId, payload }, api) {
  const session = await readSession(api);
  if (!payload || !session || session.tabId !== tabId) return false;
  const { key, ...message } = payload;
  if (key) message.text = await word(api, key);
  await quiet(api.tabs.sendMessage(tabId, message));
  return true;
}

const ANSWERED = {
  "start-session": startSession,
  "stop-session": (_message, api) => stopSession(api),
  "session-status": (_message, api) => sessionStatus(api),
};
const NOTED = {
  "to-meet": relayToMeet,
  "voice-ready": sessionReady,
  "voice-failed": voiceFailed,
  "mic-lost": (_message, api) => microphoneLost(api),
  "spoken-line": ({ line }, api) => recordLine(line, api),
  "mic-activity": ({ listening }, api) => recordListening(listening, api),
};

export function install(api) {
  api.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || message.target === "offscreen") return undefined;
    // A content script lives in a web page: it may only tell about the call.
    if (sender.tab && !String(sender.url).startsWith(api.runtime.getURL(""))) {
      if (message.type === "call-status") void callStatus(message, sender, api);
      return undefined;
    }
    if (Object.hasOwn(NOTED, message.type)) void NOTED[message.type](message, api);
    if (!Object.hasOwn(ANSWERED, message.type)) return undefined;
    ANSWERED[message.type](message, api).then(sendResponse, () => sendResponse({ ok: false, problem: "problemStart" }));
    return true;
  });
  api.tabs.onUpdated.addListener((tabId, change, tab) => void tabChanged(tabId, change, tab, api));
  api.tabs.onRemoved.addListener(async (tabId) => {
    const session = await readSession(api);
    if (session && session.tabId === tabId) await stopSession(api);
  });
  api.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[SETTINGS_KEY]) void settingsChanged(api);
  });
  // The first thing after installing is the setup page.
  api.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === "install") void api.runtime.openOptionsPage();
  });
}

if (globalThis.chrome && globalThis.chrome.runtime && globalThis.chrome.runtime.onMessage) install(globalThis.chrome);

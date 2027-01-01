// The small window: one sentence, one button. What it shows is decided in state.mjs.

import { languageName } from "../languages.mjs";
import { PROBLEM_KEY, SESSION_KEY } from "../session/keys.mjs";
import { LINES_KEY, LISTENING_KEY } from "../session/lines.mjs";
import { loadSettings, needsVoice, saveSettings } from "../settings.mjs";
import { bindChoices } from "./choices.mjs";
import { loadWords, localizeDocument, t, uiLocale } from "./i18n.mjs";
import { isSupported, popupView } from "./state.mjs";
import { createTranscript, isListening } from "./transcript.mjs";

export const MEET_URL = "https://meet.google.com/";
const TICK_MS = 1000;

// The sentence and the button of each view. A view without a button has nothing to press.
const VIEWS = {
  unsupported: { lead: "unsupported" },
  setup: { lead: "setupLead", button: "setupButton" },
  openMeet: { lead: "problemNotMeet", button: "openMeet" },
  joinCall: { lead: "problemNoCall" },
  ready: { button: "start" },
};
// Problems that go away with a fresh Meet page.
const RELOAD = new Set(["problemReload", "problemStart"]);

export async function openPopup({ doc, api, packsReady, modelsReady, close = () => {} }) {
  await loadWords();
  localizeDocument(doc);
  const at = (id) => doc.getElementById(id);
  const { local, session: memory } = api.storage;
  const transcript = createTranscript(doc, at("lines"));
  const state = { settings: null, tab: null, session: null, models: false, packs: false, supported: false, lines: [], heard: null };
  let view = null;
  let checks = 0;

  function drawCall(now = Date.now()) {
    const { session, settings, tab, lines, heard } = state;
    const isRunning = session.state === "running";
    const pair = [settings.theirLanguage, settings.myLanguage].map((code) => languageName(code, uiLocale()));
    at("call").dataset.state = session.state;
    at("call-title").textContent = t(isRunning ? "running" : "preparing");
    at("call-pair").textContent = pair.join(session.speakOut ? " ⇄ " : " → ");
    at("muted").hidden = !(isRunning && session.speakOut && session.mic && session.muted);
    at("no-microphone").hidden = !(isRunning && session.speakOut && !session.mic);
    at("go-to-call").hidden = Boolean(tab) && tab.id === session.tabId;
    const count = transcript.render(lines, now);
    const hears = isRunning && isListening(heard, now);
    at("listening").hidden = !hears;
    at("lines-empty").hidden = !isRunning || count > 0 || hears;
  }

  function draw() {
    view = popupView(state);
    const isCall = view === "running" || view === "preparing";
    const { lead, button } = VIEWS[view] || {};
    // A missing translation can be answered with another language, so the choices stay.
    const isPackOnly = view === "setup" && state.models;
    at("choices").hidden = !(view === "ready" || isPackOnly);
    at("lead").textContent = lead ? t(isPackOnly ? "packLead" : lead) : "";
    at("main").hidden = !button;
    if (button) at("main").textContent = t(button);
    at("captions-note").hidden = view !== "ready";
    at("call").hidden = !isCall;
    if (isCall) drawCall();
  }

  function showProblem(key) {
    at("problem").textContent = key ? t(key) : "";
    at("reload").hidden = !RELOAD.has(key);
  }

  const choices = bindChoices(doc, async (next) => {
    state.settings = await saveSettings(local, next);
    showProblem(null);
    await check();
  });

  // Are the models and the translation for the current choice here? A newer check wins.
  async function check() {
    const id = (checks += 1);
    const { settings } = state;
    const [models, packs] = state.supported
      ? await Promise.all([modelsReady({ storage: local, withVoice: needsVoice(settings) }), packsReady(settings)])
      : [{ ok: false }, false];
    if (id !== checks) return;
    Object.assign(state, { models: models.ok, packs });
    choices.show(settings);
    draw();
  }

  async function start() {
    showProblem(null);
    at("main").disabled = true;
    const result = await api.runtime.sendMessage({ type: "start-session", tabId: state.tab.id }).catch(() => null);
    at("main").disabled = false;
    if (!result || !result.ok) showProblem((result && result.problem) || "problemStart");
  }

  const openSettings = async () => {
    await api.runtime.openOptionsPage();
    close();
  };
  const PRESSED = {
    ready: start,
    setup: openSettings,
    async openMeet() {
      await api.tabs.create({ url: MEET_URL });
      close();
    },
  };

  at("main").addEventListener("click", () => PRESSED[view]());
  at("settings").addEventListener("click", openSettings);
  at("allow-microphone").addEventListener("click", openSettings);
  at("stop").addEventListener("click", () => api.runtime.sendMessage({ type: "stop-session" }));
  at("reload").addEventListener("click", async () => {
    await api.tabs.reload(state.tab.id);
    close();
  });
  at("go-to-call").addEventListener("click", async () => {
    await api.tabs.update(state.session.tabId, { active: true });
    close();
  });

  api.storage.onChanged.addListener((changes, area) => {
    if (area !== "session") return;
    if (changes[LINES_KEY]) state.lines = changes[LINES_KEY].newValue || [];
    if (changes[LISTENING_KEY]) state.heard = changes[LISTENING_KEY].newValue || null;
    if (changes[SESSION_KEY]) state.session = changes[SESSION_KEY].newValue || null;
    if (changes[PROBLEM_KEY] && changes[PROBLEM_KEY].newValue) showProblem(changes[PROBLEM_KEY].newValue);
    draw();
  });

  const [settings, tabs, session, stored] = await Promise.all([
    loadSettings(local, uiLocale()),
    api.tabs.query({ active: true, currentWindow: true }),
    api.runtime.sendMessage({ type: "session-status" }).catch(() => null),
    memory.get([LINES_KEY, LISTENING_KEY, PROBLEM_KEY]),
  ]);
  Object.assign(state, {
    settings,
    tab: tabs[0] || null,
    session: session && session.state !== "idle" ? session : null,
    lines: stored[LINES_KEY] || [],
    heard: stored[LISTENING_KEY] || null,
    supported: isSupported(api),
  });
  if (stored[PROBLEM_KEY]) {
    showProblem(stored[PROBLEM_KEY]);
    // Shown once.
    await memory.remove(PROBLEM_KEY);
  }
  await check();
  setInterval(() => {
    if (!at("call").hidden) drawCall();
  }, TICK_MS);
}

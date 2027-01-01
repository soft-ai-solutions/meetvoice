// The setup page: choose, press one button, done. The same page holds the settings later.
// One click starts everything: the speech models, the translation and the microphone question.

import { DEFAULT_MICROPHONE, SETTINGS_KEY, loadSettings, needsVoice, saveSettings } from "../settings.mjs";
import { bindChoices } from "./choices.mjs";
import { loadWords, localizeDocument, t, uiLocale } from "./i18n.mjs";
import { createPicker } from "./picker.mjs";
import { MEET_URL } from "./popup.mjs";
import { isSupported, missingModelMegabytes, setupJobs } from "./state.mjs";

const BUTTONS = { models: "downloadAll", translation: "downloadTranslation", microphone: "allowMicrophone" };

const percent = (fraction) => Math.round(Math.max(0, Math.min(1, Number(fraction) || 0)) * 100);

/**
 * models: { device(), ready({ withVoice }), prepare({ withVoice, onProgress }) }
 * packs: { missing(settings), download(settings, onProgress) }, megabytes and work of the translation
 * microphone: { state(), request(), list(), onChange(listener) }
 * disk: navigator.storage
 */
export async function openSetup({ doc, api, packs, models, microphone, disk }) {
  await loadWords();
  localizeDocument(doc);
  const at = (id) => doc.getElementById(id);
  const { local } = api.storage;
  if (!isSupported(api)) {
    at("intro").textContent = t("unsupported");
    return;
  }

  const state = { settings: await loadSettings(local, uiLocale()), device: await models.device(), hasEars: false, hasVoice: false, packMegabytes: 0, mic: "prompt", microphones: [] };
  // What each row is doing right now: null, { progress } or { problem }.
  const doing = { models: null, translation: null, microphone: null };
  const isWorking = (name) => Boolean(doing[name] && !doing[name].problem);
  const isBusy = () => Object.keys(doing).some(isWorking);
  const modelMegabytes = () => missingModelMegabytes(state);
  const megabytes = () => modelMegabytes() + state.packMegabytes;
  const nextJobs = () => setupJobs({ ...state, modelMegabytes: modelMegabytes(), isWorking });

  function drawPart(name, isDone, text) {
    const job = doing[name];
    const row = at(`part-${name}`);
    const isNow = isWorking(name);
    row.dataset.state = isNow ? "working" : job && !isDone ? "problem" : isDone ? "done" : "todo";
    let words = isDone ? t("partReady") : text;
    if (isNow) words = job.progress === undefined ? text : t("partProgress", percent(job.progress));
    else if (job && !isDone) words = t(job.problem, megabytes());
    at(`${name}-text`).textContent = words;
    const bar = at(`${name}-progress`);
    if (!bar) return;
    bar.hidden = !isNow;
    bar.setAttribute("aria-valuenow", String(percent(job && job.progress)));
    bar.style.setProperty("--done", `${percent(job && job.progress)}%`);
  }

  function draw() {
    const { settings, packMegabytes, mic } = state;
    const [next] = nextJobs();
    const isReady = !next && !isBusy();
    at("heading").textContent = t(isReady ? "settingsHeading" : "setupHeading");
    at("voice").hidden = !settings.speakOut;
    drawPart("models", modelMegabytes() === 0, t("partSize", modelMegabytes()));
    drawPart("translation", packMegabytes === 0, t("partSize", packMegabytes));
    at("part-microphone").hidden = !settings.speakOut;
    drawPart("microphone", mic === "granted", t("microphoneAsk"));
    drawMicrophones();
    // The choices rest while something is on its way.
    at("choices").inert = isBusy();
    at("main").hidden = !next;
    if (next) at("main").textContent = t(BUTTONS[next]);
    at("keep-open").hidden = !isBusy();
    at("ready").hidden = !isReady;
  }

  // Which microphone MeetVoice hears. Names are known only after the permission.
  const field = at("microphone-field");
  const chosen = createPicker({
    doc,
    field,
    options: [],
    words: { label: t("partMicrophone") },
    onPick: (value) => choose({ ...state.settings, microphone: value }),
  });
  function drawMicrophones() {
    const { microphones, settings } = state;
    field.hidden = !microphones.length;
    chosen.setOptions(microphones);
    // A headset that is not connected now: the browser takes its default one, so that one is shown.
    const [first] = microphones;
    const used = [settings.microphone, DEFAULT_MICROPHONE].find((id) => microphones.some(({ value }) => value === id));
    chosen.setValue(used ?? (first && first.value));
  }

  async function look() {
    const { settings } = state;
    const [ears, voice, packMegabytes, mic, microphones] = await Promise.all([
      models.ready({ withVoice: false }),
      models.ready({ withVoice: true }),
      packs.missing(settings),
      microphone.state(),
      microphone.list(),
    ]);
    if (settings !== state.settings) return;
    Object.assign(state, { hasEars: ears.ok, hasVoice: voice.ok, packMegabytes, mic, microphones });
    draw();
  }

  // Runs one row.
  function run(name, job, problemOf) {
    doing[name] = {};
    const onProgress = (progress) => {
      doing[name] = { progress };
      draw();
    };
    return job(onProgress).then(
      () => {
        doing[name] = null;
      },
      (error) => {
        console.warn("MeetVoice:", error);
        doing[name] = { problem: problemOf(error) };
      },
    ).then(look);
  }

  const download = (name, work) => run(name, async (onProgress) => {
    const { quota = Infinity, usage = 0 } = await disk.estimate();
    if (quota - usage < megabytes() * 1.1e6) throw Object.assign(new Error("disk full"), { problem: "noSpace" });
    // Asks the browser not to clear the files when the disk gets full. It may say no.
    await disk.persist().catch(() => false);
    await work(onProgress);
  }, (error) => error.problem || (error.name === "QuotaExceededError" ? "noSpace" : "downloadFailed"));

  const downloadModels = () => download("models", (onProgress) => models.prepare({ withVoice: needsVoice(state.settings), onProgress }));
  const downloadTranslation = () => download("translation", (onProgress) => packs.download(state.settings, onProgress));
  const askMicrophone = () => run("microphone", () => microphone.request(), (error) => (error && error.name === "NotFoundError" ? "microphoneNone" : "microphoneBlocked"));

  const JOBS = { models: downloadModels, translation: downloadTranslation, microphone: askMicrophone };
  at("main").addEventListener("click", () => {
    for (const name of nextJobs()) void JOBS[name]();
    draw();
  });
  at("open-meet").addEventListener("click", () => api.tabs.create({ url: MEET_URL }));

  async function choose(next) {
    state.settings = await saveSettings(local, next);
    for (const name of Object.keys(doing)) doing[name] = null;
    choices.show(state.settings);
    await look();
  }
  const choices = bindChoices(doc, choose);
  choices.show(state.settings);
  // The small window can change the same choices while this page is open.
  api.storage.onChanged.addListener(async (changes, area) => {
    if (area !== "local" || !changes[SETTINGS_KEY]) return;
    state.settings = await loadSettings(local, uiLocale());
    choices.show(state.settings);
    await look();
  });
  microphone.onChange(look);
  const [shortcut] = await api.commands.getAll();
  if (shortcut && shortcut.shortcut) at("shortcut").textContent = t("shortcutHint", shortcut.shortcut);
  await look();
  at("setup").hidden = false;
}

// What the user chose. Kept in chrome.storage.local only.

import { isLanguage, languageOf } from "./languages.mjs";
import { VOICES } from "./voice/models.mjs";

export const SETTINGS_KEY = "meetvoice.settings.v1";
// The browser's own entry for the microphone chosen in the system settings.
export const DEFAULT_MICROPHONE = "default";

/**
 * myLanguage / theirLanguage: language codes.
 * speakOut: the others hear my words in their language.
 * readAloud: I hear their words in my language. Captions are always shown.
 * voice: the voice the others hear.
 * microphone: the browser's id of the microphone MeetVoice listens to.
 */
export function normalizeSettings(input, locale) {
  const source = input && typeof input === "object" ? input : {};
  const mine = isLanguage(source.myLanguage) ? source.myLanguage : languageOf(locale) || "en";
  const other = mine === "en" ? "es" : "en";
  return {
    myLanguage: mine,
    theirLanguage: isLanguage(source.theirLanguage) ? source.theirLanguage : other,
    speakOut: source.speakOut !== false,
    readAloud: source.readAloud !== false,
    voice: Object.hasOwn(VOICES, String(source.voice)) ? source.voice : "female",
    microphone: typeof source.microphone === "string" && source.microphone ? source.microphone : DEFAULT_MICROPHONE,
  };
}

export const needsVoice = (settings) => settings.speakOut || settings.readAloud;

/** Translation packs this choice needs: theirs to mine, and mine to theirs when I am spoken for. */
export function neededPacks({ myLanguage, theirLanguage, speakOut }) {
  if (myLanguage === theirLanguage) return [];
  const incoming = { sourceLanguage: theirLanguage, targetLanguage: myLanguage };
  if (!speakOut) return [incoming];
  return [incoming, { sourceLanguage: myLanguage, targetLanguage: theirLanguage }];
}

export async function loadSettings(storage, locale) {
  const got = await storage.get(SETTINGS_KEY);
  return normalizeSettings(got && got[SETTINGS_KEY], locale);
}

export async function saveSettings(storage, settings) {
  const value = normalizeSettings(settings);
  await storage.set({ [SETTINGS_KEY]: value });
  return value;
}

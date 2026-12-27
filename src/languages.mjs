// Languages that work in both directions: heard by Whisper, translated by Bergamot (every pair,
// see translate/packs.mjs) and spoken by Supertonic 3.

export const WHISPER_LANGUAGE = {
  ar: "arabic",
  bg: "bulgarian",
  cs: "czech",
  da: "danish",
  de: "german",
  el: "greek",
  en: "english",
  es: "spanish",
  fi: "finnish",
  fr: "french",
  hi: "hindi",
  hr: "croatian",
  hu: "hungarian",
  id: "indonesian",
  it: "italian",
  ja: "japanese",
  ko: "korean",
  lt: "lithuanian",
  nl: "dutch",
  pl: "polish",
  pt: "portuguese",
  ro: "romanian",
  ru: "russian",
  sk: "slovak",
  sl: "slovenian",
  sv: "swedish",
  tr: "turkish",
  uk: "ukrainian",
  vi: "vietnamese",
};
export const LANGUAGES = Object.keys(WHISPER_LANGUAGE);

export const isLanguage = (code) => typeof code === "string" && Object.hasOwn(WHISPER_LANGUAGE, code);

/** "pt-BR" to "pt"; null for a language MeetVoice does not speak. */
export function languageOf(locale) {
  const code = String(locale || "").toLowerCase().split(/[-_]/)[0];
  return isLanguage(code) ? code : null;
}

/** The name of a language in the language of the reader, for example "Almanca". */
export function languageName(code, locale) {
  try {
    const name = new Intl.DisplayNames([locale || "en"], { type: "language" }).of(code);
    return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
  } catch {
    return code;
  }
}

/** Every language with its name for the reader and its own name, sorted for the reader. */
export function languageList(locale) {
  let collator;
  try {
    collator = new Intl.Collator(locale || "en");
  } catch {
    collator = new Intl.Collator("en");
  }
  return LANGUAGES.map((value) => ({ value, label: languageName(value, locale), own: languageName(value, value) }))
    .sort((a, b) => collator.compare(a.label, b.label));
}

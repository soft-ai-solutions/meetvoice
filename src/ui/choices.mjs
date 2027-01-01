// The choices both pages share: two languages, the swap button, the switches and the voice.

import { languageList } from "../languages.mjs";
import { t, uiLocale } from "./i18n.mjs";
import { createPicker } from "./picker.mjs";
import { chooseLanguage } from "./state.mjs";

export function bindChoices(doc, onChange) {
  let settings = null;
  // Remembered at once: the next click may come before this one is saved and shown.
  const change = (next) => {
    settings = { ...settings, ...next };
    return onChange(settings);
  };
  const options = languageList(uiLocale());
  const pickers = Object.fromEntries([...doc.querySelectorAll("[data-language]")].map((field) => {
    const side = field.dataset.language;
    return [side, createPicker({
      doc,
      field,
      options,
      words: { label: t(side), search: t("searchLanguage"), none: t("noLanguage") },
      onPick: (language) => change(chooseLanguage(settings, side, language)),
    })];
  }));
  const switches = [...doc.querySelectorAll("[data-switch]")];
  for (const node of switches) {
    node.addEventListener("click", () => change({ [node.dataset.switch]: !settings[node.dataset.switch] }));
  }
  const swap = doc.getElementById("swap");
  swap.addEventListener("click", () => change({ myLanguage: settings.theirLanguage, theirLanguage: settings.myLanguage }));
  const voices = [...doc.querySelectorAll("[data-voice]")];
  voices.forEach((node, index) => {
    node.addEventListener("click", () => change({ voice: node.dataset.voice }));
    node.addEventListener("keydown", (event) => {
      if (!/^Arrow/.test(event.key)) return;
      event.preventDefault();
      const next = voices[(index + 1) % voices.length];
      next.focus();
      change({ voice: next.dataset.voice });
    });
  });

  return {
    show(next) {
      settings = next;
      for (const [side, picker] of Object.entries(pickers)) picker.setValue(settings[side]);
      for (const node of switches) node.setAttribute("aria-checked", String(settings[node.dataset.switch]));
      for (const node of voices) {
        const isChosen = node.dataset.voice === settings.voice;
        node.setAttribute("aria-checked", String(isChosen));
        node.tabIndex = isChosen ? 0 : -1;
      }
    },
  };
}

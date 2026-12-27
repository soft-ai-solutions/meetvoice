import { neededPacks } from "../src/settings.mjs";
import { packsReady } from "../src/translate/packs.mjs";
import { openPopup } from "../src/ui/popup.mjs";
import { modelsReady } from "../src/voice/ready.mjs";

void openPopup({
  doc: document,
  api: chrome,
  packsReady: (settings) => packsReady(neededPacks(settings)),
  modelsReady,
  close: () => window.close(),
});

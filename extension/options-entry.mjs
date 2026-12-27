import * as transformers from "@huggingface/transformers";
import { neededPacks } from "../src/settings.mjs";
import { downloadPacks, missingPackMegabytes } from "../src/translate/packs.mjs";
import { openSetup } from "../src/ui/setup.mjs";
import { createLocalVoice } from "../src/voice/local.mjs";
import { dropOldModels, markModelsReady, modelsReady, pickDevice } from "../src/voice/ready.mjs";

const storage = chrome.storage.local;

// Speech models: picked for this computer, downloaded once, and run once to check them.
const models = {
  device: () => pickDevice(),
  ready: ({ withVoice }) => modelsReady({ storage, withVoice }),
  async prepare({ withVoice, onProgress }) {
    const device = await pickDevice();
    const voice = createLocalVoice({ lib: transformers, device, canDownload: true, getURL: (path) => chrome.runtime.getURL(path) });
    await voice.prepare({ withVoice, onProgress });
    await markModelsReady(storage, device, withVoice);
    await dropOldModels(device).catch(() => 0);
  },
};

// The offscreen document cannot ask for the microphone. This visible page asks once for the extension.
const permission = () => navigator.permissions.query({ name: "microphone" });
const microphone = {
  state: async () => (await permission()).state,
  async request() {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const track of stream.getTracks()) track.stop();
  },
  // Without the permission the browser gives no names, and a list without names helps nobody.
  async list() {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter(({ kind, label, deviceId }) => kind === "audioinput" && label && deviceId !== "communications")
      .map(({ deviceId, label }) => ({ value: deviceId, label, own: label }));
  },
  onChange(listener) {
    void permission().then((status) => status.addEventListener("change", listener));
    navigator.mediaDevices.addEventListener("devicechange", listener);
  },
};

void openSetup({
  doc: document,
  api: chrome,
  packs: {
    missing: (settings) => missingPackMegabytes(neededPacks(settings)),
    download: (settings, onProgress) => downloadPacks(neededPacks(settings), { onProgress }),
  },
  models,
  microphone,
  disk: navigator.storage,
});

// Chromium-family browsers the extension e2e can drive on this machine.
// Playwright's Chromium is always tried; installed Brave, Chrome, Edge, Opera, Vivaldi join when found.
// MEETVOICE_BROWSERS=chromium,brave limits the run. Firefox and Safari have no tabCapture or offscreen
// documents, so a Chromium MV3 extension of this kind cannot run there (see README).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOME = os.homedir();
const LOCAL = process.env.LOCALAPPDATA || path.join(HOME, "AppData", "Local");
const PROGRAMS = [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"]].filter(Boolean);

const CANDIDATES = {
  brave: {
    darwin: ["/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"],
    linux: ["/usr/bin/brave-browser", "/usr/bin/brave", "/opt/brave.com/brave/brave"],
    win32: [path.join(LOCAL, "BraveSoftware/Brave-Browser/Application/brave.exe"),
      ...PROGRAMS.map((dir) => path.join(dir, "BraveSoftware/Brave-Browser/Application/brave.exe"))],
  },
  chrome: {
    darwin: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
    linux: ["/usr/bin/google-chrome", "/opt/google/chrome/chrome"],
    win32: PROGRAMS.map((dir) => path.join(dir, "Google/Chrome/Application/chrome.exe")),
  },
  edge: {
    darwin: ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
    linux: ["/usr/bin/microsoft-edge", "/opt/microsoft/msedge/msedge"],
    win32: PROGRAMS.map((dir) => path.join(dir, "Microsoft/Edge/Application/msedge.exe")),
  },
  opera: {
    darwin: ["/Applications/Opera.app/Contents/MacOS/Opera"],
    linux: ["/usr/bin/opera"],
    win32: [path.join(LOCAL, "Programs/Opera/opera.exe")],
  },
  vivaldi: {
    darwin: ["/Applications/Vivaldi.app/Contents/MacOS/Vivaldi"],
    linux: ["/usr/bin/vivaldi"],
    win32: [path.join(LOCAL, "Vivaldi/Application/vivaldi.exe")],
  },
};

export function findBrowsers({ platform = process.platform, exists = fs.existsSync, only = process.env.MEETVOICE_BROWSERS } = {}) {
  // chromium-cpu: no GPU, so WebGPU is absent and the models run on the WebAssembly (CPU) path.
  const found = [
    { name: "chromium", channel: "chromium" },
    { name: "chromium-cpu", channel: "chromium", args: ["--disable-gpu"], expectDevice: "wasm" },
  ];
  for (const [name, paths] of Object.entries(CANDIDATES)) {
    const executablePath = (paths[platform] || []).find((candidate) => exists(candidate));
    if (executablePath) found.push({ name, executablePath });
  }
  const wanted = String(only || "").split(",").map((name) => name.trim().toLowerCase()).filter(Boolean);
  return wanted.length ? found.filter((browser) => wanted.includes(browser.name)) : found;
}

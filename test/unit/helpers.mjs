// Shared stand-ins: a small page that reads our real HTML, the browser's extension API with its
// storage, and a Meet window for the page hook.

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { mock } from "node:test";

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
export const settle = async (times = 6) => {
  for (let i = 0; i < times; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

const VOID = new Set(["meta", "link", "img", "input", "br"]);
const dashed = (name) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

export class Node {
  constructor(tag) {
    this.tag = tag;
    this.attributes = new Map();
    this.children = [];
    this.parentNode = null;
    this.listeners = {};
    this.words = "";
    this.writes = 0;
    this.tabIndex = 0;
    this.value = "";
    this.style = { setProperty: (name, value) => { this.style[name] = value; } };
    this.dataset = new Proxy({}, {
      get: (_target, name) => this.attributes.get(`data-${dashed(String(name))}`),
      set: (_target, name, value) => Boolean(this.setAttribute(`data-${dashed(name)}`, value)) || true,
      ownKeys: () => [],
    });
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  toggleAttribute(name, on) { if (on) this.setAttribute(name, ""); else this.removeAttribute(name); }
  get textContent() { return this.children.length ? this.children.map((child) => child.textContent).join("") : this.words; }
  set textContent(value) {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    this.words = String(value);
    this.writes += 1;
  }
  append(...nodes) { for (const node of nodes) this.insertBefore(node, null); }
  insertBefore(node, before) {
    node.remove();
    const at = before ? this.children.indexOf(before) : this.children.length;
    this.children.splice(at, 0, node);
    node.parentNode = this;
  }
  replaceChildren(...nodes) {
    this.textContent = "";
    this.append(...nodes);
  }
  remove() {
    if (this.parentNode) this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1);
    this.parentNode = null;
  }
  *all() {
    for (const child of this.children) {
      yield child;
      yield* child.all();
    }
  }
  contains(node) { return node === this || [...this.all()].includes(node); }
  matches(selector) {
    return selector.split(",").some((one) => {
      const [, name, value] = /^\[([\w-]+)(?:="?([^"\]]+)"?)?\]$/.exec(one.trim());
      return this.attributes.has(name) && (value === undefined || this.attributes.get(name) === value);
    });
  }
  querySelectorAll(selector) { return [...this.all()].filter((node) => node.matches(selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  closest(selector) { return this.matches(selector) ? this : this.parentNode?.closest(selector) ?? null; }
  getElementById(id) { return [...this.all()].find((node) => node.id === id) ?? null; }
  addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); }
  scrollIntoView() {}
  focus() { Node.focused = this; }
  /** Fires an event here and on every parent. Returns whether its default was prevented. */
  fire(type, event = {}) {
    let prevented = false;
    const sent = { target: this, preventDefault: () => { prevented = true; }, ...event };
    for (let node = this; node; node = node.parentNode) for (const listener of node.listeners[type] ?? []) listener(sent);
    return prevented;
  }
  /** A press the way a person makes it: hidden, disabled or resting controls do not answer. */
  click() {
    for (let node = this; node; node = node.parentNode) {
      if (node.hidden || node.inert || node.disabled) throw new Error(`${this.id || this.tag} cannot be pressed`);
    }
    this.fire("click");
    return settle();
  }
  get isShown() {
    for (let node = this; node; node = node.parentNode) if (node.hidden) return false;
    return true;
  }
}
for (const name of ["hidden", "disabled", "inert"]) {
  Object.defineProperty(Node.prototype, name, {
    get() { return this.attributes.has(name); },
    set(on) { this.toggleAttribute(name, Boolean(on)); },
  });
}
for (const [property, name] of Object.entries({ id: "id", className: "class", lang: "lang", dir: "dir", type: "type", placeholder: "placeholder" })) {
  Object.defineProperty(Node.prototype, property, {
    get() { return this.getAttribute(name) ?? ""; },
    set(value) { this.setAttribute(name, value); },
  });
}

/** The page of one of our HTML files. */
export function page(file) {
  const doc = new Node("#document");
  let open = doc;
  for (const [, closing, tag, rest, text] of read(file).matchAll(/<(\/?)([a-z][\w-]*)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/gi)) {
    if (text !== undefined) {
      if (text.trim() && !open.children.length) open.words = text.trim();
      continue;
    }
    if (closing) {
      open = open.parentNode;
      continue;
    }
    const node = new Node(tag);
    for (const [, name, value = ""] of rest.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) node.setAttribute(name, value);
    open.append(node);
    if (!VOID.has(tag) && !/^(path|circle)$/.test(tag)) open = node;
  }
  doc.createElement = (tag) => new Node(tag);
  [doc.documentElement] = doc.children;
  return doc;
}

/** Words of one language through chrome.i18n, the way the pages ask for them. */
export function speak(locale) {
  const catalog = JSON.parse(read(`extension/_locales/${locale}/messages.json`));
  globalThis.chrome = {
    i18n: {
      getUILanguage: () => locale.replace("_", "-"),
      getMessage: (key, values = []) => (key === "@@bidi_dir"
        ? (locale === "ar" ? "rtl" : "ltr")
        : (catalog[key]?.message ?? "").replace("$VALUE$", () => values[0] ?? "")),
    },
  };
  return (key, value) => globalThis.chrome.i18n.getMessage(key, [String(value)]);
}

function area(name, data, listeners) {
  const told = (changes) => { for (const listener of listeners) listener(changes, name); };
  return {
    get: async (keys) => Object.fromEntries([].concat(keys).filter((key) => key in data).map((key) => [key, structuredClone(data[key])])),
    set: async (items) => {
      Object.assign(data, structuredClone(items));
      told(Object.fromEntries(Object.entries(items).map(([key, newValue]) => [key, { newValue }])));
    },
    remove: async (keys) => {
      for (const key of [].concat(keys)) delete data[key];
      told(Object.fromEntries([].concat(keys).map((key) => [key, {}])));
    },
  };
}

/** chrome.* as far as MeetVoice uses it. `sent` keeps what went to the Meet tab. */
export function fakeChrome({ url = "https://meet.google.com/abc-defg-hij", hello = { ok: true }, attach = { ok: true, mic: true }, hasDocument = false } = {}) {
  const local = {};
  const session = {};
  const changed = [];
  const events = {};
  const event = (name) => ({ addListener: (listener) => { events[name] = listener; } });
  const api = {
    local,
    session,
    events,
    sent: [],
    documentOpen: hasDocument,
    badge: "",
    tabs: {
      get: async (id) => ({ id, url }),
      query: async () => [{ id: 7, url }],
      sendMessage: mock.fn(async (tabId, message) => {
        if (message.type === "hello") {
          if (hello instanceof Error) throw hello;
          return hello;
        }
        api.sent.push([tabId, message]);
        return undefined;
      }),
      create: mock.fn(async () => ({})),
      update: mock.fn(async () => ({})),
      reload: mock.fn(async () => undefined),
      onUpdated: event("updated"),
      onRemoved: event("removed"),
    },
    offscreen: {
      hasDocument: async () => api.documentOpen,
      createDocument: mock.fn(async () => { api.documentOpen = true; }),
      closeDocument: mock.fn(async () => { api.documentOpen = false; }),
    },
    tabCapture: { getMediaStreamId: mock.fn(async () => "sid") },
    action: {
      setBadgeText: async ({ text }) => { api.badge = text; },
      setBadgeBackgroundColor: async () => undefined,
    },
    commands: { getAll: async () => [{ name: "_execute_action", shortcut: "Alt+Shift+M" }] },
    i18n: { getMessage: (key) => `[${key}]`, getUILanguage: () => "en" },
    runtime: {
      sendMessage: mock.fn(async () => attach),
      openOptionsPage: mock.fn(async () => undefined),
      getURL: (file) => `chrome-extension://id/${file}`,
      onMessage: event("message"),
      onInstalled: event("installed"),
    },
    storage: { onChanged: { addListener: (listener) => changed.push(listener) } },
  };
  api.storage.local = area("local", local, changed);
  api.storage.session = area("session", session, changed);
  return api;
}

/** The translation engine. `missing` names directions that were never downloaded, for example ["en>tr"]. */
export function fakeTranslator(missing = []) {
  return {
    create: mock.fn(async ({ sourceLanguage, targetLanguage }) => {
      if (missing.includes(`${sourceLanguage}>${targetLanguage}`)) throw Object.assign(new Error("not here"), { code: "packMissing" });
      return { translate: (text) => `${text} (${targetLanguage})` };
    }),
  };
}

/** A Meet window: connections, senders, a body, an audio clock, and timers that move only when the test says so. */
export function meetWindow({ hasBeenActive = true } = {}) {
  const listeners = {};
  class MediaStreamTrack {
    #enabled = true;
    kind = "audio";
    readyState = "live";
    constructor(id) { this.id = id; }
    get enabled() { return this.#enabled; }
    set enabled(value) { this.#enabled = Boolean(value); }
  }
  class RTCRtpSender {
    replaceTrack(track) {
      this.wire = track;
      return Promise.resolve();
    }
    get track() { return this.wire ?? null; }
  }
  class RTCPeerConnection {
    connectionState = "connected";
    lines = [];
    line(track, kind) {
      const sender = new RTCRtpSender();
      sender.wire = track;
      const transceiver = { sender, receiver: { track: { kind } }, direction: "sendrecv" };
      this.lines.push(transceiver);
      return transceiver;
    }
    addTrack(track) { return this.line(track, track.kind).sender; }
    addTransceiver(track) { return typeof track === "object" ? this.line(track, track.kind) : this.line(null, track); }
    removeTrack(sender) { sender.wire = null; }
    getTransceivers() { return this.lines; }
    async setLocalDescription() {}
    close() { this.connectionState = "closed"; }
  }
  class MediaDevices {
    async getDisplayMedia() {
      const sound = new MediaStreamTrack("shared-tab");
      return { getAudioTracks: () => [sound] };
    }
  }
  /** Every clip the page started, and the track the others would hear. */
  const player = { clips: [], track: null, state: hasBeenActive ? "running" : "suspended" };
  class AudioContext {
    get currentTime() { return (clock.now - 1_000_000) / 1000; }
    get state() { return player.state; }
    async resume() { player.state = "running"; }
    createMediaStreamDestination() {
      player.track = new MediaStreamTrack("translation");
      return { stream: { getAudioTracks: () => [player.track] } };
    }
    createBuffer(_channels, length) {
      const data = new Float32Array(length);
      return { length, getChannelData: () => data };
    }
    createBufferSource() {
      const clip = {
        isStopped: false,
        connect() {},
        start(at) { clip.at = at; },
        stop() { clip.isStopped = true; },
      };
      player.clips.push(clip);
      return clip;
    }
  }
  const document = new Node("#document");
  document.body = new Node("body");
  document.append(document.body);
  document.createElement = (tag) => new Node(tag);
  const window = {
    RTCPeerConnection,
    RTCRtpSender,
    MediaStreamTrack,
    MediaDevices,
    AudioContext,
    document,
    navigator: { userActivation: { hasBeenActive } },
    addEventListener: (type, listener) => (listeners[type] ??= []).push(listener),
  };
  const clock = { now: 1_000_000, timers: new Map(), last: 0 };
  const add = (callback, ms, every) => {
    clock.timers.set((clock.last += 1), { callback, at: clock.now + ms, every });
    return clock.last;
  };
  const sandbox = {
    window,
    console,
    atob,
    Date: { now: () => clock.now },
    setTimeout: (callback, ms) => add(callback, ms),
    setInterval: (callback, ms) => add(callback, ms, ms),
    clearTimeout: (id) => clock.timers.delete(id),
    clearInterval: (id) => clock.timers.delete(id),
  };
  vm.createContext(sandbox);
  vm.runInContext(read("extension/page-hook-entry.js"), sandbox, { filename: "page-hook-entry.js" });

  const reports = [];
  const port = { postMessage: (message) => reports.push({ ...message }) };
  const post = (data, { ports = [], source = window } = {}) => {
    let isStopped = false;
    for (const listener of listeners.message) listener({ data, source, ports, stopImmediatePropagation: () => { isStopped = true; } });
    return isStopped;
  };
  return {
    window,
    player,
    microphone: (id = "meet-mic") => new MediaStreamTrack(id),
    reports,
    port,
    post,
    connect: () => post({ source: "meetvoice", type: "port" }, { ports: [port] }),
    command: (message) => port.onmessage({ data: message }),
    press: (type = "pointerdown") => { for (const listener of listeners[type]) listener({}); },
    caption: () => document.getElementById("meetvoice-caption"),
    pass(ms) {
      const until = clock.now + ms;
      for (;;) {
        const [id, timer] = [...clock.timers].filter(([, { at }]) => at <= until).sort((a, b) => a[1].at - b[1].at)[0] ?? [];
        if (!timer) break;
        clock.now = timer.at;
        if (timer.every) timer.at += timer.every;
        else clock.timers.delete(id);
        timer.callback();
      }
      clock.now = until;
    },
  };
}

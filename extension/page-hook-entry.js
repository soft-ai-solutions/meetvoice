// MAIN world, first script on the Meet page. Meet keeps seeing its own microphone
// through a spoofed sender.track getter while the wire carries the translation. No network from here.
// activate swaps every known audio sender to the translation track; deactivate puts Meet's track back.
// watch reports two facts to the bridge while a session runs: muted in Meet, and call over.
// Nothing is left on window: no script of the page can reach any of this.

(function meetvoicePageHook() {
  const { window } = globalThis;
  if (!window || !window.RTCPeerConnection || !window.RTCRtpSender) return;

  const senderProto = window.RTCRtpSender.prototype;
  const pcProto = window.RTCPeerConnection.prototype;
  const nativeGet = Object.getOwnPropertyDescriptor(senderProto, "track")?.get;
  const nativeReplace = senderProto.replaceTrack;
  const trackProto = window.MediaStreamTrack?.prototype;
  const nativeEnabled = trackProto && Object.getOwnPropertyDescriptor(trackProto, "enabled");

  const WATCH_MS = 500;
  // Meet can replace its connection in the middle of a call: over means over for this long.
  const ENDED_MS = 8000;

  // What Meet put on each audio sender: its microphone, or null while it has taken it away (muted).
  const meetTrack = new WeakMap();
  const owner = new WeakMap();
  const senders = new Set();
  const connections = new Set();
  const clips = new Set();
  // The sound of a shared tab or screen: never replaced, and no sign of an open microphone.
  const shared = new WeakSet();
  let active = false;
  let player = null;
  let nextAt = 0;
  let port = null;
  let watchTimer = 0;
  let reported = "";
  let isInCall = false;
  let closedSince = 0;
  let captionTimer = 0;

  // Extension messages are JSON. PCM arrives as base64 little-endian int16.
  function toSamples(pcm) {
    const binary = atob(pcm);
    const bytes = new Uint8Array(binary.length - (binary.length % 2));
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new Int16Array(bytes.buffer);
  }

  const BOX = {
    position: "fixed",
    left: "50%",
    // Above Meet's buttons, also while its row of reactions is open (seen in a real call: 124px).
    bottom: "136px",
    transform: "translateX(-50%)",
    boxSizing: "border-box",
    width: "max-content",
    maxWidth: "min(88vw, 880px)",
    padding: "12px 20px",
    borderRadius: "16px",
    background: "rgba(12, 20, 22, 0.92)",
    color: "#ffffff",
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
    textAlign: "center",
    overflowWrap: "anywhere",
    zIndex: "2147483647",
    pointerEvents: "none",
  };
  const WORDS = { margin: "0", fontSize: "20px", lineHeight: "1.4", fontWeight: "600" };
  const ORIGINAL = { margin: "4px 0 0", fontSize: "15px", lineHeight: "1.4", fontWeight: "400", color: "#c9d6d8" };

  function paragraph(doc, part, style) {
    const node = doc.createElement("p");
    node.setAttribute("data-part", part);
    node.setAttribute("dir", "auto");
    Object.assign(node.style, style);
    return node;
  }

  // The caption box: the translation, and under it what was said.
  function ensureCaption() {
    const doc = window.document;
    if (!doc || typeof doc.createElement !== "function") return null;
    let box = doc.getElementById("meetvoice-caption");
    if (!box) {
      box = doc.createElement("div");
      box.id = "meetvoice-caption";
      box.setAttribute("role", "status");
      Object.assign(box.style, BOX, { display: "none" });
      box.append(paragraph(doc, "text", WORDS), paragraph(doc, "original", ORIGINAL));
    }
    // At document_start there is no body yet. Move the caption into it once it exists.
    const parent = doc.body || doc.documentElement;
    if (parent && box.parentNode !== parent) parent.append(box);
    return box;
  }

  function showCaption({ text, original, language }) {
    const box = ensureCaption();
    if (!box) return;
    const [words, said] = box.children;
    words.textContent = text ? String(text) : "";
    said.textContent = original ? String(original) : "";
    if (language) words.setAttribute("lang", String(language));
    else words.removeAttribute("lang");
    said.style.display = said.textContent ? "block" : "none";
    box.style.display = words.textContent ? "block" : "none";
    clearTimeout(captionTimer);
    // Long sentences need longer to read.
    const readingMs = Math.min(20000, 6000 + words.textContent.length * 60);
    if (words.textContent) captionTimer = setTimeout(() => showCaption({ text: "" }), readingMs);
  }

  function output() {
    if (!player) {
      const ctx = new window.AudioContext({ sampleRate: 48000 });
      const destination = ctx.createMediaStreamDestination();
      player = { ctx, destination, track: destination.stream.getAudioTracks()[0] };
    }
    return player.track;
  }

  function resumePlayer() {
    if (player && player.ctx.state === "suspended") player.ctx.resume().catch(() => {});
  }

  const isClosed = (pc) => Boolean(pc) && (pc.connectionState === "closed" || pc.signalingState === "closed");
  const transceivers = (pc) => (typeof pc.getTransceivers === "function" ? pc.getTransceivers() : []);

  function ownerOf(sender) {
    if (!owner.has(sender)) {
      for (const pc of connections) if (transceivers(pc).some((one) => one.sender === sender)) owner.set(sender, pc);
    }
    return owner.get(sender);
  }

  // Senders of an earlier call, or of a line Meet has given up, say nothing about this one.
  function liveSenders() {
    for (const sender of senders) {
      const pc = ownerOf(sender);
      const line = pc && transceivers(pc).find((one) => one.sender === sender);
      if (isClosed(pc) || (line && line.direction === "stopped")) senders.delete(sender);
    }
    return [...senders];
  }

  // Meet mutes by disabling its own track or by taking it off the sender. No open microphone on any
  // sender means that the others hear nothing from this user.
  function isMuted() {
    return !liveSenders().some((sender) => {
      const own = meetTrack.get(sender);
      return own && own.enabled !== false && own.readyState !== "ended";
    });
  }

  function silence() {
    for (const clip of clips) clip.stop();
    clips.clear();
    nextAt = 0;
  }

  // Muted or stopped: the translated voice ends in the middle of a word, like the user's own would.
  function syncGate() {
    const isOpen = active && !isMuted();
    if (player) player.track.enabled = isOpen;
    if (!isOpen) silence();
    return isOpen;
  }

  // 24 kHz speech on the 48 kHz player, the samples between two values on the line that joins them.
  function play(samples) {
    const { ctx, destination } = player;
    const buffer = ctx.createBuffer(1, samples.length * 2, 48000);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i += 1) {
      const next = i + 1 < samples.length ? samples[i + 1] : samples[i];
      data[i * 2] = samples[i] / 32768;
      data[i * 2 + 1] = (samples[i] + next) / 65536;
    }
    const clip = ctx.createBufferSource();
    clip.buffer = buffer;
    clip.connect(destination);
    const at = Math.max(ctx.currentTime, nextAt);
    nextAt = at + buffer.length / 48000;
    clips.add(clip);
    clip.onended = () => clips.delete(clip);
    clip.start(at);
  }

  function enqueueOutbound(pcm) {
    const samples = toSamples(pcm);
    // Before the first gesture the others still hear Meet's own track.
    if (!samples.length || !pageActivated() || !syncGate()) return;
    output();
    resumePlayer();
    play(samples);
  }

  // Before any click or key on Meet, an AudioContext would start suspended (autoplay policy).
  // Until then Meet keeps its own track, and wiring waits for the first gesture.
  function pageActivated() {
    const activation = window.navigator && window.navigator.userActivation;
    return !activation || activation.hasBeenActive !== false;
  }

  // What the line carries: nothing while Meet took its microphone away, else the translation or Meet's own.
  function wireTrack(own) {
    return own && active && pageActivated() ? output() : own;
  }

  function wire(sender) {
    try {
      const done = nativeReplace.call(sender, wireTrack(meetTrack.get(sender)));
      if (done && typeof done.catch === "function") done.catch(() => {});
    } catch {
      // A closed connection refuses replaceTrack. Nothing to wire.
    }
  }

  function wireAll() {
    for (const sender of liveSenders()) wire(sender);
    syncGate();
  }

  function activate() {
    active = true;
    if (pageActivated()) {
      output();
      resumePlayer();
    }
    wireAll();
    // Also when a stop came just before: the worker answers a call nobody translates with "deactivate".
    if (!watchTimer) watch();
  }

  function deactivate() {
    active = false;
    wireAll();
    stopWatching();
    showCaption({ text: "" });
  }

  const isCall = (pc) => liveSenders().some((sender) => ownerOf(sender) === pc)
    || transceivers(pc).some(({ receiver }) => receiver && receiver.track && receiver.track.kind === "audio");

  function callEnded(now) {
    for (const pc of connections) if (isClosed(pc)) connections.delete(pc);
    if ([...connections].some(isCall)) {
      isInCall = true;
      closedSince = 0;
      return false;
    }
    if (!isInCall) return false;
    closedSince = closedSince || now;
    return now - closedSince >= ENDED_MS;
  }

  function report() {
    if (!watchTimer || !port) return;
    const facts = { type: "call", muted: isMuted(), ended: callEnded(Date.now()) };
    const key = `${facts.muted} ${facts.ended}`;
    if (key === reported) return;
    reported = key;
    port.postMessage(facts);
  }

  // Meet changed its microphone. The first word after unmuting must not wait for the next look.
  function meetChanged() {
    if (active) syncGate();
    report();
  }

  // Asked again while it is watching, it tells everything once more.
  function watch() {
    if (!watchTimer) {
      isInCall = false;
      closedSince = 0;
      watchTimer = setInterval(meetChanged, WATCH_MS);
    }
    reported = "";
    report();
  }

  function stopWatching() {
    clearInterval(watchTimer);
    watchTimer = 0;
  }

  // The first click or key on Meet: wire senders that waited for it, and resume a suspended player.
  function onGesture() {
    if (active && !player) wireAll();
    resumePlayer();
  }
  for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, onGesture, { capture: true, passive: true });

  const isMicrophone = (track) => Boolean(track) && track.kind === "audio" && !shared.has(track);

  function remember(sender, mediaTrack, pc) {
    if (pc) {
      connections.add(pc);
      owner.set(sender, pc);
    }
    meetTrack.set(sender, mediaTrack);
    senders.add(sender);
  }

  senderProto.replaceTrack = function replaceTrack(next) {
    // Also a sender that was made before its microphone, as when someone joins muted.
    if (!isMicrophone(next) && !(next === null && meetTrack.has(this))) return nativeReplace.call(this, next);
    remember(this, next);
    const done = nativeReplace.call(this, wireTrack(next));
    meetChanged();
    return done;
  };

  Object.defineProperty(senderProto, "track", {
    configurable: true,
    enumerable: true,
    get() {
      return meetTrack.has(this) ? meetTrack.get(this) : nativeGet.call(this);
    },
  });

  if (nativeEnabled && nativeEnabled.set) {
    Object.defineProperty(trackProto, "enabled", {
      ...nativeEnabled,
      set(value) {
        nativeEnabled.set.call(this, value);
        if (this.kind === "audio" && !(player && this === player.track)) meetChanged();
      },
    });
  }

  /** Runs `after` when Meet has called a method of its connection. */
  function follow(name, after) {
    const native = pcProto[name];
    if (typeof native !== "function") return;
    pcProto[name] = function followed(...args) {
      const result = native.apply(this, args);
      after(this, args, result);
      return result;
    };
  }

  function added(pc, sender, mediaTrack) {
    remember(sender, mediaTrack, pc);
    if (active) wire(sender);
    meetChanged();
  }

  follow("addTrack", (pc, [mediaTrack], sender) => {
    if (isMicrophone(mediaTrack)) added(pc, sender, mediaTrack);
  });
  follow("addTransceiver", (pc, [trackOrKind], { sender }) => {
    if (isMicrophone(trackOrKind)) added(pc, sender, trackOrKind);
    else if (trackOrKind === "audio") connections.add(pc);
  });
  follow("removeTrack", (_pc, [sender]) => {
    if (!meetTrack.has(sender)) return;
    meetTrack.set(sender, null);
    meetChanged();
  });
  // Every call sets a description, also one without a microphone.
  follow("setLocalDescription", (pc) => void connections.add(pc));

  const devicesProto = window.MediaDevices?.prototype;
  if (devicesProto && typeof devicesProto.getDisplayMedia === "function") {
    const nativeShare = devicesProto.getDisplayMedia;
    devicesProto.getDisplayMedia = function getDisplayMedia(...args) {
      const asked = nativeShare.apply(this, args);
      asked.then((stream) => {
        for (const track of stream.getAudioTracks()) shared.add(track);
      }, () => {});
      return asked;
    };
  }

  const COMMANDS = {
    activate,
    deactivate,
    watch,
    caption: showCaption,
    enqueueOutbound: ({ pcm }) => enqueueOutbound(pcm),
  };

  // Commands come only through the bridge's own port. The first message is that port: this script
  // and the bridge run before any script of the page, and later offers or frames are ignored.
  window.addEventListener("message", (event) => {
    const { data } = event;
    if (!data || data.source !== "meetvoice" || event.source !== window) return;
    event.stopImmediatePropagation();
    if (port || data.type !== "port") return;
    [port] = event.ports;
    port.onmessage = ({ data: message }) => {
      if (message && Object.hasOwn(COMMANDS, message.type)) COMMANDS[message.type](message);
    };
  });
})();

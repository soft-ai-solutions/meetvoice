// Isolated content script. Owns the page port. Does not open a socket.
// Extension to page: every command. Page to extension: two facts and nothing else, whether the
// user is muted in Meet and whether the call is over.

(function meetvoiceBridge() {
  const page = globalThis.window;
  if (!page || page.__meetvoiceBridge) return;
  page.__meetvoiceBridge = true;

  // While a session runs the facts are told again and again: the worker answers a page whose session
  // is gone with "deactivate", and an extension that is gone cannot answer at all.
  const BEAT_MS = 5000;
  const { runtime } = globalThis.chrome;
  const channel = new MessageChannel();
  let facts = null;
  let beat = 0;
  page.postMessage({ source: "meetvoice", type: "port" }, "*", [channel.port2]);

  function rest() {
    clearInterval(beat);
    beat = 0;
    facts = null;
  }

  function tell() {
    if (!facts) return;
    try {
      runtime.sendMessage({ type: "call-status", ...facts }).catch(() => {});
    } catch {
      // The extension was updated, switched off or removed: Meet gets its own microphone back.
      rest();
      channel.port1.postMessage({ type: "deactivate" });
    }
  }

  runtime.onMessage.addListener((message, _sender, sendResponse) => {
    // The service worker asks before it starts: a Meet page opened before the extension was
    // installed has no bridge and must be reloaded.
    if (message && message.type === "hello") {
      sendResponse({ ok: true });
      return;
    }
    if (message && (message.type === "watch" || message.type === "activate") && !beat) beat = setInterval(tell, BEAT_MS);
    if (message && message.type === "deactivate") rest();
    channel.port1.postMessage(message);
  });

  channel.port1.onmessage = ({ data }) => {
    if (!data || data.type !== "call") return;
    facts = { muted: data.muted === true, ended: data.ended === true };
    tell();
  };
})();

// chrome.storage.session keys shared by the service worker and the popup.
// Session: { tabId, state: "preparing" | "running", mic, muted, speakOut, readAloud }.
export const SESSION_KEY = "meetvoice.session.v2";
// Why the last session ended by itself or did not start: a message key, shown once in the popup.
export const PROBLEM_KEY = "meetvoice.problem.v1";

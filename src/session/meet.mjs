// Which pages are Google Meet, and which of them hold a call.

const ORIGIN = "https://meet.google.com";
// Meet pages without a call: the start page, "new meeting" before its code is known.
const NO_CALL = new Set(["", "landing", "new", "home"]);

function meetPath(url) {
  if (typeof url !== "string") return null;
  try {
    const parsed = new URL(url);
    return parsed.origin === ORIGIN ? parsed.pathname.split("/")[1] : null;
  } catch {
    return null;
  }
}

export const isMeetUrl = (url) => meetPath(url) !== null;

export function isCallUrl(url) {
  const path = meetPath(url);
  return path !== null && !NO_CALL.has(path);
}

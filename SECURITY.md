# Security Policy

## Supported versions

Only the latest release receives fixes.

## Reporting a vulnerability

Please report privately through GitHub: **Security → Report a vulnerability** on this repository. Do not open a public issue for security problems.

Include the browser and version, the extension version, steps to reproduce and the impact. You will get a first answer within 7 days.

## Design notes

- Manifest V3. The content security policy adds only `wasm-unsafe-eval`, which the speech models and the translation need: no remote code, no `eval`, no inline scripts. The ONNX runtime and the Bergamot engine are part of the package.
- Three permissions, `tabCapture`, `offscreen` and `storage`, and one website, `meet.google.com`. Capture starts only after the user presses the icon and **Start translating**.
- The script in the Meet page takes commands only through one private port that is handed over before any script of the page runs. The page can tell the extension two facts, muted and call over, and nothing else. Nothing of the script is left on the page's `window`.
- Captions and sentences are shown with `textContent`, never as HTML. A unit test forbids `innerHTML` and network calls in the page scripts.
- Models and translations are data and not code. Models come from fixed commits; every translation file is checked against its SHA-256 before it is kept. Both stay in the browser's cache of this extension. Only the setup page can download them; in a call every request for such a file is answered from that cache or refused.
- Meet's own microphone is replaced only while a session with a microphone runs, and is given back when it ends for any reason, also when the extension is updated, switched off or removed. Muted in Meet stops the translated voice at once.

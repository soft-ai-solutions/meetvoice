# Store listing texts

Ready-to-paste values for the Chrome Web Store, Microsoft Edge Add-ons and Opera add-ons. Name and short description come from `extension/_locales/*/messages.json` automatically; the fields below are typed into the store dashboards. Firefox and Safari cannot run MeetVoice.

## Package

`release/meetvoice-<version>.zip`, the same file for every store.

## Category

- Chrome Web Store: **Productivity → Communication**
- Edge and Opera: **Productivity**

## Detailed description

One file for each language in [`store/`](store/).

## Single purpose (Chrome Web Store)

```
Translate the speech of a Google Meet call for the user, and the user's speech for the others.
```

## Permission justifications (Chrome Web Store)

| Field | Text |
| --- | --- |
| tabCapture | `Hears the Google Meet tab, only after the user presses "Start translating", so that the speech can be recognised and translated on the user's computer.` |
| offscreen | `A service worker cannot process audio. The offscreen document receives the sound, runs the speech models and the translation, and plays the result.` |
| storage | `Keeps the chosen languages and switches, and the last sentences of the running call for the popup.` |
| Host permission meet.google.com | `Shows the captions in the Meet page and, while "Speak for me" is on, sends the translated voice into the call instead of the microphone.` |
| Remote code | `No, I am not using remote code. The ONNX runtime and the Bergamot translation engine are part of the package. The speech models (from Hugging Face) and translation packs (from Mozilla) that the user downloads are data files at fixed versions.` |

## Data usage (Chrome Web Store privacy tab)

- Data types: tick **Personal communications** only (the speech of the call, handled on the device, never sent to the developer or to third parties). The official [user data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq) (item 3) asks for this even when data never leaves the device.
- Certify all three statements (not sold, not used for unrelated purposes, not used for creditworthiness).
- Privacy policy URL: `https://github.com/soft-ai-solutions/meetvoice/blob/main/PRIVACY.md`

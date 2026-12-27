# MeetVoice

[Türkçe README](README.tr.md)

![MeetVoice: captions in your language in a Google Meet call](docs/media/meetvoice-en.webp)

Speak your own language in Google Meet. MeetVoice is a browser extension that translates both sides of a call on your own computer:

- **You understand them.** Every sentence appears as a caption in your language, with the original under it, and can be read to you.
- **They understand you.** MeetVoice can speak your words into the call in their language, in a computer voice.
- **Nothing goes to a cloud.** Speech is recognised, translated and spoken on this computer. No account, no key, no recording.

29 languages, from any of them into any other: Arabic, Bulgarian, Croatian, Czech, Danish, Dutch, English, Finnish, French, German, Greek, Hindi, Hungarian, Indonesian, Italian, Japanese, Korean, Lithuanian, Polish, Portuguese, Romanian, Russian, Slovak, Slovenian, Spanish, Swedish, Turkish, Ukrainian and Vietnamese.

## What you need

- A current desktop version of Chrome, Brave, Edge, Opera, Vivaldi or another browser built on Chromium 138 or later. MeetVoice is tested in Chromium and Brave.
- Headphones, so the microphone does not hear the translation.
- One download. The speech models: about 764 MB with a graphics chip that supports 16-bit shaders (Apple silicon, current graphics cards), about 284 MB without. Without such a chip the recognition is less exact. The translation of your two languages: 44 to 258 MB more.

Firefox and Safari cannot run MeetVoice: they do not let an extension hear a tab.

## Install

1. Download `meetvoice-<version>.zip` from the [latest release](https://github.com/soft-ai-solutions/meetvoice/releases/latest) and unzip it into a folder you will keep.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the folder. The setup page opens by itself.

## Set up once

Choose your two languages and press **Download and finish**. The browser asks for the microphone once. Another language later needs only its translation: the button then reads **Download the translation**.

## Use it

1. Join a Google Meet call.
2. Click the MeetVoice icon, or press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd>, and press **Start translating**.
3. Talk. The small window lists both sides; captions stay on the Meet page when you close it.

Good to know:

- Mute yourself in Meet and MeetVoice falls silent at once, even in the middle of a translated sentence. Wait until your last sentence has been spoken before you mute.
- MeetVoice hears the microphone shown on its settings page: the default one of your computer, or another one you choose there. What you choose in Meet does not change it.
- If the talk is faster than your computer, MeetVoice skips the oldest waiting sentences and tells you, so the translation does not fall further behind.
- Without a microphone permission the others keep hearing your own voice.
- MeetVoice ends by itself when you leave the call, close the tab or press **Stop**. Meet gets its microphone back.
- The others hear a computer voice. Tell them that you use a translator.
- Translations can be wrong. Do not rely on them for medical, legal or other decisions where a mistake does harm.

## Privacy

See [PRIVACY.md](PRIVACY.md). In short: your calls never leave your computer.

## Develop

```bash
npm install
npm test                 # unit tests
npm run package          # release/meetvoice-<version>.zip, checked before it is written
npm run test:e2e         # real browsers with the real models (downloads them once, about 1 GB)
node scripts/update-translations.mjs   # newer translation packs, when Mozilla publishes them
```

How it works: `tabCapture` hands the sound of the Meet tab to an offscreen document. There, speech is cut into sentences, recognised by Whisper, translated by Bergamot (the engine behind the page translation of Firefox) and spoken by Supertonic 3. Pairs without English are translated through English. A small script in the Meet page shows the captions and, only while a session with a microphone runs, sends the translated voice instead of the microphone.

Security problems: see [SECURITY.md](SECURITY.md). Models and libraries: [THIRD-PARTY.md](THIRD-PARTY.md). Licence: [MIT](LICENSE).

MeetVoice is not made or endorsed by Google. Google Meet and Chrome are trademarks of Google LLC.

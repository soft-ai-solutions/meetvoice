# Changelog

## [1.0.3] - 2027-01-01

- Right after installing or updating, Chrome, Edge and Brave can lose the texts of an extension until they are restarted. MeetVoice then showed internal names such as "running" instead of sentences. It now reads its own language files in that case, in every language.

## [1.0.2] - 2027-01-01

- The languages shown at the first start are the ones used, and of two quick choices both are kept.
- Changing the voice, or "Read to me", no longer drops a sentence that is on its way.
- One microphone at a time, also when a headset is unplugged during a call. After a stop your own voice is always back in the call.
- Sound that arrives only in the right channel is heard, and noise after silence no longer counts as endless speech.
- A model file that arrived broken is refused, and only that model is downloaded again. A full disk is called a full disk.
- The language search finds words typed without their accents.

## [1.0.1] - 2026-12-28

- The script for the Meet page has a file name that Microsoft Edge Add-ons accepts. Nothing changes in use.

## [1.0.0] - 2026-12-27

First public version.

- Translates a Google Meet call both ways, in 29 languages, from any of them into any other.
- Captions appear as soon as a sentence is translated, with the original under it.
- "Speak for me" says your words in the language of the others. "Read to me" reads theirs aloud in yours. Captions alone need neither microphone nor voice.
- Speech, translation and voice run on your computer. MeetVoice brings its own translation, the one Firefox uses for pages, so it works in every Chromium browser, also in those without a built-in translator, such as Brave.
- One setup page with one button. After that a call works without any further download.
- A woman's and a man's voice, free for commercial use.
- The small window shows both sides of the call, says why something does not work and offers the button that helps.
- MeetVoice follows the call: muted in Meet means not translated, and leaving the call ends the session.
- The microphone can be chosen on the setup page. If it is unplugged, another one takes over, or your own voice returns to the call.
- On a computer that is slower than the talk the voice speaks faster, then the oldest sentences are skipped, and the small window says so.
- The interface speaks 12 languages, in light and dark, by keyboard and screen reader.

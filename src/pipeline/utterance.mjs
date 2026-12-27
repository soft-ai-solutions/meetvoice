// Finished utterance: transcribe, translate, then deliver with deps.speak({ text, original, language }).
// deps.directions: { tab: { source, target }, mic: { source, target } }.
// deps.onLine (optional) hears each sentence twice: "translating" once the words are known,
// then "sent" (or "failed") once the translated speech is handed over. Long sentences arrive in
// pieces (see vad.mjs); every piece is translated and spoken at once, and the pieces of one
// sentence share one line id, so the popup shows them growing in one card.
// speak(words, isCancelled) may take its time: isCancelled() turns true when the user mutes.

const MAX_CARD = 400;

function join(before, after) {
  return before ? `${before} ${after}` : after;
}

function transcriptOf(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function createUtterancePipeline(deps) {
  const { transcribe, translate, speak, directions } = deps;
  let muted = false;
  // Grows with every mute: what was said before it is not sent after it.
  let round = 0;
  let lineCount = 0;
  let group = null; // the sentence still being spoken: { id, text, translated }
  const report = (line) => {
    if (typeof deps.onLine !== "function") return;
    try {
      deps.onLine(line);
    } catch {
      // A display problem must never stop the translation.
    }
  };

  return {
    setMuted(value) {
      muted = Boolean(value);
      if (!muted) return;
      round += 1;
      group = null;
    },

    // meta.final === false: the speaker is still mid-sentence, so the next piece joins this card.
    // An empty final piece closes the sentence.
    async push(channel, samples, meta = {}) {
      const final = meta.final !== false;
      if (muted) return;
      if (!samples || !samples.length) {
        if (final) group = null;
        return;
      }
      const started = round;
      const isCancelled = () => muted || started !== round;
      const direction = channel === "mic" ? directions.mic : directions.tab;
      const text = transcriptOf(await transcribe(samples, direction.source));
      if (isCancelled()) return;
      if (!text) {
        if (final) group = null;
        return;
      }
      if (!group) {
        lineCount += 1;
        group = { id: `${channel}-${Date.now()}-${lineCount}`, text: "", translated: "" };
      }
      const line = group;
      const base = { id: line.id, channel, source: direction.source, target: direction.target };
      const said = join(line.text, text);
      report({ ...base, text: said, translated: line.translated, stage: "translating" });
      const translated = direction.source === direction.target
        ? text
        : transcriptOf(await translate({ text, source: direction.source, target: direction.target }));
      line.text = said;
      if (!translated) {
        report({ ...base, text: said, translated: line.translated, stage: "failed" });
      } else {
        // Muted while the words were on their way: they are not sent.
        const spoken = isCancelled() ? false : await speak({ text: translated, original: text, language: direction.target }, isCancelled);
        if (spoken !== false) line.translated = join(line.translated, translated);
        report({ ...base, text: said, translated: line.translated, stage: spoken === false ? "failed" : "sent" });
      }
      // A very long monologue continues on a new card.
      if (final || [...said].length > MAX_CARD) {
        if (group === line) group = null;
      }
    },
  };
}

import assert from "node:assert/strict";
import { mock } from "node:test";
import test from "node:test";

import { createUtterancePipeline } from "../../src/pipeline/utterance.mjs";

const samples = new Int16Array([0, 1200, 0]);
const directions = { tab: { source: "en", target: "tr" }, mic: { source: "tr", target: "en" } };

function createLine(overrides = {}) {
  const transcribe = mock.fn(async () => ("transcript" in overrides ? overrides.transcript : "hello"));
  const translate = mock.fn(async () => overrides.translation ?? "merhaba");
  const speak = mock.fn(async () => {});
  const pipeline = createUtterancePipeline({
    transcribe,
    translate,
    speak,
    directions,
  });
  return { transcribe, translate, speak, pipeline };
}

test("a tab utterance is translated in its direction and handed over with what was said", async () => {
  const { transcribe, translate, speak, pipeline } = createLine({ translation: "merhaba" });
  await pipeline.push("tab", samples);
  assert.equal(transcribe.mock.calls[0].arguments[0], samples);
  const request = translate.mock.calls[0].arguments[0];
  assert.equal(request.text, "hello");
  assert.equal(request.source, "en");
  assert.equal(request.target, "tr");
  assert.deepEqual(speak.mock.calls[0].arguments[0], { text: "merhaba", original: "hello", language: "tr" });
});

test("a mic utterance is translated the other way", async () => {
  const { translate, pipeline } = createLine({ transcript: "merhaba", translation: "hello" });
  await pipeline.push("mic", samples);
  const request = translate.mock.calls[0].arguments[0];
  assert.equal(request.text, "merhaba");
  assert.equal(request.source, "tr");
  assert.equal(request.target, "en");
});

test("setMuted(true) then a mic utterance does not speak", async () => {
  const { speak, pipeline } = createLine();
  pipeline.setMuted(true);
  await pipeline.push("mic", samples);
  assert.equal(speak.mock.calls.length, 0);
});

test("empty transcript does not translate or speak", async () => {
  const { translate, speak, pipeline } = createLine({ transcript: "" });
  await pipeline.push("mic", samples);
  assert.equal(translate.mock.calls.length, 0);
  assert.equal(speak.mock.calls.length, 0);
});

test("the same short answer twice in a row is said twice", async () => {
  const { speak, pipeline } = createLine({ transcript: "no", translation: "hayır" });
  await pipeline.push("tab", samples);
  await pipeline.push("tab", samples);
  assert.equal(speak.mock.calls.length, 2);
});

test("muting while a sentence is being recognised or translated keeps it from being sent", async () => {
  let pipeline = null;
  const speak = mock.fn(async () => true);
  const translate = mock.fn(async () => "hello");
  const stages = [];
  pipeline = createUtterancePipeline({
    directions,
    speak,
    translate,
    transcribe: async () => {
      pipeline.setMuted(true);
      return "merhaba";
    },
    onLine: ({ stage }) => stages.push(stage),
  });
  await pipeline.push("mic", samples);
  assert.equal(translate.mock.calls.length, 0);
  assert.deepEqual(stages, []);

  pipeline = createUtterancePipeline({
    directions,
    speak,
    transcribe: async () => "merhaba",
    translate: async () => {
      pipeline.setMuted(true);
      return "hello";
    },
    onLine: ({ stage }) => stages.push(stage),
  });
  await pipeline.push("mic", samples);
  assert.equal(speak.mock.calls.length, 0);
  assert.deepEqual(stages, ["translating", "failed"], "the popup shows that it did not go out");
});

test("what was said before a mute is not sent after it, however quickly the user unmutes", async () => {
  let pipeline = null;
  let at = "";
  const sent = [];
  const stages = [];
  const during = async (step, value) => {
    if (at === step) {
      pipeline.setMuted(true);
      pipeline.setMuted(false);
    }
    return value;
  };
  pipeline = createUtterancePipeline({
    directions,
    transcribe: () => during("transcribe", "merhaba"),
    translate: () => during("translate", "hello"),
    // The voice takes its time and then asks once more.
    speak: async ({ text }, isCancelled) => {
      await during("speak");
      if (isCancelled()) return false;
      sent.push(text);
      return true;
    },
    onLine: ({ stage }) => stages.push(stage),
  });
  for (at of ["transcribe", "translate", "speak"]) await pipeline.push("mic", samples);
  assert.deepEqual(sent, []);
  assert.deepEqual(stages, ["translating", "failed", "translating", "failed"]);
  at = "";
  await pipeline.push("mic", samples);
  assert.deepEqual(sent, ["hello"]);
});

test("the same language passes text through, and an empty translation is not spoken", async () => {
  const translate = mock.fn(async () => "");
  const speak = mock.fn(async () => true);
  const same = createUtterancePipeline({ transcribe: async () => "hello", translate, speak, directions: { tab: { source: "en", target: "en" } } });
  await same.push("tab", samples);
  assert.equal(translate.mock.calls.length, 0);
  assert.equal(speak.mock.calls[0].arguments[0].text, "hello");
  const empty = createUtterancePipeline({ transcribe: async () => "hello", translate, speak, directions });
  await empty.push("tab", samples);
  assert.equal(speak.mock.calls.length, 1);
});

test("a mic sentence is reported as translating, then sent with its translation", async () => {
  const lines = [];
  const pipeline = createUtterancePipeline({
    directions,
    transcribe: async () => "merhaba arkadaşlar",
    translate: async () => "hello friends",
    speak: async () => true,
    onLine: (line) => lines.push(line),
  });
  await pipeline.push("mic", samples);
  assert.deepEqual(lines.map((line) => line.stage), ["translating", "sent"]);
  assert.equal(lines[0].id, lines[1].id);
  assert.equal(lines[0].channel, "mic");
  assert.equal(lines[0].text, "merhaba arkadaşlar");
  assert.equal(lines[0].source, "tr");
  assert.equal(lines[0].target, "en");
  assert.equal(lines[1].translated, "hello friends");
});

test("a failed translation or failed speech is reported as failed, and a throwing listener is harmless", async () => {
  const stages = [];
  const noTranslation = createUtterancePipeline({
    directions,
    transcribe: async () => "merhaba",
    translate: async () => "",
    speak: async () => true,
    onLine: (line) => stages.push(line.stage),
  });
  await noTranslation.push("mic", samples);
  assert.deepEqual(stages, ["translating", "failed"]);

  const speak = mock.fn(async () => false);
  const failedSpeech = createUtterancePipeline({
    directions,
    transcribe: async () => "merhaba",
    translate: async () => "hello",
    speak,
    onLine: (line) => {
      stages.push(line.stage);
      throw new Error("display broke");
    },
  });
  await failedSpeech.push("mic", samples);
  assert.deepEqual(stages.slice(2), ["translating", "failed"]);
  assert.equal(speak.mock.calls.length, 1, "translation still ran");
});

test("pieces of one long sentence are sent one by one and grow in one card", async () => {
  const lines = [];
  const words = ["merhaba arkadaşlar,", "bugün satış rakamlarını konuşacağız"];
  const english = { "merhaba arkadaşlar,": "hello friends,", "bugün satış rakamlarını konuşacağız": "today we will talk about sales figures" };
  const speak = mock.fn(async () => true);
  const pipeline = createUtterancePipeline({
    directions,
    transcribe: async () => words.shift(),
    translate: async ({ text }) => english[text],
    speak,
    onLine: (line) => lines.push(line),
  });
  await pipeline.push("mic", samples, { final: false });
  await pipeline.push("mic", samples, { final: false });
  await pipeline.push("mic", new Int16Array(0), { final: true });
  // Each piece is spoken into the call as soon as it is ready.
  assert.deepEqual(speak.mock.calls.map((call) => call.arguments[0].text), ["hello friends,", "today we will talk about sales figures"]);
  assert.equal(new Set(lines.map((line) => line.id)).size, 1, "one card");
  assert.deepEqual(lines.at(-1), {
    id: lines[0].id,
    channel: "mic",
    source: "tr",
    target: "en",
    text: "merhaba arkadaşlar, bugün satış rakamlarını konuşacağız",
    translated: "hello friends, today we will talk about sales figures",
    stage: "sent",
  });
  // While the second piece is translated the card keeps the first translation.
  assert.equal(lines[2].stage, "translating");
  assert.equal(lines[2].translated, "hello friends,");

  // After the sentence closed, the next one gets its own card.
  words.push("teşekkürler");
  english["teşekkürler"] = "thanks";
  await pipeline.push("mic", samples);
  assert.notEqual(lines.at(-1).id, lines[0].id);
  assert.equal(lines.at(-1).text, "teşekkürler");
});

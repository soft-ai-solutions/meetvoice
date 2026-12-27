// Local playback of the captured Meet tab and of translated PCM.
// The tab stays connected. Translation audio ducks the original mix to 0.2.

function samplePeak(samples) {
  if (!samples || typeof samples.length !== "number") return 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const value = samples[i];
    const abs = value < 0 ? -value : value;
    if (abs > peak) peak = abs;
  }
  return peak;
}

export function createPlaybackGraph() {
  const destination = { peak: 0 };
  const headphone = { peak: 0 };
  const outboundQueue = [];
  const track = { kind: "audio", enabled: true };
  const originalGain = {
    gain: { value: 1 },
    source: { stream: null },
    connectedTo: null,
  };
  let translationOn = true;
  let playing = false;
  let muted = false;

  function connectTab(capturedStream) {
    originalGain.source.stream = capturedStream;
    originalGain.connectedTo = destination;
    originalGain.gain.value = playing ? 0.2 : 1;
    const peak = samplePeak(capturedStream && capturedStream.samples);
    destination.peak = peak * originalGain.gain.value;
  }

  function playIncomingPcm(samples) {
    const peak = samplePeak(samples);
    if (!(peak > 0)) return;
    if (!translationOn) return;
    playing = true;
    headphone.peak = peak;
    originalGain.gain.value = 0.2;
  }

  // The last translated clip ended: the original call is back at full volume.
  function finishIncoming() {
    playing = false;
    originalGain.gain.value = 1;
  }

  function setTranslationOn(on) {
    translationOn = Boolean(on);
    if (!translationOn) {
      playing = false;
      originalGain.gain.value = 1;
    }
  }

  function enqueueOutbound(pcm) {
    if (!translationOn || muted) {
      if (muted) outboundQueue.length = 0;
      return;
    }
    if (!pcm || pcm.length === 0) return;
    outboundQueue.push(pcm);
  }

  function setMuted(value) {
    muted = Boolean(value);
    if (muted) {
      track.enabled = false;
      outboundQueue.length = 0;
      return;
    }
    track.enabled = true;
  }

  return {
    destination,
    headphone,
    originalGain,
    outboundQueue,
    track,
    connectTab,
    playIncomingPcm,
    finishIncoming,
    setTranslationOn,
    enqueueOutbound,
    setMuted,
  };
}

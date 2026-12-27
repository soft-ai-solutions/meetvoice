// Audio-thread capture. Mixes one block to mono 16-bit PCM and posts it to the graph.

if (typeof AudioWorkletProcessor !== "undefined" && typeof registerProcessor === "function") {
  class MeetVoiceCaptureProcessor extends AudioWorkletProcessor {
    process(inputs) {
      const channels = inputs[0];
      const first = channels && channels[0];
      if (!first || first.length === 0) return true;
      const pcm = new Int16Array(first.length);
      let peak = 0;
      for (let i = 0; i < first.length; i += 1) {
        const sample = Math.max(-1, Math.min(1, first[i] || 0));
        const value = sample < 0 ? Math.round(sample * 32768) : Math.round(sample * 32767);
        pcm[i] = value;
        const abs = value < 0 ? -value : value;
        if (abs > peak) peak = abs;
      }
      this.port.postMessage({ type: "pcm", pcm, peak });
      return true;
    }
  }

  registerProcessor("meetvoice-capture", MeetVoiceCaptureProcessor);
}

// Connect a Meet tab and the microphone to the 16 kHz utterance pumps.

import { DEFAULT_MICROPHONE } from "../settings.mjs";
import { createPump } from "./pump.mjs";

// The worklet only reads audio. With no output it is still rendered, and nothing is played twice.
const SINK = { numberOfInputs: 1, numberOfOutputs: 0 };

export function tabConstraints(streamId) {
  return {
    audio: {
      mandatory: {
        chromeMediaSource: "tab",
        chromeMediaSourceId: streamId,
      },
    },
    video: false,
  };
}

/** `ideal`: a headset that is not connected today is no reason to stay silent. */
export function microphoneConstraints(microphone = DEFAULT_MICROPHONE) {
  const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  if (microphone !== DEFAULT_MICROPHONE) audio.deviceId = { ideal: microphone };
  return { audio };
}

function readBlocks({ audioContext, WorkletNode, source, onBlock }) {
  const node = new WorkletNode(audioContext, "meetvoice-capture", SINK);
  node.port.onmessage = ({ data }) => {
    if (data && data.type === "pcm") onBlock(data.pcm);
  };
  source.connect(node);
}

function whenEnded(stream, onEnded) {
  const [track] = stream.getAudioTracks();
  if (track) track.addEventListener("ended", onEnded, { once: true });
}

/** The sound of the call: played to the user as before, and read block by block. */
export async function openTab(streamId, { getUserMedia, audioContext, workletUrl, WorkletNode, onBlock, onEnded }) {
  const stream = await getUserMedia(tabConstraints(streamId));
  const source = audioContext.createMediaStreamSource(stream);
  const volume = audioContext.createGain();
  volume.gain.value = 1;
  volume.connect(audioContext.destination);
  source.connect(volume);
  await audioContext.audioWorklet.addModule(workletUrl);
  readBlocks({ audioContext, WorkletNode, source, onBlock });
  whenEnded(stream, onEnded);
  return { volume };
}

/** Rejects when the browser refuses: the offscreen document cannot show a permission prompt. */
export async function openMicrophone(microphone, { getUserMedia, audioContext, WorkletNode, onBlock, onEnded }) {
  const stream = await getUserMedia(microphoneConstraints(microphone));
  const source = audioContext.createMediaStreamSource(stream);
  readBlocks({ audioContext, WorkletNode, source, onBlock });
  whenEnded(stream, onEnded);
  return {
    // Stopping it here fires no "ended".
    close() {
      source.disconnect();
      for (const track of stream.getTracks()) track.stop();
    },
  };
}

export function createChannelPumps({ onTab, onMic, onTabError, onMicError, onMicActivity, onSkip }) {
  return {
    tab: createPump({ onUtterance: onTab, onError: onTabError, onSkip }),
    mic: createPump({ onUtterance: onMic, onError: onMicError, onActivity: onMicActivity, onSkip }),
  };
}

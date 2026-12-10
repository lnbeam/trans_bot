import { existsSync, readdirSync } from "fs";
import { join } from "path";
import type { OfflineRecognizer } from "sherpa-onnx-node";

const MODEL_SAMPLE_RATE = 16000;
const DISCORD_SAMPLE_RATE = 48000;

/**
 * Files of the sherpa-onnx Parakeet export. Names differ between exports
 * (encoder.int8.onnx, encoder.onnx...), so they are looked up by prefix.
 */
export const findModelFiles = (dir: string) => {
  if (!existsSync(dir)) return undefined;
  const files = readdirSync(dir);
  const pick = (prefix: string) => {
    const matches = files.filter(
      (file) => file.startsWith(prefix) && file.endsWith(".onnx"),
    );
    // Prefer the int8 file when both are present
    const file = matches.find((name) => name.includes("int8")) ?? matches[0];
    return file ? join(dir, file) : undefined;
  };
  const encoder = pick("encoder");
  const decoder = pick("decoder");
  const joiner = pick("joiner");
  const tokens = files.includes("tokens.txt")
    ? join(dir, "tokens.txt")
    : undefined;
  if (!encoder || !decoder || !joiner || !tokens) return undefined;
  return { encoder, decoder, joiner, tokens };
};

/**
 * Discord gives 16-bit mono PCM at 48 kHz; Parakeet wants float samples at 16 kHz.
 * Averaging every 3 samples is both the downsampling and a simple low-pass filter.
 */
export const pcm48kToFloat16k = (pcm: Buffer): Float32Array => {
  const ratio = DISCORD_SAMPLE_RATE / MODEL_SAMPLE_RATE;
  const inputSamples = Math.floor(pcm.length / 2);
  const output = new Float32Array(Math.floor(inputSamples / ratio));
  for (let i = 0; i < output.length; i += 1) {
    let sum = 0;
    for (let j = 0; j < ratio; j += 1) {
      sum += pcm.readInt16LE((i * ratio + j) * 2);
    }
    output[i] = sum / ratio / 32768;
  }
  return output;
};

/** Linear resampling for audio files with other rates (used by `trans-bot transcribe`) */
export const resampleTo16k = (
  samples: Float32Array,
  sampleRate: number,
): Float32Array => {
  if (sampleRate === MODEL_SAMPLE_RATE) return samples;
  const ratio = sampleRate / MODEL_SAMPLE_RATE;
  const output = new Float32Array(Math.floor(samples.length / ratio));
  for (let i = 0; i < output.length; i += 1) {
    const position = i * ratio;
    const index = Math.floor(position);
    const next = samples[Math.min(index + 1, samples.length - 1)];
    output[i] = samples[index] + (next - samples[index]) * (position - index);
  }
  return output;
};

/**
 * Loaded lazily, so commands that don't need the model work without the native addon.
 * sherpa-onnx-node is CommonJS; in the bundle a dynamic import puts its
 * exports under `default`.
 */
export const loadSherpa = async (): Promise<
  typeof import("sherpa-onnx-node")
> => {
  const module =
    (await import("sherpa-onnx-node")) as typeof import("sherpa-onnx-node") & {
      default?: typeof import("sherpa-onnx-node");
    };
  return module.default ?? module;
};

/**
 * Parakeet TDT v3 through sherpa-onnx. Decoding runs on a native thread
 * (decodeAsync), so the event loop keeps receiving voice packets meanwhile.
 */
export class ParakeetRecognizer {
  private pending = 0;
  private idleWaiters: (() => void)[] = [];

  private constructor(private readonly recognizer: OfflineRecognizer) {}

  static async load(
    modelDir: string,
    threads: number,
  ): Promise<ParakeetRecognizer> {
    const files = findModelFiles(modelDir);
    if (!files) {
      throw new Error(
        `Parakeet model not found in ${modelDir}. Run: trans-bot model download`,
      );
    }
    const sherpa = await loadSherpa();
    const recognizer = await sherpa.OfflineRecognizer.createAsync({
      featConfig: { sampleRate: MODEL_SAMPLE_RATE, featureDim: 80 },
      modelConfig: {
        transducer: {
          encoder: files.encoder,
          decoder: files.decoder,
          joiner: files.joiner,
        },
        tokens: files.tokens,
        numThreads: threads,
        provider: "cpu",
        debug: 0,
        modelType: "nemo_transducer",
      },
      decodingMethod: "greedy_search",
    });
    return new ParakeetRecognizer(recognizer);
  }

  /** Recognizes float samples at 16 kHz */
  async recognizeSamples(samples: Float32Array): Promise<string> {
    this.pending += 1;
    try {
      const stream = this.recognizer.createStream();
      stream.acceptWaveform({ samples, sampleRate: MODEL_SAMPLE_RATE });
      const result = await this.recognizer.decodeAsync(stream);
      return result.text.trim();
    } finally {
      this.pending -= 1;
      if (this.pending === 0) {
        for (const resolve of this.idleWaiters.splice(0)) resolve();
      }
    }
  }

  /** Recognizes what discord-speech-recognition passes: 16-bit mono PCM at 48 kHz */
  recognizeDiscordPcm(pcm: Buffer): Promise<string> {
    return this.recognizeSamples(pcm48kToFloat16k(pcm));
  }

  /** Phrases being recognized or waiting for it */
  get pendingCount(): number {
    return this.pending;
  }

  /** Resolves when nothing is being recognized */
  idle(): Promise<void> {
    if (this.pending === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }
}

import { spawn } from "child_process";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
} from "fs";
import { dirname, join } from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { findModelFiles } from "./parakeet";

/** Official sherpa-onnx export of NVIDIA Parakeet TDT 0.6B v3 (CC-BY-4.0), about 465 MB */
export const PARAKEET_URL =
  "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2";

const run = (command: string, args: string[]) =>
  new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`${command} exited with code ${code}`)),
    );
  });

/**
 * Downloads the archive and unpacks it into modelDir.
 * Uses the system `tar`, which unpacks .tar.bz2 on Linux, macOS and Windows 10+.
 */
export const downloadParakeet = async (
  modelDir: string,
  log: (line: string) => void,
): Promise<void> => {
  if (findModelFiles(modelDir)) {
    log(`Model is already in ${modelDir}`);
    return;
  }
  const parent = dirname(modelDir);
  mkdirSync(parent, { recursive: true });
  const archive = join(parent, "parakeet.tar.bz2");
  const unpackDir = join(parent, "parakeet-unpack");

  log(`Downloading ${PARAKEET_URL}`);
  const response = await fetch(PARAKEET_URL);
  if (!response.ok || !response.body) {
    throw new Error(`Download failed: HTTP ${response.status}`);
  }
  const total = Number(response.headers.get("content-length") ?? 0);
  let received = 0;
  let lastPercent = -1;
  const body = Readable.fromWeb(response.body as never);
  body.on("data", (chunk: Buffer) => {
    received += chunk.length;
    const percent = total ? Math.floor((received / total) * 100) : 0;
    if (percent !== lastPercent && percent % 10 === 0) {
      lastPercent = percent;
      log(`  ${percent}% (${Math.round(received / 1e6)} MB)`);
    }
  });
  await pipeline(body, createWriteStream(archive));

  log("Unpacking...");
  rmSync(unpackDir, { recursive: true, force: true });
  mkdirSync(unpackDir, { recursive: true });
  await run("tar", ["-xjf", archive, "-C", unpackDir]);

  // The archive holds one folder with the model files
  const [inner] = readdirSync(unpackDir);
  if (!inner) throw new Error("The archive is empty");
  rmSync(modelDir, { recursive: true, force: true });
  renameSync(join(unpackDir, inner), modelDir);
  rmSync(unpackDir, { recursive: true, force: true });
  rmSync(archive, { force: true });

  if (!findModelFiles(modelDir)) {
    throw new Error(`Unpacked, but model files are missing in ${modelDir}`);
  }
  log(`Model is ready: ${modelDir}`);
};

export const isModelPresent = (modelDir: string): boolean =>
  existsSync(modelDir) && Boolean(findModelFiles(modelDir));

import { statSync } from "fs";
import type { ProcessResult } from "../pipeline";
import type { OutputMode } from "./guildSettings";

/** Discord's upload limit per file on a server without boosts */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Discord's limit for one message with all its files */
export const MAX_MESSAGE_BYTES = 25 * 1024 * 1024;

export interface ResultFile {
  path: string;
  /** Name shown in Discord */
  name: string;
  bytes: number;
}

export interface ResultFiles {
  attach: ResultFile[];
  /** Over Discord's limits: posted without them, they stay on the server */
  tooBig: ResultFile[];
}

const fileSize = (path: string): number | undefined => {
  try {
    return statSync(path).size;
  } catch {
    return undefined;
  }
};

/**
 * Files that go with the end-of-meeting message: the notes, action points
 * and transcript. In `drive` mode only when Drive didn't get them (not set
 * up or failed), so nothing is lost; in `discord` and `both` always.
 */
export const resultFiles = (
  result: ProcessResult,
  output: OutputMode,
  sizeOf: (path: string) => number | undefined = fileSize,
): ResultFiles => {
  const files: ResultFiles = { attach: [], tooBig: [] };
  if (output === "drive" && result.driveFolderUrl) return files;
  const candidates = [
    { path: result.files.markdown, name: "report.md" },
    { path: result.files.actionPoints, name: "action-points.csv" },
    { path: result.files.transcript, name: "transcript.txt" },
  ];
  let total = 0;
  for (const { path, name } of candidates) {
    if (!path) continue;
    const bytes = sizeOf(path);
    if (bytes === undefined) continue;
    const file = { path, name, bytes };
    if (bytes > MAX_FILE_BYTES || total + bytes > MAX_MESSAGE_BYTES) {
      files.tooBig.push(file);
      continue;
    }
    total += bytes;
    files.attach.push(file);
  }
  return files;
};

export const formatMegabytes = (bytes: number): string =>
  `${(bytes / 1024 / 1024).toFixed(1)} MB`;

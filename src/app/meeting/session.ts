import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import { getSessionsDir } from "../config";

export interface Segment {
  userId: string;
  speaker: string;
  /** Role given with /role, if any */
  role?: string;
  /** When the person started speaking, ms since epoch */
  start: number;
  /** Length of the phrase in seconds */
  duration: number;
  text: string;
}

export type SessionState = "recording" | "paused" | "disconnected" | "ended";

export interface SessionMeta {
  id: string;
  guildId: string;
  guildName: string;
  /** Text channel where /meeting start was used, the bot reports there */
  textChannelId: string;
  /** Every voice channel the bot recorded in, in order */
  voiceChannels: { id: string; name: string; since: number }[];
  title?: string;
  startedBy: string;
  startedAt: number;
  endedAt?: number;
  state: SessionState;
  pauses: { start: number; end?: number }[];
  /** Filled after processing */
  driveFolderUrl?: string;
}

const pad = (value: number) => String(value).padStart(2, "0");

/** Sortable, filesystem-safe id like 2026-12-10_14-03-22_<guild> */
const makeId = (guildId: string, now: Date) =>
  `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}_${guildId}`;

/**
 * One meeting. Everything is written to disk as it happens
 * (session.json + segments.jsonl), so a crash or restart loses nothing
 * and `trans-bot report <id>` can process the meeting later.
 */
export class MeetingSession {
  readonly dir: string;

  private constructor(
    public meta: SessionMeta,
    private segments: Segment[],
  ) {
    this.dir = join(getSessionsDir(), meta.id);
  }

  static create(
    init: Omit<SessionMeta, "id" | "startedAt" | "state" | "pauses">,
  ): MeetingSession {
    const now = new Date();
    const session = new MeetingSession(
      {
        ...init,
        id: makeId(init.guildId, now),
        startedAt: now.getTime(),
        state: "recording",
        pauses: [],
      },
      [],
    );
    mkdirSync(session.dir, { recursive: true });
    session.save();
    return session;
  }

  static load(id: string): MeetingSession {
    const dir = join(getSessionsDir(), id);
    const metaPath = join(dir, "session.json");
    if (!existsSync(metaPath)) throw new Error(`No meeting with id ${id}`);
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as SessionMeta;
    const segmentsPath = join(dir, "segments.jsonl");
    const segments = existsSync(segmentsPath)
      ? readFileSync(segmentsPath, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Segment)
      : [];
    return new MeetingSession(meta, segments);
  }

  static listIds(): string[] {
    const dir = getSessionsDir();
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((name) => existsSync(join(dir, name, "session.json")))
      .sort();
  }

  save(): void {
    writeFileSync(
      join(this.dir, "session.json"),
      `${JSON.stringify(this.meta, null, 2)}\n`,
    );
  }

  get state(): SessionState {
    return this.meta.state;
  }

  setState(state: SessionState): void {
    const now = Date.now();
    // Time the bot is paused or kicked out isn't part of the meeting
    const isHold = (value: SessionState) =>
      value === "paused" || value === "disconnected";
    const openPause = this.meta.pauses.at(-1);
    if (isHold(state) && !isHold(this.meta.state)) {
      this.meta.pauses.push({ start: now });
    } else if (!isHold(state) && openPause && openPause.end === undefined) {
      openPause.end = now;
    }
    if (state === "ended") this.meta.endedAt = now;
    this.meta.state = state;
    this.save();
  }

  /** Recording continues in another channel; the meeting stays the same */
  enterVoiceChannel(id: string, name: string): void {
    if (this.meta.voiceChannels.at(-1)?.id === id) return;
    this.meta.voiceChannels.push({ id, name, since: Date.now() });
    this.save();
  }

  isPausedAt(timestamp: number): boolean {
    return this.meta.pauses.some(
      (pause) =>
        timestamp >= pause.start && timestamp < (pause.end ?? Infinity),
    );
  }

  /** Whether a phrase that started at this moment belongs to the meeting */
  accepts(timestamp: number): boolean {
    if (this.isPausedAt(timestamp)) return false;
    if (this.meta.endedAt !== undefined && timestamp >= this.meta.endedAt)
      return false;
    return timestamp >= this.meta.startedAt;
  }

  addSegment(segment: Segment): void {
    this.segments.push(segment);
    appendFileSync(
      join(this.dir, "segments.jsonl"),
      `${JSON.stringify(segment)}\n`,
    );
  }

  /** Phrases in the order they were said (recognition finishes out of order) */
  getSegments(): Segment[] {
    return [...this.segments].sort((a, b) => a.start - b.start);
  }

  /** Recording time without pauses, in seconds */
  getRecordedSeconds(): number {
    const end = this.meta.endedAt ?? Date.now();
    const paused = this.meta.pauses.reduce(
      (sum, pause) => sum + ((pause.end ?? end) - pause.start),
      0,
    );
    return Math.max(0, (end - this.meta.startedAt - paused) / 1000);
  }
}

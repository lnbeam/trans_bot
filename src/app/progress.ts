/**
 * Where each meeting is after `/meeting stop` (or `/snitch report`):
 * transcribing → writing notes → uploading → posting → done / failed.
 * Kept in memory per server, so `/status` can show it; the last result
 * stays for an hour.
 */
import { formatDuration } from "./meeting/transcript";
import type { PipelineStage, ProcessResult } from "./pipeline";

/** Stages of a meeting while it is still going, taken from the session */
export type LiveState = "recording" | "paused" | "disconnected";

/** Processing stages, in order */
export const STAGES = [
  "transcribing",
  "writing-notes",
  "uploading",
  "posting",
] as const satisfies readonly ("transcribing" | PipelineStage | "posting")[];
export type Stage = (typeof STAGES)[number];

export const STAGE_LABELS: Record<Stage, string> = {
  transcribing: "Transcribing",
  "writing-notes": "Writing notes with Claude",
  uploading: "Uploading to Google Drive",
  posting: "Posting to Discord",
};

/** How long a finished meeting's result is shown */
export const KEEP_RESULT_MS = 60 * 60e3;

export interface StageTiming {
  startedAt: number;
  endedAt?: number;
}

export interface MeetingProgress {
  meetingId: string;
  title?: string;
  recordedSeconds: number;
  phrases?: number;
  /** Stages that don't apply: uploading with output `discord`, posting in the CLI */
  skip: Stage[];
  /** The running stage, or the final state */
  stage: Stage | "done" | "failed";
  stages: Partial<Record<Stage, StageTiming>>;
  /** Problems that didn't stop the meeting (no Claude key, Drive error...) */
  problems: Partial<Record<Stage, string>>;
  startedAt: number;
  finishedAt?: number;
  /** The stage that was running when it failed */
  failedAt?: Stage;
  error?: string;
  driveFolderUrl?: string;
  /** The channel the result was posted in */
  postedIn?: string;
}

export interface ProgressStart {
  meetingId: string;
  title?: string;
  recordedSeconds: number;
  phrases?: number;
  skip?: Stage[];
}

export const isFinished = (progress: MeetingProgress): boolean =>
  progress.stage === "done" || progress.stage === "failed";

const stageIndex = (stage: MeetingProgress["stage"]) =>
  (STAGES as readonly string[]).indexOf(stage);

export class ProgressTracker {
  /** guildId -> meetingId -> progress */
  private readonly guilds = new Map<string, Map<string, MeetingProgress>>();

  constructor(private readonly keepMs = KEEP_RESULT_MS) {}

  /** A meeting was stopped (or is re-made): starts at transcribing */
  start(
    guildId: string,
    init: ProgressStart,
    now = Date.now(),
  ): MeetingProgress {
    const progress: MeetingProgress = {
      ...init,
      skip: init.skip ?? [],
      stage: "transcribing",
      stages: { transcribing: { startedAt: now } },
      problems: {},
      startedAt: now,
    };
    const meetings = this.guilds.get(guildId) ?? new Map();
    meetings.set(init.meetingId, progress);
    this.guilds.set(guildId, meetings);
    return progress;
  }

  get(meetingId: string): MeetingProgress | undefined {
    for (const meetings of this.guilds.values()) {
      const progress = meetings.get(meetingId);
      if (progress) return progress;
    }
    return undefined;
  }

  /** Moves to a later stage; earlier or repeated stages are ignored */
  enter(meetingId: string, stage: Stage, now = Date.now()): void {
    const progress = this.get(meetingId);
    if (!progress || isFinished(progress)) return;
    if (stageIndex(stage) <= stageIndex(progress.stage)) return;
    this.closeStage(progress, now);
    progress.stage = stage;
    progress.stages[stage] = { startedAt: now };
  }

  update(
    meetingId: string,
    patch: Partial<
      Pick<MeetingProgress, "title" | "recordedSeconds" | "phrases">
    >,
  ): void {
    const progress = this.get(meetingId);
    if (progress) Object.assign(progress, patch);
  }

  /** Processing finished; errors of single steps are kept as problems */
  finish(
    meetingId: string,
    result: Pick<
      ProcessResult,
      "report" | "reportError" | "driveFolderUrl" | "driveError"
    >,
    postedIn?: string,
    now = Date.now(),
  ): void {
    const progress = this.get(meetingId);
    if (!progress || isFinished(progress)) return;
    this.closeStage(progress, now);
    progress.stage = "done";
    progress.finishedAt = now;
    progress.title = result.report?.title ?? progress.title;
    progress.driveFolderUrl = result.driveFolderUrl;
    progress.postedIn = postedIn;
    if (result.reportError)
      progress.problems["writing-notes"] = result.reportError;
    if (result.driveError) progress.problems.uploading = result.driveError;
    this.dropOlderResults(meetingId);
  }

  fail(meetingId: string, error: string, now = Date.now()): void {
    const progress = this.get(meetingId);
    if (!progress || isFinished(progress)) return;
    this.closeStage(progress, now);
    progress.failedAt = progress.stage as Stage;
    progress.stage = "failed";
    progress.finishedAt = now;
    progress.error = error;
    this.dropOlderResults(meetingId);
  }

  /**
   * What to show for a server: the meetings being processed, or else the
   * last finished one if it finished within the hour
   */
  forGuild(guildId: string, now = Date.now()): MeetingProgress[] {
    const meetings = this.guilds.get(guildId);
    if (!meetings) return [];
    for (const [id, progress] of meetings) {
      if (progress.finishedAt && progress.finishedAt + this.keepMs < now)
        meetings.delete(id);
    }
    if (!meetings.size) this.guilds.delete(guildId);
    const all = [...meetings.values()].sort(
      (a, b) => a.startedAt - b.startedAt,
    );
    const running = all.filter((progress) => !isFinished(progress));
    if (running.length) return running;
    const last = all.at(-1);
    return last ? [last] : [];
  }

  private closeStage(progress: MeetingProgress, now: number) {
    if (isFinished(progress)) return;
    const timing = progress.stages[progress.stage as Stage];
    if (timing && timing.endedAt === undefined) timing.endedAt = now;
  }

  /** Only the newest result per server is kept */
  private dropOlderResults(meetingId: string) {
    for (const meetings of this.guilds.values()) {
      if (!meetings.has(meetingId)) continue;
      for (const [id, progress] of meetings) {
        if (id !== meetingId && isFinished(progress)) meetings.delete(id);
      }
    }
  }
}

// ---------- formatting ----------

/** 38 s, 2 min 5 s */
export const formatElapsed = (ms: number): string => {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes} min ${rest} s` : `${minutes} min`;
};

const clip = (text: string, size = 300) =>
  text.length > size ? `${text.slice(0, size - 1)}…` : text;

export interface LiveMeeting {
  state: LiveState;
  title?: string;
  channelId?: string;
  recordedSeconds: number;
  phrases: number;
}

const LIVE_TEXT: Record<LiveState, string> = {
  recording: "🔴 Recording",
  paused: "⏸ Paused",
  disconnected: "⚠️ Disconnected from voice (`/meeting start` brings me back)",
};

/** One line about the meeting being recorded */
export const formatLive = (live: LiveMeeting): string =>
  [
    live.title
      ? `${LIVE_TEXT[live.state]} **${live.title}**`
      : LIVE_TEXT[live.state],
    live.channelId ? `<#${live.channelId}>` : undefined,
    formatDuration(live.recordedSeconds),
    `${live.phrases} phrases`,
  ]
    .filter(Boolean)
    .join(" · ");

export interface ChecklistOptions {
  now?: number;
  /** Phrases still waiting for speech recognition */
  queued?: number;
}

/** The stages as a checklist, one line each; plain text, also for the CLI */
export const formatChecklist = (
  progress: MeetingProgress,
  options: ChecklistOptions = {},
): string[] => {
  const { now = Date.now(), queued } = options;
  const recording = [
    formatDuration(progress.recordedSeconds),
    progress.phrases === undefined ? undefined : `${progress.phrases} phrases`,
  ]
    .filter(Boolean)
    .join(", ");
  const lines = [`✔ Recording — ${recording}`];
  for (const stage of STAGES) {
    if (progress.skip.includes(stage)) continue;
    const label = STAGE_LABELS[stage];
    const timing = progress.stages[stage];
    const problem = progress.problems[stage];
    if (progress.stage === stage && timing) {
      let extra = "";
      if (stage === "transcribing" && queued !== undefined)
        extra = queued
          ? `, ${queued} ${queued === 1 ? "phrase" : "phrases"} still queued`
          : ", finishing up";
      lines.push(
        `⏳ ${label} — ${formatElapsed(now - timing.startedAt)}${extra}`,
      );
    } else if (progress.failedAt === stage && timing) {
      const took = (timing.endedAt ?? now) - timing.startedAt;
      lines.push(`✘ ${label} — failed after ${formatElapsed(took)}`);
    } else if (problem) {
      lines.push(`⚠️ ${label} — ${clip(problem, 200)}`);
    } else if (timing?.endedAt !== undefined) {
      const took = timing.endedAt - timing.startedAt;
      lines.push(
        `✔ ${label} — ${took < 1000 ? "done" : `done in ${formatElapsed(took)}`}`,
      );
    } else if (progress.stage === "done") {
      lines.push(`➖ ${label} — skipped`);
    } else {
      lines.push(`◻ ${label}`);
    }
  }
  return lines;
};

/** A meeting's processing for Discord: header, checklist, result */
export const formatProgress = (
  progress: MeetingProgress,
  options: ChecklistOptions = {},
): string => {
  const title = `**${progress.title ?? "Untitled meeting"}**`;
  const lines: string[] = [];
  if (progress.stage === "done") {
    const when = Math.round((progress.finishedAt ?? Date.now()) / 1000);
    lines.push(`✅ ${title} — finished <t:${when}:R>`);
  } else if (progress.stage === "failed") {
    lines.push(`❌ ${title} — processing failed`);
  } else {
    lines.push(`⚙️ ${title} — making the document`);
  }
  lines.push(...formatChecklist(progress, options));
  if (progress.stage === "done") {
    if (progress.driveFolderUrl)
      lines.push(`📁 Google Drive: <${progress.driveFolderUrl}>`);
    if (progress.postedIn) lines.push(`📨 Posted in <#${progress.postedIn}>`);
  }
  if (progress.stage === "failed") {
    lines.push(
      `⚠️ ${clip(progress.error ?? "Unknown error")}`,
      `The recording is saved, meeting id \`${progress.meetingId}\`. An admin can try again with \`/snitch report ${progress.meetingId}\`.`,
    );
  }
  return lines.join("\n");
};

export interface StatusInput extends ChecklistOptions {
  live?: LiveMeeting;
  processing: MeetingProgress[];
}

/** The `/status` answer */
export const formatStatus = (input: StatusInput): string => {
  const { live, processing, ...options } = input;
  const blocks: string[] = [];
  if (live) blocks.push(`**Current meeting**\n${formatLive(live)}`);
  for (const progress of processing)
    blocks.push(formatProgress(progress, options));
  if (!blocks.length) {
    return "Nothing is being recorded or processed, and no meeting finished in the last hour. Join a voice channel and use `/meeting start` to begin.";
  }
  return blocks.join("\n\n");
};

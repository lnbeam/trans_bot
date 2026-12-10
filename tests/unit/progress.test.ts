import { describe, expect, it } from "vitest";
import { PermissionFlagsBits, PermissionsBitField } from "discord.js";
import {
  canControlBot,
  commandDefinitions,
} from "../../src/app/discord/commands";
import {
  formatChecklist,
  formatElapsed,
  formatLive,
  formatProgress,
  formatStatus,
  KEEP_RESULT_MS,
  ProgressTracker,
} from "../../src/app/progress";

const T0 = 1_000_000_000;
const s = (seconds: number) => T0 + seconds * 1000;

const startMeeting = (
  tracker: ProgressTracker,
  options: { id?: string; guild?: string; discordOnly?: boolean } = {},
) =>
  tracker.start(
    options.guild ?? "g1",
    {
      meetingId: options.id ?? "m1",
      title: "Daily",
      recordedSeconds: 12 * 60,
      phrases: 143,
      skip: options.discordOnly ? ["uploading"] : [],
    },
    T0,
  );

describe("progress tracker", () => {
  it("moves through the stages in order and times each one", () => {
    const tracker = new ProgressTracker();
    const progress = startMeeting(tracker);
    expect(progress.stage).toBe("transcribing");

    tracker.enter("m1", "writing-notes", s(3));
    expect(
      formatChecklist(progress, { now: s(41), queued: 0 }).join("\n"),
    ).toBe(
      [
        "✔ Recording — 12 min, 143 phrases",
        "✔ Transcribing — done in 3 s",
        "⏳ Writing notes with Claude — 38 s",
        "◻ Uploading to Google Drive",
        "◻ Posting to Discord",
      ].join("\n"),
    );

    // Going back or repeating a stage changes nothing
    tracker.enter("m1", "transcribing", s(42));
    tracker.enter("m1", "writing-notes", s(42));
    expect(progress.stage).toBe("writing-notes");
    expect(progress.stages["writing-notes"]?.startedAt).toBe(s(3));

    tracker.enter("m1", "uploading", s(45));
    tracker.enter("m1", "posting", s(51));
    tracker.finish(
      "m1",
      { driveFolderUrl: "https://drive/f", report: undefined },
      "chan",
      s(52),
    );
    expect(progress.stage).toBe("done");
    expect(formatChecklist(progress, { now: s(60) })).toEqual([
      "✔ Recording — 12 min, 143 phrases",
      "✔ Transcribing — done in 3 s",
      "✔ Writing notes with Claude — done in 42 s",
      "✔ Uploading to Google Drive — done in 6 s",
      "✔ Posting to Discord — done in 1 s",
    ]);
    const text = formatProgress(progress, { now: s(60) });
    expect(text).toContain("✅ **Daily** — finished <t:");
    expect(text).toContain("📁 Google Drive: <https://drive/f>");
    expect(text).toContain("📨 Posted in <#chan>");
  });

  it("shows how many phrases are still queued while transcribing", () => {
    const tracker = new ProgressTracker();
    const progress = startMeeting(tracker);
    expect(formatChecklist(progress, { now: s(2), queued: 3 })[1]).toBe(
      "⏳ Transcribing — 2 s, 3 phrases still queued",
    );
    expect(formatChecklist(progress, { now: s(2), queued: 1 })[1]).toBe(
      "⏳ Transcribing — 2 s, 1 phrase still queued",
    );
    expect(formatChecklist(progress, { now: s(2), queued: 0 })[1]).toBe(
      "⏳ Transcribing — 2 s, finishing up",
    );
  });

  it("leaves the Drive stage out in discord mode", () => {
    const tracker = new ProgressTracker();
    const progress = startMeeting(tracker, { discordOnly: true });
    tracker.enter("m1", "writing-notes", s(1));
    tracker.enter("m1", "posting", s(20));
    tracker.finish("m1", {}, "chan", s(21));
    const lines = formatChecklist(progress);
    expect(lines.join("\n")).not.toContain("Google Drive");
    expect(lines.at(-1)).toBe("✔ Posting to Discord — done in 1 s");
    expect(formatProgress(progress)).not.toContain("📁");
  });

  it("marks steps that had problems and steps that never ran", () => {
    const tracker = new ProgressTracker();
    const progress = startMeeting(tracker);
    // Nobody spoke: processMeeting returns before Claude and Drive
    tracker.finish(
      "m1",
      { reportError: "Nobody said anything that could be recognized" },
      "chan",
      s(2),
    );
    expect(formatChecklist(progress).slice(2)).toEqual([
      "⚠️ Writing notes with Claude — Nobody said anything that could be recognized",
      "➖ Uploading to Google Drive — skipped",
      "➖ Posting to Discord — skipped",
    ]);
  });

  it("reports a failure with the stage, the error and how to retry", () => {
    const tracker = new ProgressTracker();
    const progress = startMeeting(tracker);
    tracker.enter("m1", "writing-notes", s(2));
    tracker.fail("m1", "socket hang up", s(14));
    expect(progress.stage).toBe("failed");
    expect(progress.failedAt).toBe("writing-notes");
    expect(formatChecklist(progress, { now: s(100) }).slice(2)).toEqual([
      "✘ Writing notes with Claude — failed after 12 s",
      "◻ Uploading to Google Drive",
      "◻ Posting to Discord",
    ]);
    const text = formatProgress(progress);
    expect(text).toContain("❌ **Daily** — processing failed");
    expect(text).toContain("⚠️ socket hang up");
    expect(text).toContain("meeting id `m1`");
    expect(text).toContain("`/snitch report m1`");

    // A finished meeting doesn't move anymore
    tracker.enter("m1", "posting", s(200));
    tracker.finish("m1", {}, "chan", s(200));
    expect(progress.stage).toBe("failed");
  });

  it("keeps the last result for an hour, per server", () => {
    const tracker = new ProgressTracker();
    startMeeting(tracker);
    startMeeting(tracker, { id: "other", guild: "g2" });
    expect(tracker.forGuild("g1", s(1)).map((p) => p.meetingId)).toEqual([
      "m1",
    ]);
    tracker.finish("m1", {}, "chan", s(10));

    const finishedAt = s(10);
    expect(tracker.forGuild("g1", finishedAt + KEEP_RESULT_MS)).toHaveLength(1);
    expect(tracker.forGuild("g1", finishedAt + KEEP_RESULT_MS + 1)).toEqual([]);
    expect(tracker.get("m1")).toBeUndefined();
    // The other server's meeting is untouched
    expect(
      tracker.forGuild("g2", finishedAt + KEEP_RESULT_MS + 1),
    ).toHaveLength(1);
  });

  it("shows running meetings before the last result, and only the newest result", () => {
    const tracker = new ProgressTracker();
    startMeeting(tracker, { id: "a" });
    tracker.finish("a", {}, "chan", s(5));
    tracker.start("g1", { meetingId: "b", recordedSeconds: 60 }, s(6));
    expect(tracker.forGuild("g1", s(7)).map((p) => p.meetingId)).toEqual(["b"]);
    tracker.finish("b", {}, "chan", s(8));
    expect(tracker.forGuild("g1", s(9)).map((p) => p.meetingId)).toEqual(["b"]);
    expect(tracker.get("a")).toBeUndefined();
  });
});

describe("status text", () => {
  it("formats elapsed time", () => {
    expect(formatElapsed(400)).toBe("0 s");
    expect(formatElapsed(38_000)).toBe("38 s");
    expect(formatElapsed(125_000)).toBe("2 min 5 s");
    expect(formatElapsed(120_000)).toBe("2 min");
  });

  it("shows the live meeting and points to /meeting start when idle", () => {
    const live = {
      state: "recording" as const,
      channelId: "v1",
      recordedSeconds: 600,
      phrases: 12,
    };
    expect(formatLive(live)).toBe("🔴 Recording · <#v1> · 10 min · 12 phrases");
    expect(formatLive({ ...live, state: "paused", title: "Retro" })).toBe(
      "⏸ Paused **Retro** · <#v1> · 10 min · 12 phrases",
    );
    expect(formatStatus({ live, processing: [] })).toBe(
      "**Current meeting**\n🔴 Recording · <#v1> · 10 min · 12 phrases",
    );
    expect(formatStatus({ processing: [] })).toContain("`/meeting start`");
  });

  it("puts the processing checklist under the live meeting", () => {
    const tracker = new ProgressTracker();
    const progress = startMeeting(tracker);
    const text = formatStatus({
      live: {
        state: "recording",
        channelId: "v1",
        recordedSeconds: 60,
        phrases: 2,
      },
      processing: [progress],
      now: s(5),
      queued: 2,
    });
    expect(text.split("\n\n")).toHaveLength(2);
    expect(text).toContain("⚙️ **Daily** — making the document");
    expect(text).toContain("⏳ Transcribing — 5 s, 2 phrases still queued");
  });

  it("hides every command from members without Manage Server", () => {
    const status = commandDefinitions.find((c) => c.name === "status");
    expect(status).toBeDefined();
    expect(status?.contexts).toEqual([0]);
    for (const command of commandDefinitions) {
      expect(command.default_member_permissions).toBe(
        PermissionFlagsBits.ManageGuild.toString(),
      );
    }
  });

  it("lets only Manage Server members control the bot", () => {
    expect(canControlBot(null)).toBe(false);
    expect(canControlBot(new PermissionsBitField(["SendMessages"]))).toBe(
      false,
    );
    expect(canControlBot(new PermissionsBitField(["ManageGuild"]))).toBe(true);
    expect(canControlBot(new PermissionsBitField(["Administrator"]))).toBe(
      true,
    );
  });
});

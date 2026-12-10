import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { pcm48kToFloat16k, resampleTo16k } from "../../src/app/asr/parakeet";
import { parseFolderId } from "../../src/app/google/drive";
import { codeFromRedirect } from "../../src/app/google/oauth";
import { MeetingSession } from "../../src/app/meeting/session";
import { getParticipants } from "../../src/app/meeting/transcript";
import {
  buildDocument,
  renderActionItemsCsv,
  renderHtml,
  renderMarkdown,
} from "../../src/app/report/render";
import type { MeetingReport } from "../../src/app/report/schema";

let home: string;

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "trans-bot-"));
  process.env.TRANS_BOT_HOME = home;
});

afterAll(() => {
  vi.useRealTimers();
  rmSync(home, { recursive: true, force: true });
});

const newSession = () =>
  MeetingSession.create({
    guildId: "1",
    guildName: "Studio",
    textChannelId: "2",
    voiceChannels: [{ id: "3", name: "Daily", since: Date.now() }],
    startedBy: "4",
  });

const report: MeetingReport = {
  title: "Daily | build 0.9",
  language: "uk",
  meetingType: "standup",
  summary: "Обговорили білд.",
  decisions: [{ decision: "Реліз у п'ятницю", decidedBy: "Аня" }],
  actionItems: [
    {
      task: 'Пофіксити краш, "меню"',
      owner: "Богдан",
      deadline: "",
      priority: "high",
      area: "code",
    },
  ],
  problems: [],
  risks: [],
  openQuestions: [],
  areas: [],
  typeSpecific: null,
  topics: [],
  nextSteps: ["Наступний дейлі завтра"],
};

describe("MeetingSession", () => {
  it("drops phrases said during a pause or after the end", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const session = newSession();
    vi.setSystemTime(1_010_000);
    session.setState("paused");
    vi.setSystemTime(1_020_000);
    session.setState("recording");
    vi.setSystemTime(1_030_000);
    session.setState("ended");

    expect(session.accepts(1_005_000)).toBe(true);
    expect(session.accepts(1_015_000)).toBe(false);
    expect(session.accepts(1_025_000)).toBe(true);
    expect(session.accepts(1_035_000)).toBe(false);
    expect(session.getRecordedSeconds()).toBe(20);
    vi.useRealTimers();
  });

  it("counts time without the bot as a pause", () => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000);
    const session = newSession();
    vi.setSystemTime(2_010_000);
    session.setState("paused");
    vi.setSystemTime(2_015_000);
    // Kicked while paused: still one pause, not two
    session.setState("disconnected");
    vi.setSystemTime(2_020_000);
    session.setState("recording");
    expect(session.meta.pauses).toEqual([{ start: 2_010_000, end: 2_020_000 }]);
    vi.useRealTimers();
  });

  it("saves phrases to disk and sorts them by start time", () => {
    const session = newSession();
    session.addSegment({
      userId: "a",
      speaker: "A",
      start: 20,
      duration: 1,
      text: "second",
    });
    session.addSegment({
      userId: "b",
      speaker: "B",
      start: 10,
      duration: 2,
      text: "first",
    });
    const loaded = MeetingSession.load(session.meta.id);
    expect(loaded.getSegments().map((s) => s.text)).toEqual([
      "first",
      "second",
    ]);
  });
});

describe("transcript", () => {
  it("adds up speaking time per person", () => {
    const participants = getParticipants([
      { userId: "a", speaker: "A", start: 0, duration: 2, text: "x" },
      {
        userId: "b",
        speaker: "B",
        role: "QA",
        start: 1,
        duration: 5,
        text: "y",
      },
      { userId: "a", speaker: "A", start: 2, duration: 1, text: "z" },
    ]);
    expect(participants).toEqual([
      { userId: "b", name: "B", role: "QA", speakingSeconds: 5 },
      { userId: "a", name: "A", role: undefined, speakingSeconds: 3 },
    ]);
  });
});

describe("render", () => {
  const session = newSession();
  session.addSegment({
    userId: "a",
    speaker: "Аня",
    role: "Producer",
    start: Date.now(),
    duration: 3,
    text: "Привіт <усім>",
  });
  const blocks = buildDocument(session, report, "Europe/Kyiv");

  it("uses headings in the meeting language and skips empty sections", () => {
    const markdown = renderMarkdown(blocks);
    expect(markdown).toContain("## Рішення");
    expect(markdown).toContain("## Action points");
    expect(markdown).not.toContain("Проблеми та блокери");
    expect(markdown).toContain(
      '| Пофіксити краш, "меню" | Богдан | — | Високий | code |',
    );
    expect(markdown).toContain("Аня (Producer): Привіт <усім>");
  });

  it("escapes HTML and keeps the transcript last", () => {
    const html = renderHtml(blocks);
    expect(html).toContain("Привіт &lt;усім&gt;");
    expect(html.lastIndexOf("Повний транскрипт")).toBeGreaterThan(
      html.lastIndexOf("Наступні кроки"),
    );
  });

  it("quotes CSV values", () => {
    expect(renderActionItemsCsv(report)).toBe(
      'Задача,Відповідальний,Дедлайн,Пріоритет,Напрямок\n"Пофіксити краш, ""меню""",Богдан,,Високий,code\n',
    );
  });
});

describe("audio", () => {
  it("turns 48 kHz PCM into 16 kHz floats", () => {
    const pcm = Buffer.alloc(6 * 2);
    for (let i = 0; i < 6; i += 1)
      pcm.writeInt16LE(i < 3 ? 16384 : -16384, i * 2);
    expect(Array.from(pcm48kToFloat16k(pcm))).toEqual([0.5, -0.5]);
  });

  it("leaves 16 kHz audio alone and shrinks 32 kHz audio", () => {
    const samples = new Float32Array([0, 1, 2, 3]);
    expect(resampleTo16k(samples, 16000)).toBe(samples);
    expect(Array.from(resampleTo16k(samples, 32000))).toEqual([0, 2]);
  });
});

describe("google", () => {
  it("reads folder ids from links", () => {
    expect(
      parseFolderId(
        "https://drive.google.com/drive/folders/1AbC-d_E?usp=sharing",
      ),
    ).toBe("1AbC-d_E");
    expect(parseFolderId("https://drive.google.com/open?id=XyZ")).toBe("XyZ");
    expect(parseFolderId("root")).toBe("root");
    expect(() => parseFolderId("not a folder")).toThrow();
  });

  it("reads the code from the address after sign-in", () => {
    expect(
      codeFromRedirect("http://127.0.0.1:53682/?state=s&code=4/abc&scope=x"),
    ).toBe("4/abc");
    expect(codeFromRedirect("nonsense")).toBeUndefined();
  });
});

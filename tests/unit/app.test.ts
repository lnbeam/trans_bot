import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { pcm48kToFloat16k, resampleTo16k } from "../../src/app/asr/parakeet";
import {
  applicationIdFromToken,
  inviteUrl,
  parseOnOff,
} from "../../src/app/admin";
import {
  MAX_FILE_BYTES,
  MAX_MESSAGE_BYTES,
  resultFiles,
} from "../../src/app/discord/attachments";
import { commandDefinitions } from "../../src/app/discord/commands";
import {
  getGuildSettings,
  liveChannelFor,
  outputModeFor,
  parseOutputMode,
  quietReportsChannel,
  reportsChannelFor,
  updateGuildSettings,
  usesDrive,
  type GuildSettings,
} from "../../src/app/discord/guildSettings";
import { parseFolderId } from "../../src/app/google/drive";
import {
  codeFromRedirect,
  createAuthRequest,
  parseAuthResponse,
  REDIRECT_URI,
} from "../../src/app/google/oauth";
import { MeetingSession } from "../../src/app/meeting/session";
import { getParticipants } from "../../src/app/meeting/transcript";
import {
  buildDocument,
  renderActionItemsCsv,
  renderHtml,
  renderMarkdown,
} from "../../src/app/report/render";
import type { MeetingReport } from "../../src/app/report/schema";
import type { ProcessResult } from "../../src/app/pipeline";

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

describe("google sign-in", () => {
  it("builds a PKCE sign-in link for the loopback redirect", () => {
    const request = createAuthRequest("client-1");
    const url = new URL(request.url);
    expect(url.origin + url.pathname).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth",
    );
    expect(url.searchParams.get("client_id")).toBe("client-1");
    expect(url.searchParams.get("redirect_uri")).toBe(REDIRECT_URI);
    expect(url.searchParams.get("state")).toBe(request.state);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("access_type")).toBe("offline");
    // The verifier itself never goes into the link
    expect(request.url).not.toContain(request.verifier);
    expect(createAuthRequest("client-1").state).not.toBe(request.state);
  });

  it("takes the code from the pasted address or a bare code", () => {
    expect(
      parseAuthResponse(
        "  http://127.0.0.1:53682/?state=s1&code=4/0Ab-c_d&scope=x \n",
        "s1",
      ),
    ).toBe("4/0Ab-c_d");
    expect(parseAuthResponse("4%2F0Abc", "s1")).toBe("4/0Abc");
    // No state in the address: accepted
    expect(parseAuthResponse("http://127.0.0.1:53682/?code=abc", "s1")).toBe(
      "abc",
    );
  });

  it("rejects addresses from another sign-in, errors and junk", () => {
    expect(() =>
      parseAuthResponse("http://127.0.0.1:53682/?state=other&code=abc", "s1"),
    ).toThrow(/different sign-in/);
    expect(() =>
      parseAuthResponse("http://127.0.0.1:53682/?error=access_denied", "s1"),
    ).toThrow(/access_denied/);
    expect(() => parseAuthResponse("http://127.0.0.1:53682/?x=1")).toThrow(
      /code=/,
    );
    expect(() => parseAuthResponse("")).toThrow();
    expect(() => parseAuthResponse("not a code")).toThrow();
  });
});

describe("guild settings", () => {
  it("keeps settings per server and drops reset values", () => {
    expect(getGuildSettings("g1")).toEqual({});
    updateGuildSettings("g1", (s) => (s.reportsChannelId = "r1"));
    updateGuildSettings("g2", (s) => (s.adminChannelId = "a2"));
    updateGuildSettings("g1", (s) => (s.liveChannelId = "l1"));
    expect(getGuildSettings("g1")).toEqual({
      reportsChannelId: "r1",
      liveChannelId: "l1",
    });
    expect(getGuildSettings("g2")).toEqual({ adminChannelId: "a2" });

    updateGuildSettings("g1", (s) => {
      s.reportsChannelId = undefined;
      s.liveChannelId = undefined;
    });
    expect(getGuildSettings("g1")).toEqual({});
    expect(getGuildSettings("g2")).toEqual({ adminChannelId: "a2" });
  });

  it("routes notices to the reports channel, live phrases to the live one", () => {
    expect(reportsChannelFor({}, "cmd")).toBe("cmd");
    expect(reportsChannelFor({ reportsChannelId: "r" }, "cmd")).toBe("r");
    expect(liveChannelFor({}, "cmd")).toBe("cmd");
    expect(liveChannelFor({ reportsChannelId: "r" }, "cmd")).toBe("r");
    expect(
      liveChannelFor({ reportsChannelId: "r", liveChannelId: "l" }, "cmd"),
    ).toBe("l");
  });

  it("makes /meeting answers private only when they would land elsewhere", () => {
    expect(quietReportsChannel({}, "cmd")).toBeUndefined();
    expect(quietReportsChannel({ reportsChannelId: "cmd" }, "cmd")).toBe(
      undefined,
    );
    expect(quietReportsChannel({ reportsChannelId: "r" }, "cmd")).toBe("r");
  });

  it("defaults the output to drive and parses the modes strictly", () => {
    expect(outputModeFor({})).toBe("drive");
    expect(outputModeFor({ output: "discord" })).toBe("discord");
    // A hand-edited guilds.json with junk falls back to the default
    expect(outputModeFor({ output: "email" } as unknown as GuildSettings)).toBe(
      "drive",
    );
    expect(parseOutputMode(" Both ")).toBe("both");
    expect(() => parseOutputMode("email")).toThrow(/drive, discord, both/);
    expect(usesDrive("drive")).toBe(true);
    expect(usesDrive("both")).toBe(true);
    expect(usesDrive("discord")).toBe(false);

    updateGuildSettings("g3", (s) => (s.output = "both"));
    expect(outputModeFor(getGuildSettings("g3"))).toBe("both");
    updateGuildSettings("g3", (s) => (s.output = undefined));
    expect(getGuildSettings("g3")).toEqual({});
  });
});

describe("result attachments", () => {
  const result = (extra: Partial<ProcessResult> = {}): ProcessResult => ({
    files: {
      transcript: "/m/transcript.txt",
      markdown: "/m/report.md",
      json: "/m/report.json",
      actionPoints: "/m/action-points.csv",
    },
    ...extra,
  });
  const small = () => 1000;
  const names = (files: { name: string }[]) => files.map((f) => f.name);

  it("attaches nothing in drive mode when Drive got the files", () => {
    const files = resultFiles(
      result({ driveFolderUrl: "https://drive/x" }),
      "drive",
      small,
    );
    expect(files).toEqual({ attach: [], tooBig: [] });
  });

  it("attaches notes, action points and transcript otherwise", () => {
    const all = ["report.md", "action-points.csv", "transcript.txt"];
    expect(names(resultFiles(result(), "drive", small).attach)).toEqual(all);
    expect(names(resultFiles(result(), "discord", small).attach)).toEqual(all);
    expect(
      names(
        resultFiles(
          result({ driveFolderUrl: "https://drive/x" }),
          "both",
          small,
        ).attach,
      ),
    ).toEqual(all);
  });

  it("skips files that weren't made", () => {
    const onlyTranscript: ProcessResult = {
      files: { transcript: "/m/transcript.txt" },
      reportError: "no key",
    };
    expect(names(resultFiles(onlyTranscript, "discord", small).attach)).toEqual(
      ["transcript.txt"],
    );
    // A file missing on disk is left out too
    expect(
      names(
        resultFiles(result(), "discord", (path) =>
          path.endsWith(".csv") ? undefined : 10,
        ).attach,
      ),
    ).toEqual(["report.md", "transcript.txt"]);
  });

  it("leaves out files over Discord's limits", () => {
    const files = resultFiles(result(), "discord", (path) =>
      path.endsWith("transcript.txt") ? MAX_FILE_BYTES + 1 : 1000,
    );
    expect(names(files.attach)).toEqual(["report.md", "action-points.csv"]);
    expect(files.tooBig).toEqual([
      {
        path: "/m/transcript.txt",
        name: "transcript.txt",
        bytes: MAX_FILE_BYTES + 1,
      },
    ]);

    // Each file fits, all of them together don't
    const third = Math.floor(MAX_MESSAGE_BYTES / 2.5);
    const together = resultFiles(result(), "discord", () => third);
    expect(names(together.attach)).toEqual(["report.md", "action-points.csv"]);
    expect(names(together.tooBig)).toEqual(["transcript.txt"]);
  });
});

describe("admin helpers", () => {
  it("reads the application id from a bot token", () => {
    const id = "123456789012345678";
    const token = `${Buffer.from(id).toString("base64")}.abc.def`;
    expect(applicationIdFromToken(token)).toBe(id);
    expect(inviteUrl(token)).toContain(`client_id=${id}`);
    expect(applicationIdFromToken("junk")).toBeUndefined();
  });

  it("parses on/off strictly", () => {
    expect(parseOnOff("ON")).toBe(true);
    expect(parseOnOff("off")).toBe(false);
    expect(() => parseOnOff("maybe")).toThrow();
  });

  it("registers /snitch for server managers only", () => {
    const snitch = commandDefinitions.find((c) => c.name === "snitch");
    expect(snitch?.default_member_permissions).toBe("32");
    expect(snitch?.options?.map((o) => o.name)).toEqual([
      "show",
      "reports-channel",
      "admin-channel",
      "live-channel",
      "output",
      "drive-folder",
      "google-client",
      "google-login",
      "google-code",
      "google-logout",
      "claude-key",
      "timezone",
      "live-transcript",
      "asr-threads",
      "meetings",
      "report",
      "invite",
    ]);
  });
});

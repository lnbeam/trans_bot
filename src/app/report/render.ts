import type { MeetingSession } from "../meeting/session";
import {
  formatDate,
  formatDuration,
  formatTranscript,
  getParticipants,
} from "../meeting/transcript";
import { getLabels } from "./i18n";
import type { MeetingReport } from "./schema";

type Block =
  | { type: "heading"; level: 1 | 2; text: string }
  | { type: "paragraph"; text: string }
  | { type: "table"; columns: string[]; rows: string[][] }
  | { type: "list"; items: string[] }
  | { type: "lines"; lines: string[] };

const dash = (value: string) => value.trim() || "—";

/**
 * The document as a list of blocks, so the Google Doc (HTML) and the
 * Markdown fallback have exactly the same content and order.
 * Empty sections are left out.
 */
export const buildDocument = (
  session: MeetingSession,
  report: MeetingReport,
  timeZone: string,
): Block[] => {
  const l = getLabels(report.language);
  const segments = session.getSegments();
  const blocks: Block[] = [];
  const section = (heading: string, columns: string[], rows: string[][]) => {
    if (rows.length === 0) return;
    blocks.push({ type: "heading", level: 2, text: heading });
    blocks.push({
      type: "table",
      columns,
      rows: rows.map((row) => row.map(dash)),
    });
  };

  blocks.push({ type: "heading", level: 1, text: report.title });
  blocks.push({
    type: "table",
    columns: [l.meeting, ""],
    rows: [
      [l.date, `${formatDate(session.meta.startedAt, timeZone)} (${timeZone})`],
      [l.duration, formatDuration(session.getRecordedSeconds())],
      [
        l.channels,
        `${session.meta.guildName}: ${session.meta.voiceChannels.map((c) => c.name).join(" → ")}`,
      ],
      [l.type, l.meetingTypes[report.meetingType] ?? report.meetingType],
    ],
  });

  section(
    l.participants,
    [l.name, l.role, l.speaking],
    getParticipants(segments).map((p) => [
      p.name,
      p.role ?? "",
      formatDuration(p.speakingSeconds),
    ]),
  );

  blocks.push({ type: "heading", level: 2, text: l.summary });
  blocks.push({ type: "paragraph", text: report.summary });

  section(
    l.decisions,
    [l.decision, l.decidedBy],
    report.decisions.map((d) => [d.decision, d.decidedBy]),
  );
  section(
    l.actionItems,
    [l.task, l.owner, l.deadline, l.priority, l.area],
    report.actionItems.map((a) => [
      a.task,
      a.owner,
      a.deadline,
      l.priorities[a.priority] ?? a.priority,
      a.area,
    ]),
  );
  section(
    l.problems,
    [l.problem, l.impact, l.owner],
    report.problems.map((p) => [p.problem, p.impact, p.owner]),
  );
  section(
    l.risks,
    [l.item, l.kind, l.impact, l.owner],
    report.risks.map((r) => [
      r.item,
      l.kinds[r.kind] ?? r.kind,
      r.impact,
      r.owner,
    ]),
  );
  section(
    l.openQuestions,
    [l.question, l.owner],
    report.openQuestions.map((q) => [q.question, q.owner]),
  );
  section(
    l.areas,
    [l.area, l.notes],
    report.areas.map((a) => [a.area, a.notes]),
  );
  if (report.typeSpecific && report.typeSpecific.rows.length > 0) {
    section(
      report.typeSpecific.heading,
      report.typeSpecific.columns,
      report.typeSpecific.rows,
    );
  }
  section(
    l.topics,
    [l.time, l.topic, l.notes],
    report.topics.map((t) => [t.time, t.topic, t.notes]),
  );
  if (report.nextSteps.length > 0) {
    blocks.push({ type: "heading", level: 2, text: l.nextSteps });
    blocks.push({ type: "list", items: report.nextSteps });
  }

  blocks.push({ type: "heading", level: 2, text: l.transcript });
  blocks.push({
    type: "lines",
    lines: formatTranscript(segments, timeZone).split("\n"),
  });
  return blocks;
};

const escapeHtml = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** HTML that Google Drive converts into a Google Doc with real tables */
export const renderHtml = (blocks: Block[]): string => {
  const cell = "border:1px solid #bbb;padding:4px 8px;vertical-align:top";
  const body = blocks
    .map((block) => {
      switch (block.type) {
        case "heading":
          return `<h${block.level}>${escapeHtml(block.text)}</h${block.level}>`;
        case "paragraph":
          return block.text
            .split(/\n+/)
            .map((p) => `<p>${escapeHtml(p)}</p>`)
            .join("");
        case "list":
          return `<ul>${block.items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`;
        case "lines":
          return block.lines
            .map(
              (line) =>
                `<p style="margin:0;font-size:10pt">${escapeHtml(line)}</p>`,
            )
            .join("");
        case "table": {
          const head = block.columns.some(Boolean)
            ? `<tr>${block.columns.map((c) => `<th style="${cell};background:#eee;text-align:left">${escapeHtml(c)}</th>`).join("")}</tr>`
            : "";
          const rows = block.rows
            .map(
              (row) =>
                `<tr>${row.map((value) => `<td style="${cell}">${escapeHtml(value)}</td>`).join("")}</tr>`,
            )
            .join("");
          return `<table style="border-collapse:collapse;width:100%">${head}${rows}</table>`;
        }
      }
    })
    .join("\n");
  return `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="font-family:Arial,sans-serif">${body}</body></html>`;
};

const escapeMd = (text: string) =>
  text.replace(/\|/g, "\\|").replace(/\n/g, " ");

/** Markdown copy, attached to Discord when Google Drive isn't set up */
export const renderMarkdown = (blocks: Block[]): string =>
  blocks
    .map((block) => {
      switch (block.type) {
        case "heading":
          return `${"#".repeat(block.level)} ${block.text}`;
        case "paragraph":
          return block.text;
        case "list":
          return block.items.map((item) => `- ${item}`).join("\n");
        case "lines":
          return `\`\`\`\n${block.lines.join("\n")}\n\`\`\``;
        case "table": {
          const columns = block.columns.map((c) => escapeMd(c) || " ");
          return [
            `| ${columns.join(" | ")} |`,
            `| ${columns.map(() => "---").join(" | ")} |`,
            ...block.rows.map((row) => `| ${row.map(escapeMd).join(" | ")} |`),
          ].join("\n");
        }
      }
    })
    .join("\n\n");

const csvValue = (value: string) =>
  /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

/** Action points as CSV, Drive turns it into a Google Sheet people can filter */
export const renderActionItemsCsv = (report: MeetingReport): string => {
  const l = getLabels(report.language);
  const rows = [
    [l.task, l.owner, l.deadline, l.priority, l.area],
    ...report.actionItems.map((a) => [
      a.task,
      a.owner,
      a.deadline,
      l.priorities[a.priority] ?? a.priority,
      a.area,
    ]),
  ];
  return `${rows.map((row) => row.map(csvValue).join(",")).join("\n")}\n`;
};

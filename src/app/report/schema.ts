import { z } from "zod";

/**
 * What Claude returns for a meeting. Field descriptions are part of the prompt:
 * the structured-output format sends them to the model with the schema.
 */
export const MeetingReportSchema = z.object({
  title: z.string().describe("Short title of the meeting"),
  language: z
    .string()
    .describe(
      "ISO 639-1 code of the language the meeting was held in, e.g. uk, en, ru",
    ),
  meetingType: z
    .enum([
      "standup",
      "planning",
      "retro",
      "review",
      "playtest",
      "design",
      "tech",
      "other",
    ])
    .describe("Kind of meeting"),
  summary: z.string().describe("Short summary of the meeting"),
  decisions: z.array(
    z.object({
      decision: z.string(),
      decidedBy: z.string().describe("Who made the decision, empty if unclear"),
    }),
  ),
  actionItems: z.array(
    z.object({
      task: z.string(),
      owner: z.string().describe("Who does it, empty if nobody took it"),
      deadline: z
        .string()
        .describe("Deadline as said in the meeting, empty if none"),
      priority: z.enum(["high", "medium", "low"]),
      area: z
        .string()
        .describe(
          "Area of the studio: game design, code, art, audio, QA, build/release, live-ops, production...",
        ),
    }),
  ),
  problems: z.array(
    z.object({
      problem: z.string().describe("Problem or blocker"),
      impact: z.string().describe("What it affects"),
      owner: z.string().describe("Who handles it, empty if nobody"),
    }),
  ),
  risks: z.array(
    z.object({
      item: z.string(),
      kind: z.enum(["risk", "dependency"]),
      impact: z.string(),
      owner: z.string().describe("Who watches it or who we wait for"),
    }),
  ),
  openQuestions: z.array(
    z.object({
      question: z.string(),
      owner: z.string().describe("Who should answer, empty if unclear"),
    }),
  ),
  areas: z
    .array(z.object({ area: z.string(), notes: z.string() }))
    .describe("Notes per studio area, only areas that were discussed"),
  typeSpecific: z
    .object({
      heading: z.string(),
      columns: z.array(z.string()),
      rows: z.array(z.array(z.string())),
    })
    .nullable()
    .describe(
      "Table that fits the meeting type, in the meeting language. Standup: per person done / doing / blocked. Planning: sprint goal and committed tasks with estimates. Retro: went well / to improve / what we change. Review, demo, playtest: what was shown and the feedback. Null when nothing fits.",
    ),
  topics: z.array(
    z.object({
      time: z
        .string()
        .describe("Time from the transcript when the topic started, HH:MM"),
      topic: z.string(),
      notes: z.string().describe("One or two sentences"),
    }),
  ),
  nextSteps: z
    .array(z.string())
    .describe("Next meeting, what to prepare, follow-ups"),
});

export type MeetingReport = z.infer<typeof MeetingReportSchema>;

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { MeetingReportSchema, type MeetingReport } from "./schema";
import type { MeetingSession } from "../meeting/session";
import {
  formatDate,
  formatDuration,
  formatTranscript,
  getParticipants,
} from "../meeting/transcript";

export const MODEL = "claude-sonnet-5-5";

/** Throws when the key is wrong or has no access to the model */
export const checkClaudeKey = async (apiKey: string): Promise<void> => {
  await new Anthropic({ apiKey, maxRetries: 0 }).models.retrieve(MODEL);
};

const SYSTEM_PROMPT = `You write meeting notes for a game development studio from a transcript of a Discord voice meeting.

Write every text field in English, whatever language the meeting was held in: translate what was said. Use people's names as they appear in the transcript, in Latin script. Keep entries short: these are notes people scan, not prose. Only include what was actually said; leave a list empty when the meeting had nothing for it.

The transcript comes from automatic speech recognition, so expect misheard words and fix them from context where the meaning is clear.`;

export const generateReport = async (
  session: MeetingSession,
  apiKey: string,
  timeZone: string,
): Promise<MeetingReport> => {
  const segments = session.getSegments();
  if (segments.length === 0) throw new Error("The transcript is empty");

  const participants = getParticipants(segments)
    .map((p) => (p.role ? `${p.name} — ${p.role}` : p.name))
    .join("\n");

  const userMessage = [
    `Date: ${formatDate(session.meta.startedAt, timeZone)} (${timeZone})`,
    `Duration: ${formatDuration(session.getRecordedSeconds())}`,
    session.meta.title
      ? `Title given by the organizer: ${session.meta.title}`
      : "",
    "",
    "Participants:",
    participants,
    "",
    "<transcript>",
    formatTranscript(segments, timeZone),
    "</transcript>",
  ]
    .filter((line, index, lines) => line !== "" || lines[index - 1] !== "")
    .join("\n");

  const client = new Anthropic({ apiKey });
  const response = await client.beta.messages.parse({
    model: MODEL,
    max_tokens: 16000,
    // Retries on another model if a safety classifier declines the request
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: SYSTEM_PROMPT,
    messages: [{ role: "user", content: userMessage }],
    output_config: { format: betaZodOutputFormat(MeetingReportSchema) },
  });

  if (response.stop_reason === "refusal") {
    throw new Error(
      `Claude declined to process the meeting (${response.stop_details?.category ?? "no category"})`,
    );
  }
  if (response.stop_reason === "max_tokens") {
    throw new Error(
      "Claude's answer was cut off: the meeting is too long for one request",
    );
  }
  if (!response.parsed_output) {
    throw new Error("Claude returned notes in an unexpected format");
  }
  return response.parsed_output;
};

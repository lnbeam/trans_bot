import { writeFileSync } from "fs";
import { join } from "path";
import type { AppConfig } from "./config";
import { Drive, GOOGLE_DOC, GOOGLE_SHEET } from "./google/drive";
import type { MeetingSession } from "./meeting/session";
import { buildTranscriptFile, formatDate } from "./meeting/transcript";
import { generateReport } from "./report/claude";
import {
  buildDocument,
  renderActionItemsCsv,
  renderHtml,
  renderMarkdown,
} from "./report/render";
import type { MeetingReport } from "./report/schema";

export interface ProcessResult {
  report?: MeetingReport;
  /** Why the AI part failed, the transcript is saved anyway */
  reportError?: string;
  driveFolderUrl?: string;
  driveError?: string;
  /** Local copies, always written */
  files: {
    transcript: string;
    markdown?: string;
    json?: string;
    /** Only when there are action items */
    actionPoints?: string;
  };
}

/** Steps of processMeeting, reported through `onStage` */
export type PipelineStage = "writing-notes" | "uploading";

export interface ProcessOptions {
  log?: (line: string) => void;
  /** False: keep everything local (and in Discord), don't touch Google Drive */
  drive?: boolean;
  /** Called when a step starts, for `/status` and the CLI */
  onStage?: (stage: PipelineStage) => void;
}

const safeName = (text: string) =>
  text
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);

/**
 * After /meeting stop: Claude writes the notes, then (unless `drive` is
 * false) everything goes to a new folder on Google Drive. Each step that
 * fails is reported, and whatever was produced before it is still saved
 * locally in the meeting folder.
 */
export const processMeeting = async (
  session: MeetingSession,
  config: AppConfig,
  options: ProcessOptions = {},
): Promise<ProcessResult> => {
  const {
    log = () => undefined,
    drive: uploadToDrive = true,
    onStage = () => undefined,
  } = options;
  const timeZone = config.timezone;
  const transcriptText = buildTranscriptFile(session, timeZone);
  const transcriptPath = join(session.dir, "transcript.txt");
  writeFileSync(transcriptPath, transcriptText);
  const result: ProcessResult = { files: { transcript: transcriptPath } };

  if (session.getSegments().length === 0) {
    result.reportError = "Nobody said anything that could be recognized";
    return result;
  }

  onStage("writing-notes");
  if (!config.anthropicApiKey) {
    result.reportError =
      "Claude API key is not set (/snitch claude-key or trans-bot claude key)";
  } else {
    try {
      log("Writing notes with Claude...");
      result.report = await generateReport(
        session,
        config.anthropicApiKey,
        timeZone,
      );
      const blocks = buildDocument(session, result.report, timeZone);
      result.files.markdown = join(session.dir, "report.md");
      result.files.json = join(session.dir, "report.json");
      writeFileSync(result.files.markdown, renderMarkdown(blocks));
      writeFileSync(
        result.files.json,
        `${JSON.stringify(result.report, null, 2)}\n`,
      );
      if (result.report.actionItems.length > 0) {
        result.files.actionPoints = join(session.dir, "action-points.csv");
        writeFileSync(
          result.files.actionPoints,
          renderActionItemsCsv(result.report),
        );
      }
    } catch (error) {
      result.reportError =
        error instanceof Error ? error.message : String(error);
    }
  }

  if (!uploadToDrive) return result;
  onStage("uploading");
  const { google } = config;
  if (!google.refreshToken || !google.folderId) {
    result.driveError =
      "Google Drive is not set up (/snitch google-login and /snitch drive-folder, or trans-bot google login and trans-bot google folder)";
    return result;
  }
  try {
    log("Uploading to Google Drive...");
    const drive = Drive.fromConfig(google);
    const title = result.report?.title ?? session.meta.title ?? "Meeting";
    const folder = await drive.createFolder(
      safeName(`${formatDate(session.meta.startedAt, timeZone)} — ${title}`),
      google.folderId,
    );
    if (result.report) {
      const blocks = buildDocument(session, result.report, timeZone);
      await drive.upload({
        name: safeName(title),
        parentId: folder.id,
        content: renderHtml(blocks),
        contentType: "text/html",
        convertTo: GOOGLE_DOC,
      });
      if (result.report.actionItems.length > 0) {
        await drive.upload({
          name: "Action points",
          parentId: folder.id,
          content: renderActionItemsCsv(result.report),
          contentType: "text/csv",
          convertTo: GOOGLE_SHEET,
        });
      }
      await drive.upload({
        name: "report.json",
        parentId: folder.id,
        content: JSON.stringify(result.report, null, 2),
        contentType: "application/json",
      });
    }
    await drive.upload({
      name: "transcript.txt",
      parentId: folder.id,
      content: transcriptText,
      contentType: "text/plain",
    });
    result.driveFolderUrl =
      folder.webViewLink ??
      `https://drive.google.com/drive/folders/${folder.id}`;
    session.meta.driveFolderUrl = result.driveFolderUrl;
    session.save();
  } catch (error) {
    result.driveError = error instanceof Error ? error.message : String(error);
  }
  return result;
};

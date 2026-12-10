import type { MeetingSession, Segment } from "./session";

export const formatTime = (ms: number, timeZone: string): string =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(ms);

export const formatDate = (ms: number, timeZone: string): string => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(ms);
  const get = (type: string) => parts.find((part) => part.type === type)?.value;
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
};

export const formatDuration = (seconds: number): string => {
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return hours ? `${hours} h ${minutes} min` : `${minutes} min`;
};

export const speakerLabel = (segment: Pick<Segment, "speaker" | "role">) =>
  segment.role ? `${segment.speaker} (${segment.role})` : segment.speaker;

export const formatSegment = (segment: Segment, timeZone: string): string =>
  `[${formatTime(segment.start, timeZone)}] ${speakerLabel(segment)}: ${segment.text}`;

export const formatTranscript = (
  segments: Segment[],
  timeZone: string,
): string =>
  segments.map((segment) => formatSegment(segment, timeZone)).join("\n");

export interface Participant {
  userId: string;
  name: string;
  role?: string;
  /** Seconds of speech */
  speakingSeconds: number;
}

/** Everyone who spoke, most talkative first */
export const getParticipants = (segments: Segment[]): Participant[] => {
  const byUser = new Map<string, Participant>();
  for (const segment of segments) {
    const participant = byUser.get(segment.userId) ?? {
      userId: segment.userId,
      name: segment.speaker,
      role: segment.role,
      speakingSeconds: 0,
    };
    participant.speakingSeconds += segment.duration;
    // Latest name and role win, people rename themselves
    participant.name = segment.speaker;
    participant.role = segment.role ?? participant.role;
    byUser.set(segment.userId, participant);
  }
  return [...byUser.values()].sort(
    (a, b) => b.speakingSeconds - a.speakingSeconds,
  );
};

/** Plain-text archive copy of the meeting */
export const buildTranscriptFile = (
  session: MeetingSession,
  timeZone: string,
): string => {
  const { meta } = session;
  const lines = [
    `Meeting: ${meta.title ?? "(untitled)"}`,
    `Server: ${meta.guildName}`,
    `Voice channels: ${meta.voiceChannels.map((channel) => channel.name).join(" → ")}`,
    `Started: ${formatDate(meta.startedAt, timeZone)} (${timeZone})`,
    `Recorded: ${formatDuration(session.getRecordedSeconds())}`,
    "",
    formatTranscript(session.getSegments(), timeZone),
    "",
  ];
  return lines.join("\n");
};

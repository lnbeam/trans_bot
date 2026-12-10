/** Fixed headings of the document (always English) */
export interface Labels {
  meeting: string;
  date: string;
  duration: string;
  channels: string;
  type: string;
  participants: string;
  name: string;
  role: string;
  speaking: string;
  summary: string;
  decisions: string;
  decision: string;
  decidedBy: string;
  actionItems: string;
  task: string;
  owner: string;
  deadline: string;
  priority: string;
  area: string;
  problems: string;
  problem: string;
  impact: string;
  risks: string;
  item: string;
  kind: string;
  openQuestions: string;
  question: string;
  areas: string;
  notes: string;
  topics: string;
  time: string;
  topic: string;
  nextSteps: string;
  transcript: string;
  meetingTypes: Record<string, string>;
  priorities: Record<string, string>;
  kinds: Record<string, string>;
}

const en: Labels = {
  meeting: "Meeting",
  date: "Date",
  duration: "Duration",
  channels: "Voice channel",
  type: "Type",
  participants: "Participants",
  name: "Name",
  role: "Role",
  speaking: "Spoke",
  summary: "Summary",
  decisions: "Decisions",
  decision: "Decision",
  decidedBy: "Decided by",
  actionItems: "Action points",
  task: "Task",
  owner: "Owner",
  deadline: "Deadline",
  priority: "Priority",
  area: "Area",
  problems: "Problems and blockers",
  problem: "Problem",
  impact: "Impact",
  risks: "Risks and dependencies",
  item: "Item",
  kind: "Kind",
  openQuestions: "Open questions",
  question: "Question",
  areas: "By area",
  notes: "Notes",
  topics: "Discussion by topic",
  time: "Time",
  topic: "Topic",
  nextSteps: "Next steps",
  transcript: "Full transcript",
  meetingTypes: {
    standup: "Stand-up",
    planning: "Planning",
    retro: "Retrospective",
    review: "Review / demo",
    playtest: "Playtest",
    design: "Design discussion",
    tech: "Tech sync",
    other: "Meeting",
  },
  priorities: { high: "High", medium: "Medium", low: "Low" },
  kinds: { risk: "Risk", dependency: "Dependency" },
};

/** Notes are always in English, whatever language the meeting was held in */
export const getLabels = (): Labels => en;

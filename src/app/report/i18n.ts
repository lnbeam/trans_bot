/** Fixed headings of the document; the content itself is in the meeting language */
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

const uk: Labels = {
  meeting: "Мітинг",
  date: "Дата",
  duration: "Тривалість",
  channels: "Голосовий канал",
  type: "Тип",
  participants: "Учасники",
  name: "Ім'я",
  role: "Роль",
  speaking: "Говорив(ла)",
  summary: "Підсумок",
  decisions: "Рішення",
  decision: "Рішення",
  decidedBy: "Хто вирішив",
  actionItems: "Action points",
  task: "Задача",
  owner: "Відповідальний",
  deadline: "Дедлайн",
  priority: "Пріоритет",
  area: "Напрямок",
  problems: "Проблеми та блокери",
  problem: "Проблема",
  impact: "На що впливає",
  risks: "Ризики та залежності",
  item: "Що",
  kind: "Тип",
  openQuestions: "Відкриті питання",
  question: "Питання",
  areas: "По напрямках",
  notes: "Нотатки",
  topics: "Обговорення по темах",
  time: "Час",
  topic: "Тема",
  nextSteps: "Наступні кроки",
  transcript: "Повний транскрипт",
  meetingTypes: {
    standup: "Стендап",
    planning: "Планування",
    retro: "Ретроспектива",
    review: "Рев'ю / демо",
    playtest: "Плейтест",
    design: "Обговорення дизайну",
    tech: "Технічна зустріч",
    other: "Мітинг",
  },
  priorities: { high: "Високий", medium: "Середній", low: "Низький" },
  kinds: { risk: "Ризик", dependency: "Залежність" },
};

const ru: Labels = {
  meeting: "Митинг",
  date: "Дата",
  duration: "Длительность",
  channels: "Голосовой канал",
  type: "Тип",
  participants: "Участники",
  name: "Имя",
  role: "Роль",
  speaking: "Говорил(а)",
  summary: "Итог",
  decisions: "Решения",
  decision: "Решение",
  decidedBy: "Кто решил",
  actionItems: "Action points",
  task: "Задача",
  owner: "Ответственный",
  deadline: "Дедлайн",
  priority: "Приоритет",
  area: "Направление",
  problems: "Проблемы и блокеры",
  problem: "Проблема",
  impact: "На что влияет",
  risks: "Риски и зависимости",
  item: "Что",
  kind: "Тип",
  openQuestions: "Открытые вопросы",
  question: "Вопрос",
  areas: "По направлениям",
  notes: "Заметки",
  topics: "Обсуждение по темам",
  time: "Время",
  topic: "Тема",
  nextSteps: "Следующие шаги",
  transcript: "Полный транскрипт",
  meetingTypes: {
    standup: "Стендап",
    planning: "Планирование",
    retro: "Ретроспектива",
    review: "Ревью / демо",
    playtest: "Плейтест",
    design: "Обсуждение дизайна",
    tech: "Техническая встреча",
    other: "Митинг",
  },
  priorities: { high: "Высокий", medium: "Средний", low: "Низкий" },
  kinds: { risk: "Риск", dependency: "Зависимость" },
};

export const getLabels = (language: string): Labels =>
  ({ uk, ru, en })[language.toLowerCase().slice(0, 2) as "uk" | "ru" | "en"] ??
  en;

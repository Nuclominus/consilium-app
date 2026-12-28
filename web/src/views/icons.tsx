/** Stroke icons from the agent-chat mockups (24px grid). */
const PATHS = {
  check: "m5 12.5 4.5 4.5L19 7.5",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  equals: "M5 9h14M5 15h14",
  search: "M11 5a6 6 0 1 0 0 12a6 6 0 1 0 0-12zM20 20l-4.5-4.5",
  folder: "M3 7h6l2 2h10v10H3z",
  file: "M14 3H6v18h12V7zM14 3v4h4",
  link: "M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1",
  path: "M4 5h16v14H4zM8 9l3 3-3 3M13 15h3",
  chevronDown: "m6 9 6 6 6-6",
  chevronLeft: "m15 6-6 6 6 6",
  rounds: "M5 5h.01M5 12h.01M5 19h.01M10 5h10M10 12h10M10 19h10",
  chevronRight: "m9 6 6 6-6 6",
  send: "M12 19V5M6 11l6-6 6 6",
  settings: "M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1M15 4a2 2 0 1 0 0 4a2 2 0 1 0 0-4zM9 10a2 2 0 1 0 0 4a2 2 0 1 0 0-4zM17 16a2 2 0 1 0 0 4a2 2 0 1 0 0-4z",
  people: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.3a3.5 3.5 0 0 1 0 6.4M18.5 14.5A6.5 6.5 0 0 1 21.5 20",
  panelRight: "M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3zM15 4v16",
  chat: "M6 4h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-7l-4 4v-4H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z",
  share: "M12 3v12M8 7l4-4 4 4M7 11H6a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2h-1",
  sidebar: "M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3zM9 4v16",
  sun: "M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5",
  monitor: "M3 4h18v12H3zM8 20h8M12 16v4",
  moon: "M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z",
  globe: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18",
  report: "M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h4",
  map: "M4 18 9 12l4 3 7-8M4 4v16h16",
  close: "M6 6l12 12M18 6 6 18",
  gauge: "M5.6 18.4a9 9 0 1 1 12.8 0M12 13l4-4.5M12 12a1 1 0 1 0 0 2a1 1 0 1 0 0-2",
  copy: "M9 9h11v11H9zM5 15V4h11",
  download: "M12 4v12M7 11l5 5 5-5M4 20h16",
  history: "M4 5h16M4 12h10M4 19h7",
  /** Librarian: a book with a magnifier. */
  book: "M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM4 19V5M15.5 12.5l2 2M12.5 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  pin: "M9 4h6M10 4v6l-3 4h10l-3-4V4M12 14v6",
  edit: "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6",
  stop: "M7 7h10v10H7z",
  move: "M3 7h6l2 2h10v10H3zM11 14h6M14 11l3 3-3 3",
  /** Deep Research: a magnifier over lines of text. */
  research: "M10 4a6 6 0 1 0 0 12a6 6 0 1 0 0-12zM20 20l-5.2-5.2M7.5 8.5h5M7.5 11.5h3.5",
  repeat: "M4 11V9a3 3 0 0 1 3-3h12M16 3l3 3-3 3M20 13v2a3 3 0 0 1-3 3H5M8 21l-3-3 3-3",
  pause: "M9 6v12M15 6v12",
  branch: "M6 4v16M6 14c0-5 12-2 12-8M15 8l3-3 3 3",
  followUp: "M4 6h11a5 5 0 0 1 0 10H8M11 12l-4 4 4 4",
  /** Write again: a circular arrow. */
  regenerate: "M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5",
  /** What changed: a list with a spark. */
  changelog: "M4 6h8M4 12h9M4 18h16M18 3v8M14 7h8",
  /** Participant panels: people at a table. */
  panels: "M9 5a3 3 0 1 0 0 6a3 3 0 1 0 0-6zM3 19a6 6 0 0 1 12 0M16 5.5a3 3 0 0 1 0 5M18 14a6 6 0 0 1 3 5",
  clock: "M12 4a8 8 0 1 0 0 16a8 8 0 1 0 0-16zM12 8v4.5l3 1.8",
  calendar: "M4 6h16v14H4zM4 10.5h16M8.5 3.5v4M15.5 3.5v4",
  /** The decision journal: a ticked sheet. */
  decision: "M6 4h12v16H6zM9 12.5l2.2 2.2L15.2 10",
  microphone: "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3",
  microphoneOff: "M9 9v3a3 3 0 0 0 4.6 2.5M15 11V6a3 3 0 0 0-5.7-1.3M5.5 11.5a6.5 6.5 0 0 0 10.6 5M18.500 11.500a6.5 6.5 0 0 1-.6 2.700M12 18v3M4 4l16 16",
  bug: "M8 10a4 4 0 0 1 8 0v5a4 4 0 0 1-8 0zM9 7.5a3 3 0 0 1 6 0M12 11v8M8 11 4.5 9M16 11l3.5-2M8 14H4M16 14h4M8.3 16.5 5 19M15.7 16.5 19 19",
} as const;

export type IconName = keyof typeof PATHS;

/** The same icon as an HTML string, for markup built outside JSX. */
export const iconHtml = (name: IconName, size: number): string =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${PATHS[name]}"/></svg>`;

export function Icon({ name, size = 18, stroke = 1.8 }: { name: IconName; size?: number; stroke?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={stroke} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

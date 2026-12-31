import type { Depth, Role, Scenario } from "../config/schema.js";
import { type Material, originOf } from "../materials/materials.js";
import type { Position } from "./position.js";
import type { Consensus } from "../session/analysis.js";
import { TABLES_AND_CHARTS_RULES } from "../report/chart.js";
import { BRANCH_REPORT_FORMAT_RULES, branchReportSections, RECURRING_REPORT_FORMAT_RULES, RECURRING_REPORT_SECTIONS, REPORT_FORMAT_RULES, REPORT_SECTIONS } from "../report/format.js";
import { DEEP_RESEARCH_METHOD } from "./deep-research.js";
import type { TurnSkill } from "./skills.js";

export interface SeatView {
  /** Anonymous label, e.g. "A". */
  label: string;
  roleTitle: string;
}

export interface PeerPosition extends SeatView {
  position: Position | null;
  /** Raw answer text, used when the JSON could not be parsed. */
  text: string;
}

/**
 * Instructions are in English and materials are often in English too (code, docs),
 * so a bare "same language as the question" gets lost. Spell out that every piece of
 * prose, JSON string values included, follows the question's language.
 */
export function languageRule(language: string): string {
  const target = language === "auto" ? "the same language as the question" : `this language: ${language}`;
  return `Write all prose in ${target}, including every text value inside the JSON block. This holds even though these instructions are in English and the materials or other participants may use another language. Keep code, identifiers, file names and direct quotes as written.`;
}

const PREVIOUS_DIR = "materials/previous-sessions/";

function materialsBlock(all: Material[]): string {
  const packFiles = all.filter((m) => originOf(m) === "project" && m.path.endsWith("/PACK.md")).map((m) => m.path);
  const materials = all.filter((m) => originOf(m) !== "project");
  const pack =
    packFiles.length === 1
      ? `Project context: start with ${packFiles[0]}. It lists the project files copied for this consilium (under ${packFiles[0]!.replace(/PACK\.md$/, "files/")}) and the project index. Everything you know about the project comes from this pack; do not assume details that are not in it, and say when the pack lacks something you need. All participants have the same pack.`
      : packFiles.length > 1
        ? `Project context from ${packFiles.length} projects: start with each pack's PACK.md (${packFiles.join(", ")}). Each lists the files copied from its project (in the files/ folder beside it) and that project's index. Everything you know about these projects comes from these packs; do not assume details that are not in them, and say when a pack lacks something you need. All participants have the same packs.`
        : "";
  if (materials.length === 0) return pack || "No materials were provided.";
  const list = materials.map((m) => `- ${m.path}${m.kind === "url" ? ` (downloaded from ${m.source})` : ""}`).join("\n");
  const previous = materials.some((m) => originOf(m) === "previous")
    ? `\n\nFiles under ${PREVIOUS_DIR} are reports of earlier consilium sessions that the person attached as background. Treat them as prior conclusions to build on or challenge, not as verified facts.`
    : "";
  return `${pack ? `${pack}\n\n` : ""}Materials (relative to your working directory; read them with your file tools):\n${list}${previous}`;
}

const POSITION_FORMAT = `End your answer with one fenced JSON block, exactly in this shape:
\`\`\`json
{"thesis": "your main conclusion in 1-3 sentences",
 "arguments": ["key argument", "..."],
 "sources": ["URL or materials/... path for each important claim"],
 "confidence": 0.0,
 "open_questions": ["what is still unknown"]}
\`\`\`
confidence is a number from 0 to 1.`;

const CRITIQUE_FORMAT = `End your answer with one fenced JSON block, exactly in this shape:
\`\`\`json
{"thesis": "your updated main conclusion",
 "arguments": ["..."],
 "sources": ["..."],
 "confidence": 0.0,
 "open_questions": ["..."],
 "changes": "what you changed since your previous position and why, or 'none'",
 "shift": "none | refined | changed",
 "agree_with": ["Participant X: point you accept"],
 "disagree_with": ["Participant Y: point you reject, and why"],
 "withdrawn": ["your earlier argument you no longer stand behind: what refuted it"]}
\`\`\`
disagree_with may be an empty list. List only disagreements that would change the conclusion, a key fact or a recommendation, each with its reason or evidence. Do not object to wording.
withdrawn may be an empty list too. Move an argument there instead of dropping it silently.
shift: "none" if your position is the same; "refined" if your main conclusion stands and you only added detail, caveats or wording; "changed" if your main conclusion or recommendation moved.`;

/**
 * Some agents (Codex) can read files only through shell commands in a read-only sandbox,
 * so a blanket "do not run commands" makes them skip the materials.
 */
/** Turn depth in prompts: "unlimited" when someone ran Deep Research, so dossiers are discussed in full. */
export type TurnDepth = Depth | "unlimited";

export function depthRule(depth: TurnDepth): string {
  if (depth === "unlimited")
    return "- Deep Research mode: read every dossier in full and weigh all of it, not only its summary. There is no word limit before the JSON block: write as much as the evidence and the discussion need.";
  if (depth === "fast") return "- Quick mode: answer from what you know plus at most two quick web searches for the key facts. Be brief: at most about 200 words before the JSON block.";
  if (depth === "deep") return "- Deep mode: research thoroughly. Check key claims against several independent sources, look for counter-evidence and edge cases, and read the materials in full. You may write up to about 700 words before the JSON block.";
  return "- Be concise: at most about 400 words before the JSON block.";
}

const LIMITS_RULE = "- If the person who asked limits the sources or the scope (for example, only the provided materials, no web search, or one country), that limit comes before every other rule and method in this prompt.";

function rules(readsViaShell: boolean, depth: TurnDepth | null = "standard"): string {
  const access = readsViaShell
    ? "- You may search the web and read the provided materials. To read files in the current working directory, use read-only shell commands (cat, sed -n, head, ls, rg); the sandbox allows this. Do not create, edit or delete files, and do not run any other commands."
    : "- You may search the web and read the provided materials. Do not create, edit or delete files, and do not run commands.";
  return `Rules of the consilium:
- You are one of several independent participants. Others are other AI agents with different roles.
${access}
- Separate facts from assumptions. Use web search to verify key facts before citing them.
- Cite a source for every important factual claim. Mark a source you did not actually open in this session as "(unverified)".
${LIMITS_RULE}${depth ? `\n${depthRule(depth)}` : ""}`;
}

function extra(text: string | undefined): string {
  return text && text.trim() ? `\n${text.trim()}\n` : "";
}

/**
 * The participant's standing instructions for the whole session: who they are and their role
 * (and stance). Agents that accept an ACP system prompt keep it across every round, so the role
 * does not fade in long critique rounds. The opening prompt still states the role for agents
 * that do not.
 */
export function participantInstructions(args: { seat: SeatView; role: Role; scenario?: Scenario; stance?: string }): string {
  const stance = args.stance ? args.scenario?.stances[args.stance] : undefined;
  const stanceBlock = stance ? `\nYour assigned stance: ${stance.title}.\n${stance.instructions.trim()}` : "";
  return `You take part in a consilium: several independent AI participants research one question, critique each other's positions over rounds, and a separate moderator writes the report.
You are Participant ${args.seat.label}. Your role for the whole consilium: ${args.role.title}.
${args.role.prompt.trim()}${stanceBlock}
Stay in this role in every round. Follow the format each turn asks for.`;
}

export function openingPrompt(args: {
  question: string;
  role: Role;
  seat: SeatView;
  materials: Material[];
  language: string;
  scenario?: Scenario;
  stance?: string;
  /** The agent reads files with shell commands in a read-only sandbox (Codex). */
  readsViaShell?: boolean;
  depth?: TurnDepth;
  /** The participant wrote a Deep Research dossier in its previous turn. */
  researched?: boolean;
  /** A dossier the participant wrote in a separate research session, so this session has not seen it. */
  ownDossier?: string;
  /** Notes the person sent before this participant joined. */
  notes?: string[];
  skills?: TurnSkill[];
}): string {
  const skills = args.skills?.length ? `How to work on this turn. Give the results, not a report on the steps, and stay within the length limit.\n\n${args.skills.map((s) => s.text).join("\n\n")}\n\n` : "";
  const stance = args.stance ? args.scenario?.stances[args.stance] : undefined;
  const stanceBlock = stance ? `\nYour assigned stance: ${stance.title}.\n${stance.instructions.trim()}\n` : "";
  const research = args.ownDossier
    ? `\nBefore this turn you ran a Deep Research phase in a separate session. Your dossier from it:\n<dossier>\n${args.ownDossier.trim()}\n</dossier>\nBase your position on it. Cite its sources; search again only to fill a gap or check something that changed.\n`
    : args.researched
      ? "\nBase your position on the research dossier you wrote in your previous turn. Cite its sources; search again only to fill a gap or check something that changed.\n"
      : "";
  return `You take part in a consilium that researches a question from several angles.
You are Participant ${args.seat.label}. Your role: ${args.role.title}.
${args.role.prompt.trim()}
${stanceBlock}${extra(args.scenario?.opening)}
${rules(args.readsViaShell ?? false, args.depth)}
- ${languageRule(args.language)}

${materialsBlock(args.materials)}

Question:
${args.question}
${args.notes?.length ? `\nThe person who asked added:\n${args.notes.map((n) => `- ${n}`).join("\n")}\n` : ""}
${research}${skills}Give your independent position on the question.
${POSITION_FORMAT}`;
}

/**
 * Context for a participant whose consilium was interrupted, or branched off another one, and
 * continues in a new agent session: who they are, the question and materials, and their own
 * latest position. The prompt for the next turn follows it.
 */
export function resumePreamble(args: {
  question: string;
  role: Role;
  seat: SeatView;
  materials: Material[];
  language: string;
  scenario?: Scenario;
  stance?: string;
  readsViaShell?: boolean;
  depth?: TurnDepth;
  afterRound: number;
  own: PeerPosition;
  ownDossier?: string;
  /** Notes the person sent to everyone before this point. */
  notes?: string[];
  /** The run was not interrupted: it branches off a finished consilium. */
  branched?: boolean;
}): string {
  const stance = args.stance ? args.scenario?.stances[args.stance] : undefined;
  const stanceBlock = stance ? `\nYour assigned stance: ${stance.title}.\n${stance.instructions.trim()}\n` : "";
  const dossier = args.ownDossier ? `\nBefore the discussion you ran a Deep Research phase. Your dossier from it:\n<dossier>\n${args.ownDossier.trim()}\n</dossier>\n` : "";
  const after = args.afterRound === 0 ? "the opening round" : `critique round ${args.afterRound}`;
  return `You take part in a consilium that researches a question from several angles.
You are Participant ${args.seat.label}. Your role: ${args.role.title}.
${args.role.prompt.trim()}
${stanceBlock}
${rules(args.readsViaShell ?? false, args.depth)}
- ${languageRule(args.language)}

${materialsBlock(args.materials)}

Question:
${args.question}

${args.branched ? "This consilium goes on from an earlier round in a new session" : "This consilium was interrupted and now continues in a new session"}, so you do not see your earlier turns.
${dossier}${args.notes?.length ? `During the discussion the person who asked added:\n${args.notes.map((n) => `- ${n}`).join("\n")}\n` : ""}Your latest position, after ${after}:
<position>
${renderPosition(args.own)}
</position>
Continue from this position in the turn below.

---

`;
}

/** One question to a participant or the moderator after the report, and what it answered. */
export interface EarlierFollowUp {
  question: string;
  answer: string;
}

function earlierBlock(earlier: EarlierFollowUp[]): string {
  return earlier.length ? `\nSince the report, the person has already asked you, and you answered:\n${earlier.map((e) => `<question>\n${e.question.trim()}\n</question>\n<answer>\n${e.answer.trim()}\n</answer>`).join("\n")}\n` : "";
}

/**
 * Context for a participant asked after the report when its own session cannot be resumed: its
 * turns, the others' last positions (anonymous as in the discussion) and earlier follow-ups.
 */
export function participantFollowUpPreamble(args: {
  question: string;
  role: Role;
  seat: SeatView;
  materials: Material[];
  language: string;
  scenario?: Scenario;
  stance?: string;
  readsViaShell?: boolean;
  own: { round: number; text: string }[];
  peers: PeerPosition[];
  ownDossier?: string;
  earlier: EarlierFollowUp[];
}): string {
  const stance = args.stance ? args.scenario?.stances[args.stance] : undefined;
  const stanceBlock = stance ? `\nYour assigned stance: ${stance.title}.\n${stance.instructions.trim()}\n` : "";
  const dossier = args.ownDossier ? `\nBefore the discussion you ran a Deep Research phase. Your dossier from it:\n<dossier>\n${args.ownDossier.trim()}\n</dossier>\n` : "";
  const own = args.own.map((t) => `### ${t.round === 0 ? "Opening round" : `Critique round ${t.round}`}\n${t.text.trim()}`).join("\n\n");
  const peers = args.peers.map((p) => `### Participant ${p.label} (role: ${p.roleTitle})\n${renderPosition(p)}`).join("\n\n");
  return `You took part in a consilium that researched a question from several angles.
You are Participant ${args.seat.label}. Your role: ${args.role.title}.
${args.role.prompt.trim()}
${stanceBlock}
${rules(args.readsViaShell ?? false, null)}

${materialsBlock(args.materials)}

Question of the consilium:
${args.question}

This is a new session, so you do not see your earlier turns. They were:
${dossier}
${own}
${peers ? `\nThe last positions of the other participants:\n\n${peers}\n` : ""}${earlierBlock(args.earlier)}
---

`;
}

/** The same for the moderator: the whole discussion it moderated. */
export function moderatorFollowUpPreamble(args: DiscussionView & { earlier: EarlierFollowUp[] }): string {
  return `You moderated a consilium of AI agents. This is a new session, so you do not see your earlier turns.

${discussionBlock(args)}
${earlierBlock(args.earlier)}
---

`;
}

/** A question from the person to one participant, or to the moderator, after the consilium is over. */
export function followUpPrompt(args: { question: string; language: string; seat: SeatView | "moderator"; /** Left out when this session has already seen it. */ report?: string }): string {
  const moderator = args.seat === "moderator";
  const who = args.seat === "moderator" ? "the moderator" : `Participant ${args.seat.label} (${args.seat.roleTitle})`;
  const report = args.report ? `${moderator ? "Your report" : "The moderator's report"} for the person who asked:\n<report>\n${args.report.trim()}\n</report>\n\n` : "";
  return `The consilium is over. ${report}The person now has a follow-up question for you, ${who}:
<follow_up>
${args.question.trim()}
</follow_up>

Answer it yourself, directly and to the point. ${
    moderator
      ? "Rely on the discussion you moderated, and say which participants held which view where it matters."
      : "Speak from your role and the positions you took. Say plainly if the question changes your mind, or if you do not know."
  }
- This is a conversation, not a new round: no position format and no JSON block. Usually up to about 300 words is enough; write more only if the question needs it.
- The report stays as it is; do not rewrite it.
- Cite a source for important factual claims you add. Mark one you did not open as "(unverified)".
- ${args.language === "auto" ? languageRule("auto").replace("the question", "the follow-up question") : languageRule(args.language)}`;
}

export function critiquePrompt(args: {
  round: number;
  peers: PeerPosition[];
  userNote?: string;
  /** The note is the new condition of a "what if" branch. */
  condition?: boolean;
  /** Who left and who joined just before this round, in a "what if" branch. */
  lineup?: LineupView;
  language: string;
  scenario?: Scenario;
  stance?: string;
  /** The agent reads files with shell commands in a read-only sandbox (Codex). */
  readsViaShell?: boolean;
  depth?: TurnDepth;
  /** What the moderator asked this round to settle. */
  focus?: string[];
  /** Other participants' Deep Research dossiers, shown once, in the first critique round. */
  dossiers?: DossierView[];
}): string {
  const stance = args.stance ? args.scenario?.stances[args.stance] : undefined;
  const reminder = stance ? `\nRemember your assigned stance: ${stance.title}.\n` : "";
  const peers = args.peers.map((p) => `### Participant ${p.label} (role: ${p.roleTitle})\n${renderPosition(p, false)}`).join("\n\n");
  const focus = args.focus?.length ? `\nThe moderator asks this round to settle first:\n${args.focus.map((f) => `- ${f}`).join("\n")}\nSay where you stand on each and what supports it. Raise other points only if they matter as much.\n` : "";
  const note = args.userNote ? `\n${args.condition ? "The person who asked the question changes the conditions. Take this as given from now on, even where it contradicts the question or earlier positions" : "The person who asked the question adds"}:\n${args.userNote}\n` : "";
  const dossiers = args.dossiers?.length
    ? `\nBefore the discussion, some participants ran a Deep Research phase. Their dossiers are shared evidence: check their sources and use them where they hold.\n\n${args.dossiers.map((d) => `### Dossier of Participant ${d.label} (role: ${d.roleTitle})\n${d.text.trim()}`).join("\n\n")}\n`
    : "";
  const lineup = args.lineup ? `\nThe line-up changed before this round. ${lineupText(args.lineup)} Judge the arguments that are here; do not speak for someone who left.\n` : "";
  return `Critique round ${args.round}. These are the latest positions of the other participants:

${peers}
${dossiers}${lineup}${note}${focus}
Review them against your own position. Pick the claims that matter most for the answer and check whether their sources and numbers hold. What do you accept, what do you reject and why, what has everyone missed?
Then give your updated position. Change your mind only for good reasons, and name the argument or source that changed it. Agreement of others is not evidence: do not move your conclusion or your confidence only because they agree or disagree. ${languageRule(args.language)}
${args.depth && args.depth !== "standard" ? `${depthRule(args.depth).slice(2)}\n` : ""}${reminder}${extra(args.scenario?.critique)}
${CRITIQUE_FORMAT}`;
}

export function moderatorCheckPrompt(args: { question: string; round: number; seats: PeerPosition[]; language: string; scenario?: Scenario; consensus?: Consensus | null }): string {
  const c = args.consensus;
  const hint = c
    ? `\nConsensus score after this round: ${c.score.toFixed(2)} (average confidence ${c.avgConfidence.toFixed(2)}, ${c.changed} of ${c.total} participants changed their conclusion${c.refined ? `, ${c.refined} only refined it` : ""}). It is a hint, not a rule: judge by the arguments.\n`
    : "";
  return `You moderate a consilium of AI agents researching this question:
${args.question}

After critique round ${args.round}, the latest positions are:

${args.seats.map((p) => `### Participant ${p.label} (role: ${p.roleTitle})\n${renderPosition(p)}`).join("\n\n")}
${hint}
Decide whether another critique round is worth it. Continue only if an open disagreement could change the answer, and the participants can settle it with evidence, a calculation or a concrete scenario.
Stop if what is left would not change the answer, depends only on facts the person has to provide, or repeats the same arguments.
If you continue, put one to three neutral questions in "focus" for the participants to settle. Do not say who is right. Leave it empty if you stop.
${languageRule(args.language)} The reason is shown to the person who asked, so it must be in that language too.
${extra(args.scenario?.moderator_check)}
Answer only with a fenced JSON block: \`\`\`json
{"continue": true, "reason": "one sentence", "focus": ["question the next round must settle"]}
\`\`\``;
}

export interface TranscriptRoundView {
  round: number;
  seats: PeerPosition[];
}

/**
 * With Deep Research the discussion is long and evidence-heavy, so a short summary undersells it.
 * Same six sections, more substance in each; the short answer stays short.
 */
export const DETAILED_REPORT_RULES = `Participants ran Deep Research before this discussion, so the person expects a full, detailed report, not a summary. Keep the same sections, but give each one real substance:
- Short answer: still 3-5 sentences.
- Positions of the participants: several paragraphs per participant instead of one: the thesis, the key arguments with the evidence behind them, and how and why the position changed during the critique. Each still starts with the role in bold.
- Points of agreement: each point with the evidence and sources that support it. Add a "### " sub-section with the key findings of the Deep Research dossiers: concrete facts, numbers, versions, dates, with their sources.
- Disagreements: for each, the full arguments of every side with their evidence, what would settle it, and your assessment.
- Confidence and what remains open: what is well supported and what is not, the open questions from the dossiers, and the concrete next steps to close them.
- Keep concrete details from the discussion (numbers, versions, names, trade-offs, recommendations) rather than generalising them. Use tables where they help compare options.
- There is no length limit; the report may be long. Do not pad and do not repeat yourself.`;

/** The finished discussion as the moderator sees it. */
export interface DiscussionView {
  question: string;
  rounds: TranscriptRoundView[];
  dropped: string[];
  language: string;
  userNotes: string[];
  /** Notes only the moderator got: what to weigh or check when judging the answers. */
  moderatorNotes?: string[];
  scenario?: Scenario;
  /** Deep Research dossiers written before round 1. */
  dossiers?: DossierView[];
  /** Set for a "what if" branch: the report compares it with the main one. */
  branch?: BranchView;
  /** Set for a run of a recurring consilium: the report says what changed since this one. */
  previousRun?: PreviousRun;
}

export interface PreviousRun {
  /** When that run started, ISO. */
  at: string;
  report: string;
}

export interface LineupView {
  left: string[];
  joined: string[];
}

const lineupText = (l: LineupView): string =>
  [l.left.length ? `Left: ${l.left.join(", ")}.` : "", l.joined.length ? `Joined: ${l.joined.join(", ")}, with an independent opening position on the same question.` : ""].filter(Boolean).join(" ");

export interface BranchView {
  /** The last round both branches share; 0 is the opening round. */
  afterRound: number;
  /** Empty when only the line-up changed. */
  note: string;
  lineup?: LineupView;
  /** How the main branch ended. */
  main: { positions: PeerPosition[]; report: string | null };
}

const averageConfidence = (positions: PeerPosition[]): string => {
  const known = positions.flatMap((p) => (p.position ? [p.position.confidence] : []));
  return known.length ? `${Math.round((known.reduce((a, b) => a + b, 0) / known.length) * 100)}%` : "unknown";
};

function branchBlock(b: BranchView, last: PeerPosition[]): string {
  const shared = b.afterRound === 0 ? "the independent positions" : `critique round ${b.afterRound}`;
  const note = b.note.trim();
  const condition = note ? ` Then the person changed the conditions, for this branch only:\n<condition>\n${note}\n</condition>` : "";
  const lineup = b.lineup
    ? `${note ? "\n\nThe" : " Then the"} person changed the line-up, for this branch only. ${lineupText(b.lineup)} ${b.lineup.joined.length ? `The text of those who joined under "${b.afterRound === 0 ? "Independent positions" : `Critique round ${b.afterRound}`}" is their opening position. ` : ""}${b.lineup.left.length ? "The answers of those who left are not part of this branch: do not count them in its conclusions, agreement or confidence. " : ""}Letters are not reused, so a letter means the same participant in both branches.`
    : "";
  return `This consilium is a "what if" branch of another one, the main branch. Both share the discussion up to and including ${shared}.${condition}${lineup}

How the main branch ended${note ? ", without that condition" : ""}:
<main_branch>
${b.main.positions.map((p) => `### Participant ${p.label} (role: ${p.roleTitle})\n${renderPosition(p)}`).join("\n\n")}
${b.main.report ? `\nThe report of the main branch:\n${b.main.report.trim()}\n` : ""}</main_branch>

Average final confidence: main branch ${averageConfidence(b.main.positions)}, this branch ${averageConfidence(last)}.

`;
}

function previousRunBlock(p: PreviousRun): string {
  return `This consilium repeats on a schedule: the same question was asked before. The report of the previous run, ${p.at.slice(0, 10)}:
<previous_report>
${p.report.trim()}
</previous_report>

`;
}

function discussionBlock(args: DiscussionView): string {
  const research = args.dossiers?.length
    ? `## Deep Research dossiers (before round 1)\n\n${args.dossiers.map((d) => `### Participant ${d.label} (role: ${d.roleTitle})\n${d.text.trim()}`).join("\n\n")}\n\n`
    : "";
  const rounds = args.rounds
    .map((r) => `## ${r.round === 0 ? "Independent positions" : `Critique round ${r.round}`}\n\n${r.seats.map((p) => `### Participant ${p.label} (role: ${p.roleTitle})\n${p.text.trim()}`).join("\n\n")}`)
    .join("\n\n");
  const dropped = args.dropped.length ? `\nParticipants who dropped out: ${args.dropped.join(", ")}.\n` : "";
  const notes = args.userNotes.length ? `\nNotes from the person who asked:\n${args.userNotes.map((n) => `- ${n}`).join("\n")}\n` : "";
  const forModerator = args.moderatorNotes?.length
    ? `\nNotes for you, the moderator, from the person who asked (the participants did not see them). Follow them when you weigh the answers and write the report:\n${args.moderatorNotes.map((n) => `- ${n}`).join("\n")}\n`
    : "";
  return `Question:
${args.question}
${dropped}${notes}${forModerator}
Full discussion:

${research}${rounds}`;
}

export function synthesisPrompt(args: DiscussionView): string {
  return `You moderated a consilium of AI agents. Write the final report for the person who asked.

${discussionBlock(args)}

${args.branch ? branchBlock(args.branch, args.rounds.at(-1)?.seats ?? []) : args.previousRun ? previousRunBlock(args.previousRun) : ""}${args.branch ? branchReportSections(!!args.branch.lineup) : args.previousRun ? RECURRING_REPORT_SECTIONS : REPORT_SECTIONS}
${args.dossiers?.length ? `\n${DETAILED_REPORT_RULES}\n` : ""}${args.scenario?.synthesis?.trim() ? `\nThis consilium follows the scenario "${args.scenario.title}". Its guidance below says what to put in those sections; it does not add, rename or reorder them. Put anything extra it asks for as "### " sub-sections inside the closest section.\n${args.scenario.synthesis.trim()}\n` : ""}
${args.branch ? BRANCH_REPORT_FORMAT_RULES : args.previousRun ? RECURRING_REPORT_FORMAT_RULES : REPORT_FORMAT_RULES}

${TABLES_AND_CHARTS_RULES}
- Tables and charts go inside the sections above (for example under the disagreements), never as sections of their own.

Before you write, check your draft against the discussion:
- Every strong argument from any round, the independent positions included, is in the report: used, or set aside with the reason under the disagreements. An argument its author withdrew is not a live one.
- Every view you attribute to a participant is in that participant's own text, in its latest version, and not in what the others say about it. Keep its exact condition and number. If several participants raised it, name all of them; if only some did, do not call it shared. Do not attribute your own idea or explanation to a participant.
- Agreement is not proof: say what the shared conclusion rests on, and which part of it nobody checked.
- If a minority view with evidence could change the decision, the short answer says so.
- Anything you add yourself that no participant raised, such as a calculation, an objection or a conclusion, is marked "(moderator, not discussed)", translated into the report's language.${args.dossiers?.length ? "" : `
- Length: the report without its sources is about 1,100 words. As a guide: 100 for the short answer, 120 for the positions, 220 for the agreement, 460 for the disagreements, 200 for the confidence and open questions. If the draft is longer, cut in this order: anything said twice, details that change nothing in the decision, your own additions. Give a "### " sub-section only to a disagreement that could change the decision, and one line to the others. Go over the target only to keep a caveat, a condition, a strong argument or a minority view.`}
Do not describe this check in the report.

Do not invent sources or facts that are not in the discussion. Keep the "(unverified)" marks participants put on sources. ${languageRule(args.language)}

After the report add one \`\`\`json block; the app takes it out, so do not mention it:
${NUMBERS_RULES}`;
}

/** The list the app checks by itself: the arithmetic, and whether the sources are there. */
export const NUMBERS_RULES = `{"numbers": [{"text": "...", "meaning": "...", "formula": "...", "source": "..."}]}
- Up to 12 numbers the decision rests on, in the report's order: amounts, shares, periods, break-even points. No dates, versions or confidence values.
- "text": exactly as in the report, with its unit. "meaning": a few words in the report's language.
- "formula": only if it was calculated from other numbers; plain digits and + - * / % ( ), e.g. "3*4800*12+9600", or "a .. b" for a range.
- "source": the link or file it comes from, "question" if the person's question gives it, else the letter of the participant who gave it, or "moderator". Leave it out if unknown.
- No such numbers: {"numbers": []}`;

/** Asks the moderator for that list alone, for a report written without one. */
export function numbersPrompt(report: string): string {
  return `The consilium is over. The report for the person who asked:
<report>
${report.trim()}
</report>

List the key numbers of this report, so that the app can check them. Do not rewrite or judge the report. Answer with one \`\`\`json block and nothing else:
${NUMBERS_RULES}`;
}

/** A participant's Deep Research dossier as other participants and the moderator see it. */
export interface DossierView extends SeatView {
  text: string;
}

const DOSSIER_FORMAT = `End the dossier with one fenced JSON block, exactly in this shape:
\`\`\`json
{"summary": "the main findings in 2-4 sentences",
 "findings": ["a finding with the source that supports it", "..."],
 "sources": ["URL or materials/... path, with what it supports"],
 "open_questions": ["what the research could not settle"]}
\`\`\``;

/**
 * The Deep Research turn: before round 1, a participant researches the question at length
 * with its own tools and writes a cited dossier. It takes no position yet.
 */
export function researchPrompt(args: {
  question: string;
  role: Role;
  seat: SeatView;
  materials: Material[];
  language: string;
  scenario?: Scenario;
  stance?: string;
  /** The agent reads files with shell commands in a read-only sandbox (Codex). */
  readsViaShell?: boolean;
  /** The session may spawn read-only "researcher" subagents (Claude). */
  subagents?: boolean;
}): string {
  const delegate = args.subagents
    ? `
## Your research team
You can hand step 2 and 3 of the method to "researcher" subagents with your Agent tool (subagent_type "researcher"). They search the web and read the materials, and nothing else.
- After step 1, start one researcher per sub-question and independent point of view, all in parallel in one turn.
- Give each an extremely clear brief: the narrow topic, the objective, the key questions, the sources to prioritise, and the constraints of the original question (time, place, versions).
- Do not hand off the whole question, and do not give two researchers the same sub-question.
- Step 4 (one more round for a critical gap) and step 5 (the dossier) are yours. Check the researchers' key claims before you rely on them, and resolve conflicts between them.
`
    : "";
  const stance = args.stance ? args.scenario?.stances[args.stance] : undefined;
  const stanceBlock = stance ? `\nYour assigned stance for the discussion later: ${stance.title}. Research both sides anyway: the dossier must be honest evidence, not advocacy.\n` : "";
  const access = args.readsViaShell
    ? "You may search the web and read the provided materials. To read files in the current working directory, use read-only shell commands (cat, sed -n, head, ls, rg); the sandbox allows this. Do not create, edit or delete files, and do not run any other commands."
    : "You may search the web and read the provided materials. Do not create, edit or delete files, and do not run commands.";
  return `You take part in a consilium that researches a question from several angles.
You are Participant ${args.seat.label}. Your role: ${args.role.title}.
${args.role.prompt.trim()}
${stanceBlock}
Before the discussion starts, you run a Deep Research phase: a thorough, independent investigation of the question. You have much more time than in a normal turn. Use it. Every participant follows the same method below.

Rules for this phase:
- ${access}
- Read the provided materials in full; they count as sources (cite them by their materials/... path).
- Look for counter-evidence and the strongest case against what you find.
- Mark a source you did not actually open in this session as "(unverified)".
${LIMITS_RULE}
- The dossier has no length limit: write as much as the evidence needs. Word limits for the discussion turns do not apply here.
- ${languageRule(args.language)}

${DEEP_RESEARCH_METHOD}

${TABLES_AND_CHARTS_RULES}
- Put tables and charts in the "Cited findings" of the sub-question they belong to, and give every number in them its source there as well.
${delegate}
${materialsBlock(args.materials)}

Question:
${args.question}

Write the dossier as described in step 5. It is evidence, not a position: the other participants and the moderator will read it, and your verdict comes in the next turn.
${DOSSIER_FORMAT}`;
}

/** Asks the moderator for a short chat title while the participants write their first answers. */
export function titlePrompt(args: { question: string; language: string }): string {
  return `Before the consilium starts, give it a short title for the chat list. The question:
${args.question.trim().slice(0, 6000)}

Rules:
- Rephrase the question as a concise topic name, 2-6 words, at most 50 characters.
- Name the subject, not the request: no "Питання про", "Порівняння", "Help me", question marks or quotes, unless they carry meaning.
- Keep names of products, technologies and people as written.
- ${languageRule(args.language)}
- Do not answer the question and do not use tools.

Answer only with a fenced JSON block: \`\`\`json
{"title": "..."}
\`\`\``;
}

export function formatFixPrompt(): string {
  return `Your previous answer did not end with a valid JSON block in the required shape. Reply with only that JSON block now.`;
}

/** Critics do not see each other's confidence: they argued about the number instead of the claim. */
function renderPosition(p: PeerPosition, withConfidence = true): string {
  if (!p.position) return p.text.trim().slice(0, 4000);
  const x = p.position;
  const lines = [`Thesis: ${x.thesis}`];
  if (x.arguments.length) lines.push(`Arguments:\n${x.arguments.map((a) => `- ${a}`).join("\n")}`);
  if (x.sources.length) lines.push(`Sources: ${x.sources.join("; ")}`);
  if (withConfidence) lines.push(`Confidence: ${x.confidence}`);
  if (x.open_questions.length) lines.push(`Open questions: ${x.open_questions.join("; ")}`);
  if (x.disagree_with.length) lines.push(`Disagrees with: ${x.disagree_with.join("; ")}`);
  if (x.withdrawn?.length) lines.push(`Withdrawn: ${x.withdrawn.join("; ")}`);
  return lines.join("\n");
}

import { z } from "zod";
import { DepthSchema, ModeratorSchema, ParticipantSchema, ProviderIdSchema, RoleSchema } from "../config/schema.js";
import { ColumnChoiceSchema } from "../eval/types.js";
import { isDay } from "../session/decision-dates.js";

export const ConnectionSchema = z.object({
  mode: z.enum(["subscription", "api"]).optional(),
  key: z.string().trim().min(8).max(512).regex(/^\S+$/, "a key has no spaces").optional(),
  removeKey: z.boolean().optional(),
});

export const ScheduleSchema = z
  .object({
    every: z.enum(["10min", "day", "week", "month"]),
    weekday: z.number().int().min(1).max(7).optional(),
    monthday: z.number().int().min(1).max(31).optional(),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "time must be HH:MM"),
    deferOnLimit: z.boolean(),
  })
  .refine((s) => s.every !== "week" || s.weekday !== undefined, "a weekly schedule needs a weekday")
  .refine((s) => s.every !== "month" || s.monthday !== undefined, "a monthly schedule needs a day of the month");

export const NewSeriesSchema = z.object({ session: z.string().min(1).max(300), schedule: ScheduleSchema });

export const SeriesPatchSchema = z
  .object({ schedule: ScheduleSchema.optional(), state: z.enum(["active", "paused", "stopped"]).optional() })
  .refine((b) => b.schedule || b.state, "nothing to change");

const DaySchema = z.string().refine(isDay, "a day must be YYYY-MM-DD");

const ObjectionSchema = z.object({
  seat: z.string().min(1).max(200).optional(),
  role: z.string().trim().min(1).max(200),
  stance: z.string().trim().min(1).max(200).optional(),
  index: z.number().int().min(0).max(50).optional(),
  text: z.string().trim().max(4000),
});

export const NewDecisionSchema = z.object({
  title: z.string().trim().min(1).max(300),
  session: z.string().min(1).max(300).nullable().optional(),
  decidedOn: DaySchema,
  expectation: z.string().trim().min(1).max(4000),
  objection: ObjectionSchema.nullable().optional(),
  reviewOn: DaySchema,
});

const OutcomeSchema = z.string().trim().max(4000);

export const DecisionPatchSchema = NewDecisionSchema.partial()
  .extend({ outcome: OutcomeSchema.optional(), verdict: z.enum(["true", "partly", "false"]).nullable().optional() })
  .refine((b) => Object.values(b).some((v) => v !== undefined), "nothing to change");

export const PostponeSchema = z.object({ outcome: OutcomeSchema.optional() });

export const NewSessionSchema = z.object({
  question: z.string().trim().min(1).max(20_000),
  panel: z.string().min(1).max(200),
  scenario: z.string().min(1).max(200).optional(),
  rounds: z.number().int().min(0).max(5).optional(),
  language: z.string().min(1).max(40).optional(),
  files: z.array(z.string().min(1).max(4096)).max(50).optional(),
  urls: z.array(z.url()).max(20).optional(),
  /** Id from POST /api/uploads: the files the browser uploaded for this session. */
  upload: z.string().max(64).optional(),
  /** Scripted demo agents (onboarding trial): no CLI calls, no subscription use. */
  demo: z.boolean().optional(),
  /** Model per participant id, and "@moderator" for the moderator; ids from GET /api/models. */
  models: z.record(z.string().regex(/^@?[a-z0-9_-]+$/i).max(64), z.string().trim().min(1).max(200)).optional(),
  /** The panel menu's own line-up: replaces the panel's participants. */
  participants: z.array(ParticipantSchema).min(2).max(8).optional(),
  moderator: ModeratorSchema.optional(),
  anonymous: z.boolean().optional(),
  depth: DepthSchema.optional(),
  /** The moderator may end the discussion early once positions converge. */
  earlyStop: z.boolean().optional(),
  /** Participant ids that run Deep Research before round 1. */
  research: z.array(z.string().regex(/^[a-z0-9_-]+$/i).max(64)).max(8).optional(),
  /** Finished sessions whose reports go to the participants as context. */
  previous: z.array(z.string().max(300)).max(5).optional(),
  /** Space the chat belongs to (GET /api/spaces). */
  space: z.string().min(1).max(100).optional(),
  /** Spaces whose librarians pick context before the consilium starts: the chat's own and @-mentioned ones. */
  spaces: z.array(z.string().min(1).max(100)).max(5).optional(),
  /** Reviewed project context: a draft from POST /api/context/prepare and the items the person kept. */
  context: z
    .object({
      draft: z.string().max(64),
      items: z.array(z.object({ path: z.string().min(1).max(4096), lines: z.object({ from: z.number().int().min(1), to: z.number().int().min(1) }).optional(), reason: z.string().max(500).optional() })).max(500),
      agentNotes: z.boolean().optional(),
    })
    .optional(),
  /** Ask the same question again on this schedule: the session becomes the first run of a series. */
  repeat: ScheduleSchema.optional(),
});

/** A launch put off until a limit resets (dev builds). */
export const PlannedSchema = z.object({ at: z.iso.datetime(), request: NewSessionSchema });

export const ContextSchema = z.object({
  question: z.string().trim().min(1).max(20_000),
  panel: z.string().min(1).max(200),
  models: z.record(z.string().regex(/^@?[a-z0-9_-]+$/i).max(64), z.string().trim().min(1).max(200)).optional(),
  project: z.object({
    path: z.string().min(1).max(4096),
    selection: z.enum(["librarian", "keyword"]).optional(),
    budgetKb: z.number().int().min(16).max(2048).optional(),
    agentNotes: z.boolean().optional(),
  }),
  demo: z.boolean().optional(),
});

export const ReviewItemSchema = z.object({ path: z.string().min(1).max(4096), lines: z.object({ from: z.number().int().min(1), to: z.number().int().min(1) }).optional(), reason: z.string().max(500).optional() });

export const ApprovalSchema = z.union([
  z.object({ skip: z.literal(true) }),
  z.object({ skip: z.literal(false).optional(), spaces: z.array(z.object({ space: z.string().min(1).max(100), items: z.array(ReviewItemSchema).max(500), agentNotes: z.boolean().optional() })).max(5) }),
]);

export const NewSpaceSchema = z.object({ path: z.string().min(1).max(4096), name: z.string().trim().max(80).optional() });

export const SpacePatchSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  selection: z.enum(["librarian", "keyword"]).optional(),
  budgetKb: z.number().int().optional(),
  assets: z.boolean().optional(),
  agentNotes: z.boolean().optional(),
});

export const SetupSchema = z.object({
  onboarded: z.boolean().optional(),
  allowAgents: z.boolean().optional(),
  forecast: z.boolean().optional(),
  sessionsDir: z.string().min(1).max(4096).optional(),
});

/** A seat as an outside agent describes it: how the agent is started (`transport`) is not its choice. */
const AgentSeatSchema = ParticipantSchema.pick({ provider: true, role: true, stance: true, model: true }).extend({ id: ParticipantSchema.shape.id.max(64).optional() });

/** What an outside agent may ask for: no uploads and no reviewed drafts. */
export const AgentSessionSchema = z.object({
  question: z.string().trim().min(1).max(20_000),
  scenario: z.string().min(1).max(200).optional(),
  panel: z.string().min(1).max(200).optional(),
  depth: DepthSchema.optional(),
  rounds: z.number().int().min(0).max(5).optional(),
  language: z.string().min(1).max(40).optional(),
  files: z.array(z.string().min(1).max(4096)).max(50).optional(),
  urls: z.array(z.url()).max(20).optional(),
  /** A space by id, name or project folder: the chat goes there and its librarian picks context. */
  space: z.string().min(1).max(4096).optional(),
  /** The agent's working folder: a session started inside a space's project belongs to that space. */
  cwd: z.string().min(1).max(4096).optional(),
  /** Name of the calling agent, shown in the app: "Claude Code", "Codex". */
  client: z.string().trim().min(1).max(60).optional(),
  /** Scripted demo agents: no subscription use (for trying the bridge out). */
  demo: z.boolean().optional(),
  /** Replaces the panel's participants; a seat without an id gets p1, p2... by its place. */
  participants: z.array(AgentSeatSchema).min(2).max(6).optional(),
  moderator: ModeratorSchema.optional(),
  models: NewSessionSchema.shape.models,
  research: NewSessionSchema.shape.research,
  earlyStop: z.boolean().optional(),
  anonymous: z.boolean().optional(),
  /** Finished sessions, started by agents too, whose reports the participants get. */
  previous: NewSessionSchema.shape.previous,
  /** What the moderator should weigh when it judges the answers; the participants do not see it. */
  moderatorBrief: z.string().trim().min(1).max(4000).optional(),
  /**
   * The calling agent acts as the librarian: it already works in the project and names the files
   * (or line ranges) the participants need. They go into the same shared pack, with no review.
   */
  context: z
    .object({
      project: z.string().min(1).max(4096),
      items: z
        .array(
          z.object({
            path: z.string().min(1).max(4096),
            lines: z.object({ from: z.number().int().min(1), to: z.number().int().min(1) }).optional(),
            reason: z.string().trim().min(1).max(500),
          }),
        )
        .min(1)
        .max(200),
      summary: z.string().trim().max(4000).optional(),
      budgetKb: z.number().int().min(16).max(2048).optional(),
    })
    .optional(),
});

export const NoteSchema = z.object({
  text: z.string().trim().min(1).max(4000),
  /** all: the participants before the next critique round (and the moderator); moderator: only the moderator, for the report. */
  to: z.enum(["all", "moderator"]).optional(),
});

export const AskSchema = z.object({
  /** Participant id, letter or role title, or "moderator". */
  seat: z.string().trim().min(1).max(200),
  question: z.string().trim().min(1).max(8000),
});

export const BranchSchema = z.object({
  /** The last round to keep; 0 is the opening round. */
  afterRound: z.number().int().min(0),
  /** May be empty only with another line-up. */
  note: z.string().trim().max(4000).default(""),
  rounds: z.number().int().min(1).max(3).default(1),
  /** Another line-up: `keep` names a seat of this chat that goes on with its answers. */
  participants: z
    .array(z.union([z.object({ keep: z.string().min(1).max(64), color: ParticipantSchema.shape.color }), ParticipantSchema.omit({ deep_research: true })]))
    .min(2)
    .max(8)
    .optional(),
  moderator: ModeratorSchema.omit({ fallback: true }).optional(),
});

const ClientSchema = AgentSessionSchema.shape.client;
/** An agent gives a condition; only the person changes the line-up. */
export const AgentBranchSchema = BranchSchema.omit({ participants: true, moderator: true }).extend({ note: z.string().trim().min(1).max(4000), client: ClientSchema });

const limitOf = (max: number, usual: number) => z.coerce.number().int().min(1).max(max).default(usual);
export const AgentListSchema = z.object({
  space: z.string().min(1).max(4096).optional(),
  status: z.enum(["preparing", "review", "running", "done", "failed", "stopped", "interrupted"]).optional(),
  limit: limitOf(100, 20),
});
export const AgentSearchSchema = z.object({ query: z.string().trim().min(2, "a search needs at least 2 characters").max(200), limit: limitOf(50, 10) });

export const EvalPlanSchema = z.object({ set: z.string().min(1).max(64), columns: z.array(ColumnChoiceSchema).min(1).max(12) });

export const RoleBodySchema = z.object({
  title: z.string().trim().min(1).max(80),
  summary: z.string().trim().max(120).optional(),
  prompt: z.string().trim().min(1).max(8000),
  icon: RoleSchema.shape.icon,
});

/** A panel as the app's form sends it; what is left out stays as it was. */
export const PanelBodySchema = z.object({
  name: z.string().max(80),
  scenario: z.string().min(1).max(200).optional(),
  rounds: z.object({ critique: z.number().int().min(0).max(5), early_stop: z.boolean() }).optional(),
  anonymous_critique: z.boolean().optional(),
  depth: DepthSchema.optional(),
  moderator: ModeratorSchema.optional(),
  participants: z.array(ParticipantSchema).max(20).optional(),
  spaces: z.array(z.string().min(1).max(100)).max(200).optional(),
});

export const NewPanelSchema = PanelBodySchema.extend({
  /** The panel it is made from: brings the settings the form does not show. */
  from: z.string().min(1).max(200).optional(),
});

export const PanelImportSchema = z.object({ yaml: z.string().max(200_000) });

export const SessionPatchSchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    space: z.string().min(1).nullable().optional(),
    pinned: z.boolean().optional(),
  })
  .refine((b) => b.title !== undefined || b.space !== undefined || b.pinned !== undefined, "nothing to change");

/** Another model for a seat whose own cannot go on, or `skip` to continue without it. */
export const ModelChoiceSchema = z.union([
  z.object({ seat: z.string().min(1).max(64), skip: z.literal(true) }),
  z.object({ seat: z.string().min(1).max(64), provider: ProviderIdSchema, model: z.string().trim().min(1).max(200).optional() }),
]);

export const StopSchema = z.object({ mode: z.enum(["summarize", "cancel"]).default("summarize") });

export const NumberFixSchema = z.object({
  number: z.number().int().min(0).max(100),
  /** What the person saw and confirmed. */
  text: z.string().min(1).max(100),
  to: z.string().min(1).max(200),
  places: z.array(z.number().int().min(0).max(1000)).min(1).max(100),
});

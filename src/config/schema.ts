import { z } from "zod";

export const ProviderIdSchema = z.enum(["claude", "gemini", "gpt"]);
export const TransportSchema = z.enum(["acp", "headless"]);
export const DepthSchema = z.enum(["fast", "standard", "deep"]);
export type Depth = z.infer<typeof DepthSchema>;

export const RoleSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  /** One short line for the panel menu, e.g. "looks for weak spots". */
  summary: z.string().optional(),
  prompt: z.string().min(1),
  /** Name of a Lucide icon (web/src/roleIcons.ts); an unknown one falls back to the default. */
  icon: z.string().regex(/^[a-z0-9-]{1,40}$/).optional(),
});
export type Role = z.infer<typeof RoleSchema>;

/** A working method added to a participant's turn; bundled with the app, so every agent gets the same text. */
export const SkillSchema = z.object({
  id: z.string().min(1),
  phases: z.array(z.enum(["opening", "critique"])).min(1),
  /** Ids of the built-in roles that get it; absent: everyone. */
  roles: z.array(z.string()).min(1).optional(),
  /** Providers that get it, over any transport; absent: all. */
  providers: z.array(ProviderIdSchema).min(1).optional(),
  /** Left out for a participant that already followed the Deep Research method. */
  skip_after_research: z.boolean().default(false),
  text: z.string().trim().min(1),
  /** The version for the fast depth. */
  short: z.string().trim().min(1),
});
export type Skill = z.infer<typeof SkillSchema>;

export const ParticipantSchema = z.object({
  id: z.string().regex(/^[a-z0-9_-]+$/i, "id: letters, digits, - and _ only"),
  provider: ProviderIdSchema,
  role: z.string().min(1),
  /** Position the scenario assigns, e.g. "pro" / "con" in a debate. */
  stance: z.string().optional(),
  model: z.string().optional(),
  transport: TransportSchema.optional(),
  /** Runs a long research turn of its own before round 1 and brings a cited dossier to the discussion. */
  deep_research: z.boolean().optional(),
  /** The seat's colour, 0 to 7; absent: the first one still free at the table. */
  color: z.number().int().min(0).max(7).optional(),
});
export type ParticipantSpec = z.infer<typeof ParticipantSchema>;

export const ModeratorSchema = z.object({
  provider: ProviderIdSchema,
  model: z.string().optional(),
  fallback: ProviderIdSchema.optional(),
});

export const PanelSchema = z
  .object({
    /** The preset's name; set by the loader, whatever the file says. */
    id: z.string().optional(),
    name: z.string().min(1),
    scenario: z.string().min(1).default("standard"),
    /** "auto" = answer in the language of the question. */
    language: z.string().default("auto"),
    rounds: z
      .object({
        critique: z.number().int().min(0).max(5).default(2),
        early_stop: z.boolean().default(true),
      })
      .default({ critique: 2, early_stop: true }),
    transport: TransportSchema.default("acp"),
    /** Hide which model wrote which answer during critique (role titles stay visible). */
    anonymous_critique: z.boolean().default(true),
    /** How much research and text each answer gets. */
    depth: DepthSchema.default("standard"),
    /** Per-turn timeout, seconds. */
    turn_timeout: z.number().int().positive().default(300),
    /** Timeout of a participant's Deep Research turn, seconds. */
    research_timeout: z.number().int().positive().default(1500),
    moderator: ModeratorSchema,
    participants: z.array(ParticipantSchema).min(2, "a panel needs at least 2 participants"),
    /** Ids of the spaces where the app offers the panel first. */
    spaces: z.array(z.string()).optional(),
  })
  .superRefine((panel, ctx) => {
    const seen = new Set<string>();
    for (const p of panel.participants) {
      if (seen.has(p.id)) ctx.addIssue({ code: "custom", message: `duplicate participant id '${p.id}'`, path: ["participants"] });
      seen.add(p.id);
    }
  });
export type Panel = z.infer<typeof PanelSchema>;

const AnswerText = z.union([z.string(), z.number()]).transform(String).pipe(z.string().trim().min(1));

/** One question with a known answer, and how an answer to it is checked. */
export const EvalQuestionSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9_-]+$/i, "id: letters, digits, - and _ only"),
    question: z.string().trim().min(1),
    answer: AnswerText,
    /** Other wordings that `exact` also takes. */
    accept: z.array(AnswerText).default([]),
    /** exact: the same words; number: within `tolerance`; judge: an agent compares the meaning. */
    check: z.enum(["exact", "number", "judge"]),
    tolerance: z.number().min(0).default(0),
    /** A checklist for `judge`: the answer is correct when it covers every `must` point and makes no `must_not` error. */
    must: z.array(z.string().trim().min(1)).max(15).optional(),
    must_not: z.array(z.string().trim().min(1)).max(15).optional(),
  })
  .refine((q) => q.check === "judge" || !(q.must?.length || q.must_not?.length), "'must' and 'must_not' need check 'judge'")
  .refine((q) => q.check !== "number" || Number.isFinite(Number(q.answer.replace(",", "."))), "check 'number' needs a number in 'answer'");
export type EvalQuestion = z.infer<typeof EvalQuestionSchema>;

export const EvalSetSchema = z
  .object({
    name: z.string().trim().min(1),
    language: z.string().default("auto"),
    questions: z.array(EvalQuestionSchema).min(1).max(100),
  })
  .refine((s) => new Set(s.questions.map((q) => q.id)).size === s.questions.length, "question ids must be unique");
export type EvalSet = z.infer<typeof EvalSetSchema>;

/**
 * A scenario is data: extra instructions layered on the shared round engine
 * (opening -> critique rounds -> moderator checks -> synthesis).
 */
export const ScenarioSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().default(""),
  /** Instructions per stance; participants with that `stance` receive them. */
  stances: z
    .record(z.string(), z.object({ title: z.string().min(1), instructions: z.string().min(1) }))
    .default({}),
  /** Stances that must each be held by at least one participant. */
  requires_stances: z.array(z.string()).default([]),
  /** Show stances to other participants (e.g. "side: con" in a debate). */
  reveal_stances: z.boolean().default(false),
  opening: z.string().default(""),
  critique: z.string().default(""),
  /** Extra guidance for the moderator's "continue?" decision. */
  moderator_check: z.string().default(""),
  /** Replaces the default report sections when set. */
  synthesis: z.string().optional(),
  /** Forces early stop on or off regardless of the panel. */
  early_stop: z.boolean().optional(),
});
export type Scenario = z.infer<typeof ScenarioSchema>;

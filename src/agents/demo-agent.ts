import type { AgentEvent, AgentTurnResult } from "./acp-agent.js";
import type { ConsiliumAgent } from "./agent.js";
import type { AgentFactory } from "./factory.js";
import type { ProviderId } from "./providers.js";

/** Models a demo agent reports when the panel names none, like real agents do after `session/new`. */
const DEMO_MODELS: Record<ProviderId, string> = {
  claude: "claude-sonnet-5-5",
  gemini: "gemini-4-neon",
  gpt: "gpt-6.3-astra",
};

/**
 * Scripted agents for trying the web UI without spending subscription limits
 * (`consilium serve --demo`). Answers are clearly marked as demo text.
 */
class DemoAgent implements ConsiliumAgent {
  readonly transport = "demo" as const;
  private turn = 0;
  readonly model: string;
  constructor(
    readonly name: string,
    private readonly delayMs: number,
    provider: ProviderId,
    model?: string,
  ) {
    this.model = model && model !== "default" && model !== "auto" ? model : DEMO_MODELS[provider];
  }

  async start(): Promise<void> {}

  async send(prompt: string, opts: { onEvent?: (e: AgentEvent) => void } = {}): Promise<AgentTurnResult> {
    const started = Date.now();
    const t = this.turn++;
    const events: AgentEvent[] = [{ type: "tool_call", id: `${this.name}-${t}`, title: "Web search: demo query", kind: "search", status: "in_progress" }];
    for (const e of events) opts.onEvent?.(e);
    // A research turn is longer and reads several pages, so its progress card has something to show.
    if (prompt.includes("Deep Research phase")) {
      for (let i = 1; i <= 5; i++) {
        await new Promise((r) => setTimeout(r, this.delayMs * (0.5 + Math.random() * 0.5)));
        const e: AgentEvent = { type: "tool_call", id: `${this.name}-${t}-${i}`, title: i % 2 ? `Fetch https://example.com/demo-${i}` : `Web search: demo query ${i}`, kind: i % 2 ? "fetch" : "search", status: "in_progress" };
        events.push(e);
        opts.onEvent?.(e);
      }
    }
    await new Promise((r) => setTimeout(r, this.delayMs * (0.6 + Math.random() * 0.8)));
    const text = prompt.includes("<follow_up>") ? followUpReply(this.name, prompt) : this.name === "judge" ? judgeReply(prompt) : this.name === "solo" ? soloReply(prompt) : this.name === "librarian" ? librarianReply(prompt) : this.name.startsWith("moderator") ? moderatorReply(prompt) : participantReply(this.name, t, prompt);
    // Plausible token counts: most input comes from the cache after the first turn, as with real agents.
    const fresh = Math.round(prompt.length / 4);
    const tokens = { input: t === 0 ? fresh + 18_000 : fresh, output: Math.round(text.length / 4), cachedRead: t === 0 ? 0 : 18_000 + t * 2_500, cachedWrite: t === 0 ? 0 : fresh };
    return { ok: true, text, stopReason: "end_turn", events, durationMs: Date.now() - started, tokens };
  }

  async close(): Promise<void> {}
}

function followUpReply(name: string, prompt: string): string {
  const q = prompt.split("<follow_up>\n")[1]?.split("\n</follow_up>")[0]?.trim() ?? "";
  return `(Демо) ${name === "moderator" ? "Модератор" : name} відповідає на уточнення «${q.length > 80 ? `${q.slice(0, 79)}…` : q}». Звіт при цьому не змінюється.\n\n- **Головне:** позиція лишається тією ж, доки не з'являться нові дані.\n- **Що її змінило б:** заміри на власному навантаженні.`;
}

/** Picks the README and the first documentation files from the index in the prompt. */
function librarianReply(prompt: string): string {
  const paths = [...prompt.matchAll(/^###\s+(\S+\.(?:md|mdx|rst|txt))\s/gm)].map((m) => m[1]!);
  const unique = [...new Set(paths)].slice(0, 4);
  const items = unique.map((p, i) => ({ path: p, reason: i === 0 ? "(Демо) огляд проєкту" : "(Демо) документація, що стосується питання" }));
  return `(Демо) Відібрав ${items.length} файл(и).\n\n\`\`\`json\n${JSON.stringify({ summary: "(Демо) Короткий нейтральний опис проєкту від бібліотекаря.", items, not_included: [] })}\n\`\`\``;
}

/** Question sets come in both languages, so an evaluation's demo texts do too. */
const inEnglish = (prompt: string) => prompt.includes("this language: en");

/** An evaluation with demo agents: made-up verdicts, right more often than not. */
function judgeReply(prompt: string): string {
  const correct = Math.random() < 0.7;
  const reason = inEnglish(prompt)
    ? `(Demo) The answer ${correct ? "agrees with" : "differs from"} the reference.`
    : `(Демо) Відповідь ${correct ? "збігається з еталоном" : "розходиться з еталоном"}.`;
  return `\`\`\`json\n${JSON.stringify({ correct, reason })}\n\`\`\``;
}

const soloReply = (prompt: string) => (inEnglish(prompt) ? "(Demo) One agent's answer without a consilium." : "(Демо) Відповідь одного агента без консиліуму.");

const evalReport = (prompt: string) =>
  inEnglish(prompt)
    ? "## Short answer\n(Demo) The consilium's shared answer.\n\n## Positions of the participants\n(Demo) The participants agreed after the critique."
    : "## Коротка відповідь\n(Демо) Спільна відповідь консиліуму.\n\n## Позиції учасників\n(Демо) Учасники дійшли згоди після критики.";

function participantReply(name: string, turn: number, prompt: string): string {
  if (prompt.includes("Deep Research phase")) {
    const dossier = {
      summary: `(Демо) Досьє ${name}: що вдалося з'ясувати і де джерела розходяться.`,
      findings: ["(Демо) Перший висновок, підтверджений двома джерелами", "(Демо) Другий висновок, джерела суперечать одне одному"],
      sources: ["https://example.com/a (unverified)", "https://example.com/b (unverified)"],
      open_questions: ["(Демо) Чого дослідження не з'ясувало"],
    };
    return `${DOSSIER}\n\n\`\`\`json\n${JSON.stringify(dossier)}\n\`\`\``;
  }
  const critique = /Critique round \d+\. These are/.test(prompt);
  const confidence = Math.min(0.9, 0.55 + turn * 0.08 + (name.length % 3) * 0.05);
  const body = critique
    ? `(Демо) ${name} переглядає позиції інших учасників і уточнює свою: частину аргументів прийнято, з частиною не згоден.`
    : `(Демо) ${name} відповідає на питання зі своєї ролі. Це згенерований текст для перевірки інтерфейсу без витрати лімітів підписок.`;
  const position = {
    thesis: `(Демо) Позиція ${name}, хід ${turn + 1}`,
    arguments: ["Перший аргумент (демо)", "Другий аргумент (демо)"],
    sources: ["https://example.com (unverified)"],
    confidence: Number(confidence.toFixed(2)),
    open_questions: ["Відкрите питання (демо)"],
    ...(critique
      ? { changes: turn % 2 ? "none" : "Уточнив терміни після критики", agree_with: ["Participant A: перший аргумент"], disagree_with: ["Participant B: оцінка ризиків"] }
      : {}),
  };
  return `${body}\n\n\`\`\`json\n${JSON.stringify(position)}\n\`\`\``;
}

function moderatorReply(prompt: string): string {
  if (prompt.includes('{"title"')) {
    // A stand-in for the real rephrasing: the question's first words.
    const q = prompt.split("The question:\n")[1]?.split("\n\nRules:")[0] ?? "";
    const words = q.replace(/[?!.,:;]/g, "").split(/\s+/).filter(Boolean).slice(0, 4).join(" ");
    return `\`\`\`json\n${JSON.stringify({ title: words ? `(Демо) ${words}` : "Демо-консиліум" })}\n\`\`\``;
  }
  if (prompt.includes('"continue"')) return '```json\n{"continue": true, "reason": "(Демо) з\'явились нові аргументи"}\n```';
  if (prompt.includes("ANSWER:")) return evalReport(prompt);
  if (prompt.includes("List the key numbers of this report")) return NUMBERS;
  if (prompt.includes("<main_branch>")) return `${BRANCH_SECTION}\n\n${REPORT}\n\n${NUMBERS}`;
  if (prompt.includes("<previous_report>")) return `${CHANGE_SECTION}\n\n${REPORT}\n\n${NUMBERS}`;
  return `${REPORT}\n\n${NUMBERS}`;
}

const CHANGE_SECTION = `## Що змінилося від минулого разу
(Демо) Порада та сама: Go для всього бекенду. Нових даних, які б її змінили, не з'явилося.`;

const BRANCH_SECTION = `## Чим відрізняється від основної гілки
| | Основна гілка | Ця гілка |
|---|---|---|
| Рекомендація | (Демо) Go для всього бекенду | (Демо) Go, а сервіс маршрутизації одразу на Rust |
| Головний аргумент | Швидкість розробки | Запас за затримкою p99 при зростанні |
| Хто змінив думку | Ніхто | Аналітик ризиків |
| Впевненість | 74% | 66% |

(Демо) Нова умова змінила відповідь лише для сервісу маршрутизації.`;

/** A demo report with a chart and a table, to try how the app draws them. */
const REPORT = `## Коротка відповідь
(Демо, цифри вигадані.) Для нового платіжного бекенду панель радить **Go**: він дає найкоротший шлях до продакшену й найдешевший найм, а за затримкою поступається Rust лише на хвостах (p99). Rust варто брати для одного гарячого сервісу (маршрутизація транзакцій), а не для всього бекенду. Kotlin має сенс лише якщо команда вже на JVM.

## Позиції учасників
**Інженер (A).** Go: простий деплой, зрілі бібліотеки для gRPC і Postgres, p99 у межах SLA 50 мс. Rust лише для сервісу маршрутизації.

**Економіст (B).** Go: найм на 30–40% швидший і дешевший, ніж Rust; Kotlin вигідний тільки при наявній JVM-команді.

**Аналітик ризиків (C).** Rust: менше інцидентів з пам'яттю й конкурентністю, але ризик зриву строків через криву навчання.

## Де учасники згодні
- Один основний стек, а не три.
- Rust виправданий для вузького гарячого шляху.
- Kotlin має сенс лише при наявній JVM-інфраструктурі.

## Розбіжності
### Наскільки важливий хвіст затримки
Інженер і економіст вважають, що p99 Go вкладається в SLA з запасом; аналітик ризиків наполягає, що піки під навантаженням критичніші за середнє.

\`\`\`chart
{"type":"bar","title":"Затримка під навантаженням 5k RPS","unit":"мс","x":["p50","p95","p99"],"series":[{"name":"Go","data":[4.1,11,23]},{"name":"Rust","data":[2.6,6.4,9.8]},{"name":"Kotlin","data":[5.3,16,41]}],"source":"TechEmpower R23, демо-цифри"}
\`\`\`

**Оцінка модератора:** аргумент аналітика вагомий лише для сервісу маршрутизації, тому компроміс «Go + один сервіс на Rust» закриває обидві позиції.

### Вартість і строки
| Критерій | Go | Rust | Kotlin |
|---|---:|---:|---:|
| Час до MVP, тижнів | 10 | 16 | 12 |
| Медіанна зарплата, $/міс | 5 200 | 6 400 | 5 000 |
| Вакансій на одного кандидата | 1,8 | 4,1 | 1,5 |
| Інцидентів з пам'яттю на рік | 2–3 | 0 | 1–2 |

Команда з трьох розробників на Go коштує 196 800 $ на рік разом із ліцензіями, а на Rust 264 000 $.

## Джерела
- [TechEmpower Framework Benchmarks, Round 23](https://example.com/techempower) (демо)
- [Stack Overflow Developer Survey 2026](https://example.com/so-survey) (демо)

## Впевненість і що лишилось відкритим
Середня впевненість 0,74. Не перевірено, як Go поводиться на піках понад 20k RPS.`;

/** Made to show every state of the check: one sum is wrong on purpose. */
const NUMBERS = `\`\`\`json
${JSON.stringify({
  numbers: [
    { text: "30–40%", meaning: "наскільки швидше наймати на Go, ніж на Rust", source: "B" },
    { text: "5 200", meaning: "медіанна зарплата розробника на Go, $ на місяць", source: "https://example.com" },
    { text: "196 800 $", meaning: "команда на Go за рік", formula: "3*5200*12+9600", source: "moderator" },
    { text: "264 000 $", meaning: "команда на Rust за рік", formula: "3*6400*12+9600", source: "moderator" },
  ],
})}
\`\`\``;

export function demoFactory(delayMs = 2500): AgentFactory {
  return async (req) => new DemoAgent(req.name, delayMs, req.provider, req.model);
}

/** Model lists for `serve --demo`: no CLI is started. */
export async function demoModels(provider: ProviderId): Promise<{ provider: ProviderId; models: { id: string; name: string; description?: string }[]; current: string | null }> {
  const lists: Record<ProviderId, [string, string][]> = {
    claude: [["default", "За замовчуванням"], ["opus", "Opus"], ["sonnet", "Sonnet"], ["haiku", "Haiku"]],
    gemini: [["auto", "Авто"], ["gemini-pro", "Gemini Pro"], ["gemini-flash", "Gemini Flash"]],
    gpt: [["gpt-5.5", "GPT-5.5"], ["gpt-5.5-mini", "GPT-5.5 mini"]],
  };
  const models = (lists[provider] ?? []).map(([id, name]) => ({ id, name }));
  return { provider, models, current: models[0]?.id ?? null };
}

/** A demo dossier with charts and a table. */
const DOSSIER = `## (Демо) Досьє: ринок розробників Go, Rust і Kotlin

### Підпитання 1. Як змінюється попит
Попит на Rust росте найшвидше, але з низької бази; Go стабільно другий після Java серед бекенд-вакансій.

\`\`\`chart
{"type":"line","title":"Частка бекенд-вакансій","unit":"%","x":["2022","2023","2024","2025","2026"],"series":[{"name":"Go","data":[9.5,10.8,12.1,13.0,13.6]},{"name":"Kotlin","data":[7.2,7.4,7.1,6.9,6.8]},{"name":"Rust","data":[1.4,2.0,2.9,3.8,4.7]}],"source":"демо-цифри за вибіркою вакансій"}
\`\`\`

### Підпитання 2. Що з наймом
| Мова | Кандидатів на вакансію | Середній час закриття, днів | Джерело |
|---|---:|---:|---|
| Go | 1,8 | 34 | Djinni 2026 (демо) |
| Kotlin | 1,5 | 29 | Djinni 2026 (демо) |
| Rust | 4,1 | 61 | Djinni 2026 (демо) |

\`\`\`chart
{"type":"hbar","title":"Середній час закриття вакансії, днів","x":["Kotlin","Go","Rust"],"series":[{"name":"Днів","data":[29,34,61]}],"source":"Djinni 2026, демо"}
\`\`\`

### Де джерела розходяться
Оцінки зарплат Rust відрізняються на 25% залежно від того, чи враховано криптокомпанії.`;

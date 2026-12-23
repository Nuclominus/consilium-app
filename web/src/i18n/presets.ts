import { lang } from "./index";

/**
 * English names of the built-in presets (presets/*.yaml), which are written in Ukrainian.
 * Keyed by the Ukrainian text itself, so a role or panel the person renamed keeps their own words.
 */
const EN: Record<string, string> = {
  // Panels
  "Smoke (три провайдери)": "Smoke (three providers)",
  "Адвокат диявола": "Devil's advocate",
  "Дебати": "Debate",
  "Економна панель": "Economy panel",
  "Експертна панель": "General panel",
  "Панель експертів": "Expert panel",
  // Scenarios
  "Стандартний консиліум": "Standard consilium",
  "Дебати за і проти": "Debate for and against",
  "Незалежні позиції, перехресна критика, синтез модератора.": "Independent positions, cross-critique, moderator's synthesis.",
  "Один учасник завжди атакує позицію більшості, щоб виявити групове мислення.": "One participant always attacks the majority position to expose groupthink.",
  "Сторони захищають протилежні відповіді, модератор виступає суддею і виносить вердикт.": "The sides defend opposite answers; the moderator judges and gives a verdict.",
  "Кожен учасник оцінює питання лише зі своєї галузі; модератор зводить оцінки в цілісну картину.": "Each participant judges the question from their own field only; the moderator joins the views into one picture.",
  // Stances
  "за": "for",
  "проти": "against",
  "адвокат диявола": "devil's advocate",
  // Roles
  "Інженер": "Engineer",
  "Аналітик": "Analyst",
  "Аналітик ризиків": "Risk analyst",
  "Дослідник": "Researcher",
  "Економіст": "Economist",
  "Прагматик": "Pragmatist",
  "Промовець": "Advocate",
  "Скептик": "Skeptic",
  "аргументує свою сторону": "argues their side",
  "вартість, строки, кроки": "cost, timelines, steps",
  "витрати, вигоди, окупність": "costs, benefits, payback",
  "дані, фактори, компроміси": "data, factors, trade-offs",
  "здійсненність і надійність": "feasibility and reliability",
  "першоджерела й свіжі дані": "primary sources and fresh data",
  "шукає слабкі місця": "looks for weak spots",
  "юридичні й безпекові ризики": "legal and security risks",
};

/** A built-in preset's title or description in the interface language; anything else as written. */
export function pt(text: string): string;
export function pt(text: string | undefined): string | undefined;
export function pt(text: string | undefined): string | undefined {
  return text !== undefined && lang() === "en" ? (EN[text] ?? text) : text;
}

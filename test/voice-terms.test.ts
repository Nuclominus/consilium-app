import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { fixTerms } from "../src/voice/terms.js";

const cases = (all: Record<string, string>) => {
  for (const [heard, written] of Object.entries(all)) expect(fixTerms(heard)).toBe(written);
};
const unchanged = (...all: string[]) => {
  for (const text of all) expect(fixTerms(text)).toBe(text);
};

describe("technical terms in dictated text", () => {
  it("knows a pull request in every case and number", () => {
    cases({
      "Створи пол реквест і попроси перевірити.": "Створи pull request і попроси перевірити.",
      "Без полреквесту, у пул реквесті": "Без pull request, у pull request",
      "Пул реквести готові, а скільки пол-реквестів ще?": "Pull requests готові, а скільки pull requests ще?",
      "за всіма полреквестами; pull requestами": "за всіма pull requests; pull requests",
      "Закрий цей Pool request. Скільки call requests відкрито?": "Закрий цей pull request. Скільки pull requests відкрито?",
      "Пул реквести і тести": "Pull requests і тести",
    });
  });

  it("writes PR only where the talk is about code", () => {
    cases({
      "Злий піар-143.": "Злий PR 143.",
      "чи зелені перевірки в піаррі 42.": "чи зелені перевірки в PR 42.",
      "ПР42 готовий": "PR 42 готовий",
      "Зроби рев'ю цього піара.": "Зроби рев'ю цього PR.",
      "Скільки відкритих піарів на гітхабі?": "Скільки відкритих PRs на GitHub?",
      "Відкрий пі ар": "Відкрий PR",
    });
    unchanged("Чорний піар шкодить компанії.", "Піар-менеджер найняв трьох людей.", "Потрібен піар для нового фільму.", "Піар 10 компаній за рік.", "Піар на 100 тисяч.", "піар-агенція пише код для GitHub");
  });

  it("takes a pull request without the needed ending, or a certain one, for PR", () => {
    cases({
      "Чи є помилки в останньому піар?": "Чи є помилки в останньому PR?",
      "Додай до піар опис": "Додай до PR опис",
      "Відповідь на зауваження з цього піар": "Відповідь на зауваження з цього PR",
      "Що змінилося в попередньому піарі?": "Що змінилося в попередньому PR?",
      "Онови опис у ПР на гітхабі": "Онови опис у PR на GitHub",
    });
    unchanged("Ми вклали гроші в піар.", "Чорному піар не потрібен.", "Готуємося до піару фільму.", "Запроси до піар команди двох людей.", "Вона відповідає за піар і рекламу.", "Наш піар працює.", "ПР і реклама");
  });

  it("keeps the short words next to a term", () => {
    const short = "в у з із зі до на по за від під над при про без для та й і чи не що як це то ми ви ти я так ще вже там тут сам цей 2 12 of to in on at is the and".split(" ");
    for (const [heard, term] of [["pull request", "pull request"], ["пул реквест", "pull request"], ["ворк трі", "worktree"], ["код рев'ю", "code review"], ["тайпскрипт", "TypeScript"], ["кубернетес", "Kubernetes"], ["постгрес", "Postgres"], ["ребейз", "ребейз"]]) {
      for (const word of short) {
        expect(fixTerms(`Глянь ${heard} ${word} нього`)).toBe(`Глянь ${term} ${word} нього`);
        expect(fixTerms(`Глянь ${word} ${heard} нього`)).toBe(`Глянь ${word} ${term} нього`);
      }
    }
    cases({ "багато пул реквест ів": "багато pull requests" });
  });

  it("repairs what TinyASR typically writes", () => {
    cases({
      "Скільки for requests відкрито? Глянь VPR 42.": "Скільки pull requests відкрито? Глянь в PR 42.",
      "Зроби ворк-тріт, потім код реві": "Зроби worktree, потім code review",
      "фронтинг і бикенд, промкт, до консоліуму": "фронтенд і бекенд, промпт, до консиліуму",
      "дані в Монгодібі та граф QL": "дані в MongoDB та GraphQL",
      "Мерч у головну гілку. Після мерчу онови develop.": "Мердж у головну гілку. Після мерджу онови develop.",
    });
    unchanged("Замов мерч із логотипом і футболки.", "Наш мерч на GitHub купують фани.", "Ask for requests in English.");
  });

  it("puts a worktree together", () => {
    cases({
      "Створи окремий ворк-трій": "Створи окремий worktree",
      "в іншому worktрі, старий ворктрі, воктрий, Work3, форк трій, воркторі": "в іншому worktree, старий worktree, worktree, worktree, worktree, worktree",
      "Два ворк тріз, two work trees": "Два worktrees, two worktrees",
    });
    unchanged("Три ворки, трі, вокруг");
  });

  it("puts other names back into their spelling", () => {
    cases({
      "код рев’ю: тайпскрипт чи Type Script?": "code review: TypeScript чи TypeScript?",
      "перенести сервіс у Кубернетесі на раст, ЕПІ на пайтоні": "перенести сервіс у Kubernetes на Rust, API на Python",
      "Mango DB або постгре SQL, локалсторедж": "MongoDB або PostgreSQL, localStorage",
      "Запитай Клода, Джаміні та чат джі пі ті": "Запитай Claude, Gemini та ChatGPT",
      "Запусти кодекс на цьому репозиторії": "Запусти Codex на цьому репозиторії",
      "Node, TypeScript і Electriн, Дockеr, PoSTGRES": "Node, TypeScript і Electron, Docker, Postgres",
    });
  });

  it("repairs a misheard Ukrainian word and keeps its ending", () => {
    cases({ "до концеліуму, після диплою, нові реліси": "до консиліуму, після деплою, нові релізи" });
    unchanged("Релізи, релізів, у релізі, релізний; бекенди, фронтендом, промпти, консиліумів, деплої, деплоїв, бранчі, ребейзи.");
  });

  it("leaves ordinary words alone, also those that look like terms", () => {
    unchanged(
      "Електрон у атомі, докер у порту, нода в графі й пітон у зоопарку.",
      "Раса, растр, рослина, расті: решта росте. Растом, ряст, руст.",
      "Пол, полу, пул гравців, пул запитів, кодування, код і рев'ю окремо.",
      "Епіка, епіцентр, гіт, хаб, реакт. Комітет бачив комету й багато комет.",
      "Кримінальний кодекс, кодекс законів про працю, етичний кодекс агентів.",
      "Клод Моне й Жан-Клод Ван Дамм.",
      "Should the team rest, react or go? Node by node, rust-free. Make a call request to the API.",
      "ДZHB і QBORNITS",
      "Consilium скликає консиліум, а Консиліум пам'ятає backend, deploy і release.",
    );
  });

  it("changes no Ukrainian sentence of the user guide", () => {
    const dir = path.join(import.meta.dirname, "..", "docs", "uk", "user");
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".md"))) unchanged(readFileSync(path.join(dir, f), "utf8").replace(/`[^`]*`|\]\([^)]*\)|^.*«піар».*$/gimu, ""));
  });
});

describe("the person's own terms", () => {
  it("are recognized by sound, with endings, and by what was heard", () => {
    expect(fixTerms("в обсидіані й Обсидіан", [{ term: "Obsidian" }])).toBe("в Obsidian й Obsidian");
    expect(fixTerms("Поклич Нью бота, а потім нюбот", [{ term: "Nue-Bot", heard: "нью бот, нюбот" }])).toBe("Поклич Nue-Bot, а потім Nue-Bot");
    expect(fixTerms("у полтаві і в олі арісі", [{ term: "Олеаріс", heard: "олі аріс" }])).toBe("у полтаві і в Олеарісі");
  });

  it("win over the known ones", () => {
    expect(fixTerms("піар і гітхаб", [{ term: "PR", heard: "піар" }, { term: "GHE", heard: "гітхаб" }])).toBe("PR і GHE");
  });
});

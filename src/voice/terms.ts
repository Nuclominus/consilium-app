export interface OwnTerm {
  term: string;
  /** How it is misheard, separated by commas. */
  heard?: string;
}

interface Term {
  term: string;
  plural?: string;
  heard?: string[];
  heardPlural?: string[];
  /** A Ukrainian word: it keeps the ending it was said with. */
  declines?: boolean;
  /** With an ending it is another word. */
  exact?: boolean;
  own?: boolean;
}

const TERMS: Term[] = [
  { term: "pull request", plural: "pull requests", heard: ["пул реквест", "пол реквест", "пулл реквест", "фул реквест", "кул реквест", "пул рекуест", "пул риквест", "pool request", "pol request"] },
  { term: "worktree", plural: "worktrees", heard: ["ворк трі", "ворк трій", "ворк трії", "ворк трію", "ворк трее", "ворк трей", "вок трі", "вок трій", "форк трі", "форк трій", "ворк торі", "ворк тріт", "work tree", "work 3"], heardPlural: ["ворк тріз", "ворк тріс"] },
  { term: "code review", plural: "code reviews", heard: ["код рев'ю", "код ревію", "код рев'є", "код реві", "коуд рев'ю"] },
  { term: "бранч", heard: ["брендж"], declines: true },
  { term: "ребейз", heard: ["ребейс", "рібейз", "рибейз", "ребеїз"], declines: true },
  { term: "деплой", heard: ["диплой", "тіплой", "діплой", "дейплой"], declines: true },
  { term: "реліз", heard: ["реліс"], declines: true },
  { term: "бекенд", heard: ["бекент", "бакенд", "бикенд"], declines: true },
  { term: "фронтенд", heard: ["фронтент", "фронтен", "фронтинд", "фронтинг"], declines: true },
  { term: "промпт", heard: ["промп", "промт", "кромпт", "промкт"], declines: true },
  { term: "консиліум", heard: ["конселіум", "концеліум", "конселіам", "конселіям", "консиліам", "консілім", "консилім", "консіліум", "консоліум", "консоліон", "канциліям"], declines: true },
  { term: "Consilium", heard: ["concilium"], exact: true },
  { term: "Claude", heard: ["клод", "claud"] },
  { term: "Claude Code", heard: ["клод код", "клауд код"] },
  { term: "Gemini", heard: ["джеміні", "джаміні", "джеміна", "джемінай", "джемінаї", "geminy"] },
  { term: "Codex", heard: ["ходекс", "корекс"], exact: true },
  { term: "GPT", heard: ["джі пі ті", "джипіті", "джі піці"] },
  { term: "ChatGPT", heard: ["чат джі пі ті", "чат джипіті", "чат gpt"] },
  { term: "TypeScript", heard: ["тайп скрипт", "тайп скріпт"] },
  { term: "JavaScript", heard: ["джава скрипт", "джава скріпт"] },
  { term: "Kubernetes", heard: ["кубернетес", "кубернетс", "кубернейтс", "кубернетис"] },
  { term: "GitHub", heard: ["гітхаб", "ґітхаб", "звітхаб", "zit hub", "kit hub"] },
  { term: "GitLab", heard: ["гітлаб", "ґітлаб"] },
  { term: "PostgreSQL", heard: ["постгрес кюель", "постгре sql", "постгрес sql", "postgres sql"] },
  { term: "Postgres", heard: ["постгрес", "постґрес", "посткерс", "postgars"] },
  { term: "MongoDB", heard: ["монго дб", "манго дб", "mango db", "монго дібі"] },
  { term: "GraphQL", heard: ["граф кюель", "граф кюл", "граф кью ел", "граф ql", "гра в ql"] },
  { term: "API", heard: ["епі", "ей пі ай"] },
  { term: "Python", heard: ["пайтон"] },
  { term: "Rust", heard: ["раст"], exact: true },
  { term: "Node.js", heard: ["нод джейес", "нод джей ес", "node js"] },
  { term: "localStorage", heard: ["локал сторедж", "локал сторідж", "локал стордж"] },
];

/** Parakeet is told to listen for these. Common words here would pull ordinary Ukrainian speech into Latin letters, and TinyASR gains nothing from a list. */
export const LISTEN_FOR = ["worktree", "Gemini", "Kubernetes", "GitHub", "TypeScript", "PostgreSQL", "localStorage", "backend", "frontend"];

const HARD = ["а", "у", "ові", "ом", "і", "и", "ів", "ам", "ами", "ах"];
const SOFT = ["я", "ю", "єві", "єм", "ї", "їв", "ям", "ями", "ях"];
const MANY = new Set(["и", "ів", "ам", "ами", "ах", "їв", "ям", "ями", "ях"]);
const ENDINGS = new Set([...HARD, ...SOFT]);
const MAX_WORDS = 4;
/** Shorter sounds are too close to ordinary words to allow a wrong letter. */
const FUZZY_FROM = 9;

const SOUNDS: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "h", ґ: "g", д: "d", е: "e", є: "e", ж: "zh", з: "z", и: "i", і: "i", ї: "i", й: "i", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p",
  р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "shch", ь: "", ю: "iu", я: "ia",
};

function sound(text: string): string {
  return text
    .toLowerCase()
    .replace(/[а-яєіїґ]/g, (c) => SOUNDS[c] ?? c)
    .replace(/[^a-z0-9]/g, "")
    .replace(/ee|ea/g, "i")
    .replace(/oo/g, "u")
    .replace(/ph/g, "f")
    .replace(/x/g, "ks")
    .replace(/c(?!h)|q/g, "k")
    .replace(/w/g, "v")
    .replace(/y/g, "i")
    .replace(/(.)\1+/g, "$1");
}

interface Found {
  term: string;
  plural?: string;
  /** Letters of the said ending to put back. */
  keep: number;
  from: Term;
}

type Sounds = Map<string, Found>;

const cyrillic = (s: string) => /\p{Script=Cyrillic}$/u.test(s);

const VOWEL = /[аеиіоуюяєїaeiouy]$/iu;

function soundsOf(terms: Term[]): Sounds {
  const map: Sounds = new Map();
  for (const t of terms) {
    const add = (heard: string, term: string, keep = 0, plural?: string) => {
      const key = sound(heard);
      if (key && !map.has(key)) map.set(key, { term, keep, plural, from: t });
    };
    const plural = t.plural ?? t.term;
    for (const form of t.heardPlural ?? []) add(form, plural);
    for (const form of [...(t.exact ? [] : [t.term]), ...(t.heard ?? [])]) {
      add(form, t.term);
      if (t.plural && !cyrillic(form)) add(`${form}s`, plural);
      if (t.exact || VOWEL.test(form)) continue;
      const soft = /й$/u.test(form);
      const stem = form.replace(/й$/u, "");
      for (const e of soft ? SOFT : HARD) {
        if (t.declines) add(stem + e, t.term.replace(/й$/u, ""), e.length);
        else add(stem + e, MANY.has(e) ? plural : t.term, 0, plural);
      }
    }
  }
  return map;
}

const BUILT_IN = soundsOf(TERMS);

interface Word {
  text: string;
  start: number;
  end: number;
}

const wordsOf = (text: string): Word[] => [...text.matchAll(/[\p{L}\p{N}]+(?:['’ʼ`‘]\p{L}+)*/gu)].map((m) => ({ text: m[0], start: m.index, end: m.index + m[0].length }));

function find(heard: string, sounds: Sounds): Found | undefined {
  const key = sound(heard);
  const exact = sounds.get(key);
  if (exact !== undefined || key.length < FUZZY_FROM || !/\p{Script=Cyrillic}/u.test(heard)) return exact;
  for (const [s, found] of sounds) if (!found.keep && s.length >= FUZZY_FROM && s[0] === key[0] && distance(s, key) === 1) return found;
  return undefined;
}

const plainCase = (word: string) => /^.\P{Lu}*$/su.test(word);

/** "Деплої" sounds like "деплой" and "Consilium" like "консиліум", and all are right. */
const rightAlready = (heard: string, t: Term) => t.declines === true && !t.own && (!/\p{Script=Cyrillic}/u.test(heard) || heard.toLowerCase().startsWith(t.term.replace(/й$/u, "")));

function written(heard: string, term: string, own: boolean, startsSentence: boolean): string {
  if (!own && heard.toLowerCase() === term.toLowerCase() && plainCase(heard) && plainCase(term)) return heard;
  return startsSentence && /^\p{Lu}/u.test(heard) ? term[0]!.toUpperCase() + term.slice(1) : term;
}

/** Puts misheard technical terms, the person's own ones first, back into their spelling. */
export function fixTerms(text: string, own: OwnTerm[] = []): string {
  const mine = soundsOf(own.map((o) => ({ term: o.term, heard: o.heard?.split(","), own: true, declines: cyrillic(o.term) })));
  return names(codex(merge(pullRequests(replaceTerms(text, mine)))));
}

function replaceTerms(text: string, mine: Sounds): string {
  const words = wordsOf(text);
  let out = "";
  let at = 0;
  for (let i = 0; i < words.length; ) {
    let next = i + 1;
    for (let n = Math.min(MAX_WORDS, words.length - i); n > 0; n--) {
      const part = words.slice(i, i + n);
      const { start } = part[0]!;
      const { end } = part[n - 1]!;
      if (n > 1 && (part[0]!.text.length === 1 || part[n - 1]!.text.length === 1)) continue;
      if (part.some((w, k) => k > 0 && !/^[ -]$/.test(text.slice(part[k - 1]!.end, w.start)))) continue;
      const heard = text.slice(start, end);
      const found = mine.get(sound(heard)) ?? (ordinary(heard, text.slice(0, start), text.slice(end)) ? undefined : (find(heard, mine) ?? find(heard, BUILT_IN)));
      if (!found || rightAlready(heard, found.from)) continue;
      if (n > 1 && takesNeighbour(part, text, found, found.from.own ? mine : BUILT_IN)) continue;
      // "И" and "і" sound alike here, but "пул реквести" are many and "у пул реквесті" is one.
      const term = found.keep ? found.term + heard.slice(-found.keep) : /и$/u.test(heard) ? (found.plural ?? found.term) : found.term;
      out += text.slice(at, start) + written(heard, term, found.from.own === true, /(?:^|[.!?…]\s+)$/u.test(text.slice(0, start)));
      at = end;
      next = i + n;
      break;
    }
    i = next;
  }
  return out + text.slice(at);
}

/** "Pull request за" sounds like "pull requests": the word next to a term is not part of it, unless it is a torn-off ending. */
function takesNeighbour(part: Word[], text: string, found: Found, sounds: Sounds): boolean {
  const shorter = [part.slice(1), ...(ENDINGS.has(part.at(-1)!.text.toLowerCase()) ? [] : [part.slice(0, -1)])];
  return shorter.some((words) => find(text.slice(words[0]!.start, words.at(-1)!.end), sounds)?.from === found.from);
}

/** Part of a longer word ("Жан-Клод"), or a person's first name ("Клод Моне"). */
function ordinary(heard: string, before: string, after: string): boolean {
  return /[\p{L}\p{N}]-$/u.test(before) || /^-\p{L}/u.test(after) || (/^Клод/u.test(heard) && !heard.includes(" ") && /^ \p{Lu}\p{Ll}/u.test(after));
}

/** "Піар" is also public relations, and "call requests" are also ordinary English: both need a sign that this is about code. */
function pullRequests(text: string): string {
  if (!/\p{Script=Cyrillic}/u.test(text)) return text;
  return text
    .replace(/(?<![\p{L}\p{N}-])(?:full|cool|call|for|cl|кол|колл) request(s?)(?![\p{L}\p{N}])/giu, "pull request$1")
    .replace(/(?<![\p{L}\p{N}-])VPR(?= ?\d)/gu, "в PR")
    .replace(/(?<![\p{L}\p{N}-])(?:ПР|Pr)[ -]?(?=\d)/gu, "PR ")
    .replace(/(?<![\p{L}\p{N}-])ПР(?![\p{L}\p{N}-])/gu, (heard: string, at: number) => (aboutCode(text, text.slice(0, at), text.slice(at + heard.length), true) ? "PR" : heard))
    .replace(/(?<![\p{L}\p{N}-])[пф]і[ -]?ар{1,2}(а|у|ом|і|ові|и|ів|ам|ами|ах)?(?:[ -](?=\d))?(?![\p{L}]|-\p{L})/giu, (heard: string, ending: string | undefined, at: number) => {
      const after = text.slice(at + heard.length);
      if (!aboutCode(text, text.slice(0, at), after, !ending)) return heard;
      return (/^(?:и|ів|ам|ами|ах)$/iu.test(ending ?? "") ? "PRs" : "PR") + (/\d/.test(after[0] ?? "") ? " " : "");
    });
}

/** "Мерч" is also goods with a logo. */
function merge(text: string): string {
  if (!/(?<!\p{L})(?:гілк|гілок|бранч|коміт|ребейз|рев['’ʼ]ю|pull request|worktree|develop|конфлікт|PRs?(?!\p{L}))/iu.test(text)) return text;
  return text.replace(/(?<![\p{L}\p{N}-])(м)ерч(?=(?:у|і|ем|а|ів)?(?![\p{L}-]))/giu, "$1ердж");
}

/** "Кодекс" is also a code of laws. */
function codex(text: string): string {
  if (!/репозитор|термінал|агент|Claude|Gemini|GPT|pull request|(?<!\p{L})(?:запусти|запитай)\p{L}* кодекс/iu.test(text) || /закон|статт|етичн|поведінк|(?:льн|ськ|дов|ков|сн|йн)(?:ий|ого|ому|им) кодекс/iu.test(text)) return text;
  return text.replace(/(?<![\p{L}\p{N}-])кодекс(?:у|а|ом|і|ові)?(?![\p{L}-])/giu, "Codex");
}

/** Said without an ending where Ukrainian needs one ("до піар", "в останньому піар"), it is the abbreviation. */
const NEEDS_ENDING = /(?<!\p{L})(?:(?:до|з|із|зі|від|для|після|без|біля)(?: \p{L}+(?:ого|ього))?|\p{L}+(?:ого|ому|им|ім)) $/iu;

function aboutCode(text: string, before: string, after: string, bare: boolean): boolean {
  if (/(?:чорн|біл|полі)\p{L}* $/iu.test(before) || /^ ?(?:\d+ )?(?:компані|кампані|агенц|агент|менеджер|відділ|стратег|рок|рік|бренд|спеціаліст|фахів|служб|акці|про[єе]кт|технолог|текст|директор|команд|ефект|підтримк|супров|хід|ход)/iu.test(after)) return false;
  if (/^ ?\d+(?! \p{L}*(?:ів|їв|ей|ій|ань|ень)(?!\p{L}))/u.test(after)) return true;
  if (bare && NEEDS_ENDING.test(before)) return true;
  if (/(?<!\p{L})(?:останн|попередн|наступн|відкрит|закрит|змердж)\p{L}* $/iu.test(before)) return true;
  return CODE.test(text) || /(?<!\p{L})(?:(?:від|за)кри\p{L}+|злий|злити|зливай|зілл\p{L}+|апрув\p{L}*) (?:\p{L}+ )?$/iu.test(before);
}

const CODE = /(?<![\p{L}])(?:merge|мердж|мерж|змердж|рев['’ʼ]ю|ревію|review|github|гітхаб|gitlab|git|гіт|develop|девелоп|гілк|гілок|бранч|branch|коміт|commit|ребейз|rebase|репозитор|pull request|worktree)/iu;

const NAMES = [...TERMS.map((t) => t.term).filter((t) => /^[A-Z]\S+$/.test(t)), "Electron", "Docker", "Terraform", "Redis", "Kafka", "Linux", "Android", "Windows", "React"];
const LISTENED = new Map([...NAMES, ...LISTEN_FOR, "commit", "branch", "merge", "rebase", "deploy", "release", "prompt", "token"].map((n) => [n.toLowerCase(), n]));

/** Words the model wrote in two alphabets or with capitals inside. */
function names(text: string): string {
  return text.replace(/[\p{L}]+/gu, (word) => {
    if (/\p{Script=Latin}/u.test(word) && /\p{Script=Cyrillic}/u.test(word)) return NAMES.find((n) => n.length > 3 && distance(sound(word), sound(n)) <= 1) ?? word;
    return plainCase(word) ? word : (LISTENED.get(word.toLowerCase()) ?? word);
  });
}

function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 1) return 2;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length]!;
}

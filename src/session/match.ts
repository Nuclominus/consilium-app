/** Case-insensitive text search, shared by the server and the web UI so both mark the same words. */

export type TextRange = [from: number, to: number];

export interface Matcher {
  /** Every term of the query is somewhere in the text. */
  matches: (text: string) => boolean;
  /** Where any of the terms is, in order and without overlaps. */
  ranges: (text: string) => TextRange[];
}

/** Shorter queries would match almost every report. */
export const MIN_QUERY = 2;

const WORD = /[\p{L}\p{N}]+(?:['’ʼ][\p{L}\p{N}]+)*/gu;
/** Ukrainian words change their endings: from this length on, a word matches in its other forms too. */
const INFLECTED = /^[а-щьюяєіїґ'ʼ’]{5,}$/;
/** How much of the word must stay the same, and how long another ending may be. */
const STEM_SHARE = 0.75;
const STEM_MIN = 4;
const ENDING_MAX = 4;

/** Keeps the length, so positions in the result are positions in the text. */
function fold(s: string): string {
  const lower = s.toLowerCase();
  return (lower.length === s.length ? lower : s).replace(/ґ/g, "г").replace(/[’ʼ]/g, "'");
}

/** The vowel that alternates inside Ukrainian stems ("-ність", "-ності") counts as one letter. */
const stemFold = (s: string): string => s.replace(/і/g, "о");

function commonPrefix(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

function termRanges(text: string, term: string): TextRange[] {
  const out: TextRange[] = [];
  for (let at = text.indexOf(term); at >= 0; at = text.indexOf(term, at + term.length)) out.push([at, at + term.length]);
  if (!INFLECTED.test(term)) return out;
  const stem = stemFold(term);
  const need = Math.max(STEM_MIN, Math.ceil(term.length * STEM_SHARE));
  const folded = stemFold(text);
  if (!folded.includes(stem.slice(0, need))) return out;
  for (const m of folded.matchAll(WORD)) {
    const same = commonPrefix(m[0], stem);
    if (same >= need && m[0].length - same <= ENDING_MAX) out.push([m.index, m.index + m[0].length]);
  }
  return out;
}

/** Null when the query is too short to search for. */
export function matcher(query: string): Matcher | null {
  const q = fold(query.normalize("NFC")).trim();
  if (q.length < MIN_QUERY) return null;
  const terms = [...new Set(q.split(/\s+/))];
  return {
    matches: (text) => {
      const folded = fold(text);
      return terms.every((term) => termRanges(folded, term).length > 0);
    },
    ranges: (text) => {
      const folded = fold(text);
      const all = terms.flatMap((term) => termRanges(folded, term)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const out: TextRange[] = [];
      for (const r of all) {
        const last = out.at(-1);
        if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
        else out.push([...r]);
      }
      return out;
    },
  };
}

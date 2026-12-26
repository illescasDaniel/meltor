/** Was all of it said? A text beside the words that were heard. */
import type { Word } from "@danielxir96/meltor";

export interface Checked {
  /** The words of the text, with the times they are said at. */
  words: Word[];
  /** What was heard differently, as [in the text, heard]. One of them is empty where a word is missing or too much. */
  wrong: [string, string][];
  /** How many words that are. */
  missed: number;
}

const plain = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** A name, by its capital inside a sentence, may be heard with other vowels: "Melter" for "Meltor". */
const vowelless = (s: string): string => plain(s).normalize("NFD").replace(/\p{M}/gu, "").replace(/[aeiouy]+/g, "");
const isName = (words: readonly string[], i: number): boolean => i > 0 && /^\P{L}*\p{Lu}/u.test(words[i]!) && !/[.!?:]\W*$/.test(words[i - 1]!) && plain(words[i]!).length > 4;
const sameName = (a: string, b: string): boolean => plain(a)[0] === plain(b)[0] && vowelless(a).length > 2 && vowelless(a) === vowelless(b);

const NUMBER = /^(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|hundred|thousand|million|billion|first|second|third|(?:four|fif|six|seven|eigh|nin|ten|eleven|twelf|(?:thir|four|fif|six|seven|eigh|nine)teen|hundred|thousand)th|(?:twen|thir|for|fif|six|seven|eigh|nine)tieth)s?$/;
const BESIDE = /^(?:a|and|point|percent|dollars?|euros?|pounds?|oclock|to|minus)$/;
/** What is left of some words without their numbers, and whether there was one in letters. */
function numberless(words: readonly string[]): { rest: string; spelled: boolean } {
  const parts = words.flatMap((w) => w.toLowerCase().split(/[-–]/)).map(plain), spelled = parts.some((p) => NUMBER.test(p));
  return { spelled, rest: parts.filter((p) => !NUMBER.test(p) && !BESIDE.test(p)).map((p) => p.replace(/\d+(?:st|nd|rd|th|s)?/g, "")).join("") };
}
/** "GB" for "gigabytes". */
const short = (a: string, b: string): boolean => {
  if (a.length > b.length) [a, b] = [b, a];
  let at = 0;
  for (const c of b) if (c === a[at]) at++;
  return a.length > 0 && a.length < 4 && a[0] === b[0] && at === a.length;
};

/** Numbers are often written another way, and words split or joined: "4K", "four K"; "voice over", "voiceover". */
function same(said: readonly string[], got: readonly string[]): boolean {
  const a = plain(said.join("")), b = plain(got.join(""));
  if (a === b) return true;
  if (!a || !b || /\d/.test(a) === /\d/.test(b)) return false;
  const x = numberless(said), y = numberless(got);
  // In other languages the words for numbers aren't known, so whatever stands there passes.
  return !(/\d/.test(a) ? y : x).spelled || x.rest === y.rest || short(x.rest, y.rest);
}

export function check(text: string, all: readonly Word[]): Checked {
  const want = text.split(" "), heard = all.filter((w) => plain(w.text)), n = want.length, m = heard.length;
  const equal = (i: number, j: number): boolean => plain(want[i]!) === plain(heard[j]!.text) || (isName(want, i) && sameName(want[i]!, heard[j]!.text));
  // The longest row of words that are in both, counted from the end.
  const row = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) row[i]![j] = equal(i, j) ? row[i + 1]![j + 1]! + 1 : Math.max(row[i + 1]![j]!, row[i]![j + 1]!);

  const times: ([number, number] | undefined)[] = [], wrong: [string, string][] = [];
  let missed = 0, a = 0, c = 0; // where the words that differ begin
  const differ = (b: number, d: number): void => {
    const said = want.slice(a, b), got = heard.slice(c, d).map((w) => w.text);
    if (said.length && got.length) { // something else was heard there: they share its time by letters
      const { start } = heard[c]!, letters = said.join("").length, length = heard[d - 1]!.end - start;
      let at = 0;
      said.forEach((w, k) => { times[a + k] = [start + (length * at) / letters, start + (length * (at += w.length)) / letters]; });
    }
    if (plain(said.join("") + got.join("")) && !same(said, got)) { wrong.push([said.join(" "), got.join(" ")]); missed += Math.max(said.length, got.length); }
  };
  for (let i = 0, j = 0; ;) {
    if (i < n && j < m && equal(i, j)) {
      differ(i, j);
      times[i] = [heard[j]!.start, heard[j]!.end];
      a = ++i; c = ++j;
    } else if (i < n && (j === m || row[i + 1]![j]! >= row[i]![j + 1]!)) i++;
    else if (j < m) j++;
    else { differ(n, m); break; }
  }
  let last = 0;
  const round = (x: number): number => Math.round(x * 1000) / 1000;
  return { missed, wrong, words: want.map((w, i) => { const [start, end] = times[i] ?? [last, last]; last = end; return { text: w, start: round(start), end: round(end) }; }) };
}

import type { Ingredient } from '../types/recipe';
import { scaleIngredientQuantity } from './scaleIngredientQuantity';

/**
 * Splits a step's text into plain text and ingredient mentions, so the UI can
 * render each mention as a chip that states exactly how much to use.
 *
 *   "Add the milk and stir"  ->  "Add " [2 cups milk] " and stir"
 *   "הוסיפו את החלב"          ->  "הוסיפו " [2 כוסות חלב]
 *
 * When the step already gives an amount right before the ingredient
 * ("add 1 cup of the sugar", "חצי מהסוכר"), that amount is kept and the chip
 * shows the step's own wording instead of the full ingredient amount.
 */

export type StepSegment =
  | { kind: 'text'; text: string }
  | { kind: 'ingredient'; text: string; ingredientIndex: number };

const L = String.raw`\p{L}\p{M}`;
/** Hebrew one-letter prefixes (and, the, in, to, from, that, as) that attach to a noun. */
const HE_PREFIX = '(?:[והבלמשכ]{1,3})?';
const AMOUNT = String.raw`(?:\d+(?:[.,/]\d+)?(?:\s+\d+\/\d+)?|[½⅓⅔¼¾⅛⅜⅝⅞]|half|quarter|a|an|one|two|three|some|remaining|rest of|חצי|רבע|שליש|יתרת|שאר|קצת|מעט)`;
const UNIT_WORDS = [
  'cups?', 'tbsps?', 'tsps?', 'tablespoons?', 'teaspoons?', 'tbs', 'oz', 'ounces?', 'lbs?', 'pounds?',
  'g', 'grams?', 'kg', 'ml', 'l', 'liters?', 'litres?', 'pinch(?:es)?', 'cloves?', 'cans?', 'sticks?',
  'כוסות', 'כוס', 'כפות', 'כף', 'כפיות', 'כפית', 'גרם', 'ג׳', "ג'", 'ק"ג', 'קילו', 'מ"ל', 'ליטר',
  'שיני', 'שן', 'קורט', 'חבילות', 'חבילה', 'קופסאות', 'קופסה', 'יחידות',
];

/** Words that merely contain an ingredient name after a Hebrew prefix ("משום" is not garlic). */
const STOP_TOKENS = new Set(['משום', 'לשום', 'כשום']);

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cleanName(name: string): string {
  return name
    .replace(/\([^)]*\)/g, ' ')
    .split(',')[0]
    .replace(/\s+/g, ' ')
    .trim();
}

/** English singular/plural tolerance on the last word. */
function wordPattern(word: string): string {
  const w = escapeRe(word);
  if (/^[a-z]+$/i.test(word)) {
    if (/ies$/i.test(word)) return `${escapeRe(word.slice(0, -3))}(?:y|ies)`;
    if (/es$/i.test(word)) return `${escapeRe(word.slice(0, -2))}(?:es|e)?`;
    if (/s$/i.test(word)) return `${escapeRe(word.slice(0, -1))}s?`;
    return `${w}(?:e?s)?`;
  }
  return w;
}

function phrasePattern(phrase: string): string {
  return phrase.split(' ').map(wordPattern).join(String.raw`\s+`);
}

interface Candidate {
  ingredientIndex: number;
  phrase: string;
}

/**
 * For each ingredient: its full name, plus single words of a multi-word name
 * when that word belongs to no other ingredient ("olive oil" -> "oil", but
 * "baking soda"/"baking powder" never reduce to "baking").
 */
function buildCandidates(ingredients: Ingredient[]): Candidate[] {
  const names = ingredients.map(i => cleanName(i.name || ''));
  const wordOwners = new Map<string, Set<number>>();
  names.forEach((n, i) => {
    for (const w of n.toLowerCase().split(' ')) {
      if (!w) continue;
      if (!wordOwners.has(w)) wordOwners.set(w, new Set());
      wordOwners.get(w)!.add(i);
    }
  });

  const out: Candidate[] = [];
  names.forEach((n, i) => {
    if (n.length < 2) return;
    out.push({ ingredientIndex: i, phrase: n });
    const words = n.split(' ').filter(Boolean);
    if (words.length > 1) {
      for (const w of words) {
        if (w.length < 3) continue;
        if (wordOwners.get(w.toLowerCase())?.size !== 1) continue;
        if (/^(fresh|large|small|medium|chopped|ground|whole|white|black|red|green|dried|minced|sliced|of|and|or|for|the|טרי|טריים|גדול|גדולה|קטן|קטנה|קצוץ|קצוצה|טחון|טחונה|לבן|לבנה|שחור|אדום|ירוק|יבש|או|של)$/i.test(w)) continue;
        out.push({ ingredientIndex: i, phrase: w });
      }
    }
  });
  // Longest phrases first, so "olive oil" wins over "oil".
  return out.sort((a, b) => b.phrase.length - a.phrase.length);
}

export function formatIngredientAmount(ing: Ingredient, multiplier: number): string {
  return [scaleIngredientQuantity(ing.quantity || '', multiplier), ing.unit, cleanName(ing.name || '')]
    .filter(Boolean)
    .join(' ');
}

interface Match {
  start: number;
  end: number;
  ingredientIndex: number;
  /** The step itself already states an amount; keep its wording. */
  hasOwnAmount: boolean;
  ownText?: string;
}

export function segmentStepText(
  text: string,
  ingredients: Ingredient[],
  multiplier: number,
): StepSegment[] {
  if (!text || ingredients.length === 0) return [{ kind: 'text', text }];

  const amountRe = new RegExp(
    String.raw`(?<=^|[\s(])(${AMOUNT})(\s*(?:${UNIT_WORDS.join('|')}))?(?:\s+of)?(?:\s+the)?\s*(?:מן\s+)?$`,
    'iu',
  );
  const matches: Match[] = [];
  const taken = (s: number, e: number) => matches.some(m => s < m.end && e > m.start);

  for (const cand of buildCandidates(ingredients)) {
    const isHebrew = /[֐-׿]/.test(cand.phrase);
    const prefix = isHebrew ? HE_PREFIX : '';
    const re = new RegExp(
      `(?<![${L}])(${prefix})(${phrasePattern(cand.phrase)})(?![${L}])`,
      'giu',
    );
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const pre = m[1] || '';
      const start = m.index;
      const end = m.index + m[0].length;
      if (taken(start, end)) continue;
      if (STOP_TOKENS.has(m[0].toLowerCase())) continue;

      // "egg whites", "lemon zest": only part of the ingredient, so don't state the full amount.
      const part = text.slice(end).match(/^\s+(?:whites?|yolks?|zest|juice|peel|rind)(?![\p{L}])/iu);
      if (part) {
        const partEnd = end + part[0].length;
        if (!taken(start, partEnd)) {
          matches.push({
            start,
            end: partEnd,
            ingredientIndex: cand.ingredientIndex,
            hasOwnAmount: true,
            ownText: text.slice(start, partEnd),
          });
        }
        continue;
      }

      // Does the step give its own amount just before the ingredient?
      const before = text.slice(0, start);
      const own = /^(?:ו?מ?ה?)$/.test(pre) ? before.match(amountRe) : null;
      // Bare "a"/"an"/"one"/"some" only count when a unit follows ("a pinch of salt").
      const ownIsReal = own != null && (!/^(a|an|one|some)$/i.test(own[1]) || own[2] != null);

      if (own && ownIsReal) {
        const ownStart = before.length - own[0].length;
        if (!taken(ownStart, end)) {
          const raw = text.slice(ownStart, end);
          matches.push({
            start: ownStart,
            end,
            ingredientIndex: cand.ingredientIndex,
            hasOwnAmount: true,
            ownText: scaleIngredientQuantity(raw, multiplier),
          });
          continue;
        }
      }

      // Hebrew: keep attached prepositions (ו, ב, ל, מ...) as text, drop the article ה.
      const keepPrefix = pre.replace(/ה$/, '');
      // Drop a dangling "the " / "את " right before the chip, since the chip names the amount.
      let dropFrom = start;
      if (keepPrefix === '') {
        const am = before.match(isHebrew ? /(?<=^|\s)את\s+$/u : /(?<=^|\s)the\s+$/iu);
        if (am && !taken(start - am[0].length, end)) dropFrom = start - am[0].length;
      }
      matches.push({
        start: dropFrom,
        end,
        ingredientIndex: cand.ingredientIndex,
        hasOwnAmount: false,
        ownText: keepPrefix,
      });
    }
  }

  matches.sort((a, b) => a.start - b.start);
  const segs: StepSegment[] = [];
  let pos = 0;
  const amountShown = new Set<number>();
  for (const m of matches) {
    if (m.start > pos) segs.push({ kind: 'text', text: text.slice(pos, m.start) });
    if (m.hasOwnAmount) {
      segs.push({ kind: 'ingredient', text: m.ownText ?? '', ingredientIndex: m.ingredientIndex });
    } else {
      if (m.ownText) segs.push({ kind: 'text', text: m.ownText });
      const ing = ingredients[m.ingredientIndex];
      const firstMention = !amountShown.has(m.ingredientIndex);
      amountShown.add(m.ingredientIndex);
      segs.push({
        kind: 'ingredient',
        text: firstMention ? formatIngredientAmount(ing, multiplier) : cleanName(ing.name || ''),
        ingredientIndex: m.ingredientIndex,
      });
    }
    pos = m.end;
  }
  if (pos < text.length) segs.push({ kind: 'text', text: text.slice(pos) });
  return segs;
}

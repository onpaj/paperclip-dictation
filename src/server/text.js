/**
 * Cleans one transcribed phrase: removes filler words, then applies the
 * user's term list (phrase replacements and capitalisation fixes).
 */

/** @typedef {{ from: string | null, to: string }} Term */

const FILLERS = ['ehm', 'hm', 'hmm', 'eh', 'em', 'eee', 'ééé', 'um', 'uh', 'er', 'erm'];
const WORD_START = '(?<![\\p{L}\\p{N}])';
const WORD_END = '(?![\\p{L}\\p{N}])';
// A hyphen or apostrophe joins words ("uh-huh", "er's"), so it is not a boundary for fillers.
const FILLER_START = "(?<![\\p{L}\\p{N}'\u2019-])";
const FILLER_END = "(?![\\p{L}\\p{N}'\u2019-])";
const FILLER_PATTERN = new RegExp(`${FILLER_START}(?:${FILLERS.join('|')})${FILLER_END},?`, 'giu');
const LEADING_FILLER = new RegExp(`^${FILLER_PATTERN.source}`, 'iu');

/** @param {string} value */
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Parses the multiline terms setting. `from => to` replaces a phrase; a bare
 * line is a term whose capitalisation is fixed. Blank lines and `#` comments
 * are ignored.
 * @param {string} source
 * @returns {Term[]}
 */
export function parseTerms(source) {
  return String(source ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .flatMap((line) => {
      const [from, ...rest] = line.split('=>');
      if (rest.length === 0) return [{ from: null, to: line }];
      const to = rest.join('=>').trim();
      const phrase = from.trim();
      return phrase && to ? [{ from: phrase, to }] : [];
    });
}

/** @param {string} text */
function tidy(text) {
  return text
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/,([.!?])/g, '$1')
    .trim();
}

/** @param {string} text */
function removeFillerWords(text) {
  const trimmed = text.trim();
  const startsWithFiller = LEADING_FILLER.test(trimmed);
  const result = tidy(trimmed.replace(FILLER_PATTERN, ' '));
  if (!/[\p{L}\p{N}]/u.test(result)) return '';
  if (!startsWithFiller) return result;
  return result.charAt(0).toLocaleUpperCase() + result.slice(1);
}

/** Shorter casing terms, or ones without a lowercase letter ("PR", "NATO"), match whole words only. */
const MIN_PREFIX_TERM_LENGTH = 4;

/**
 * A casing term may match the start of a longer word, so Czech endings keep the fix
 * ("paperclipu" → "Paperclipu"), when it is long and not an abbreviation.
 * @param {Term} term
 */
const matchesPrefix = (term) =>
  term.from === null && [...term.to].length >= MIN_PREFIX_TERM_LENGTH && /\p{Ll}/u.test(term.to);

/**
 * @param {Term} term
 * @returns {{ pattern: RegExp, to: string }}
 */
function compileRule(term) {
  const source = escapeRegExp(term.from ?? term.to);
  const end = matchesPrefix(term) ? '' : WORD_END;
  return { pattern: new RegExp(`${WORD_START}${source}${end}`, 'giu'), to: term.to };
}

/**
 * @param {{ removeFillers: boolean, terms: Term[] }} config
 * @returns {(text: string) => string}
 */
export function createTextPipeline({ removeFillers, terms }) {
  const phraseRules = terms.filter((term) => term.from !== null).map(compileRule);
  const casingRules = terms.filter((term) => term.from === null).map(compileRule);
  const rules = [...phraseRules, ...casingRules];

  return (text) => {
    const base = removeFillers ? removeFillerWords(text) : text.trim();
    return rules.reduce((current, { pattern, to }) => current.replace(pattern, () => to), base);
  };
}

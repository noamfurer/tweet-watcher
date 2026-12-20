/** Same rules as matchesQuery in src/facebook-sync.mjs: keep the two in step. */

function normalizeText(value: unknown) {
  return String(value ?? "")
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[\u0591-\u05C7]/g, "")
    .replace(/["'`׳״“”‘’]/g, "")
    .replace(/\s+/g, " ");
}

/**
 * True when every word of the search appears in the text or author.
 * Commas, "OR" and "או" separate alternatives. Words match inside longer words,
 * so Hebrew prefixes (ו, ה, ב, ל, מ, ש, כ) still count.
 */
export function matchesQuery(query: string, ...fields: string[]) {
  const haystack = normalizeText(fields.join(" "));
  if (!haystack.trim()) return false;
  const groups = String(query ?? "")
    .split(/,|\s+(?:OR|או)\s+/i)
    .map((group) => normalizeText(group).split(" ").map((word) => word.replace(/^[-+]/, ""))
      .filter((word) => word.length > 1 && !/^from:/.test(word)))
    .filter((words) => words.length);
  if (!groups.length) return true;
  return groups.some((words) => words.every((word) => haystack.includes(word)));
}

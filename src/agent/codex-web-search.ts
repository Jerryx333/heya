// Match rejection of the parameter, not every error that happens to mention it.
export function rejectsCodexWebSearch(message: string): boolean {
  return /\bweb_search_options\b[\s\S]{0,100}(?:extra inputs are not permitted|unknown (?:parameter|field)|(?:not supported|unsupported|not allowed))/i.test(message)
    || /(?:unknown (?:parameter|field)|unsupported (?:parameter|field)|unrecognized (?:request )?(?:parameter|field))[\s\S]{0,45}\bweb_search_options\b/i.test(message);
}

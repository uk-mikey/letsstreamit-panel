/**
 * Search inside a station's transcripts.
 *
 * Episodes already carry a transcript (AssemblyAI, stored in `recordings
 * .transcript`), and until now the only way to find a moment in one was to
 * listen. Searching them turns the archive into something an operator can mine —
 * "which show did we talk about the festival", "find the minute the guest names
 * that record" — without transcribing anything again or standing up a search
 * engine: a station's transcripts are a few hundred kilobytes of text, so a scan
 * with a sensible excerpt is both fast and exact.
 *
 * Pure on purpose (no db, no fetch) so the matching and excerpt rules are
 * checkable without a database — see scripts/verify-transcript-search.ts. The
 * route is what reads the rows, and it hands each row here unchanged.
 */

/** One episode as the search sees it. */
export type TranscriptDoc = { id: string; title: string; transcript: string };

/** A match, ready to render: the episode, a ranked score and the passage. */
export type TranscriptHit = {
  id: string;
  title: string;
  excerpt: string;
  score: number;
  /** How many times the query appears in the transcript. */
  occurrences: number;
};

/** Terms shorter than this are ignored: "a" would match every episode. */
export const TRANSCRIPT_MIN_TERM = 2;

/** A query longer than this is a paste, not a search. */
export const TRANSCRIPT_QUERY_LIMIT = 200;

/** Characters of transcript shown around the first match. */
export const TRANSCRIPT_EXCERPT_SPAN = 180;

/** More terms than this stop narrowing the search and only slow it down. */
export const TRANSCRIPT_MAX_TERMS = 6;

/**
 * The words a query searches for.
 *
 * Lowercased, deduplicated, punctuation-free at the edges, and capped: every term
 * must appear in an episode for it to match, so a stray "the" in a long query
 * would otherwise hide a good result. Quoted phrases are not special — a search
 * over speech-to-text output is noisy enough that phrase matching mostly finds
 * nothing.
 */
export function transcriptTerms(query: string): string[] {
  const cleaned = String(query ?? "").slice(0, TRANSCRIPT_QUERY_LIMIT).toLowerCase();
  const terms: string[] = [];
  for (const raw of cleaned.split(/\s+/)) {
    const term = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (term.length < TRANSCRIPT_MIN_TERM) continue;
    if (terms.includes(term)) continue;
    terms.push(term);
    if (terms.length >= TRANSCRIPT_MAX_TERMS) break;
  }
  return terms;
}

/** Collapse the whitespace speech-to-text leaves behind into single spaces. */
export function normalizeTranscript(text: string): string {
  return String(text ?? "").replace(/\s+/g, " ").trim();
}

/** How many times `needle` occurs in `haystack` (both already lowercased). */
function occurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let at = haystack.indexOf(needle);
  // A pathological transcript (one repeated syllable) must not turn a search into
  // a long loop; 50 is far past the point where a result is still "the best one".
  while (at !== -1 && count < 50) {
    count += 1;
    at = haystack.indexOf(needle, at + needle.length);
  }
  return count;
}

/**
 * The passage around a match, with an ellipsis where it was cut.
 *
 * A little more context before the match than after, because the sentence that
 * introduces a word is usually what makes it worth clicking.
 */
export function excerptAround(
  text: string,
  at: number,
  span: number = TRANSCRIPT_EXCERPT_SPAN
): string {
  const body = normalizeTranscript(text);
  if (!body) return "";
  const width = Math.max(40, span);
  const start = Math.max(0, Math.min(at, body.length) - Math.floor(width / 3));
  const end = Math.min(body.length, start + width);
  const slice = body.slice(start, end).trim();
  return `${start > 0 ? "…" : ""}${slice}${end < body.length ? "…" : ""}`;
}

/**
 * Rank the episodes that contain every term.
 *
 * Score is occurrences in the transcript plus ten per term found in the title:
 * an episode *about* the subject beats one that mentions it in passing, however
 * many times. Ties keep the input order, which the caller has already sorted by
 * date, so the newest of two equal hits comes first.
 */
export function searchTranscripts(
  query: string,
  docs: TranscriptDoc[],
  limit: number = 10
): TranscriptHit[] {
  const terms = transcriptTerms(query);
  if (terms.length === 0) return [];

  const hits: TranscriptHit[] = [];
  for (const doc of docs) {
    const body = normalizeTranscript(doc.transcript);
    if (!body) continue;
    const lowerBody = body.toLowerCase();
    const lowerTitle = String(doc.title ?? "").toLowerCase();

    let total = 0;
    let titleHits = 0;
    let firstAt = -1;
    let matched = true;
    for (const term of terms) {
      const inBody = occurrences(lowerBody, term);
      const inTitle = lowerTitle.includes(term);
      if (inBody === 0 && !inTitle) {
        matched = false;
        break;
      }
      total += inBody;
      if (inTitle) titleHits += 1;
      if (inBody > 0 && firstAt === -1) firstAt = lowerBody.indexOf(term);
    }
    if (!matched) continue;

    hits.push({
      id: doc.id,
      title: String(doc.title ?? "").trim() || "Episode",
      excerpt: excerptAround(body, firstAt === -1 ? 0 : firstAt),
      score: total + titleHits * 10,
      occurrences: total,
    });
  }

  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, Math.max(1, limit));
}

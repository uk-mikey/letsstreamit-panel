#!/usr/bin/env tsx
/**
 * Search inside a station's episode transcripts.
 *
 *   npx tsx scripts/verify-transcript-search.ts
 *
 * An archive of transcribed shows is only useful if a listener can find the
 * moment they remember. The matching is a scan with excerpts, so the things that
 * can go wrong are quiet ones: a query that matches every episode because "a"
 * was treated as a word, a term that any one occurrence satisfies while the
 * others are ignored, an excerpt that cuts the matched word in half, or a result
 * list ordered by nothing at all. Each is pinned here.
 *
 * The rules live in src/lib/transcript-search.ts (pure); the route and the page
 * are checked for wiring, because a search nobody can reach is not a feature.
 */
import fs from "node:fs";
import path from "node:path";
import {
  excerptAround,
  normalizeTranscript,
  searchTranscripts,
  TRANSCRIPT_EXCERPT_SPAN,
  TRANSCRIPT_MAX_TERMS,
  TRANSCRIPT_MIN_TERM,
  transcriptTerms,
} from "../src/lib/transcript-search";

let checks = 0;
let failures = 0;

function check(name: string, ok: boolean, detail?: unknown): void {
  checks += 1;
  if (ok) console.log(`  ok    ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL  ${name}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}

function section(title: string): void {
  console.log(`\n${title}`);
}

section("What counts as a search term");

check("the floor is two characters", TRANSCRIPT_MIN_TERM === 2);
check("a one-letter word is not a term", transcriptTerms("a e i o u").length === 0, transcriptTerms("a e i o u"));
check("case does not matter", transcriptTerms("Festival FESTIVAL").join() === "festival");
check("duplicates collapse", transcriptTerms("jazz jazz jazz").join() === "jazz");
check(
  "trailing punctuation is stripped, not searched for",
  transcriptTerms("jazz, drums. (live!)").join() === "jazz,drums,live",
  transcriptTerms("jazz, drums. (live!)")
);
check(
  "a long paste is capped, and the cap is real",
  transcriptTerms("one two three four five six seven eight nine").length === TRANSCRIPT_MAX_TERMS,
  transcriptTerms("one two three four five six seven eight nine")
);
check("a search for nothing is no terms", transcriptTerms("   ").length === 0);
check("hyphenated words stay whole", transcriptTerms("lo-fi").join() === "lo-fi");

section("Excerpts");

const long = "Intro words here. ".repeat(20) + "the festival was loud" + " and then more words".repeat(20);
const at = normalizeTranscript(long).indexOf("festival");
const excerpt = excerptAround(long, at);
check("an excerpt is bounded", excerpt.length <= TRANSCRIPT_EXCERPT_SPAN + 4, excerpt.length);
check("it keeps the match", excerpt.includes("festival"));
check("it marks both cuts it made", excerpt.startsWith("…") && excerpt.endsWith("…"));
check("whitespace is collapsed for display", !excerpt.includes("  "));
check(
  "a match at the start is not marked as cut",
  !excerptAround("festival was loud " + "x ".repeat(200), 0).startsWith("…")
);
check("an empty transcript has no excerpt", excerptAround("", 0) === "");

section("Matching and ranking");

const docs = [
  { id: "ep-3", title: "Summer festival special", transcript: "We talked about the festival for an hour." },
  { id: "ep-2", title: "Tuesday show", transcript: "The festival came up once, briefly, near the end." },
  { id: "ep-1", title: "Studio notes", transcript: "Nothing about it here." },
  { id: "ep-0", title: "Empty", transcript: "" },
];

const hits = searchTranscripts("festival", docs);
check("only episodes that contain the term match", hits.length === 2, hits.map((h) => h.id));
check("an episode about the subject outranks one that mentions it", hits[0].id === "ep-3", hits[0]);
check("the empty transcript is never a hit", !hits.some((h) => h.id === "ep-0"));
check("each hit carries a readable excerpt", hits.every((h) => h.excerpt.toLowerCase().includes("festival")));
check("and a count of how often it appeared", hits.every((h) => h.occurrences >= 1));

const multi = searchTranscripts("festival guest", [
  { id: "both", title: "A", transcript: "the festival had a guest" },
  { id: "one", title: "B", transcript: "the festival had nobody" },
]);
check("every term must appear, not just one", multi.length === 1 && multi[0].id === "both", multi.map((h) => h.id));

const cased = searchTranscripts("FESTIVAL", docs);
check("the query is matched case-insensitively", cased.length === 2);

check("a query with no usable terms matches nothing", searchTranscripts("a", docs).length === 0);
check("an empty query matches nothing", searchTranscripts("", docs).length === 0);
check("no transcripts at all is an empty result", searchTranscripts("festival", []).length === 0);
check(
  "the limit is honoured",
  searchTranscripts("festival", docs, 1).length === 1
);
check(
  "a title match scores above a single passing mention",
  (() => {
    const ranked = searchTranscripts("festival", [
      { id: "mention", title: "Other", transcript: "festival" },
      { id: "about", title: "Festival", transcript: "unrelated words" },
    ]);
    return ranked[0].id === "about";
  })(),
  searchTranscripts("festival", [
    { id: "mention", title: "Other", transcript: "festival" },
    { id: "about", title: "Festival", transcript: "unrelated words" },
  ])
);
check(
  "equal results keep the caller's order, which is newest first",
  (() => {
    const ranked = searchTranscripts("festival", [
      { id: "newer", title: "A", transcript: "festival" },
      { id: "older", title: "B", transcript: "festival" },
    ]);
    return ranked[0].id === "newer";
  })()
);
check(
  "an episode with no title still has one to show",
  searchTranscripts("festival", [{ id: "x", title: "", transcript: "festival" }])[0].title === "Episode"
);

section("The panel serves and shows it");

const route = fs.readFileSync(
  path.join(process.cwd(), "src/app/api/stations/[id]/transcripts/route.ts"),
  "utf8"
);
check("the route reads the query", route.includes('searchParams.get("q")'));
check("it only searches episodes that have a transcript", route.includes("isNotNull(recordings.transcript)"));
check("it is not admin-gated, because the episodes page is public", !route.includes("requireStationApi"));
check("a database failure returns no hits rather than a 500", route.includes("hits: []"));
check(
  "the search box posts to that route",
  fs
    .readFileSync(path.join(process.cwd(), "src/components/transcript-search.tsx"), "utf8")
    .includes("/transcripts?q=")
);
check(
  "the public episodes page renders the box",
  fs
    .readFileSync(path.join(process.cwd(), "src/app/s/[slug]/episodes/page.tsx"), "utf8")
    .includes("<TranscriptSearch")
);
check(
  "and the episodes already carry the anchors a hit links to",
  fs
    .readFileSync(path.join(process.cwd(), "src/app/s/[slug]/episodes/page.tsx"), "utf8")
    .includes("id={rec.id}")
);

console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);

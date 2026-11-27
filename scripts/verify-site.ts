#!/usr/bin/env tsx
/**
 * Checks for the DJ website's pure half — `src/lib/site-shared.ts`, the module
 * both the owner editor and the public page depend on.
 *
 *   npx tsx scripts/verify-site.ts
 *
 * This copy is written by hand and served on a public URL, so the two things
 * worth guarding are the ones a reviewer cannot see in the UI:
 *
 *   * the URL rule — a link row accepting `javascript:` is stored XSS, and one
 *     that drops a bare host ("mixcloud.com/you") is a bug the owner only finds
 *     after publishing;
 *   * the slug rule — a page slug is a URL. If two pages can collide, one of
 *     them gets overwritten on the next save; if a slug can be "admin", it
 *     shadows a route.
 *
 * The storage layer (src/lib/site.ts) is exercised live against the database;
 * what is verified here is the decision it delegates to.
 */

import {
  MAX_ABOUT,
  MAX_GENRES,
  MAX_HEADLINE,
  MAX_LINKS,
  MAX_PAGES,
  MAX_PAGE_BODY,
  MAX_PAGE_TITLE,
  RESERVED_PAGE_SLUGS,
  cleanText,
  emptySite,
  findSitePage,
  genresToCsv,
  hostnameOf,
  normalizeHttpUrl,
  pageSlug,
  paragraphs,
  parseGenres,
  parseLinks,
  parseLinksJson,
  readingMinutes,
  sanitizePages,
  sanitizeSite,
  siteIsEmpty,
  siteNav,
  sitePath,
  sitePublished,
  validPageSlug,
  type SiteDoc,
  type SitePage,
} from "../src/lib/site-shared";
// The server module must re-export the shared half, so a server caller only
// ever imports from it.
import { emptySite as emptyFromStorage, sitePath as pathFromStorage } from "../src/lib/site";
// The DJ website's automatic sections use the *same* schedule rules as the
// dashboard: the pure half is shared, and src/lib/schedule.ts re-exports it.
import {
  DAY_NAMES,
  currentShow,
  fmtMinute,
  nextShow,
  startsInLabel,
  upcomingShows,
  type ShowLike,
} from "../src/lib/schedule-shared";
import { currentShow as currentViaSchedule } from "../src/lib/schedule";
import {
  DOWNLOAD_PREVIEW,
  MAX_DOWNLOAD_BYTES as DOWNLOAD_CAP,
  MAX_DOWNLOADS_PER_STATION,
  MAX_DOWNLOADS_PER_USER,
  downloadFileName,
} from "../src/lib/site-shared";
import { EPISODE_PREVIEW as EPISODE_CAP, SCHEDULE_PREVIEW as SCHEDULE_CAP, fmtDuration, playableEpisodes } from "../src/lib/site-shared";

let failures = 0;
let checks = 0;

function check(label: string, ok: boolean, detail?: unknown): void {
  checks += 1;
  if (ok) {
    console.log(`  PASS  ${label}`);
    return;
  }
  failures += 1;
  console.log(`  FAIL  ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
}

function section(name: string): void {
  console.log(`\n${name}`);
}

function page(slug: string, title = slug): SitePage {
  return { id: `id-${slug}`, slug, title, body: "", position: 0 };
}

// ------------------------------------------------------------------- text
section("Text · trim, normalise, cap");

check("surrounding whitespace is trimmed", cleanText("  hi  ", 10) === "hi", cleanText("  hi  ", 10));
check("the cap truncates", cleanText("abcdef", 3) === "abc");
check("CRLF becomes LF", cleanText("a\r\nb", 10) === "a\nb");
check("a non-string is empty, not \"null\"", cleanText(null, 10) === "" && cleanText(42, 10) === "");
check("an empty string stays empty", cleanText("", 10) === "");
check("the headline cap is the documented one", MAX_HEADLINE === 80, MAX_HEADLINE);
check("the page-body cap is the documented one", MAX_PAGE_BODY === 20000, MAX_PAGE_BODY);

// -------------------------------------------------------------------- url
section("URLs · http(s) only, or nothing");

check("an https URL normalises with its slash", normalizeHttpUrl("https://example.com") === "https://example.com/");
check("a bare host becomes https", normalizeHttpUrl("example.com/path") === "https://example.com/path");
check("a scheme is not duplicated", normalizeHttpUrl("http://example.com/x?y=1") === "http://example.com/x?y=1");
check("upper case is normalised", normalizeHttpUrl("HTTPS://EXAMPLE.COM") === "https://example.com/");
check("javascript: is refused", normalizeHttpUrl("javascript:alert(1)") === null);
check("data: is refused", normalizeHttpUrl("data:text/html,<b>x") === null);
check("mailto: is refused (contact is its own field)", normalizeHttpUrl("mailto:a@b.com") === null);
check("credentials are stripped", normalizeHttpUrl("https://user:pass@example.com/") === "https://example.com/");
check("a single word is not a website", normalizeHttpUrl("myspace") === null);
check("localhost is allowed without a dot", normalizeHttpUrl("localhost/x") === "https://localhost/x");
check("blank and non-strings are refused", normalizeHttpUrl("   ") === null && normalizeHttpUrl(7) === null);
check("an over-long URL cannot smuggle past the cap", parseLinks([{ url: `https://${"a".repeat(400)}.com` }]).length === 0);
check("the display host drops www", hostnameOf("https://www.mixcloud.com/dj") === "mixcloud.com");
check("a non-URL host falls back to its input", hostnameOf("garbage") === "garbage");

// ------------------------------------------------------------------ links
section("Links · validated, deduplicated, capped");

const links = parseLinks([
  { label: "Bandcamp", url: "bandcamp.com/you" },
  { label: "Bandcamp again", url: "https://bandcamp.com/you" },
  { label: "", url: "https://www.mixcloud.com/dj" },
  null,
  "nope",
  { url: "javascript:alert(1)" },
]);
check("only valid rows survive", links.length === 2, links);
check("the typed label wins", links[0]?.label === "Bandcamp", links[0]);
check("an unlabelled row falls back to its host", links[1]?.label === "mixcloud.com", links[1]);
check("the URL is normalised on the way in", links[0]?.url === "https://bandcamp.com/you");
check("a duplicate (after normalisation) is dropped", links.filter((l) => l.url.includes("bandcamp")).length === 1);
check("a label is capped", parseLinks([{ label: "x".repeat(100), url: "example.com" }])[0]?.label.length === 40);
check("the list is capped", parseLinks(Array.from({ length: 20 }, (_, i) => ({ url: `example.com/${i}` }))).length === MAX_LINKS);
check("a non-array is empty", parseLinks("example.com").length === 0 && parseLinks(undefined).length === 0);
check("an empty label uses the host, never the empty string", !!parseLinks([{ url: "example.com" }])[0]?.label);

check("a stored JSON column round-trips", parseLinksJson('[{"label":"A","url":"example.com"}]')[0]?.url === "https://example.com/");
check("a malformed column renders nothing", parseLinksJson("not json").length === 0);
check("a non-array column renders nothing", parseLinksJson('{"url":"example.com"}').length === 0);
check("an empty column renders nothing", parseLinksJson(null).length === 0);

// ----------------------------------------------------------------- genres
section("Genres · chips, not a blob");

check("a csv splits and trims", JSON.stringify(parseGenres("House, disco ,  Breaks")) === JSON.stringify(["House", "disco", "Breaks"]));
check("case-insensitive duplicates collapse", parseGenres("house, HOUSE, House").length === 1);
check("blanks are dropped", parseGenres("House,,, ,Disco").length === 2);
check("an array input is accepted", parseGenres(["House", "Disco"] as unknown).length === 2);
check("the count is capped", parseGenres(Array.from({ length: 20 }, (_, i) => `g${i}`).join(",")).length === MAX_GENRES);
check("each chip is capped", parseGenres("x".repeat(80))[0]?.length === 30);
check("a non-string is empty", parseGenres(7).length === 0);
check("the csv round-trips", genresToCsv(["House", "Disco"]) === "House, Disco");

// -------------------------------------------------- paragraphs / reading
section("Copy · paragraphs, no markup");

check("blank lines separate paragraphs", JSON.stringify(paragraphs("a\n\n\n b \n\nc")) === JSON.stringify(["a", "b", "c"]));
check("a single newline stays inside its paragraph", paragraphs("one\nline").length === 1);
check("empty copy has no paragraphs", paragraphs("").length === 0 && paragraphs("  \n  \n ").length === 0);
check("reading time is zero without copy", readingMinutes("") === 0);
check("short copy is one minute", readingMinutes("hello world") === 1);
check("long copy scales", readingMinutes(Array.from({ length: 400 }, () => "word").join(" ")) === 2);

// ------------------------------------------------------------------ slugs
section("Page slugs · a URL the owner does not get to break");

check("the slug comes from the title", pageSlug("Mixes & Edits 2026") === "mixes-edits-2026");
check("accents are folded", pageSlug("Über Set") === "uber-set");
check("a blank title has no slug", pageSlug("   ") === "");
check("a plain slug is valid", validPageSlug("mixes"));
check("upper case is not a valid slug", validPageSlug("Mixes") === false);
check("a leading dash is not a valid slug", validPageSlug("-mix") === false);
check("an over-long slug is not valid", validPageSlug("a".repeat(49)) === false);
check("reserved words are refused", ["index", "home", "site", "new", "edit", "delete", "admin", "api", "assets"].every((s) => !validPageSlug(s)));
check("the reserved list is the documented one", RESERVED_PAGE_SLUGS.size === 9, RESERVED_PAGE_SLUGS.size);
check("an empty slug is not valid", validPageSlug("") === false);

const derived = sanitizePages([{ title: "Mixes" }]);
check("a slug is derived from the title", derived[0]?.slug === "mixes", derived);
check("a typed slug is normalised", sanitizePages([{ title: "Mixes", slug: "My Mixes!" }])[0]?.slug === "my-mixes");
check("a typed slug wins over the title", sanitizePages([{ title: "Mixes", slug: "sets" }])[0]?.slug === "sets");
const dupes = sanitizePages([{ title: "Mixes" }, { title: "Mixes" }, { title: "Mixes" }]);
check("duplicate slugs are numbered, never dropped", JSON.stringify(dupes.map((p) => p.slug)) === JSON.stringify(["mixes", "mixes-2", "mixes-3"]), dupes);
const admins = sanitizePages([{ title: "Admin" }, { title: "Admin" }]);
check("a reserved slug is shadowed", admins[0]?.slug === "page-admin", admins);
check("the shadowed slug still de-duplicates", admins[1]?.slug === "page-admin-2", admins);
check("a page without a title is dropped", sanitizePages([{ slug: "orphan" }]).length === 0);
check("the page count is capped", sanitizePages(Array.from({ length: 12 }, (_, i) => ({ title: `p${i}` }))).length === MAX_PAGES);
check("a page body is capped", sanitizePages([{ title: "x", body: "y".repeat(50000) }])[0]?.body.length === MAX_PAGE_BODY);
check("a page title is capped", sanitizePages([{ title: "t".repeat(200) }])[0]?.title.length === MAX_PAGE_TITLE);
check("a non-array is no pages", sanitizePages(undefined).length === 0 && sanitizePages("x").length === 0);

// ------------------------------------------------------------- documents
section("Documents · untrusted input becomes a storable site");

const blank = sanitizeSite({});
check("a blank save is unpublished", blank.enabled === false);
check("a blank save has no links", blank.links.length === 0);
check("a blank save has no genres", blank.genres === "");
check("a blank save has no email", blank.contactEmail === "");
check("enabled accepts true", sanitizeSite({ enabled: true }).enabled === true);
check("enabled accepts the form value \"on\"", sanitizeSite({ enabled: "on" }).enabled === true);
check("enabled rejects a truthy string", sanitizeSite({ enabled: "false" }).enabled === false);
check("enabled rejects a number", sanitizeSite({ enabled: 1 }).enabled === false);
check("headline is capped", sanitizeSite({ headline: "h".repeat(200) }).headline.length === MAX_HEADLINE);
check("about is capped", sanitizeSite({ about: "a".repeat(20000) }).about.length === MAX_ABOUT);
check("links are parsed, not trusted", sanitizeSite({ links: [{ url: "javascript:alert(1)" }, { url: "example.com" }] }).links.length === 1);
check("emails are lower-cased", sanitizeSite({ contactEmail: " BOOKINGS@Example.COM " }).contactEmail === "bookings@example.com");
check("an invalid email is dropped", sanitizeSite({ contactEmail: "not-an-email" }).contactEmail === "");
check("genres are normalised to a csv", sanitizeSite({ genres: "house, HOUSE, disco" }).genres === "house, disco");

check("emptySite is blank and unpublished", !emptySite().enabled && emptySite().links.length === 0 && emptySite().updatedAt === null);
check("an empty site with no pages counts as empty", siteIsEmpty(emptySite(), []));
check("a headline makes it non-empty", siteIsEmpty(sanitizeSite({ headline: "x" }) as never, []) === false);
check("a page makes it non-empty", siteIsEmpty(emptySite(), [page("mixes")]) === false);
check("a link makes it non-empty", siteIsEmpty({ ...emptySite(), links: [{ label: "A", url: "https://a.com/" }] }, []) === false);

// ------------------------------------------------------------------ nav
section("Navigation and paths");

const navPages = [page("mixes", "Mixes"), page("contact", "Contact")];
const homeNav = siteNav("/s/nova/site", navPages);
check("home is always first", homeNav[0]?.label === "Home" && homeNav[0]?.href === "/s/nova/site");
check("every page is a nav item", homeNav.length === 3);
check("home is active on the home view", homeNav[0]?.active === true && homeNav[1]?.active === false);
check("page hrefs are nested under the site", homeNav[2]?.href === "/s/nova/site/contact");
const pageNav = siteNav("/s/nova/site", navPages, "mixes");
check("the open page is the active item", pageNav[1]?.active === true && pageNav[0]?.active === false);
check("only one item is active", pageNav.filter((i) => i.active).length === 1);

check("the site path uses the station slug", sitePath({ slug: "nova", id: "u1" }) === "/s/nova/site");
check("the site path falls back to the id", sitePath({ slug: null, id: "u1" }) === "/s/u1/site");
check("a page path appends the slug", sitePath({ slug: "nova", id: "u1" }, "mixes") === "/s/nova/site/mixes");
check("the storage module re-exports the shared helpers", emptyFromStorage().links.length === 0 && pathFromStorage({ slug: null, id: "u1" }) === "/s/u1/site");

check("the publish switch is read from enabled", sitePublished({ enabled: true }) === true && sitePublished({ enabled: false }) === false);

const doc: SiteDoc = { site: { ...emptySite(), enabled: true }, pages: navPages };
check("a page is found by slug", findSitePage(doc, "contact")?.title === "Contact");
check("an unknown slug finds nothing", findSitePage(doc, "nope") === null);

// -------------------------------------------------- automatic sections
section("Automatic sections · schedule and episodes, read live");

check("the schedule preview size is fixed", SCHEDULE_CAP === 6, SCHEDULE_CAP);
check("the episode preview size is fixed", EPISODE_CAP === 4, EPISODE_CAP);
check("the day names run Monday to Sunday", DAY_NAMES.length === 7 && DAY_NAMES[0] === "Monday" && DAY_NAMES[6] === "Sunday");

check("midnight is 00:00", fmtMinute(0) === "00:00");
check("13:00 is formatted as 13:00", fmtMinute(780) === "13:00");
check("the last minute of the day is 23:59", fmtMinute(1439) === "23:59");
check("minutes are zero-padded", fmtMinute(605) === "10:05");

// Tuesday 6 October 2026, 12:00 local. dayOfWeek 1 is Tuesday.
const at = (h: number, m = 0) => new Date(2026, 9, 6, h, m, 0);
const now = at(12, 0);
const show = (
  id: string,
  title: string,
  dayOfWeek: number,
  startMinute: number,
  endMinute: number
): ShowLike => ({ id, title, description: "", dayOfWeek, startMinute, endMinute, djName: null });

const todayLater = show("a", "Later today", 1, 780, 840); // 13:00 – 14:00 today
const todayPast = show("b", "Earlier today", 1, 660, 720); // 11:00 – 12:00, already over
const tomorrow = show("c", "Tomorrow morning", 2, 540, 600); // 09:00
const nextMonday = show("d", "Next Monday", 0, 540, 600);
const onAirNow = show("f", "On air now", 1, 720, 780); // 12:00 – 13:00, covers `now`
const weekly = [todayLater, todayPast, tomorrow, nextMonday, onAirNow];

check("the next show is the soonest future one", nextShow(weekly, now)?.id === "a", nextShow(weekly, now)?.id);
check("nothing scheduled means no next show", nextShow([], now) === null);
// daysAhead counts midnights crossed, matching the day-name a listener would
// say: at 11:30 a weekly 11:00 show crosses seven midnights before it airs
// again, so it reads "in 7 days" rather than "6 days" of elapsed time.
check(
  "a show that already started is on air, and its next airing is a week out",
  currentShow([todayPast], at(11, 30))?.id === "b" &&
    startsInLabel(upcomingShows([todayPast], at(11, 30))[0].daysAhead) === "in 7 days",
  upcomingShows([todayPast], at(11, 30))[0]
);

check("the show spanning now is on air", currentShow(weekly, now)?.id === "f");
check("on air at the exact start minute counts", currentShow([onAirNow], at(12, 0))?.id === "f");
check("on air at the exact end minute does not count", currentShow([onAirNow], at(13, 0)) === null);
check("the next show takes over the moment one ends", currentShow(weekly, at(13, 0))?.id === "a");
check("no show in the gap means off air", currentShow([onAirNow], at(15, 0)) === null);
check("the dashboard and the DJ website use one rule", currentViaSchedule(weekly, now)?.id === currentShow(weekly, now)?.id);

const list = upcomingShows(weekly, now);
const ids = list.map((e) => e.show.id);
check("the upcoming list is soonest first", ids[0] === "a", ids);
check("a show that already started comes round next week, not first", ids.includes("b") && ids[0] !== "b", ids);
check("every show appears once", new Set(ids).size === weekly.length);
check("the list is capped", upcomingShows(weekly, now, 2).length === 2);
check("a zero limit yields nothing", upcomingShows(weekly, now, 0).length === 0);
check("the cap defaults to the preview size", upcomingShows(weekly, now).length <= SCHEDULE_CAP);

const byId = new Map(list.map((e) => [e.show.id, e]));
check("a show later today reads as later today", startsInLabel(byId.get("a")?.daysAhead ?? -1) === "later today", byId.get("a"));
check("a show tomorrow reads as tomorrow", startsInLabel(byId.get("c")?.daysAhead ?? -1) === "tomorrow", byId.get("c"));
check("a show next week counts the days", startsInLabel(5) === "in 5 days");

// 23:00 now, show at 01:00 the next morning: the label must not say "today".
const midnightish = upcomingShows([show("g", "After midnight", 2, 60, 120)], at(23, 0));
check("a show after midnight reads as tomorrow, not later today", startsInLabel(midnightish[0]?.daysAhead ?? -1) === "tomorrow", midnightish[0]);

check("an episode being recorded is not an episode yet", playableEpisodes([{ status: "recording" }], 4).length === 0);
check(
  "finished, uploaded and failed rows are all playable history",
  playableEpisodes([{ status: "ready" }, { status: "uploaded" }, { status: "failed" }], 4).length === 3
);
check(
  "the episode list is capped",
  playableEpisodes(
    Array.from({ length: 9 }, () => ({ status: "ready" })),
    EPISODE_CAP
  ).length === EPISODE_CAP
);
check("recording rows are skipped before the cap", playableEpisodes([{ status: "recording" }, { status: "ready" }], 1).length === 1);

check("a duration is minutes and seconds", fmtDuration(187) === "3:07", fmtDuration(187));
check("an hour-long episode carries the hours", fmtDuration(3750) === "1:02:30", fmtDuration(3750));
check("seconds are zero-padded", fmtDuration(59) === "0:59");
check("a missing duration prints nothing", fmtDuration(null) === "" && fmtDuration(undefined) === "");
check("a zero or negative duration prints nothing", fmtDuration(0) === "" && fmtDuration(-5) === "");

check("both automatic sections default to on", emptySite().showSchedule === true && emptySite().showEpisodes === true);
check("enabling a section does not make the site non-empty", siteIsEmpty({ ...emptySite(), showSchedule: true }, []) === true);
check("a save that omits the switches keeps them on", sanitizeSite({ headline: "x" }).showSchedule === true && sanitizeSite({ headline: "x" }).showEpisodes === true);
check("the switches can be turned off", sanitizeSite({ showSchedule: false }).showSchedule === false);
check("the form value \"off\" turns a switch off", sanitizeSite({ showEpisodes: "off" }).showEpisodes === false);
check("a numeric zero turns a switch off", sanitizeSite({ showSchedule: 0 }).showSchedule === false);
check("an explicit true keeps a switch on", sanitizeSite({ showEpisodes: "true" }).showEpisodes === true);
check("a null switch keeps the default", sanitizeSite({ showSchedule: null }).showSchedule === true);

// -------------------------------------------------------------- downloads
section("Downloads · the name a listener gets back");

check("the download title becomes the filename", downloadFileName("Friday Night Set", "rec.mp3") === "Friday Night Set.mp3");
check("the extension is lower-cased", downloadFileName("Set", "MIX.OGG") === "Set.ogg");
check("path separators and punctuation are stripped", downloadFileName("a/b:c?d", "x.ogg") === "a b c d.ogg", downloadFileName("a/b:c?d", "x.ogg"));
check("a header-injection attempt cannot reach the header", !downloadFileName('evil"; x="', "a.mp3").includes('"'));
check("an empty title falls back to mix", downloadFileName("   ", "x.wav") === "mix.wav");
check("a long title is capped", downloadFileName("x".repeat(300), "a.mp3").length <= 90);
check("a file with no extension keeps its title", downloadFileName("Set", "noext") === "Set");
check("the per-file cap is the documented one", DOWNLOAD_CAP === 128 * 1024 * 1024, DOWNLOAD_CAP);
check("one account may hold three uploads", MAX_DOWNLOADS_PER_USER === 3);
check("the section is capped too", MAX_DOWNLOADS_PER_STATION === 60);
check("the site previews six mixes", DOWNLOAD_PREVIEW === 6);
check("the downloads section defaults to on", emptySite().showDownloads === true && sanitizeSite({}).showDownloads === true);
check("the live switch can be turned off", sanitizeSite({ showDownloads: "off" }).showDownloads === false);
check("enabling a live section does not make the site non-empty", siteIsEmpty({ ...emptySite(), showDownloads: true }, []) === true);

console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);

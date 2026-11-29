#!/usr/bin/env tsx
/**
 * The ready-made DJ websites offered in the Website tab.
 *
 *   npx tsx scripts/verify-site-templates.ts
 *
 * Templates are copy, so nothing crashes when one is wrong — it just saves as
 * something the server quietly trims or renames (a 90-character headline, a
 * page whose slug becomes `page-admin`, a link that never renders). These
 * checks push every template through the same parsers the save path uses, so
 * what the owner sees in the editor is what gets stored.
 */
import fs from "node:fs";
import path from "node:path";
import {
  MAX_ABOUT,
  MAX_BOOKING_NOTE,
  MAX_GENRE,
  MAX_GENRES,
  MAX_HEADLINE,
  MAX_INTRO,
  MAX_LABEL,
  MAX_LINKS,
  MAX_PAGES,
  MAX_PAGE_BODY,
  MAX_PAGE_TITLE,
  cleanText,
  parseGenres,
  parseLinks,
  sanitizePages,
  validPageSlug,
} from "../src/lib/site-shared";
import { SITE_TEMPLATES, templatePreview, type SiteTemplate } from "../src/lib/site-templates";

let checks = 0;
let failures = 0;

function check(name: string, ok: boolean, detail?: string[]): void {
  checks += 1;
  if (ok) console.log(`  ok    ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL  ${name}${detail?.length ? ` — ${detail.join(", ")}` : ""}`);
  }
}

function section(title: string): void {
  console.log(`\n${title}`);
}

function failing(pick: (t: SiteTemplate) => boolean): string[] {
  return SITE_TEMPLATES.filter((t) => !pick(t)).map((t) => t.id);
}

function fits(value: string, cap: number): boolean {
  return cleanText(value, cap) === value;
}

const read = (file: string): string => fs.readFileSync(path.join(process.cwd(), file), "utf8");

section("The library");

const ids = SITE_TEMPLATES.map((t) => t.id);
check(
  "ten templates with unique kebab-case ids",
  SITE_TEMPLATES.length >= 10 && new Set(ids).size === ids.length && ids.every((id) => /^[a-z0-9-]+$/.test(id)),
  [`${SITE_TEMPLATES.length} templates`]
);
check(
  "names are unique and each has an icon",
  new Set(SITE_TEMPLATES.map((t) => t.name)).size === SITE_TEMPLATES.length &&
    SITE_TEMPLATES.every((t) => t.name.trim().length > 2 && t.icon.trim().length > 0)
);

section("Every string survives the save path");

check(
  "headline, intro, bio and booking note fit their caps",
  SITE_TEMPLATES.every(
    (t) => fits(t.headline, MAX_HEADLINE) && fits(t.intro, MAX_INTRO) && fits(t.about, MAX_ABOUT) && fits(t.bookingNote, MAX_BOOKING_NOTE)
  ),
  failing((t) => fits(t.headline, MAX_HEADLINE) && fits(t.intro, MAX_INTRO) && fits(t.about, MAX_ABOUT) && fits(t.bookingNote, MAX_BOOKING_NOTE))
);
check(
  "styles are short, unique and capped",
  SITE_TEMPLATES.every((t) => {
    const authored = t.genres.split(",").map((g) => g.trim()).filter(Boolean);
    return (
      authored.length >= 2 &&
      authored.length <= MAX_GENRES &&
      authored.every((g) => g.length <= MAX_GENRE) &&
      parseGenres(t.genres).length === authored.length
    );
  }),
  failing((t) => parseGenres(t.genres).length === t.genres.split(",").filter((g) => g.trim()).length)
);
check(
  "two or more labelled http(s) links, none dropped on save",
  SITE_TEMPLATES.every(
    (t) =>
      t.links.length >= 2 &&
      t.links.length <= MAX_LINKS &&
      t.links.every((l) => l.label.trim().length > 0 && l.label.length <= MAX_LABEL) &&
      parseLinks(t.links).length === t.links.length
  ),
  SITE_TEMPLATES.filter((t) => parseLinks(t.links).length !== t.links.length).map((t) => t.id)
);

section("Pages");

check(
  "two to eight pages, all storable",
  SITE_TEMPLATES.every((t) => t.pages.length >= 2 && t.pages.length <= MAX_PAGES && sanitizePages(t.pages).length === t.pages.length),
  SITE_TEMPLATES.filter((t) => sanitizePages(t.pages).length !== t.pages.length).map((t) => t.id)
);
check(
  "slugs are URL-safe, unreserved and unique; titles and bodies fit",
  SITE_TEMPLATES.every((t) => {
    const slugs = t.pages.map((p) => p.slug);
    return (
      slugs.every((s) => validPageSlug(s)) &&
      new Set(slugs).size === slugs.length &&
      t.pages.every((p) => fits(p.title, MAX_PAGE_TITLE) && fits(p.body, MAX_PAGE_BODY) && p.body.trim().length > 0)
    );
  }),
  SITE_TEMPLATES.filter((t) => !t.pages.every((p) => validPageSlug(p.slug))).map((t) => t.id)
);

section("The picker previews each template");

check(
  "the preview is the headline and the page titles",
  SITE_TEMPLATES.every((t) => templatePreview(t).headline === t.headline && templatePreview(t).pages === t.pages.map((p) => p.title).join(" · "))
);
check(
  "and the link count",
  SITE_TEMPLATES.every((t) => templatePreview(t).links === `${t.links.length} links`)
);

section("Applying one is copy-only, in the editor");

const templates = read("src/lib/site-templates.ts");
const editor = read("src/components/website-editor.tsx");
check("the library is client-safe (no database import)", !/from "\.\/(db|schema)"/.test(templates));
check(
  "every card renders its preview",
  editor.includes("{SITE_TEMPLATES.map((template) =>") &&
    editor.includes("const preview = templatePreview(template)") &&
    editor.includes("{preview.headline}") &&
    editor.includes("{preview.pages} · {preview.links}")
);

const applyStart = editor.indexOf("function applyTemplate(template: SiteTemplate)");
const applyEnd = editor.indexOf("return (", applyStart);
const apply = applyStart >= 0 && applyEnd > applyStart ? editor.slice(applyStart, applyEnd) : "";
const fills = ["setHeadline(template.headline)", "setIntro(template.intro)", "setAbout(template.about)", "setGenres(template.genres)", "setBookingNote(template.bookingNote)", "setLinks(template.links", "setPages(template.pages"];
const leaves = ["setEnabled(", "setContactEmail(", "setShowSchedule(", "setShowEpisodes(", "setShowDownloads("];
check(
  "applying fills the authored copy and nothing else",
  apply.length > 0 && fills.every((call) => apply.includes(call)) && leaves.every((setter) => !apply.includes(setter))
);
check("and asks before replacing existing copy", apply.includes("window.confirm("));

console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);

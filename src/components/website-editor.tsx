"use client";

import { useState } from "react";
import { Alert, CopyButton, Field } from "@/components/ui";
import { SITE_TEMPLATES, templatePreview, type SiteTemplate } from "@/lib/site-templates";
import { HeadingIcon } from "@/components/heading-icon";
import {
  MAX_ABOUT,
  MAX_BOOKING_NOTE,
  MAX_HEADLINE,
  MAX_INTRO,
  MAX_LABEL,
  MAX_LINKS,
  MAX_PAGES,
  MAX_PAGE_BODY,
  MAX_PAGE_TITLE,
  MAX_URL,
  siteIsEmpty,
  validPageSlug,
  type SiteDoc,
  type SiteLink,
  type SitePageDraft,
} from "@/lib/site-shared";

/**
 * The DJ-website editor (/dashboard/stations/<id>/website).
 *
 * The whole document is held in local state and saved in one PUT — the site and
 * its pages belong together, and a per-field save would let the nav and the copy
 * disagree mid-edit. The response *replaces* the local state, so the server
 * stays the source of truth: slugs are the server's, and an invalid link row the
 * owner typed is visibly dropped rather than silently kept.
 *
 * No mount effect: the initial document arrives as a server-rendered prop, the
 * same way BrandingForm is seeded.
 *
 * Widths are set on wrappers rather than on `.input`, which declares
 * `width: 100%` in globals.css — a utility on the element itself would have to
 * win a specificity fight to shrink it.
 */

type PageDraft = SitePageDraft;

type Draft = {
  enabled: boolean;
  headline: string;
  intro: string;
  about: string;
  genres: string;
  contactEmail: string;
  bookingNote: string;
  /** Sections — the station's schedule, episodes and downloads. */
  showSchedule: boolean;
  showEpisodes: boolean;
  showDownloads: boolean;
  links: SiteLink[];
  pages: PageDraft[];
};

/** Canonical form of the editor state, for the "unsaved changes" indicator. */
function snapshot(draft: Draft): string {
  return JSON.stringify(draft);
}

function drafts(pages: SiteDoc["pages"]): PageDraft[] {
  return pages.map((p) => ({ slug: p.slug, title: p.title, body: p.body }));
}

export function WebsiteEditor({
  stationId,
  initial,
  publicUrl,
  hasSlug,
}: {
  stationId: string;
  initial: SiteDoc;
  publicUrl: string;
  /** Without a public slug the site is not reachable; the page says so. */
  hasSlug: boolean;
}) {
  const [enabled, setEnabled] = useState(initial.site.enabled);
  const [headline, setHeadline] = useState(initial.site.headline);
  const [intro, setIntro] = useState(initial.site.intro);
  const [about, setAbout] = useState(initial.site.about);
  const [genres, setGenres] = useState(initial.site.genres);
  const [contactEmail, setContactEmail] = useState(initial.site.contactEmail);
  const [bookingNote, setBookingNote] = useState(initial.site.bookingNote);
  const [showSchedule, setShowSchedule] = useState(initial.site.showSchedule);
  const [showEpisodes, setShowEpisodes] = useState(initial.site.showEpisodes);
  const [showDownloads, setShowDownloads] = useState(initial.site.showDownloads);
  const [links, setLinks] = useState<SiteLink[]>(initial.site.links);
  const [pages, setPages] = useState<PageDraft[]>(drafts(initial.pages));

  const [savedState, setSavedState] = useState(() =>
    snapshot({ ...initial.site, links: initial.site.links, pages: drafts(initial.pages) })
  );
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [error, setError] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);

  const current: Draft = {
    enabled,
    headline,
    intro,
    about,
    genres,
    contactEmail,
    bookingNote,
    showSchedule,
    showEpisodes,
    showDownloads,
    links,
    pages,
  };
  const dirty = snapshot(current) !== savedState;

  /** Adopt a server response as the new local truth. */
  function adopt(doc: SiteDoc) {
    const pageDrafts = drafts(doc.pages);
    setEnabled(doc.site.enabled);
    setHeadline(doc.site.headline);
    setIntro(doc.site.intro);
    setAbout(doc.site.about);
    setGenres(doc.site.genres);
    setContactEmail(doc.site.contactEmail);
    setBookingNote(doc.site.bookingNote);
    setShowSchedule(doc.site.showSchedule);
    setShowEpisodes(doc.site.showEpisodes);
    setShowDownloads(doc.site.showDownloads);
    setLinks(doc.site.links);
    setPages(pageDrafts);
    setSavedState(snapshot({ ...doc.site, links: doc.site.links, pages: pageDrafts }));
  }

  async function request(method: "PUT" | "DELETE") {
    setStatus("saving");
    setError("");
    try {
      const res = await fetch(`/api/stations/${stationId}/site`, {
        method,
        headers: method === "PUT" ? { "Content-Type": "application/json" } : undefined,
        body: method === "PUT" ? JSON.stringify(current) : undefined,
      });
      const data = (await res.json().catch(() => null)) as
        | ({ error?: string } & Partial<SiteDoc>)
        | null;
      if (!res.ok || !data) throw new Error(data?.error || "Save failed.");
      adopt({ site: { ...initial.site, ...(data.site ?? {}) }, pages: data.pages ?? [] });
      setStatus("saved");
    } catch (err) {
      setStatus("error");
      setError((err as Error).message);
    }
  }

  function updateLink(index: number, patch: Partial<SiteLink>) {
    setLinks(links.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  }

  function updatePage(index: number, patch: Partial<PageDraft>) {
    setPages(pages.map((p, i) => (i === index ? { ...p, ...patch } : p)));
  }

  function movePage(index: number, delta: number) {
    const next = [...pages];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    const [row] = next.splice(index, 1);
    next.splice(target, 0, row);
    setPages(next);
  }

  /**
   * Seed the draft from a template. Only the authored copy is replaced — the
   * publish switch, the contact email and the automatic sections are the
   * owner's settings, not the template's — and nothing is stored until they
   * press Save website. Existing copy asks first, because applying a template
   * after writing a bio would otherwise discard it silently.
   */
  function applyTemplate(template: SiteTemplate) {
    const hasCopy = Boolean(
      headline || intro || about || genres || bookingNote || contactEmail || links.length || pages.length
    );
    if (
      hasCopy &&
      !window.confirm(
        `Replace the current copy and pages with the “${template.name}” template? Nothing is saved until you press Save website.`
      )
    ) {
      return;
    }
    setHeadline(template.headline);
    setIntro(template.intro);
    setAbout(template.about);
    setGenres(template.genres);
    setBookingNote(template.bookingNote);
    setLinks(template.links.map((link) => ({ ...link })));
    setPages(template.pages.map((page) => ({ ...page })));
  }

  return (
    <div className="space-y-6">
      {/* Publish switch + save row, kept at the top so the owner always knows
          whether the public URL is live before they start writing. */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-edge bg-raised/60 p-4">
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input
            type="checkbox"
            className="h-4 w-4 accent-[var(--ember-500)]"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          Publish this site
          <span className={`badge ${enabled ? "badge-ok" : "badge-stopped"}`}>
            {enabled ? "live" : "draft"}
          </span>
        </label>
        <div className="flex flex-wrap items-center gap-3">
          {hasSlug ? (
            <>
              <span className="hidden max-w-[22rem] truncate font-mono text-xs text-muted sm:block">
                {publicUrl}
              </span>
              <CopyButton value={publicUrl} label="Copy URL" />
            </>
          ) : null}
          <span className="text-xs text-muted">
            {status === "saving"
              ? "Saving…"
              : status === "error"
              ? "Save failed"
              : dirty
              ? "Unsaved changes"
              : status === "saved"
              ? "Saved ✓"
              : "Up to date"}
          </span>
          <button
            type="button"
            className="btn btn-primary"
            disabled={status === "saving"}
            onClick={() => request("PUT")}
          >
            Save website
          </button>
        </div>
      </div>

      {!hasSlug ? (
        <Alert kind="error">
          This station has no public slug yet, so the DJ website has no URL. Set one on the Landing
          page tab first.
        </Alert>
      ) : null}
      {status === "error" && error ? <Alert kind="error">{error}</Alert> : null}
      {enabled && pages.length === 0 && siteIsEmpty({ ...current, updatedAt: null }, []) ? (
        <Alert kind="ok">
          Nothing is written yet — a live site shows the station&rsquo;s own name and tagline until
          you add copy below.
        </Alert>
      ) : null}

      {/* Starting points. A template is only copy: it fills the fields below
          and the pages, but never the publish switch, the contact email or the
          automatic sections, and nothing reaches the database until Save. */}
      <div className="rounded-xl border border-edge p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-bold">
            <HeadingIcon icon="🧩" className="text-sm" />
            Start from a template
          </h3>
          <span className="text-xs text-muted">{SITE_TEMPLATES.length} ready-made sites</span>
        </div>
        <p className="mt-1 text-xs text-muted">
          Fills the headline, intro, bio, styles, links and pages below with copy you can edit —
          nothing is published or saved until you press <strong>Save website</strong>, and your email
          and section switches are left alone.
        </p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {SITE_TEMPLATES.map((template) => {
            const preview = templatePreview(template);
            return (
              <button
                key={template.id}
                type="button"
                onClick={() => applyTemplate(template)}
                className="rounded-lg border border-edge bg-raised/40 p-3 text-left transition hover:border-[var(--border-strong)]"
              >
                <span className="flex items-center gap-2 text-sm font-semibold">
                  <span aria-hidden className="text-base leading-none">
                    {template.icon}
                  </span>
                  {template.name}
                </span>
                {/* A glance at the shape before it replaces anything: the
                    headline it would set, then its pages and link count. */}
                <span className="mt-1.5 block truncate text-xs italic text-muted">
                  “{preview.headline}”
                </span>
                <span className="mt-1 block text-[11px] leading-relaxed text-muted">
                  {preview.pages} · {preview.links}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Automatic sections. Nothing is copied into the site: the sections read
          the station's live schedule and archive, so they stay correct without
          anyone re-saving the site. */}
      <div className="rounded-xl border border-edge p-4">
        <h3 className="flex items-center gap-2 text-sm font-bold">
          <HeadingIcon icon="🧱" className="text-sm" />
          Sections
        </h3>
        <p className="mt-1 text-xs text-muted">
          Nothing here is copied into the site: the schedule, the episodes and the downloads are the
          station&rsquo;s own data, so a show you move on the Schedule tab or a mix a listener uploads is
          on the site straight away. A section stays hidden while there is nothing to show. (The
          player and tune-in links are always on — they are the point of the page.)
        </p>
        <div className="mt-3 space-y-2">
          <label className="flex flex-wrap items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              className="h-4 w-4 accent-[var(--ember-500)]"
              checked={showSchedule}
              onChange={(e) => setShowSchedule(e.target.checked)}
            />
            Upcoming schedule
            <span className="text-xs text-muted">
              — the next shows, and what is on air right now
            </span>
          </label>
          <label className="flex flex-wrap items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              className="h-4 w-4 accent-[var(--ember-500)]"
              checked={showEpisodes}
              onChange={(e) => setShowEpisodes(e.target.checked)}
            />
            Latest episodes
            <span className="text-xs text-muted">
              — the newest recorded shows, with players
            </span>
          </label>
          <label className="flex flex-wrap items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              className="h-4 w-4 accent-[var(--ember-500)]"
              checked={showDownloads}
              onChange={(e) => setShowDownloads(e.target.checked)}
            />
            Downloads
            <span className="text-xs text-muted">
              — mixes listeners upload, with the upload form
            </span>
          </label>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Field
          label="Headline"
          hint={`${headline.length}/${MAX_HEADLINE} · falls back to the station name`}
        >
          <input
            className="input"
            value={headline}
            maxLength={MAX_HEADLINE}
            placeholder="DJ Nova — selectors & late-night house"
            onChange={(e) => setHeadline(e.target.value)}
          />
        </Field>
        <Field
          label="Short intro"
          hint={`${intro.length}/${MAX_INTRO} · falls back to the station tagline`}
        >
          <input
            className="input"
            value={intro}
            maxLength={MAX_INTRO}
            placeholder="Resident at Sublevel. Vinyl-only sets, Fridays 22:00."
            onChange={(e) => setIntro(e.target.value)}
          />
        </Field>
      </div>

      <Field label="About" hint="Blank lines separate paragraphs. Plain text only — no HTML.">
        <textarea
          className="input"
          rows={7}
          value={about}
          maxLength={MAX_ABOUT}
          placeholder={
            "Twenty years behind the decks…\n\nI play house, breaks and everything in between."
          }
          onChange={(e) => setAbout(e.target.value)}
        />
      </Field>

      <div className="grid gap-5 lg:grid-cols-2">
        <Field label="Styles" hint="Comma separated, up to 10 — shown as chips on the site.">
          <input
            className="input"
            value={genres}
            placeholder="House, Disco, Breaks"
            onChange={(e) => setGenres(e.target.value)}
          />
        </Field>
        <Field label="Contact email" hint="Shown on the site as a mailto link.">
          <input
            className="input"
            type="email"
            value={contactEmail}
            maxLength={160}
            placeholder="bookings@example.com"
            onChange={(e) => setContactEmail(e.target.value)}
          />
        </Field>
      </div>

      <Field label="Booking note" hint={`${bookingNote.length}/${MAX_BOOKING_NOTE}`}>
        <textarea
          className="input"
          rows={3}
          value={bookingNote}
          maxLength={MAX_BOOKING_NOTE}
          placeholder="Available for club nights and festivals. Send dates, city and fee."
          onChange={(e) => setBookingNote(e.target.value)}
        />
      </Field>

      {/* ------------------------------------------------------------ links */}
      <div className="rounded-xl border border-edge p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-bold">
            <HeadingIcon icon="🔗" className="text-sm" />
            Links
          </h3>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={links.length >= MAX_LINKS}
            onClick={() => setLinks([...links, { label: "", url: "" }])}
          >
            + Add link
          </button>
        </div>
        <p className="mt-1 text-xs text-muted">
          Up to {MAX_LINKS} http(s) links — mixes, socials, a booking form. Invalid rows are dropped
          when you save.
        </p>
        <div className="mt-3 space-y-2">
          {links.length === 0 ? (
            <p className="text-xs italic text-muted">No links yet.</p>
          ) : (
            links.map((link, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <div className="w-40 shrink-0">
                  <input
                    className="input"
                    value={link.label}
                    maxLength={MAX_LABEL}
                    placeholder="Label"
                    aria-label={`Link ${i + 1} label`}
                    onChange={(e) => updateLink(i, { label: e.target.value })}
                  />
                </div>
                <div className="min-w-[12rem] flex-1">
                  <input
                    className="input"
                    value={link.url}
                    maxLength={MAX_URL}
                    placeholder="https://soundcloud.com/you"
                    aria-label={`Link ${i + 1} URL`}
                    onChange={(e) => updateLink(i, { url: e.target.value })}
                  />
                </div>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => setLinks(links.filter((_, idx) => idx !== i))}
                >
                  Remove
                </button>
              </div>
            ))
          )}
        </div>
      </div>

      {/* ------------------------------------------------------------ pages */}
      <div className="rounded-xl border border-edge p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-bold">
            <HeadingIcon icon="📄" className="text-sm" />
            Pages
          </h3>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={pages.length >= MAX_PAGES}
            onClick={() => setPages([...pages, { slug: "", title: "", body: "" }])}
          >
            + Add page
          </button>
        </div>
        <p className="mt-1 text-xs text-muted">
          Up to {MAX_PAGES} extra pages, each at <span className="font-mono">…/site/&lt;slug&gt;</span>.
          Leave the slug blank to derive it from the title.
        </p>
        <div className="mt-3 space-y-4">
          {pages.length === 0 ? (
            <p className="text-xs italic text-muted">Just the home page so far.</p>
          ) : (
            pages.map((page, i) => (
              <div key={i} className="rounded-lg border border-edge bg-raised/40 p-3">
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-[12rem] flex-1">
                    <Field label={`Page ${i + 1} title`}>
                      <input
                        className="input"
                        value={page.title}
                        maxLength={MAX_PAGE_TITLE}
                        placeholder="Mixes"
                        onChange={(e) => updatePage(i, { title: e.target.value })}
                      />
                    </Field>
                  </div>
                  <div className="w-44">
                    <Field label="Slug">
                      <input
                        className="input"
                        value={page.slug}
                        maxLength={48}
                        placeholder="mixes"
                        onChange={(e) => updatePage(i, { slug: e.target.value })}
                      />
                    </Field>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      className="btn btn-ghost"
                      disabled={i === 0}
                      onClick={() => movePage(i, -1)}
                      aria-label="Move page up"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      disabled={i === pages.length - 1}
                      onClick={() => movePage(i, 1)}
                      aria-label="Move page down"
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => setPages(pages.filter((_, idx) => idx !== i))}
                    >
                      Remove
                    </button>
                  </div>
                </div>
                {page.slug && !validPageSlug(page.slug) ? (
                  <p className="mt-1 text-xs text-muted">
                    “{page.slug}” is reserved or not URL-safe — the server will adjust it on save.
                  </p>
                ) : null}
                <textarea
                  className="input mt-3"
                  rows={6}
                  value={page.body}
                  maxLength={MAX_PAGE_BODY}
                  placeholder={"What this page is about…\n\nBlank lines separate paragraphs."}
                  onChange={(e) => updatePage(i, { body: e.target.value })}
                />
              </div>
            ))
          )}
        </div>
      </div>

      {/* ------------------------------------------------------------- reset */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-edge pt-4">
        <p className="text-xs text-muted">
          Resetting deletes the site and its pages. Your station, media and branding are untouched.
        </p>
        {confirmReset ? (
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="btn btn-danger"
              disabled={status === "saving"}
              onClick={async () => {
                await request("DELETE");
                setConfirmReset(false);
              }}
            >
              Yes, delete the site
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setConfirmReset(false)}
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => setConfirmReset(true)}
          >
            Reset site
          </button>
        )}
      </div>
    </div>
  );
}

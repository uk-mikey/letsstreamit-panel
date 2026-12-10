/**
 * Portable station packages — the database half.
 *
 * `exportBundle` reads a station's configuration and folds it into the versioned
 * document from src/lib/transfer-shared.ts; `planImport` diffs a package against
 * the station it would land on; `applyImport` writes the sections the operator
 * approved; `importAsNewStation` creates a station from a package on a panel that
 * has never seen it. `station_transfer_links` (migration 0025) is how one panel
 * hands a bundle to another: the owner mints a link, the other host pulls it.
 *
 * What a package never carries, on purpose:
 *   - audio/video files, listener history, recordings and follows (they
 *     are the station's *data*, and they belong to the machine they are on);
 *   - the port, source password and stream key (the receiving panel allocates
 *     its own, so no two hosts can end up fighting over one);
 *   - the relay password (it is derived from the receiving station's own
 *     source password again — see src/lib/relays.ts).
 * Secrets (webhook signing secrets, publishing tokens) are in the file only
 * when the operator explicitly exported them.
 */
import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { sha256 } from "./auth";
import { inviteCrew } from "./crew";
// The engine a package carries names a family, not a binary (transferEngineValue).
import { transferEngineValue } from "./engines";
import { db } from "./db";
import { assertPublicHttpUrl } from "./net-guard";
import { relayPassword } from "./relays";
import {
  mediaFiles,
  membershipTiers,
  playlistItems,
  playlists,
  rotationRules,
  shows,
  stationCrew,
  stationRelays,
  stationSitePages,
  stationSites,
  stationTransferLinks,
  stations,
  webhooks,
} from "./schema";
import { parseLinksJson } from "./site-shared";
import { panelLicenseActive, panelLicenseRefusal } from "./panel-license";
import { uniqueSlug } from "./slug";
import {
  allocatePort,
  isShoutcast,
  mediaDir,
  mountIssues,
  newSourcePassword,
  normalizeMount,
  stationDir,
} from "./streams";
import { getPortRange } from "./settings";
import { ensureIngest } from "./video";
import {
  MAX_BUNDLE_BYTES,
  buildBundle,
  buildPayload,
  diffImport,
  hasSecrets,
  matchTracks,
  parseBundle,
  sectionLabel,
  selectSections,
  type ExistingPayload,
  type ImportPlan,
  type MediaRef,
  type StationPayload,
  type TransferBundle,
  type TransferSection,
  type TransferSource,
} from "./transfer-shared";

// ---------------------------------------------------------------------------
// Reading a station
// ---------------------------------------------------------------------------

type StationRowFull = typeof stations.$inferSelect;

/**
 * Everything a package is built from. One station's rows, no joins across
 * stations, so an export can never leak a neighbour's configuration.
 */
export async function collectSource(station: StationRowFull): Promise<TransferSource> {
  const dbc = db();
  const [showRows, playlistRows, hookRows, relayRows, siteRows, pageRows, tierRows, crewRows] =
    await Promise.all([
      dbc
        .select({
          title: shows.title,
          description: shows.description,
          dayOfWeek: shows.dayOfWeek,
          startMinute: shows.startMinute,
          endMinute: shows.endMinute,
        })
        .from(shows)
        .where(eq(shows.stationId, station.id))
        .orderBy(asc(shows.dayOfWeek), asc(shows.startMinute)),
      dbc
        .select()
        .from(playlists)
        .where(eq(playlists.stationId, station.id))
        .orderBy(asc(playlists.createdAt)),
      dbc.select().from(webhooks).where(eq(webhooks.stationId, station.id)),
      dbc.select().from(stationRelays).where(eq(stationRelays.stationId, station.id)),
      dbc.select().from(stationSites).where(eq(stationSites.stationId, station.id)).limit(1),
      dbc
        .select()
        .from(stationSitePages)
        .where(eq(stationSitePages.stationId, station.id))
        .orderBy(asc(stationSitePages.position)),
      dbc.select().from(membershipTiers).where(eq(membershipTiers.stationId, station.id)),
      dbc.select({ email: stationCrew.email }).from(stationCrew).where(eq(stationCrew.stationId, station.id)),
    ]);

  const items = playlistRows.length
    ? await dbc
        .select({
          playlistId: playlistItems.playlistId,
          position: playlistItems.position,
          path: mediaFiles.path,
          title: mediaFiles.title,
          artist: mediaFiles.artist,
        })
        .from(playlistItems)
        .innerJoin(mediaFiles, eq(mediaFiles.id, playlistItems.mediaId))
        .where(
          inArray(
            playlistItems.playlistId,
            playlistRows.map((p) => p.id)
          )
        )
        .orderBy(asc(playlistItems.position))
    : [];

  const rotationRows = await dbc
    .select({
      playlist: playlists.name,
      weight: rotationRules.weight,
      startMinute: rotationRules.startMinute,
      endMinute: rotationRules.endMinute,
      alwaysOn: rotationRules.alwaysOn,
      queueWhole: rotationRules.queueWhole,
    })
    .from(rotationRules)
    .innerJoin(playlists, eq(playlists.id, rotationRules.playlistId))
    .where(eq(rotationRules.stationId, station.id));

  const tracksByPlaylist = new Map<string, { artist: string; title: string; path: string }[]>();
  for (const item of items) {
    const list = tracksByPlaylist.get(item.playlistId) ?? [];
    list.push({ artist: item.artist ?? "", title: item.title ?? "", path: item.path });
    tracksByPlaylist.set(item.playlistId, list);
  }

  const site = siteRows[0];
  return {
    station,
    shows: showRows,
    playlists: playlistRows.map((p) => ({ name: p.name, tracks: tracksByPlaylist.get(p.id) ?? [] })),
    rotation: rotationRows,
    webhooks: hookRows.map((h) => ({
      url: h.url,
      events: h.events,
      enabled: h.enabled,
      secret: h.secret,
    })),
    relays: relayRows.map((r) => ({
      name: r.name,
      host: r.host,
      port: r.port,
      mount: r.mount,
      password: r.password,
    })),
    website: site
      ? {
          enabled: site.enabled,
          headline: site.headline,
          intro: site.intro,
          about: site.about,
          genres: site.genres,
          contactEmail: site.contactEmail,
          bookingNote: site.bookingNote,
          showSchedule: site.showSchedule,
          showEpisodes: site.showEpisodes,
          showDownloads: site.showDownloads,
          links: parseLinksJson(site.links),
        }
      : null,
    sitePages: pageRows.map((p) => ({
      slug: p.slug,
      title: p.title,
      body: p.body,
      position: p.position,
    })),
    tiers: tierRows.map((t) => ({
      name: t.name,
      priceCents: t.priceCents,
      interval: t.interval,
      perks: t.perks,
      active: t.active,
    })),
    crew: crewRows.map((c) => ({ email: c.email, role: "dj" })),
  };
}

/** Load a station row, or null when the id is unknown. */
export async function stationById(id: string): Promise<StationRowFull | null> {
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  return rows[0] ?? null;
}

/**
 * Build the package document for a station. `panel` is the public origin the
 * package came from, recorded so the receiving operator can see where it was
 * exported (and fetch an update from the same place).
 */
export async function exportBundle(
  station: StationRowFull,
  opts: { includeSecrets?: boolean; panel?: string | null; now?: Date } = {}
): Promise<TransferBundle> {
  const source = await collectSource(station);
  return buildBundle(source, {
    includeSecrets: opts.includeSecrets === true,
    panel: opts.panel ?? null,
    now: opts.now,
  });
}

/** The station *as it is now*, in package shape — what a package diffs against. */
export async function currentPayload(station: StationRowFull): Promise<ExistingPayload> {
  return buildPayload(await collectSource(station), { includeSecrets: true });
}

/** This station's media library, in the shape the track matcher wants. */
export async function mediaRefs(stationId: string): Promise<MediaRef[]> {
  return await db()
    .select({
      id: mediaFiles.id,
      path: mediaFiles.path,
      title: mediaFiles.title,
      artist: mediaFiles.artist,
    })
    .from(mediaFiles)
    .where(eq(mediaFiles.stationId, stationId));
}

/** Public page addresses already taken by *other* stations on this panel. */
export async function takenSlugs(exceptStationId: string): Promise<string[]> {
  const rows = await db()
    .select({ slug: stations.slug })
    .from(stations)
    .where(and(ne(stations.id, exceptStationId), sql`${stations.slug} IS NOT NULL`));
  return rows.map((r) => r.slug).filter((s): s is string => !!s);
}

/**
 * The preview: what importing this package into this station would change.
 * Nothing is written — `applyImport` re-derives the same decisions.
 */
export async function planImport(
  station: StationRowFull,
  bundle: TransferBundle,
  opts: { sections?: TransferSection[] } = {}
): Promise<ImportPlan> {
  const [existing, media, taken] = await Promise.all([
    currentPayload(station),
    mediaRefs(station.id),
    takenSlugs(station.id),
  ]);
  const plan = diffImport(bundle, existing, { media, takenSlugs: taken });
  return opts.sections && opts.sections.length > 0 ? selectSections(plan, opts.sections) : plan;
}

// ---------------------------------------------------------------------------
// Applying a package
// ---------------------------------------------------------------------------

export type SectionOutcome = { section: TransferSection; label: string; added: number; updated: number; skipped: number };

export type ApplyResult =
  | { ok: true; outcomes: SectionOutcome[]; notes: string[]; restartRequired: boolean }
  | { ok: false; error: string };

/** Columns the station section writes. Host-specific values are absent by design. */
function configColumns(config: TransferBundle["payload"]["station"], timezone: string) {
  return {
    name: config.name,
    // What the package names is a family (transferEngineValue in
    // src/lib/engines.ts): both Icecast builds land on this host's Icecast 2,
    // both Shoutcast generations on its DNAS 2, and a video station on the
    // MediaMTX, SRS, Red5 Free, Red5 Pro or NGINX RTMP ingest named by the package.
    engine: transferEngineValue(config.engine, config.kind),
    kind: config.kind === "video" ? "video" : "audio",
    mount: config.mount,
    bitrate: config.bitrate,
    maxListeners: config.maxListeners,
    crossfade: config.crossfade,
    normalize: config.normalize,
    noRepeatMinutes: config.noRepeatMinutes,
    subscriberOnly: config.subscriberOnly,
    ladder: config.ladder,
    recordShows: config.recordShows,
    autodjEnabled: config.autodjEnabled,
    tagline: config.tagline,
    accent: config.accent,
    backgroundPreset: config.backgroundPreset,
    theme: config.theme,
    genre: config.genre,
    directoryOptIn: config.directoryOptIn,
    musesEnabled: config.musesEnabled,
    musesSkin: config.musesSkin,
    musesVolume: config.musesVolume,
    musesAutoplay: config.musesAutoplay,
    socialFacebook: config.socialFacebook,
    socialX: config.socialX,
    socialYoutube: config.socialYoutube,
    socialInstagram: config.socialInstagram,
    socialWebsite: config.socialWebsite,
    soundcloudUrl: config.soundcloudUrl,
    mixcloudUrl: config.mixcloudUrl,
    timezone,
  };
}

/**
 * Write the approved sections into a station. Runs in one transaction, so a
 * package that fails halfway cannot leave a station with half a schedule.
 *
 * Section rules worth knowing:
 *   - rows are matched on human keys (a show's weekday+time+title, a playlist's
 *     name, a page's slug), so re-importing an updated package updates rows
 *     instead of duplicating them;
 *   - a playlist imports the tracks this station's library actually has, and
 *     the count of tracks it could not match is reported, never guessed;
 *   - a schedule slot that would overlap an existing show is skipped with a
 *     note rather than silently double-booking a presenter;
 *   - crew entries become invites (src/lib/crew.ts), never access.
 */
export async function applyImport(
  station: StationRowFull,
  bundle: TransferBundle,
  opts: { sections: TransferSection[]; actor: { id: string; name: string } }
): Promise<ApplyResult> {
  const wanted = new Set(opts.sections);
  const payload = bundle.payload;
  const notes: string[] = [];
  const outcomes: SectionOutcome[] = [];
  const restartRequired =
    wanted.has("station") &&
    (payload.station.engine !== station.engine ||
      payload.station.kind !== station.kind ||
      payload.station.mount !== station.mount ||
      payload.station.bitrate !== station.bitrate ||
      payload.station.ladder !== station.ladder);

  const slug = payload.station.slug
    ? await resolveSlug(station.id, payload.station.slug)
    : station.slug;

  // Playlist material is resolved before the transaction so the matching is done
  // once, against a consistent media list.
  const media = await mediaRefs(station.id);
  const matched = matchTracks(
    payload.playlists.flatMap((pl) => pl.tracks),
    media
  );
  const mediaByTrack = new Map(matched.matches.map((m) => [`${m.track.path}|${m.track.artist}|${m.track.title}`, m.mediaId]));

  try {
    await db().transaction(async (tx) => {
      if (wanted.has("station")) {
        const columns = configColumns(payload.station, payload.timezone);
        // A video station and a Shoutcast station have no meaningful audio
        // mount; keep whatever the target already uses rather than writing an
        // Icecast path into an engine that cannot serve it.
        const mount =
          columns.kind === "video" || isShoutcast(columns.engine)
            ? station.mount
            : mountIssues(columns.mount)
              ? station.mount
              : normalizeMount(columns.mount);
        await tx
          .update(stations)
          .set({ ...columns, mount, slug })
          .where(eq(stations.id, station.id));
        outcomes.push({ section: "station", label: sectionLabel("station"), added: 0, updated: 1, skipped: 0 });
      }

      if (wanted.has("schedule")) {
        const existingShows = await tx
          .select({
            id: shows.id,
            title: shows.title,
            dayOfWeek: shows.dayOfWeek,
            startMinute: shows.startMinute,
            endMinute: shows.endMinute,
          })
          .from(shows)
          .where(eq(shows.stationId, station.id));
        const byKey = new Map(
          existingShows.map((s) => [`${s.dayOfWeek}:${s.startMinute}:${s.title.toLowerCase()}`, s])
        );
        const slots = existingShows.map((s) => ({
          dayOfWeek: s.dayOfWeek,
          startMinute: s.startMinute,
          endMinute: s.endMinute,
        }));
        let added = 0;
        let updated = 0;
        let skipped = 0;
        for (const show of payload.schedule) {
          const key = `${show.dayOfWeek}:${show.startMinute}:${show.title.toLowerCase()}`;
          const match = byKey.get(key);
          if (match) {
            if (match.endMinute !== show.endMinute) {
              await tx.update(shows).set({ endMinute: show.endMinute }).where(eq(shows.id, match.id));
              updated += 1;
            } else {
              skipped += 1;
            }
            continue;
          }
          if (existingShows.length + added >= 200) {
            skipped += 1;
            notes.push("The schedule is limited to 200 shows; the rest of the package's slots were not imported.");
            break;
          }
          const overlaps = slots.some(
            (s) =>
              s.dayOfWeek === show.dayOfWeek && s.startMinute < show.endMinute && show.startMinute < s.endMinute
          );
          if (overlaps) {
            skipped += 1;
            notes.push(
              `“${show.title}” was skipped: ${show.startMinute}-${show.endMinute} on day ${show.dayOfWeek} already has a show.`
            );
            continue;
          }
          await tx.insert(shows).values({
            stationId: station.id,
            userId: station.userId,
            title: show.title,
            description: show.description,
            dayOfWeek: show.dayOfWeek,
            startMinute: show.startMinute,
            endMinute: show.endMinute,
          });
          slots.push({ dayOfWeek: show.dayOfWeek, startMinute: show.startMinute, endMinute: show.endMinute });
          added += 1;
        }
        outcomes.push({ section: "schedule", label: sectionLabel("schedule"), added, updated, skipped });
      }

      if (wanted.has("playlists")) {
        const existingPlaylists = await tx
          .select({ id: playlists.id, name: playlists.name })
          .from(playlists)
          .where(eq(playlists.stationId, station.id));
        const byName = new Map(existingPlaylists.map((p) => [p.name.toLowerCase(), p.id]));
        let added = 0;
        let updated = 0;
        let unmatched = 0;
        for (const list of payload.playlists) {
          let playlistId = byName.get(list.name.toLowerCase());
          if (playlistId) {
            updated += 1;
          } else {
            const [row] = await tx
              .insert(playlists)
              .values({ stationId: station.id, name: list.name })
              .returning({ id: playlists.id });
            playlistId = row.id;
            byName.set(list.name.toLowerCase(), row.id);
            added += 1;
          }
          const wantedMedia = list.tracks
            .map((track) => mediaByTrack.get(`${track.path}|${track.artist}|${track.title}`))
            .filter((id): id is string => !!id);
          if (wantedMedia.length !== list.tracks.length) unmatched += list.tracks.length - wantedMedia.length;
          // An imported playlist describes a whole track list: entries the
          // package does not contain are removed, so a re-import mirrors the
          // source rather than accumulating whatever was there before.
          await tx.delete(playlistItems).where(eq(playlistItems.playlistId, playlistId));
          if (wantedMedia.length > 0) {
            await tx.insert(playlistItems).values(
              wantedMedia.map((mediaId, index) => ({ playlistId: playlistId!, mediaId, position: index }))
            );
          }
        }
        if (unmatched > 0)
          notes.push(
            `${unmatched} playlist track(s) are not in this station's library yet; add them and re-import to complete those playlists.`
          );
        outcomes.push({ section: "playlists", label: sectionLabel("playlists"), added, updated, skipped: 0 });
      }

      if (wanted.has("rotation")) {
        const playlistRows = await tx
          .select({ id: playlists.id, name: playlists.name })
          .from(playlists)
          .where(eq(playlists.stationId, station.id));
        const byName = new Map(playlistRows.map((p) => [p.name.toLowerCase(), p.id]));
        const existing = await tx
          .select({
            id: rotationRules.id,
            playlist: playlists.name,
            weight: rotationRules.weight,
            startMinute: rotationRules.startMinute,
            endMinute: rotationRules.endMinute,
            alwaysOn: rotationRules.alwaysOn,
            queueWhole: rotationRules.queueWhole,
          })
          .from(rotationRules)
          .innerJoin(playlists, eq(playlists.id, rotationRules.playlistId))
          .where(eq(rotationRules.stationId, station.id));
        const byKey = new Map(
          existing.map((r) => [`${r.playlist.toLowerCase()}:${r.startMinute}:${r.endMinute}`, r])
        );
        let added = 0;
        let updated = 0;
        let skipped = 0;
        for (const rule of payload.rotation) {
          const playlistId = byName.get(rule.playlist.toLowerCase());
          if (!playlistId) {
            skipped += 1;
            notes.push(`Rotation for “${rule.playlist}” was skipped: that playlist is not on this station.`);
            continue;
          }
          const key = `${rule.playlist.toLowerCase()}:${rule.startMinute}:${rule.endMinute}`;
          const match = byKey.get(key);
          const alwaysOn = rule.alwaysOn === true;
          const queueWhole = rule.queueWhole === true;
          if (match) {
            // The new options ride along with the weight: a rule that is already
            // here and has gained (or lost) "always on" or "play it all" is the
            // same rule, not a second one.
            if (match.weight !== rule.weight || match.alwaysOn !== alwaysOn || match.queueWhole !== queueWhole) {
              await tx
                .update(rotationRules)
                .set({ weight: rule.weight, alwaysOn, queueWhole })
                .where(eq(rotationRules.id, match.id));
              updated += 1;
            } else skipped += 1;
            continue;
          }
          await tx.insert(rotationRules).values({
            stationId: station.id,
            playlistId,
            weight: rule.weight,
            alwaysOn,
            queueWhole,
            startMinute: rule.startMinute,
            endMinute: rule.endMinute,
          });
          added += 1;
        }
        outcomes.push({ section: "rotation", label: sectionLabel("rotation"), added, updated, skipped });
      }

      if (wanted.has("webhooks")) {
        const existing = await tx
          .select({ id: webhooks.id, url: webhooks.url, events: webhooks.events, enabled: webhooks.enabled, secret: webhooks.secret })
          .from(webhooks)
          .where(eq(webhooks.stationId, station.id));
        const byKey = new Map(existing.map((h) => [`${h.url}|${h.events}`, h]));
        let added = 0;
        let updated = 0;
        let skipped = 0;
        for (const hook of payload.webhooks) {
          const match = byKey.get(`${hook.url}|${hook.events}`);
          if (match) {
            const patch: { enabled: boolean; secret?: string } = { enabled: hook.enabled };
            // Only a package exported *with* secrets may replace a signing
            // secret; one without them must not blank the stored value.
            if (typeof hook.secret === "string") patch.secret = hook.secret;
            if (match.enabled === hook.enabled && (patch.secret === undefined || patch.secret === match.secret)) {
              skipped += 1;
              continue;
            }
            await tx.update(webhooks).set(patch).where(eq(webhooks.id, match.id));
            updated += 1;
            continue;
          }
          if (existing.length + added >= 40) {
            skipped += 1;
            continue;
          }
          await tx.insert(webhooks).values({
            stationId: station.id,
            url: hook.url,
            events: hook.events,
            enabled: hook.enabled,
            secret: typeof hook.secret === "string" ? hook.secret : null,
          });
          added += 1;
        }
        outcomes.push({ section: "webhooks", label: sectionLabel("webhooks"), added, updated, skipped });
      }

      if (wanted.has("relays")) {
        const existing = await tx
          .select({ id: stationRelays.id, host: stationRelays.host, port: stationRelays.port, mount: stationRelays.mount })
          .from(stationRelays)
          .where(eq(stationRelays.stationId, station.id));
        const keys = new Set(existing.map((r) => `${r.host.toLowerCase()}:${r.port}${r.mount}`));
        let added = 0;
        let skipped = 0;
        for (const relay of payload.relays) {
          const key = `${relay.host.toLowerCase()}:${relay.port}${relay.mount}`;
          if (keys.has(key)) {
            skipped += 1;
            continue;
          }
          await tx.insert(stationRelays).values({
            stationId: station.id,
            name: relay.name,
            host: relay.host,
            port: relay.port,
            mount: relay.mount,
            // The relay password is derived from *this* station, never copied:
            // a package from another host would otherwise carry a credential
            // that does not match this panel's Icecast relay user.
            password: relayPassword(station),
          });
          keys.add(key);
          added += 1;
        }
        outcomes.push({ section: "relays", label: sectionLabel("relays"), added, updated: 0, skipped });
      }

      if (wanted.has("website") && payload.website) {
        const site = payload.website;
        const values = {
          enabled: site.enabled,
          headline: site.headline,
          intro: site.intro,
          about: site.about,
          genres: site.genres,
          contactEmail: site.contactEmail,
          bookingNote: site.bookingNote,
          showSchedule: site.showSchedule,
          showEpisodes: site.showEpisodes,
          showDownloads: site.showDownloads,
          links: JSON.stringify(site.links),
          updatedAt: new Date(),
          updatedBy: opts.actor.id,
        };
        const existing = await tx
          .select({ id: stationSites.id })
          .from(stationSites)
          .where(eq(stationSites.stationId, station.id))
          .limit(1);
        if (existing[0]) {
          await tx.update(stationSites).set(values).where(eq(stationSites.id, existing[0].id));
          outcomes.push({ section: "website", label: sectionLabel("website"), added: 0, updated: 1, skipped: 0 });
        } else {
          await tx.insert(stationSites).values({ stationId: station.id, ...values });
          outcomes.push({ section: "website", label: sectionLabel("website"), added: 1, updated: 0, skipped: 0 });
        }
      }

      if (wanted.has("sitePages")) {
        let added = 0;
        let updated = 0;
        for (const page of payload.sitePages) {
          const existing = await tx
            .select({ id: stationSitePages.id })
            .from(stationSitePages)
            .where(
              and(eq(stationSitePages.stationId, station.id), eq(stationSitePages.slug, page.slug))
            )
            .limit(1);
          if (existing[0]) {
            await tx
              .update(stationSitePages)
              .set({ title: page.title, body: page.body, position: page.position, updatedAt: new Date() })
              .where(eq(stationSitePages.id, existing[0].id));
            updated += 1;
          } else {
            await tx.insert(stationSitePages).values({
              stationId: station.id,
              slug: page.slug,
              title: page.title,
              body: page.body,
              position: page.position,
            });
            added += 1;
          }
        }
        outcomes.push({ section: "sitePages", label: sectionLabel("sitePages"), added, updated, skipped: 0 });
      }

      if (wanted.has("tiers")) {
        const existing = await tx
          .select({ id: membershipTiers.id, name: membershipTiers.name })
          .from(membershipTiers)
          .where(eq(membershipTiers.stationId, station.id));
        const names = new Set(existing.map((t) => t.name.toLowerCase()));
        let added = 0;
        let skipped = 0;
        for (const tier of payload.tiers) {
          if (names.has(tier.name.toLowerCase())) {
            skipped += 1;
            continue;
          }
          await tx.insert(membershipTiers).values({
            stationId: station.id,
            name: tier.name,
            priceCents: tier.priceCents,
            interval: tier.interval,
            perks: tier.perks,
            active: tier.active,
          });
          names.add(tier.name.toLowerCase());
          added += 1;
        }
        outcomes.push({ section: "tiers", label: sectionLabel("tiers"), added, updated: 0, skipped });
      }

      const record = outcomes
        .map((o) => `${o.section}: +${o.added} ~${o.updated} =${o.skipped}`)
        .join(", ");
      await tx.execute(sql`
        INSERT INTO station_audit (station_id, actor_id, actor_name, action, detail)
        VALUES (
          ${station.id},
          ${opts.actor.id},
          ${opts.actor.name || "Owner"},
          'transfer.import',
          ${`Imported a station package (${record || "no sections"}).`}
        )
      `);
    });
  } catch (err) {
    console.error("[transfer] import failed:", err);
    return { ok: false, error: `The import could not be applied: ${(err as Error).message}` };
  }

  // Crew invites run outside the transaction: inviteCrew handles accounts that
  // already exist and hands back one-time links for the rest.
  if (wanted.has("crew") && payload.crew.length > 0) {
    let added = 0;
    let skipped = 0;
    for (const person of payload.crew) {
      const result = await inviteCrew({
        stationId: station.id,
        email: person.email,
        invitedBy: opts.actor.id,
      });
      if (result.ok) added += 1;
      else {
        skipped += 1;
        notes.push(`${person.email}: ${result.error}`);
      }
    }
    outcomes.push({ section: "crew", label: sectionLabel("crew"), added, updated: 0, skipped });
  }

  if (payload.playlists.length > 0 && media.length === 0)
    notes.push("This station has no media yet, so the imported playlists are empty until tracks are uploaded.");
  if (restartRequired)
    notes.push("Encoding settings changed — restart the station (or AutoDJ) so the new engine config takes effect.");

  return { ok: true, outcomes, notes, restartRequired };
}

/** A slug that is free on this panel, keeping the station's own if it still is. */
async function resolveSlug(stationId: string, desired: string): Promise<string | null> {
  const taken = await takenSlugs(stationId);
  if (!taken.map((s) => s.toLowerCase()).includes(desired.toLowerCase())) return desired;
  return uniqueSlug(desired, stationId);
}

/**
 * Create a station from a package on a panel that has never hosted it: this is
 * the "import onto another host" path. The receiving panel allocates its own
 * port, source password, stream key and page address, then applies every other
 * section to the new station.
 */
export async function importAsNewStation(
  bundle: TransferBundle,
  opts: {
    userId: string;
    actor: { id: string; name: string };
    sections: TransferSection[];
  }
): Promise<
  | { ok: true; station: StationRowFull; outcome: ApplyResult; notes: string[] }
  | { ok: false; error: string; code?: "license_required" }
> {
  // Importing a package creates a station, so it is blocked while the panel is
  // locked just like every other creation path.
  if (!(await panelLicenseActive())) return { ok: false, ...panelLicenseRefusal() };

  const config = bundle.payload.station;
  const kind = config.kind === "video" ? "video" : "audio";
  // The package names an engine family, and this is the one line that turns it
  // back into an id this host stores: Shoutcast stays Shoutcast (its DNAS 2),
  // Icecast — including a bundle written by a KH station — becomes this host's
  // Icecast 2, and a video station its named ingest (transferEngineValue in
  // src/lib/engines.ts).
  const engine = transferEngineValue(config.engine, kind);
  const mount =
    kind === "video" || isShoutcast(engine)
      ? "/"
      : mountIssues(config.mount)
        ? "/stream"
        : normalizeMount(config.mount);

  let created: StationRowFull;
  try {
    const { min, max } = await getPortRange();
    const port = await allocatePort(min, max);
    const slug = config.slug ? await uniqueSlug(config.slug) : await uniqueSlug(config.name);
    const [row] = await db()
      .insert(stations)
      .values({
        userId: opts.userId,
        // The paper's values, except for the host-specific ones the receiving
        // panel just allocated: port, source password, page address, slug.
        ...configColumns({ ...config, engine, kind, mount }, bundle.payload.timezone),
        port,
        sourcePassword: newSourcePassword(),
        slug,
        // Tokens travel only in a package exported with secrets; otherwise the
        // new station starts with none, exactly like a hand-made one.
        ...(typeof config.soundcloudToken === "string" ? { soundcloudToken: config.soundcloudToken } : {}),
        ...(typeof config.mixcloudToken === "string" ? { mixcloudToken: config.mixcloudToken } : {}),
      })
      .returning();
    created = row;
    mediaDir(row.id);
    stationDir(row.id);
    if (kind === "video") await ensureIngest(engine);
  } catch (err) {
    console.error("[transfer] import as new station failed:", err);
    return { ok: false, error: `The station could not be created: ${(err as Error).message}` };
  }

  const rest = opts.sections.filter((section) => section !== "station");
  const outcome: ApplyResult =
    rest.length > 0
      ? await applyImport(created, bundle, { sections: rest, actor: opts.actor })
      : { ok: true, outcomes: [], notes: [], restartRequired: false };
  const notes = outcome.ok ? outcome.notes : [outcome.error];
  const fresh = (await stationById(created.id)) ?? created;
  return { ok: true, station: fresh, outcome, notes };
}

// ---------------------------------------------------------------------------
// Publish links (cross-publishing to another panel)
// ---------------------------------------------------------------------------

export type PublishLinkView = {
  id: string;
  label: string;
  includeSecrets: boolean;
  createdAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  useCount: number;
  url: string;
};

/** How long a freshly minted link lives. `0` means it does not expire. */
export const LINK_EXPIRY_DAYS = [7, 30, 90, 0];

function linkUrl(token: string, panel: string | null): string {
  const path = `/api/transfer/${token}`;
  if (!panel) return path;
  return `${panel.replace(/\/+$/, "")}${path}`;
}

/**
 * Mint a publish link: the token is shown once and stored hashed, so a database
 * dump cannot be replayed into somebody else's import dialog.
 */
export async function createTransferLink(input: {
  stationId: string;
  userId: string;
  label: string;
  includeSecrets: boolean;
  expiresInDays: number;
  panel: string | null;
}): Promise<{ id: string; token: string; url: string; expiresAt: Date | null }> {
  const token = randomBytes(24).toString("base64url");
  const expiresAt =
    input.expiresInDays > 0 ? new Date(Date.now() + input.expiresInDays * 86_400_000) : null;
  const [row] = await db()
    .insert(stationTransferLinks)
    .values({
      stationId: input.stationId,
      tokenHash: sha256(token),
      label: input.label.slice(0, 80) || "Publish link",
      includeSecrets: input.includeSecrets,
      createdBy: input.userId,
      expiresAt,
    })
    .returning({ id: stationTransferLinks.id });
  return { id: row.id, token, url: linkUrl(token, input.panel), expiresAt };
}

export async function listTransferLinks(stationId: string, panel: string | null): Promise<PublishLinkView[]> {
  const rows = await db()
    .select()
    .from(stationTransferLinks)
    .where(eq(stationTransferLinks.stationId, stationId))
    .orderBy(desc(stationTransferLinks.createdAt));
  return rows.map((row) => ({
    id: row.id,
    label: row.label,
    includeSecrets: row.includeSecrets,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    lastUsedAt: row.lastUsedAt,
    useCount: row.useCount,
    // The token itself is not recoverable; the URL shown in the UI is built by
    // the client from the value returned at creation time.
    url: panel ? `${panel.replace(/\/+$/, "")}/api/transfer/<token>` : "/api/transfer/<token>",
  }));
}

export async function revokeTransferLink(stationId: string, id: string): Promise<boolean> {
  const rows = await db()
    .update(stationTransferLinks)
    .set({ revokedAt: new Date() })
    .where(and(eq(stationTransferLinks.id, id), eq(stationTransferLinks.stationId, stationId)))
    .returning({ id: stationTransferLinks.id });
  return rows.length > 0;
}

/**
 * Resolve a publish token to the station's package — the endpoint another panel
 * fetches. An unknown, revoked or expired token is indistinguishable from a
 * missing one (404), so the endpoint cannot be used to probe for stations.
 */
export async function readPublishedBundle(token: string): Promise<
  | { ok: true; bundle: TransferBundle; stationName: string; linkId: string }
  | { ok: false; status: number; error: string }
> {
  const raw = token.trim();
  if (!raw || raw.length > 200) return { ok: false, status: 404, error: "Unknown publish link." };
  const rows = await db()
    .select()
    .from(stationTransferLinks)
    .where(eq(stationTransferLinks.tokenHash, sha256(raw)))
    .limit(1);
  const link = rows[0];
  if (!link || link.revokedAt) return { ok: false, status: 404, error: "Unknown publish link." };
  if (link.expiresAt && link.expiresAt.getTime() <= Date.now())
    return { ok: false, status: 404, error: "This publish link has expired." };

  const station = await stationById(link.stationId);
  if (!station) return { ok: false, status: 404, error: "That station no longer exists." };

  const bundle = await exportBundle(station, { includeSecrets: link.includeSecrets });
  await db()
    .update(stationTransferLinks)
    .set({ lastUsedAt: new Date(), useCount: sql`${stationTransferLinks.useCount} + 1` })
    .where(eq(stationTransferLinks.id, link.id));
  return { ok: true, bundle, stationName: station.name, linkId: link.id };
}

/** Fetch a package from another panel's publish link. */
export async function pullBundle(url: string): Promise<
  { ok: true; bundle: TransferBundle; warnings: string[] } | { ok: false; error: string }
> {
  const checked = await assertPublicHttpUrl(url);
  if (!checked.ok) {
    return {
      ok: false,
      error:
        checked.code === "parse"
          ? "Enter the full publish URL from the other panel, e.g. https://other-host/api/transfer/…"
          : checked.error,
    };
  }
  let res: Response;
  try {
    res = await fetch(checked.value, {
      headers: { accept: "application/json" },
      // A redirect could point at a private address the guard just cleared.
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return { ok: false, error: "The other panel could not be reached (or the link redirected). Check the URL and that it is online." };
  }
  if (!res.ok) {
    return {
      ok: false,
      error:
        res.status === 404
          ? "That publish link does not exist on the other panel (or it was revoked)."
          : `The other panel answered ${res.status} instead of a package.`,
    };
  }
  const text = await res.text();
  if (text.length > MAX_BUNDLE_BYTES)
    return { ok: false, error: "The package at that URL is larger than this panel accepts." };
  const parsed = parseBundle(text);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  if (parsed.bundle.source.panel && parsed.bundle.source.panel !== checked.value.origin)
    return { ok: false, error: "That link returned a package claiming a different source panel — refusing it." };
  return { ok: true, bundle: parsed.bundle, warnings: parsed.warnings };
}

/** A one-line summary of a payload for the audit trail and the UI. */
export function payloadSummary(payload: StationPayload): string {
  const parts = [
    payload.schedule.length ? `${payload.schedule.length} shows` : "",
    payload.playlists.length ? `${payload.playlists.length} playlists` : "",
    payload.webhooks.length ? `${payload.webhooks.length} webhooks` : "",
    payload.relays.length ? `${payload.relays.length} relays` : "",
    payload.sitePages.length ? `${payload.sitePages.length} pages` : "",
    payload.tiers.length ? `${payload.tiers.length} tiers` : "",
    payload.crew.length ? `${payload.crew.length} crew` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "station settings only";
}

/** True when the package carries secrets — used to warn before publishing. */
export function bundleHasSecrets(bundle: TransferBundle): boolean {
  return hasSecrets(bundle.payload);
}

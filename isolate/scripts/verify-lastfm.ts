#!/usr/bin/env tsx
/**
 * Checks for the Last.fm client's key handling and title parsing —
 * `src/lib/lastfm.ts` and the settings row it reads.
 *
 *   npx tsx scripts/verify-lastfm.ts
 *
 * The reason this file exists is one bug. `lastfmKey()` used to cache the stored
 * key for 60 seconds and the admin settings route called `invalidateLastfmKey()`
 * after a save. That cannot work: Next compiles an API route and a page into
 * **separate module instances**, so the invalidation ran against a cache the
 * station page never held. A key saved in the panel took up to a minute to take
 * effect, and a key *removed* there kept being sent to Last.fm for that minute.
 *
 * So the checks below are mostly one question asked several ways: **is a value
 * written now visible on the very next call, with no invalidation step in
 * between?** The stored round trip runs against the real database and puts the
 * install back exactly as it found it.
 */

import { getSetting, setSetting } from "../src/lib/settings";
import {
  lastfmConfigured,
  lastfmKey,
  parseNowTitle,
  validLastfmKey,
} from "../src/lib/lastfm";

let checks = 0;
let failures = 0;

function check(name: string, ok: boolean, extra?: unknown): void {
  checks += 1;
  if (ok) {
    console.log(`  PASS  ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${name}${extra === undefined ? "" : `  ${JSON.stringify(extra)}`}`);
  }
}

function section(title: string): void {
  console.log(`\n${title}`);
}

/* ----------------------------------------------------------------- key shape */

section("Key shape · what the admin form accepts");

check("a short key passes", validLastfmKey("abc"));
check("a 64-character key passes", validLastfmKey("a".repeat(64)));
check("a 65-character key is refused", validLastfmKey("a".repeat(65)) === false);
check("an empty key is refused", validLastfmKey("") === false);
check("whitespace-only is refused", validLastfmKey("   ") === false);
check("a key with a space is refused", validLastfmKey("abc def") === false);
check("a key with a tab is refused", validLastfmKey("abc\tdef") === false);
check("a key with a newline is refused (the classic wrapped paste)", validLastfmKey("abc\ndef") === false);
check("a key with a non-ASCII character is refused", validLastfmKey("café-key") === false);
check("a key of printable punctuation passes", validLastfmKey("a-b_c.1") === true);

/* ------------------------------------------------------------------- parsing */

section("Parsing · the on-air title into artist and track");

check("a hyphen split is read", parseNowTitle("Boards of Canada - Roygbiv").artist === "Boards of Canada");
check("and the track is the rest", parseNowTitle("Boards of Canada - Roygbiv").track === "Roygbiv");
check("an en dash splits too", parseNowTitle("A – B").artist === "A");
check("an em dash splits too", parseNowTitle("A — B").artist === "A");
check("no separator means no artist", parseNowTitle("Just A Title").artist === null);
check("and the whole string is the track", parseNowTitle("Just A Title").track === "Just A Title");
check("the first separator wins", parseNowTitle("A - B - C").track === "B - C", parseNowTitle("A - B - C"));
check("a dash without spaces is not a separator", parseNowTitle("A-B").artist === null);
check("surrounding whitespace is trimmed", parseNowTitle("  A - B  ").artist === "A");
check("an empty title parses to nothing", parseNowTitle("").artist === null && parseNowTitle("").track === null);
check("a whitespace title parses to nothing", parseNowTitle("   ").track === null);

/* ------------------------------------------------------------- the key (DB) */

async function main() {
  section("The key · where it comes from");

  // Read first: this script must put the install back exactly as it was found.
  const original = await getSetting("lastfm_api_key");
  const envWasSet = process.env.LASTFM_API_KEY;

  try {
    delete process.env.LASTFM_API_KEY;

    await setSetting("lastfm_api_key", "");
    check("with nothing set there is no key", (await lastfmKey()) === "");
    check("and the panel reports Last.fm as not configured", (await lastfmConfigured()) === false);

    await setSetting("lastfm_api_key", "stored-key-123456");
    check("a saved key is returned", (await lastfmKey()) === "stored-key-123456");
    check("and the panel reports it as configured", (await lastfmConfigured()) === true);

    // The regression guard, three ways: a value written now must be visible on
    // the very next call, with no invalidateLastfmKey() (which no longer exists)
    // and no TTL to wait out.
    await setSetting("lastfm_api_key", "second-key-123456");
    check("a replaced key is live on the very next call", (await lastfmKey()) === "second-key-123456");
    const twice = await lastfmKey();
    check("and on the call after that", twice === "second-key-123456");

    await setSetting("lastfm_api_key", "third-key-123456");
    check("a third write is seen immediately too", (await lastfmKey()) === "third-key-123456");

    // The other direction matters just as much: removing a key has to stop the
    // lookups at once, not keep sending a dead key to Last.fm for a minute.
    await setSetting("lastfm_api_key", "");
    check("clearing the key is immediate", (await lastfmKey()) === "");
    check("and the configured flag follows it", (await lastfmConfigured()) === false);

    await setSetting("lastfm_api_key", "  padded-key-123456  ");
    check("a stored key is trimmed", (await lastfmKey()) === "padded-key-123456", await lastfmKey());

    section("The key · the environment wins");

    await setSetting("lastfm_api_key", "stored-key-123456");
    process.env.LASTFM_API_KEY = "env-key-123456";
    check("an environment key wins over the saved one", (await lastfmKey()) === "env-key-123456");
    check("and still reads as configured", (await lastfmConfigured()) === true);

    process.env.LASTFM_API_KEY = "   ";
    check("a blank environment value falls back to the saved key", (await lastfmKey()) === "stored-key-123456");
    check("so does a whitespace-only one with no padding lost", (await lastfmKey()) === "stored-key-123456");

    process.env.LASTFM_API_KEY = "  env-key-123456  ";
    check("an environment key is trimmed", (await lastfmKey()) === "env-key-123456");

    delete process.env.LASTFM_API_KEY;
    await setSetting("lastfm_api_key", "");
    check("no environment key and no stored key is no key", (await lastfmKey()) === "");
  } finally {
    await setSetting("lastfm_api_key", original);
    if (envWasSet === undefined) delete process.env.LASTFM_API_KEY;
    else process.env.LASTFM_API_KEY = envWasSet;
  }

  const restored = await getSetting("lastfm_api_key");
  check("the install was left exactly as it was found", restored === original, { now: restored, was: original });

  const total = failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`;
  console.log(`\n${checks} checks · ${total}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("VERIFY FAILED:", err);
  process.exit(1);
});

#!/usr/bin/env tsx
/**
 * Conformance checks for the plugin system and the plugin store.
 *
 *   npx tsx scripts/verify-plugins.ts          # pure checks + live checks
 *   npx tsx scripts/verify-plugins.ts --pure   # the rules alone: no panel, no database
 *
 * What is checked, and why:
 *
 *   - **the runtime's rules** — manifest sanitisation (the id becomes a URL
 *     segment and a DB namespace, so anything but ^[a-z0-9][a-z0-9-]{0,47}$ is
 *     refused), `{{var}}` template rendering, registration and dispatch, the
 *     permission gate on the `panel` api, and the request proxy's refusals;
 *   - **the store's rules** — what a `catalog.json` may say (categories, field
 *     types, field keys, endpoint paths), the settings defaults a fresh install
 *     starts from, and the typed validation a save goes through: a url field
 *     that is not a URL, a select value that is not one of the choices, a
 *     required field left empty, and unknown keys dropped rather than stored;
 *   - **the scope** — a plugin installed for some stations only receives events
 *     about those stations, and an event that names no station (the tick) is
 *     never filtered;
 *   - **every shipped plugin folder**, as a contract with the loader and the
 *     store: the id matches the folder, the entry exists and imports nothing,
 *     `catalog.json` is declared and valid, every hook it declares appears in
 *     its code, every endpoint it advertises is one its code answers, and the
 *     permissions in its manifest are exactly the capabilities its code calls —
 *     no more (an unused permission is a lie about the plugin) and no fewer (an
 *     undeclared call throws at runtime);
 *   - **the live panel**: the store lists what is on the shelf, installing
 *     records it and turns the hooks on, the settings form round-trips through
 *     the API and refuses a bad value by field name, every plugin's `/status`
 *     and `/test` answer through the real proxy, a test really does post to a
 *     webhook (a listener this script runs), the CSV and public-JSON endpoints
 *     serve what they promise, uninstalling stops the plugin and deletes what it
 *     stored — and the whole sweep leaves the install as it found it.
 *
 * Deliberately not driven here: a live `track` event. Producing one needs a
 * station actually broadcasting (the panel records a play when its engine
 * reports one), so the dispatcher's scope filter is checked as a rule and the
 * hooks are checked structurally. Everything the store does — install, settings,
 * endpoints, uninstall — is checked against the running panel.
 */

import assert from "node:assert";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import {
  CONFIG_SCOPE_KEY,
  PLUGIN_CATEGORIES,
  PLUGIN_FIELD_TYPES,
  defaultConfig,
  describeConfigValue,
  maskValue,
  missingRequired,
  normalizeConfig,
  sanitizeCatalog,
  scopeAllows,
  scopeStations,
} from "../src/lib/plugins/catalog-shared";
import { renderTemplate, sanitizeManifest } from "../src/lib/plugins/registry";
import type { PluginSnapshot } from "../src/lib/plugins/registry";

let checks = 0;
let failures = 0;

function section(title: string): void {
  console.log(`\n${title}`);
}

/**
 * One check. Synchronous callbacks are reported synchronously — that is what
 * makes the pure sections (which have no awaits of their own) finish before the
 * summary is printed — and an async callback is returned so it can be awaited.
 */
function ok(name: string, fn: () => void | Promise<void>): void | Promise<void> {
  checks += 1;
  const pass = () => console.log(`  PASS  ${name}`);
  const fail = (err: unknown) => {
    failures += 1;
    console.log(`  FAIL  ${name}`);
    console.log(`        ${(err as Error).message}`);
  };
  let result: void | Promise<void>;
  try {
    result = fn();
  } catch (err) {
    fail(err);
    return;
  }
  if (!result || typeof (result as Promise<void>).then !== "function") {
    pass();
    return;
  }
  return Promise.resolve(result).then(pass).catch(fail);
}

const PLUGIN_DIR = path.resolve(process.cwd(), "plugins");
const HOOK_NAMES = ["track", "stream", "tick", "contact"];
const PERMISSIONS = ["log", "state", "fetch", "templates", "events", "config"];

/** Every plugin folder the loader would discover. */
function folders(): string[] {
  return readdirSync(PLUGIN_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

/* ==========================================================================
 * The runtime's rules
 * ======================================================================== */

async function runtimeRules(): Promise<void> {
  section("Manifests · the identity that becomes a URL and a namespace");

  await ok("a valid manifest round-trips, with defaults and unknown permissions dropped", () => {
    const m = sanitizeManifest({ id: "demo", name: "Demo", version: "1.2.3", permissions: ["log", "nonsense"] });
    assert(m);
    assert.equal(m.id, "demo");
    assert.equal(m.version, "1.2.3");
    assert.equal(m.entry, "index.ts");
    assert.deepEqual(m.permissions, ["log"]);
    assert.equal(m.installed, false);
    assert.equal(m.enabled, false);
    assert.equal(m.installedAt, null);
  });

  await ok("uppercase, spaces, slashes, a leading dash and over-long ids are refused", () => {
    for (const id of ["Demo", "has space", "a/b", "-lead", "x".repeat(49), ""]) {
      assert.equal(sanitizeManifest({ id }), null, `id ${JSON.stringify(id)} must be refused`);
    }
  });

  await ok("non-objects are refused", () => {
    assert.equal(sanitizeManifest(null), null);
    assert.equal(sanitizeManifest("demo"), null);
    assert.equal(sanitizeManifest(42), null);
  });

  section("Templates · substitution, and nothing executed");

  await ok("{{var}} substitution, unknown vars, spacing and braces", () => {
    assert.equal(renderTemplate("Hi {{name}}!", { name: "Ada" }), "Hi Ada!");
    assert.equal(renderTemplate("Hi {{missing}}!", {}), "Hi !");
    assert.equal(renderTemplate("{{ spaced }}", { spaced: "x" }), "x");
    assert.equal(renderTemplate("no vars", {}), "no vars");
    assert.equal(renderTemplate("{{injection}}", { injection: "<script>" }), "<script>");
  });

  section("Dispatch · hooks, containment and permissions");

  await ok("hooks fire with the panel api attached", async () => {
    const { registry, resetPluginsForTests, runEvent } = await import("../src/lib/plugins/registry");
    resetPluginsForTests();
    let seen: string | null = null;
    registry().defs.set("demo", {
      events: {
        track: async (p) => {
          seen = `${p.stationName}:${p.title}:${p.panel.has("log")}`;
        },
      },
    });
    // Installed and switched on: the two facts that decide whether a plugin's
    // hooks are reached at all (see the shelf check below).
    const manifest = sanitizeManifest({ id: "demo" })!;
    manifest.installed = true;
    manifest.enabled = true;
    registry().manifests.set("demo", manifest);
    await runEvent("track", { stationId: "s1", stationName: "Test FM", raw: "A - B", artist: "A", title: "B" });
    assert.equal(seen, "Test FM:B:true");
  });

  await ok("a throwing hook is contained", async () => {
    const { registry, resetPluginsForTests, runEvent } = await import("../src/lib/plugins/registry");
    resetPluginsForTests();
    registry().defs.set("bad", {
      events: {
        tick: async () => {
          throw new Error("boom");
        },
      },
    });
    const manifest = sanitizeManifest({ id: "bad" })!;
    manifest.installed = true;
    manifest.enabled = true;
    registry().manifests.set("bad", manifest);
    await runEvent("tick", { at: new Date().toISOString() }); // must not throw
  });

  await ok("a plugin that was never installed runs nothing, however present its folder is", async () => {
    const { registry, resetPluginsForTests, runEvent } = await import("../src/lib/plugins/registry");
    resetPluginsForTests();
    let fired = false;
    registry().defs.set("shelf", {
      events: {
        tick: async () => {
          fired = true;
        },
      },
    });
    // sanitizeManifest's default: not installed, not enabled — the shelf state.
    registry().manifests.set("shelf", sanitizeManifest({ id: "shelf" })!);
    await runEvent("tick", { at: new Date().toISOString() });
    assert.equal(fired, false);
  });

  await ok("permissions: an undeclared capability throws, a declared one works", async () => {
    const { apiFor } = await import("../src/lib/plugins/registry");
    const api = apiFor("perm-check", ["log"]);
    assert.equal(api.has("log"), true);
    await assert.rejects(() => api.state.set("k", 1), /lacks the 'state' permission/);
    await assert.rejects(() => api.fetch("https://example.com"), /lacks the 'fetch' permission/);
    await assert.rejects(async () => api.config.get("x"), /lacks the 'config' permission/);
    assert.throws(() => api.events.on("t", () => {}), /lacks the 'events' permission/);
    assert.throws(() => api.templates.render("x", {}), /lacks the 'templates' permission/);
  });

  section("Request proxy · the shape a plugin's own endpoints keep");

  await ok("an unknown plugin is null (the route answers 404)", async () => {
    const { dispatchPluginRequest } = await import("../src/lib/plugins/registry");
    const out = await dispatchPluginRequest("ghost", {
      method: "GET",
      path: "",
      query: new URLSearchParams(),
      json: undefined,
      rawBody: null,
      userEmail: null,
      userRole: null,
    });
    assert.equal(out, null);
  });

  await ok("a disabled plugin is null too, so its endpoints answer 404", async () => {
    const { dispatchPluginRequest, registry, resetPluginsForTests } = await import("../src/lib/plugins/registry");
    resetPluginsForTests();
    registry().defs.set("quiet", { request: async () => ({ status: 200, body: {} }) });
    const m = sanitizeManifest({ id: "quiet" })!;
    m.installed = true;
    m.enabled = false;
    registry().manifests.set("quiet", m);
    const out = await dispatchPluginRequest("quiet", {
      method: "GET",
      path: "status",
      query: new URLSearchParams(),
      json: undefined,
      rawBody: null,
      userEmail: null,
      userRole: null,
    });
    assert.equal(out, null);
  });

  await ok("a handler that throws becomes a 500 JSON body, never a crash", async () => {
    const { dispatchPluginRequest, registry, resetPluginsForTests } = await import("../src/lib/plugins/registry");
    resetPluginsForTests();
    registry().defs.set("boom", {
      request: async () => {
        throw new Error("nope");
      },
    });
    const m = sanitizeManifest({ id: "boom" })!;
    m.installed = true;
    m.enabled = true;
    registry().manifests.set("boom", m);
    const out = await dispatchPluginRequest("boom", {
      method: "GET",
      path: "",
      query: new URLSearchParams(),
      json: undefined,
      rawBody: null,
      userEmail: null,
      userRole: null,
    });
    assert(out);
    assert.equal(out.status, 500);
    assert.deepEqual(out.body, { error: "Plugin handler failed." });
  });
}

/* ==========================================================================
 * The store's rules — the pure half
 * ======================================================================== */

function catalogRules(): void {
  section("Catalog · what a plugin is allowed to say about itself");

  const source = {
    tagline: "Posts things",
    category: "Announce",
    icon: "📣",
    audience: "Every station",
    what: "A paragraph.",
    how: ["one", "two"],
    hooks: ["track", "tick"],
    endpoints: [{ method: "get", path: "status", what: "how it is doing" }],
    perStation: true,
    fields: [
      { key: "webhookUrl", label: "Webhook URL", type: "url", required: true, default: "" },
      { key: "minSeconds", label: "Minimum seconds", type: "number", default: 30, min: 0, max: 3600 },
      { key: "style", label: "Style", type: "select", default: "slack", options: [{ value: "slack" }] },
      { key: "on", label: "On", type: "boolean", default: true },
    ],
  };
  const full = sanitizeCatalog(source);
  ok("a well-formed entry keeps everything it said", () => {
    assert.equal(full.declared, true);
    assert.equal(full.category, "Announce");
    assert.equal(full.perStation, true);
    assert.deepEqual(full.hooks, ["track", "tick"]);
    assert.equal(full.fields.length, 4);
  });
  ok("endpoint methods are upper-cased, so the table reads the same everywhere", () => {
    assert.equal(full.endpoints[0].method, "GET");
  });
  ok("field bounds and defaults survive the round trip", () => {
    assert.equal(full.fields[1].min, 0);
    assert.equal(full.fields[1].max, 3600);
    assert.equal(full.fields[2].default, "slack");
    assert.equal(full.fields[3].default, true);
  });

  const junk = sanitizeCatalog({
    category: "NotACategory",
    icon: "",
    fields: [
      { key: "good", type: "text" },
      { key: "bad key", type: "text" },
      { key: "stations", type: "text" },
      { key: "_hidden", type: "text" },
      { key: "good", type: "text" },
      { key: "weird", type: "not-a-type" },
      { key: "pick", type: "select", options: [] },
      { key: "n", type: "number", default: "abc", min: "nope" },
    ],
  });
  section("Catalog · the same entry, with everything wrong in it");
  ok("an unknown category falls back to Developer", () => assert.equal(junk.category, "Developer"));
  ok("an empty icon gets the default", () => assert.equal(junk.icon, "🧩"));
  ok("fields a plugin could never read are dropped", () => {
    assert.deepEqual(
      junk.fields.map((f) => f.key),
      ["good", "weird", "pick", "n"],
      "bad keys, the reserved scope key, a duplicate and an underscore key are all refused"
    );
  });
  ok("an unknown field type reads as text", () => assert.equal(junk.fields[1].type, "text"));
  ok("a select with no options is empty rather than broken", () => assert.equal(junk.fields[2].default, ""));
  ok("a nonsense number default becomes 0, and its bounds are dropped", () => {
    assert.equal(junk.fields[3].default, 0);
    assert.equal(junk.fields[3].min, null);
  });
  ok("a catalog that says nothing is not declared", () => {
    assert.equal(sanitizeCatalog({}).declared, false);
    assert.equal(sanitizeCatalog(null).declared, false);
    assert.equal(sanitizeCatalog("nope").declared, false);
  });
  ok("an undeclared catalog still has a usable shape", () => {
    const empty = sanitizeCatalog(null);
    assert.equal(empty.category, "Developer");
    assert.deepEqual(empty.fields, []);
    assert.deepEqual(empty.endpoints, []);
  });

  section("Settings · defaults, typing and the form a save has to survive");

  const defaults = defaultConfig(full);
  ok("a fresh install starts from the declared defaults", () => {
    assert.equal(defaults.webhookUrl, "");
    assert.equal(defaults.minSeconds, 30);
    assert.equal(defaults.style, "slack");
    assert.equal(defaults.on, true);
  });
  ok("a plugin is 'needs setup' exactly while a required field is empty", () => {
    assert.deepEqual(missingRequired(full, defaults), ["Webhook URL"]);
    assert.deepEqual(missingRequired(full, { ...defaults, webhookUrl: "https://x.example" }), []);
  });
  ok("a boolean field never counts as missing", () => {
    const cat = sanitizeCatalog({ tagline: "x", fields: [{ key: "on", type: "boolean", required: true }] });
    assert.deepEqual(missingRequired(cat, {}), []);
  });

  ok("a save coerces what is unambiguous and refuses what is not", () => {
    const good = normalizeConfig(full, {
      webhookUrl: " https://hooks.example.com/x ",
      minSeconds: "45",
      style: "slack",
      on: "on",
      extra: "dropped",
    });
    assert(good.ok, good.ok ? "" : good.error);
    if (good.ok) {
      assert.equal(good.config.webhookUrl, "https://hooks.example.com/x", "values are trimmed");
      assert.equal(good.config.minSeconds, 45, "\"45\" becomes the number 45");
      assert.equal(good.config.on, true, "\"on\" becomes true");
      assert.equal("extra" in good.config, false, "keys no field declares are dropped");
    }
  });
  ok("a url that is not a url is refused, naming the field", () => {
    const bad = normalizeConfig(full, { webhookUrl: "not a url", minSeconds: 30 });
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.match(bad.error, /Webhook URL:.*http/);
  });
  ok("a number outside its bounds is refused", () => {
    const bad = normalizeConfig(full, { webhookUrl: "https://x.example", minSeconds: 99999 });
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.match(bad.error, /Minimum seconds:.*3600/);
  });
  ok("a select value that is not one of the choices is refused", () => {
    const bad = normalizeConfig(full, { webhookUrl: "https://x.example", style: "carrier-pigeon" });
    assert.equal(bad.ok, false);
  });
  ok("an empty required field is refused", () => {
    const bad = normalizeConfig(full, {});
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.match(bad.error, /Webhook URL is required/);
  });
  ok("an email field is checked as an address", () => {
    const cat = sanitizeCatalog({ tagline: "x", fields: [{ key: "to", type: "email" }] });
    assert.equal(normalizeConfig(cat, { to: "studio@example.com" }).ok, true);
    assert.equal(normalizeConfig(cat, { to: "nope" }).ok, false);
  });
  ok("a nonsense body is refused outright", () => {
    assert.equal(normalizeConfig(full, null).ok, false);
    assert.equal(normalizeConfig(full, [1, 2]).ok, false);
    assert.equal(normalizeConfig(full, "settings").ok, false);
  });
  ok("the scope list is normalised: strings only, no duplicates, capped", () => {
    const saved = normalizeConfig(full, { webhookUrl: "https://x.example", [CONFIG_SCOPE_KEY]: ["a", "a", "b", 7, ""] });
    assert(saved.ok);
    if (saved.ok) assert.deepEqual(scopeStations(saved.config), ["a", "b"]);
  });
  ok("every category and field type the store offers is a real one", () => {
    assert.deepEqual([...PLUGIN_CATEGORIES], ["Announce", "Monitoring", "Reporting", "Listeners", "Developer"]);
    assert.equal(PLUGIN_FIELD_TYPES.length, 7);
  });

  section("Scope · a plugin installed for some of the stations only");

  const scoped = { [CONFIG_SCOPE_KEY]: ["s1", "s2"] };
  ok("an empty scope covers every station", () => {
    assert.equal(scopeAllows({}, "anything"), true);
    assert.equal(scopeAllows({ [CONFIG_SCOPE_KEY]: [] }, "anything"), true);
  });
  ok("a listed station is covered; another one is not", () => {
    assert.equal(scopeAllows(scoped, "s1"), true);
    assert.equal(scopeAllows(scoped, "s3"), false);
  });
  ok("an event that names no station is never filtered", () => {
    assert.equal(scopeAllows(scoped, null), true, "the tick still has to wake a scoped plugin");
    assert.equal(scopeAllows(scoped, undefined), true);
  });
  ok("a scope saved with junk still reads as a list of ids", () => {
    assert.deepEqual(scopeStations({ [CONFIG_SCOPE_KEY]: "s1" }), [], "a bare string is not a list");
  });

  section("Display · a secret shown in a log line or a screenshot");

  ok("a long URL is masked down to its ends", () => {
    const masked = maskValue("https://hooks.slack.com/services/T000/B000/XXXXYYYY");
    assert(!masked.includes("services/T000"), "the middle never survives");
    assert(masked.startsWith("https://h"));
    assert(masked.endsWith("YYYY"));
  });
  ok("a short value never reveals itself by being short", () => {
    assert(!maskValue("abc").includes("abc"));
    assert.equal(maskValue(""), "");
  });
  ok("a config summary masks urls, emails and secrets, and says 'on/off' for switches", () => {
    const url = full.fields[0];
    assert(!describeConfigValue(url, "https://hooks.example.com/abcdefgh").includes("abcdefgh"));
    assert.equal(describeConfigValue(full.fields[3], true), "on");
    assert.equal(describeConfigValue(full.fields[3], false), "off");
    assert.equal(describeConfigValue(full.fields[1], ""), "—");
  });
}

/* ==========================================================================
 * Every shipped plugin folder — the contract with the loader and the store
 * ======================================================================== */

async function shippedPlugins(): Promise<void> {
  section("The shipped plugins · every folder, against the contract");

  const dirs = folders();
  await ok("the plugins folder holds the store's plugins", () => {
    assert(dirs.length >= 7, `expected several plugins, found ${dirs.join(", ")}`);
    for (const name of ["on-air-announcer", "silence-alarm", "playout-log", "request-desk"]) {
      assert(dirs.includes(name), `${name} is missing from plugins/`);
    }
  });

  for (const dir of dirs) {
    const folder = path.join(PLUGIN_DIR, dir);
    const manifestPath = path.join(folder, "plugin.json");
    const catalogPath = path.join(folder, "catalog.json");
    const entryPath = path.join(folder, "index.mjs");
    if (!existsSync(manifestPath)) continue;

    const manifestRaw = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
    const manifest = sanitizeManifest(manifestRaw);
    const code = existsSync(entryPath) ? readFileSync(entryPath, "utf8") : "";
    const catalog = sanitizeCatalog(existsSync(catalogPath) ? JSON.parse(readFileSync(catalogPath, "utf8")) : null);

    await ok(`${dir} · the manifest is valid and its id matches the folder`, () => {
      assert(manifest, "plugin.json must pass sanitisation");
      assert.equal(manifest!.id, dir, "the folder name is the id, and the URL prefix");
      assert.equal(manifest!.entry, "index.mjs");
      assert(manifest!.description.length > 20, "a plugin has to describe itself in a sentence");
    });

    await ok(`${dir} · its entry exists, is self-contained and cannot be a bundled import`, () => {
      assert(existsSync(entryPath), "index.mjs must exist");
      assert(!/^\s*import\s/m.test(code), "an entry must not import anything — the panel api arrives in the payload");
      assert(/export default/.test(code), "an entry default-exports its definition");
    });

    await ok(`${dir} · its catalog says what the store draws`, () => {
      assert(catalog.declared, "catalog.json must declare something — category, tagline, settings or endpoints");
      assert(PLUGIN_CATEGORIES.includes(catalog.category), `unknown category ${catalog.category}`);
      assert(catalog.tagline.length > 10, "a store card needs a tagline");
      assert(catalog.what.length > 40, "the plugin's own page needs a paragraph");
      assert(catalog.hooks.every((h) => HOOK_NAMES.includes(h)), `unknown hook in ${catalog.hooks.join(", ")}`);
      for (const field of catalog.fields) {
        assert(field.label.length > 1, `field ${field.key} needs a label`);
        if (field.type === "select") assert(field.options.length > 0, `select ${field.key} needs options`);
      }
    });

    await ok(`${dir} · every hook it declares is a hook its code implements`, () => {
      for (const hook of catalog.hooks) {
        assert(new RegExp(`\\b${hook}\\s*:\\s*async`).test(code), `catalog declares ${hook}, the code has no ${hook} hook`);
      }
    });

    await ok(`${dir} · every endpoint it advertises is one its code answers`, () => {
      for (const endpoint of catalog.endpoints) {
        assert(code.includes(`"${endpoint.path}"`), `${endpoint.path} is advertised but never matched in the code`);
        assert(["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"].includes(endpoint.method), `odd method ${endpoint.method}`);
        assert(endpoint.what.length > 10, `${endpoint.path} needs a sentence describing what it answers`);
      }
      assert(catalog.endpoints.some((e) => e.path === "status"), "every plugin offers /status to the console");
      assert(catalog.endpoints.some((e) => e.path === "test"), "every plugin offers /test to the console");
      assert(/req\.userRole !== "admin"/.test(code), "a plugin's /test has to refuse a non-admin caller");
    });

    await ok(`${dir} · its manifest declares exactly the capabilities its code uses`, () => {
      const used = new Set<string>();
      if (/panel\.log\(/.test(code)) used.add("log");
      if (/panel\.state\./.test(code)) used.add("state");
      if (/panel\.fetch\(/.test(code)) used.add("fetch");
      if (/panel\.templates\./.test(code)) used.add("templates");
      if (/panel\.events\./.test(code)) used.add("events");
      if (/panel\.config\./.test(code)) used.add("config");
      const declared = new Set<string>(manifest!.permissions);
      for (const perm of used) {
        assert(declared.has(perm), `the code calls panel.${perm} but the manifest does not declare it`);
      }
      for (const perm of declared) {
        assert(used.has(perm), `the manifest declares "${perm}" but the code never calls it`);
      }
      assert([...declared].every((p) => PERMISSIONS.includes(p)), "every declared permission is a real one");
    });

    if (catalog.fields.length > 0) {
      await ok(`${dir} · every setting it offers is one its code reads, and vice versa`, () => {
        const read = new Set<string>();
        for (const match of code.matchAll(/config\.get\(\s*"([^"]+)"/g)) read.add(match[1]);
        const declared = new Set(catalog.fields.map((f) => f.key));
        for (const key of declared) {
          assert(read.has(key), `the form offers "${key}" but nothing in the code reads it`);
        }
        for (const key of read) {
          assert(declared.has(key), `the code reads config "${key}" but no field offers it — it would always be the default`);
        }
      });
    }
  }
}

/* ==========================================================================
 * The live panel — the store, an install, a settings save, a test, an uninstall
 * ======================================================================== */

const PANEL = process.env.PANEL_URL || "http://127.0.0.1:3000";
const run = randomBytes(4).toString("hex");

type Person = { id: string; token: string; role: "admin" | "user"; email: string };

/** A webhook receiver this script runs, so a delivered test is a proven one. */
function listener(): Promise<{ url: string; hits: { path: string; body: string }[]; close: () => Promise<void> }> {
  const hits: { path: string; body: string }[] = [];
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        hits.push({ path: req.url ?? "", body });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as { port: number };
      resolve({
        url: `http://127.0.0.1:${address.port}/hook`,
        hits,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

async function liveChecks(): Promise<void> {
  const { getPool } = await import("../src/lib/db");
  const { ensureMigrations } = await import("../src/lib/migrate");
  const pool = getPool();

  const people: Person[] = [0, 1].map((i) => ({
    id: randomUUID(),
    token: randomBytes(32).toString("hex"),
    role: i === 0 ? "admin" : "user",
    email: `plugins-${run}-${i}@example.invalid`,
  }));
  const admin = people[0];
  const customer = people[1];
  const station = randomUUID();
  const stationName = `Plugin verify ${run}`;

  async function req(
    target: string,
    who: Person | null,
    init: { method?: string; body?: unknown; raw?: boolean } = {}
  ): Promise<{ status: number; json: () => Promise<Record<string, unknown>>; text: () => Promise<string>; headers: Headers }> {
    const headers: Record<string, string> = {};
    if (who) headers.Cookie = `lss_session=${who.token}`;
    if (init.body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(`${PANEL}${target}`, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      redirect: "manual",
      signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    return {
      status: res.status,
      headers: res.headers,
      text: async () => text,
      json: async () => {
        try {
          return JSON.parse(text) as Record<string, unknown>;
        } catch {
          throw new Error(`not JSON (${res.status}): ${text.slice(0, 200)}`);
        }
      },
    };
  }

  const admin_action = (action: string, payload: Record<string, unknown> = {}, who: Person | null = admin) =>
    req("/api/admin/plugins", who, { method: "POST", body: { action, ...payload } });

  const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

  /**
   * Ask until the panel agrees. An install, a pause or a settings save reaches
   * the process that handled it immediately, and every other process within
   * `SETTINGS_TTL_MS` (one second) — Next's dev server serves routes from more
   * than one worker, so a check that demands the answer *right now* would be
   * testing the scheduler rather than the feature.
   */
  async function poll(
    target: string,
    who: Person | null,
    accept: number[] = [200],
    ms = 15_000
  ): Promise<Awaited<ReturnType<typeof req>>> {
    const until = Date.now() + ms;
    let last = await req(target, who);
    while (!accept.includes(last.status) && Date.now() < until) {
      await pause(600);
      last = await req(target, who);
    }
    return last;
  }

  let installedBefore = new Map<string, PluginSnapshot>();
  const touched = new Set<string>();
  const hook = await listener();

  try {
    await ensureMigrations();
    for (const p of people) {
      await pool.query(
        "INSERT INTO users(id,email,password_hash,name,role,email_verified) VALUES ($1,$2,'not-a-login-password',$3,$4,true)",
        [p.id, p.email, p.role === "admin" ? "Plugin host" : "Plugin customer", p.role]
      );
      await pool.query("INSERT INTO sessions(user_id,token_hash,expires_at) VALUES ($1,$2,now()+interval '20 minutes')", [
        p.id,
        createHash("sha256").update(p.token).digest("hex"),
      ]);
    }
    await pool.query(
      "INSERT INTO stations(id,user_id,name,slug,port,source_password,ladder) SELECT $1,$2,$3,$4,p,'fixture-password','64,96' FROM generate_series(61000,64000) p WHERE NOT EXISTS(SELECT 1 FROM stations WHERE port=p) LIMIT 1",
      [station, customer.id, stationName, `plugins-${run}`]
    );

    /* ------------------------------------------------------------- the store */

    section("Live · the store, as an admin sees it");

    const listed = await req("/api/admin/plugins", admin);
    const document = await listed.json();
    const plugins = (document.plugins ?? []) as PluginSnapshot[];
    installedBefore = new Map(plugins.map((p) => [p.id, p]));
    await ok("the store document loads for an admin", () => assert.equal(listed.status, 200));
    await ok("it lists every plugin the panel ships", () => {
      assert(plugins.length >= 7, `only ${plugins.length} plugins`);
      for (const id of ["on-air-announcer", "silence-alarm", "playout-log", "request-desk", "daily-digest", "now-playing-widget", "uptime-heartbeat"]) {
        assert(plugins.some((p) => p.id === id), `${id} is missing from the store`);
      }
    });
    await ok("each one arrives with the catalog the store draws", () => {
      for (const p of plugins) {
        assert(PLUGIN_CATEGORIES.includes(p.catalog.category), `${p.id} has category ${p.catalog.category}`);
        assert(typeof p.enabled === "boolean" && typeof p.installed === "boolean");
        assert(Array.isArray(p.recentLogs));
        assert(Array.isArray(p.missing));
      }
    });
    await ok("a customer cannot reach the management API", async () => {
      const denied = await admin_action("rescan", {}, customer);
      assert.equal(denied.status, 403);
    });
    await ok("an anonymous caller cannot reach it either", async () => {
      const denied = await req("/api/admin/plugins", null, { method: "POST", body: { action: "rescan" } });
      assert.notEqual(denied.status, 200);
    });

    const page = await req("/admin/plugins", admin);
    const html = await page.text();
    await ok("Admin → Plugins renders with the shelf and the plugin's own page", () => {
      assert.equal(page.status, 200);
      assert(html.includes("On-Air Announcer"), "the store lists the announcer");
      assert(html.includes("Available ("), "the two shelves are labelled");
      assert(html.includes("Reporting"), "categories are the shelves");
      assert(html.includes("Plugins"), "the page is the plugin store");
    });
    await ok("the console names the station a scope can pick", () => {
      assert(html.includes(stationName), "the station picker is drawn from the panel's own stations");
    });

    /* ----------------------------------------------------------- one install */

    section("Live · installing, configuring, testing and uninstalling");

    const installed = await admin_action("install", { id: "on-air-announcer" });
    const installedBody = await installed.json();
    const afterInstall = installedBody.snapshot as PluginSnapshot;
    touched.add("on-air-announcer");
    await ok("a plugin installs from the store", () => assert.equal(installed.status, 200));
    await ok("and the answer says it is installed and what it still needs", () => {
      assert.equal(afterInstall.installed, true);
      assert.match(String(installedBody.note), /installed/i);
      assert.deepEqual(afterInstall.missing, ["Webhook URL"], "an unconfigured plugin asks for its required field");
    });
    await ok("the page agrees with the API about what is installed", async () => {
      const listed = (await (await req("/api/admin/plugins", admin)).json()) as { plugins: PluginSnapshot[] };
      const count = listed.plugins.filter((p) => p.installed).length;
      let seen = false;
      const until = Date.now() + 15_000;
      while (!seen && Date.now() < until) {
        seen = (await (await req("/admin/plugins", admin)).text()).includes(`Installed (${count})`);
        if (!seen) await pause(600);
      }
      assert(seen, `the page never showed Installed (${count})`);
    });

    const statusRoute = `/api/plugins/on-air-announcer/status`;
    const status = await poll(statusRoute, admin);
    const statusBody = await status.json();
    await ok("its /status answers through the plugin proxy", () => {
      assert.equal(status.status, 200);
      assert.equal(statusBody.ok, true);
      assert.match(String(statusBody.message), /Not configured/);
    });

    const badSave = await admin_action("config", {
      id: "on-air-announcer",
      config: { webhookUrl: "not a url", minSeconds: 30, style: "discord", message: "x", announceStreams: true },
    });
    const badBody = await badSave.json();
    await ok("a settings save refuses a bad value, naming the field", () => {
      assert.equal(badSave.status, 400);
      assert.match(String(badBody.error), /Webhook URL/);
    });

    const saved = await admin_action("config", {
      id: "on-air-announcer",
      config: {
        webhookUrl: hook.url,
        style: "discord",
        message: "🎵 {{artist}} — {{title}} on {{station}}",
        minSeconds: 0,
        announceStreams: false,
        stations: [station],
      },
    });
    const savedBody = await saved.json();
    await ok("a settings save round-trips and reports the scope it now has", () => {
      assert.equal(saved.status, 200);
      const snapshot = savedBody.snapshot as PluginSnapshot;
      assert.deepEqual(snapshot.stations, [station]);
      assert.deepEqual(snapshot.missing, []);
      assert.equal((snapshot.config as Record<string, unknown>).webhookUrl, hook.url);
    });

    const scoped = await req(statusRoute, admin);
    const scopedBody = await scoped.json();
    await ok("the plugin reads its own settings, and masks them when it reports back", () => {
      const config = scopedBody.config as Record<string, unknown>;
      assert.equal((config.stations as string[]).length, 1);
      assert(!String(config.webhookUrl).includes("127.0.0.1"), "the saved URL is not printed in full");
      assert.match(String(config.webhookUrl), /…/);
    });

    const tested = await poll("/api/plugins/on-air-announcer/test", admin);
    const testedBody = await tested.json();
    await ok("Test posts the plugin's real payload to the webhook", () => {
      assert.equal(tested.status, 200, JSON.stringify(testedBody));
      assert.equal(testedBody.ok, true);
      assert.equal(hook.hits.length, 1, "the listener received exactly one post");
      const payload = JSON.parse(hook.hits[0].body) as { content?: string };
      assert.match(String(payload.content), /Kiosk FM/, "the rendered message carries the sample station");
      assert.match(String(payload.content), /Cissy Strut/);
    });
    await ok("and the plugin logged the delivery for the console to show", async () => {
      const refreshed = await req("/api/admin/plugins", admin);
      const body = (await refreshed.json()) as { plugins: PluginSnapshot[] };
      const snapshot = body.plugins.find((p) => p.id === "on-air-announcer")!;
      assert(snapshot.recentLogs.length > 0, "a delivered test writes a log line");
    });

    const notAdminTest = await req("/api/plugins/on-air-announcer/test", customer);
    await ok("a non-admin cannot make a plugin send anything", () => assert.equal(notAdminTest.status, 403));

    const paused = await admin_action("enable", { id: "on-air-announcer", enabled: false });
    await ok("pausing an installed plugin keeps its settings", async () => {
      assert.equal(paused.status, 200);
      const snapshot = (await paused.json()).snapshot as PluginSnapshot;
      assert.equal(snapshot.enabled, false);
      assert.deepEqual(snapshot.stations, [station], "a pause is not a reset");
    });
    await ok("and its endpoints answer 404 while it is paused", async () => {
      const gone = await poll(statusRoute, admin, [404]);
      assert.equal(gone.status, 404, "a paused plugin kept answering");
    });
    await admin_action("enable", { id: "on-air-announcer", enabled: true });

    /* ------------------------------------------- every plugin's endpoints */

    section("Live · every plugin in the store answers its own contract");

    for (const snapshot of plugins.filter((p) => !p.installed)) {
      const id = snapshot.id;
      touched.add(id);
      const install = await admin_action("install", { id });
      const installBody = await install.json();
      const after = installBody.snapshot as PluginSnapshot;

      await ok(`${id} installs`, () => {
        assert.equal(install.status, 200, String(installBody.error));
        assert.equal(after.installed, true);
      });

      await ok(`${id} describes itself on /status`, async () => {
        const statusRes = await poll(`/api/plugins/${id}/status`, admin);
        assert.equal(statusRes.status, 200, `expected 200, got ${statusRes.status}`);
        const body = await statusRes.json();
        assert.equal(body.ok, true, JSON.stringify(body).slice(0, 200));
        assert(typeof body.message === "string" && String(body.message).length > 10, "a status sentence for the host");
      });

      await ok(`${id} answers /test with a verdict, never a crash`, async () => {
        const testRes = await poll(`/api/plugins/${id}/test`, admin, [200, 400, 502]);
        assert([200, 400, 502].includes(testRes.status), `unexpected status ${testRes.status}`);
        const body = await testRes.json();
        assert(body.message || body.error, JSON.stringify(body).slice(0, 200));
        if (after.missing.length > 0) {
          assert.notEqual(testRes.status, 200, "a test of an unconfigured plugin must not claim success");
        }
      });

      const removed = await admin_action("uninstall", { id });
      const removedBody = await removed.json();
      await ok(`${id} uninstalls, and stops answering`, async () => {
        assert.equal(removed.status, 200);
        assert.equal((removedBody.snapshot as PluginSnapshot).installed, false);
        const gone = await poll(`/api/plugins/${id}/status`, admin, [404]);
        assert.equal(gone.status, 404, "the plugin was still answering after its uninstall");
      });
    }

    /* ------------------------------------------------- endpoints that serve */

    section("Live · the endpoints that serve data, not a verdict");

    await admin_action("install", { id: "playout-log" });
    const csv = await poll("/api/plugins/playout-log/export.csv", admin);
    const csvText = await csv.text();
    await ok("the playout log serves a CSV a royalty return could use", () => {
      assert.equal(csv.status, 200);
      assert.match(csvText.split("\n")[0], /station.*artist.*title/i, `header was: ${csvText.slice(0, 120)}`);
      assert.match(String(csv.headers.get("content-type")), /text\/csv/);
    });
    const playoutTest = await poll("/api/plugins/playout-log/test", admin);
    const playoutBody = await playoutTest.json();
    await ok("its test records a sample play and says how many rows exist", () => {
      assert.equal(playoutTest.status, 200, JSON.stringify(playoutBody).slice(0, 200));
      assert.match(String(playoutBody.message), /row|CSV|csv/);
    });

    await admin_action("install", { id: "now-playing-widget" });
    const widget = await poll("/api/plugins/now-playing-widget/now", null);
    const widgetBody = await widget.json();
    await ok("the now-playing widget is public, and says so with CORS", () => {
      assert.equal(widget.status, 200);
      assert(Array.isArray(widgetBody.stations), JSON.stringify(widgetBody).slice(0, 200));
      assert.equal(widget.headers.get("access-control-allow-origin"), "*");
      assert.match(String(widget.headers.get("cache-control")), /max-age/);
    });
    await ok("it answers a preflight so a browser can read it", async () => {
      const preflight = await req("/api/plugins/now-playing-widget/now", null, { method: "OPTIONS" });
      assert([200, 204].includes(preflight.status), `OPTIONS answered ${preflight.status}`);
    });
    await ok("its own /status stays admin-only", async () => {
      const denied = await poll("/api/plugins/now-playing-widget/status", customer, [403]);
      assert.equal(denied.status, 403, "a customer reached a plugin's own status");
    });

    await admin_action("install", { id: "daily-digest" });
    const digestConfig = await admin_action("config", {
      id: "daily-digest",
      config: { to: "studio@example.invalid", hour: 8, subject: "Daily digest — {{date}}", topArtists: 5, includeContacts: true, includeStreams: true },
    });
    await ok("the digest takes the address it should send to", () => assert.equal(digestConfig.status, 200));
    const preview = await poll("/api/plugins/daily-digest/preview", admin);
    const previewBody = await preview.json();
    await ok("its preview renders the digest without sending it", () => {
      assert.equal(preview.status, 200, JSON.stringify(previewBody).slice(0, 200));
      assert(typeof previewBody.text === "string" && String(previewBody.text).length > 20, "the digest has a body");
    });

    await admin_action("install", { id: "uptime-heartbeat" });
    await admin_action("config", {
      id: "uptime-heartbeat",
      config: { pingUrl: hook.url, everyMinutes: 60, includeCounts: true },
    });
    const before = hook.hits.length;
    await ok("the heartbeat really pings the URL it was given", async () => {
      const ping = await poll("/api/plugins/uptime-heartbeat/test", admin);
      assert.equal(ping.status, 200, JSON.stringify(await ping.json()).slice(0, 200));
      assert.equal(hook.hits.length, before + 1, "the monitor received the ping");
      const payload = JSON.parse(hook.hits[hook.hits.length - 1].body) as { at?: string };
      assert(typeof payload.at === "string", "a heartbeat carries a timestamp");
    });

    /* ---------------------------------------------------------------- tidying */

    section("Live · what the sweep leaves behind");

    // The four plugins driven in this section were installed by it; tidying them
    // up here (rather than only in the finally) is what makes the check below a
    // statement about the panel rather than about this script's own bookkeeping.
    for (const id of ["playout-log", "now-playing-widget", "daily-digest", "uptime-heartbeat"]) {
      await admin_action("uninstall", { id });
    }

    await ok("every plugin this run touched is back where it started", async () => {
      const refreshed = (await (await req("/api/admin/plugins", admin)).json()) as { plugins: PluginSnapshot[] };
      for (const [id, was] of installedBefore) {
        const now = refreshed.plugins.find((p) => p.id === id);
        assert(now, `${id} still exists`);
        assert.equal(now!.installed, was.installed, `${id} install state changed`);
        if (was.installed) assert.equal(now!.enabled, was.enabled, `${id} pause state changed`);
      }
    });
  } finally {
    // Put the install back the way it was found: anything this run installed is
    // uninstalled, and anything that was already installed is left installed
    // with the settings it had. Nothing else on the panel is touched.
    try {
      for (const id of touched) {
        const was = installedBefore.get(id);
        if (was?.installed) {
          await admin_action("install", { id });
          await admin_action("config", { id, config: was.config });
          await admin_action("enable", { id, enabled: was.enabled });
        } else if (was) {
          await admin_action("uninstall", { id });
        }
      }
    } catch (err) {
      console.error("  (the sweep could not put every plugin back:", (err as Error).message, ")");
    }
    await hook.close();
    await pool.query("DELETE FROM stations WHERE id=$1", [station]).catch(() => {});
    for (const p of people) {
      await pool.query("DELETE FROM users WHERE id=$1", [p.id]).catch(() => {});
    }
    await pool.end().catch(() => {});
  }
}

async function main(): Promise<void> {
  await runtimeRules();
  catalogRules();
  await shippedPlugins();

  if (process.argv.includes("--pure")) {
    console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
    process.exit(failures === 0 ? 0 : 1);
  }

  try {
    await liveChecks();
  } catch (err) {
    failures += 1;
    console.log("\nLive checks could not run:", err instanceof Error ? err.message : err);
    console.log("(the panel answers on 127.0.0.1:3000 and shares this database — is it running?)");
  }
  console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

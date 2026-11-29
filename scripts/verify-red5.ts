#!/usr/bin/env tsx
/**
 * Red5 Pro · the generated round-trip auth config and HLS proxy rewriting.
 *
 * A licensed Red5 Pro server is a commercial Java distribution, so the checks
 * that matter here cannot depend on one being installed. This script builds a
 * fake licensed tree in a temporary directory, points `RED5_HOME` at it, and
 * runs the real `ensureIngest("red5")` twice. The fake `red5.sh` records each
 * spawn and then sleeps, which lets us prove both that the first run starts the
 * ingest and that the second run is a true no-op (same files, same mtimes, no
 * second spawn).
 *
 * It also pins the two parts that are easy to break without noticing:
 *   - Red5's round-trip validator wants `server.protocol=http`, not `http://`;
 *     it appends `://` itself. The generated validation and invalidation URLs
 *     must therefore resolve to this panel's `/api/video/red5-auth` hooks.
 *   - Red5 writes `<stream>_<seq>.ts` manifests. The panel proxy must rewrite
 *     every URI (including absolute Red5 URLs and EXT-X-MAP URIs) to its own
 *     `/api/stations/<id>/video?file=…` route.
 *
 * No database, Red5, Java or network listener is needed. The shared Red5 pid
 * and log paths are restored/removed in `finally`, and the script refuses to
 * run if a real Red5 ingest is already live.
 *
 *   npx tsx scripts/verify-red5.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BASE_DIR } from "../src/lib/streams";

let checks = 0;
let failures = 0;

function check(name: string, ok: boolean, detail?: unknown): void {
  checks += 1;
  if (ok) {
    console.log(`  PASS  ${name}`);
    return;
  }
  failures += 1;
  console.log(`  FAIL  ${name}${detail === undefined ? "" : `  ${JSON.stringify(detail)}`}`);
}

function section(title: string): void {
  console.log(`\n${title}`);
}

function property(text: string, key: string): string | undefined {
  const line = text.split(/\r?\n/).find((one) => one.startsWith(`${key}=`));
  return line?.slice(key.length + 1);
}

function activeMarkup(text: string): string {
  // Red5's stock context file contains a commented-out round-trip example.
  // The panel must add its own active beans, not mistake that example for one.
  return text.replace(/<!--[\s\S]*?-->/g, "");
}

function count(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readPid(file: string): number | undefined {
  try {
    const pid = Number(fs.readFileSync(file, "utf8").trim());
    return Number.isFinite(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function main(): Promise<void> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "lss-red5-"));
  const app = path.join(home, "webapps", "live", "WEB-INF");
  const api = path.join(home, "webapps", "api", "WEB-INF");
  const conf = path.join(home, "conf", "red5.properties");
  const webXml = path.join(app, "red5-web.xml");
  const webProperties = path.join(app, "red5-web.properties");
  const apiProperties = path.join(api, "red5-web.properties");
  const hosts = path.join(api, "security", "hosts.txt");
  const spawnLog = path.join(home, "spawns.log");
  const pidFile = path.join(BASE_DIR, "stations", "ingress", "red5.pid");
  const logFile = path.join(BASE_DIR, "stations", "ingress", "red5.log");
  const hookSecret = "verify-red5-hook-secret";
  const apiToken = "verify-red5-api-token";
  const panelPort = "54321";
  const rtmpPort = "19370";
  const httpPort = "15081";

  const priorPid = readPid(pidFile);
  if (priorPid && alive(priorPid)) {
    throw new Error(
      `A Red5 ingest is already running (pid ${priorPid}). Stop it before running verify:red5; ` +
        "the verifier starts a fake ingest using the shared runtime pid file."
    );
  }

  const logExisted = fs.existsSync(logFile);
  const logSize = logExisted ? fs.statSync(logFile).size : 0;
  let video: typeof import("../src/lib/video") | undefined;
  let attempted = false;

  try {
    fs.mkdirSync(path.join(home, "conf"), { recursive: true });
    fs.mkdirSync(app, { recursive: true });
    fs.mkdirSync(path.join(api, "security"), { recursive: true });

    // A fake licensed distribution: executable launcher, licence, config tree
    // and the live/API webapps configureRed5() patches.
    fs.writeFileSync(
      path.join(home, "red5.sh"),
      `#!/bin/sh\nprintf 'spawn\\n' >> "${spawnLog}"\nexec sleep 120\n`,
      { mode: 0o755 }
    );
    fs.writeFileSync(path.join(home, "LICENSE.KEY"), "test licence\n");
    fs.writeFileSync(conf, "rtmp.port=1935\nhttp.port=5080\n");
    fs.writeFileSync(
      webXml,
      `<beans>\n    <!-- stock example: <bean id="roundTripValidator" /> -->\n</beans>\n`
    );
    fs.writeFileSync(webProperties, "server.protocol=http://\n");
    fs.writeFileSync(apiProperties, "security.accessToken=old-token\n");
    fs.writeFileSync(hosts, "localhost\n");

    process.env.RED5_HOME = home;
    process.env.RED5_BIN = path.join(home, "red5.sh");
    process.env.RED5_HOOK_SECRET = hookSecret;
    process.env.RED5_API_TOKEN = apiToken;
    process.env.PANEL_PORT = panelPort;
    process.env.RED5_RTMP_PORT = rtmpPort;
    process.env.RED5_HTTP_PORT = httpPort;

    video = await import("../src/lib/video");

    section("Red5 Pro · generated config and API token");
    // Mark the attempt before starting: if configureRed5() succeeds and the
    // spawn then throws, finally must still stop the fake process.
    attempted = true;
    const first = await video.ensureIngest("red5");
    check("the first ensureIngest starts the fake licensed install", first.ok, first.ok ? "" : first.error);
    if (!first.ok) return;

    await waitFor(() => fs.existsSync(spawnLog) && fs.readFileSync(spawnLog, "utf8").trim() !== "");
    check("the fake Red5 launcher was started exactly once", fs.readFileSync(spawnLog, "utf8").trim().split("\n").length === 1);
    check("the generated pid file points at the running launcher", video.ingestRunning("red5"));

    const props = fs.readFileSync(webProperties, "utf8");
    const markup = activeMarkup(fs.readFileSync(webXml, "utf8"));
    const apiProps = fs.readFileSync(apiProperties, "utf8");
    const hostsText = fs.readFileSync(hosts, "utf8");

    check("server.protocol is written as http, not http://", property(props, "server.protocol") === "http");
    check("the protocol appears once, even when the stock file had http://", count(props, "server.protocol=") === 1);
    check("server.host is loopback", property(props, "server.host") === "127.0.0.1");
    check("server.port is the panel port", property(props, "server.port") === panelPort);
    check(
      "the validate endpoint carries the loopback hook secret",
      property(props, "server.validateCredentialsEndPoint") === `/api/video/red5-auth?token=${hookSecret}`
    );
    check(
      "the invalidate endpoint carries the loopback hook secret",
      property(props, "server.invalidateCredentialsEndPoint") === `/api/video/red5-auth/invalidate?token=${hookSecret}`
    );

    check("the auth beans are active exactly once", count(markup, 'id="roundTripValidator"') === 1);
    check("the security bean is active exactly once", count(markup, 'id="simpleAuthSecurity"') === 1);
    check("the active bean uses Red5's RoundTripAuthValidator", markup.includes("com.red5pro.server.plugin.simpleauth.datasource.impl.roundtrip.RoundTripAuthValidator"));
    check("the validator is initialised by Red5", /id="roundTripValidator"[^>]*init-method="initialize"/.test(markup));
    check(
      "the validator reads protocol/host/port/endpoints from properties",
      ["protocol", "host", "port", "validateCredentialsEndPoint", "invalidateCredentialsEndPoint"].every((key) =>
        markup.includes(`<property name="${key}" value="\${server.${key}}" />`)
      )
    );
    check("the simple-auth security bean enforces RTMP query credentials", /<property name="rtmpAllowQueryParamsEnabled" value="true" \/>/.test(markup));
    check("the simple-auth security bean points at the round-trip validator", /<property name="validator" ref="roundTripValidator" \/>/.test(markup));
    check("the API access token is written to the API webapp", property(apiProps, "security.accessToken") === apiToken);
    check("127.0.0.1 is allowed by the Red5 API host file", /^127\.0\.0\.1$/m.test(hostsText));
    check("Red5's RTMP port is generated", property(fs.readFileSync(conf, "utf8"), "rtmp.port") === rtmpPort);
    check("Red5's HTTP/HLS port is generated", property(fs.readFileSync(conf, "utf8"), "http.port") === httpPort);

    // Assemble the URL exactly as RoundTripAuthValidator does: it takes the
    // protocol without the suffix and adds `://` itself.
    const validateUrl = new URL(
      `${property(props, "server.protocol")}://${property(props, "server.host")}:${property(props, "server.port")}${property(props, "server.validateCredentialsEndPoint")}`
    );
    const invalidateUrl = new URL(
      `${property(props, "server.protocol")}://${property(props, "server.host")}:${property(props, "server.port")}${property(props, "server.invalidateCredentialsEndPoint")}`
    );
    check("the assembled validate URL reaches the panel auth hook", validateUrl.pathname === "/api/video/red5-auth");
    check("the assembled validate URL carries the hook secret", validateUrl.searchParams.get("token") === hookSecret);
    check("the assembled invalidate URL reaches the panel invalidation hook", invalidateUrl.pathname === "/api/video/red5-auth/invalidate");
    check("the assembled invalidate URL carries the hook secret", invalidateUrl.searchParams.get("token") === hookSecret);

    section("Red5 Pro · idempotent configuration");
    const files = [conf, webXml, webProperties, apiProperties, hosts];
    const snapshot = () =>
      Object.fromEntries(
        files.map((file) => {
          const stat = fs.statSync(file);
          return [file, { text: fs.readFileSync(file, "utf8"), mtimeMs: stat.mtimeMs }];
        })
      );
    const before = snapshot();
    const second = await video.ensureIngest("red5");
    check("the second ensureIngest succeeds", second.ok, second.ok ? "" : second.error);
    await new Promise((resolve) => setTimeout(resolve, 250));
    const after = snapshot();
    check("the second ensureIngest rewrites no generated file", JSON.stringify(before) === JSON.stringify(after));
    check("the second ensureIngest does not spawn a second Red5 process", fs.readFileSync(spawnLog, "utf8").trim().split("\n").length === 1);
    check("the second ensureIngest still reports the ingest running", video.ingestRunning("red5"));

    check("the API token is unchanged after the second run", property(fs.readFileSync(apiProperties, "utf8"), "security.accessToken") === apiToken);
    check("the auth beans are still present exactly once after the second run", count(activeMarkup(fs.readFileSync(webXml, "utf8")), 'id="roundTripValidator"') === 1);

    section("Red5 Pro · live status");
    const realFetch = global.fetch;
    try {
      global.fetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes("/api/v1/applications/live/streams/lss-stream-key?")) {
          return Response.json({
            status: "success",
            data: { active_subscribers: 3, publish_name: "lss-stream-key" },
          });
        }
        return new Response(null, { status: 404 });
      }) as typeof fetch;
      const status = await video.videoStatus("stream-key", "red5");
      check(
        "the single-stream API call supplies live, viewer and publisher data",
        status.live && status.viewers === 3 && status.publisher === "lss-stream-key",
        status
      );
    } finally {
      global.fetch = realFetch;
    }

    section("Red5 Pro · HLS manifest rewriting");
    const manifest = [
      "#EXTM3U",
      "#EXT-X-VERSION:3",
      "#EXT-X-MEDIA-SEQUENCE:7",
      "#EXTINF:2.000,",
      "lss-verify_00007.ts",
      "#EXT-X-MAP:URI=\"lss-verify_init.mp4\"",
      "#EXTINF:2.000,",
      `http://127.0.0.1:${httpPort}/live/lss-verify_00008.ts?session=abc`,
    ].join("\n");
    const rewritten = video.rewritePlaylist(manifest, "station-id", "stream-key", "", "red5");
    const lines = rewritten.split("\n");
    const expectedSegment = "/api/stations/station-id/video?file=lss-verify_00007.ts";
    const expectedAbsolute =
      "/api/stations/station-id/video?file=lss-verify_00008.ts%3Fsession%3Dabc";
    const expectedMap = '#EXT-X-MAP:URI="/api/stations/station-id/video?file=lss-verify_init.mp4"';
    check("Red5's relative segment is rewritten to the panel proxy", lines[4] === expectedSegment, lines[4]);
    check("Red5's absolute segment loses its origin and keeps its query", lines[7] === expectedAbsolute, lines[7]);
    check("Red5's EXT-X-MAP URI is rewritten too", lines[5] === expectedMap, lines[5]);
    check("the rewritten manifest contains no direct Red5 origin", !rewritten.includes("127.0.0.1:"));
    check("Red5's manifest entry file is the station's stream-key m3u8", video.hlsEntryFile("red5", "stream-key") === "lss-stream-key.m3u8");
    check("Red5's HLS base URL is the loopback HTTP listener", video.hlsBaseUrl("red5") === `http://127.0.0.1:${httpPort}`);
    check("players are given the panel's own HLS entry URL", video.hlsPlaybackUrl("station-id") === "/api/stations/station-id/video?file=index.m3u8");

    section("Red5 Pro · invalid hook rejection");
    check("an invalid invalidation token is rejected", !video.red5InvalidateAllowed("wrong-secret"));
    check("the generated hook secret is accepted", video.red5InvalidateAllowed(hookSecret));
    check(
      "an invalid publish token is rejected before any database lookup",
      !(await video.red5PublishAllowed("wrong-secret", { type: "publisher", streamID: "lss-stream-key" }))
    );
    check(
      "a non-publisher action is rejected",
      !(await video.red5PublishAllowed(hookSecret, { type: "subscriber", streamID: "lss-stream-key" }))
    );
    check(
      "the invalidation route answers 403 for an invalid token",
      await (async () => {
        const { POST } = await import("../src/app/api/video/red5-auth/invalidate/route");
        const res = await POST(
          new Request("http://panel.invalid/api/video/red5-auth/invalidate?token=wrong-secret", {
            method: "POST",
          })
        );
        const body = (await res.json()) as { result?: unknown };
        return res.status === 403 && body.result === false;
      })()
    );
  } finally {
    if (video && attempted) video.stopIngest("red5");
    fs.rmSync(home, { recursive: true, force: true });
    // Do not erase a log that belonged to a real (currently stopped) install.
    if (logExisted) {
      try {
        fs.truncateSync(logFile, logSize);
      } catch {
        /* the log may not exist if the fake never spawns */
      }
    } else {
      fs.rmSync(logFile, { force: true });
    }
  }
}

main()
  .then(() => {
    console.log(`\n${checks} checks · ${failures ? `${failures} CHECK(S) FAILED` : "ALL CHECKS PASSED"}`);
    if (failures) process.exitCode = 1;
  })
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });

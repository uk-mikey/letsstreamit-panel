#!/usr/bin/env tsx
/**
 * SRS · the panel-side HLS alias/filter and its on_publish refusal.
 *
 * SRS writes every station's HLS into one `live/` folder, so the video proxy
 * cannot rely on the directory to keep stations apart. Two rules matter:
 *
 *   - players ask for `index.m3u8`, but SRS writes `<stream>.m3u8`; the route
 *     must alias the public name to `lss-<key>.m3u8`;
 *   - a request must only reach that station's own manifest or numbered
 *     segment. Another station's file, a nested path, or a crafted prefix must
 *     answer 404 rather than proxy it.
 *
 * The same route is where SRS's `on_publish` hook lands. A wrong token must be
 * refused before the database is touched; otherwise an unauthenticated
 * publisher could go on air.
 *
 * No SRS, ffmpeg, database or network listener is needed. The hook secret is
 * supplied through `SRS_HOOK_SECRET`, so the verifier never creates or reads
 * the real secret file.
 *
 *   npx tsx scripts/verify-srs.ts
 */
import fs from "node:fs";
import path from "node:path";
import { upstreamUrl } from "../src/lib/hls";
import {
  hlsBaseUrl,
  hlsEntryFile,
  resolveHlsFile,
  srsHookSecret,
  videoPathFor,
} from "../src/lib/video";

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

async function main(): Promise<void> {
  const key = "stream-key";
  const base = videoPathFor(key);

  section("SRS · HLS entry alias");
  check("SRS names its manifest after the station key", hlsEntryFile("srs", key) === `${base}.m3u8`);
  const alias = resolveHlsFile("srs", key, "index.m3u8");
  check("the player's index.m3u8 is aliased to SRS's real manifest", alias === `${base}.m3u8`, alias);
  const upstream = alias === null ? null : upstreamUrl(hlsBaseUrl("srs"), "live", { path: alias, query: "" });
  check(
    "the alias reaches SRS's loopback /live listener",
    upstream === `${hlsBaseUrl("srs")}/live/${base}.m3u8?cookieCheck=1`,
    upstream
  );
  check(
    "MediaMTX keeps its per-path index.m3u8 (the alias is not global)",
    resolveHlsFile("mediamtx", key, "index.m3u8") === "index.m3u8"
  );

  section("SRS · only this station's files");
  check("the station's own manifest is allowed", resolveHlsFile("srs", key, `${base}.m3u8`) === `${base}.m3u8`);
  check(
    "the station's own numbered segment is allowed",
    resolveHlsFile("srs", key, `${base}-42.ts`) === `${base}-42.ts`
  );
  check("another station's manifest is rejected", resolveHlsFile("srs", key, "lss-other-key.m3u8") === null);
  check("another station's segment is rejected", resolveHlsFile("srs", key, "lss-other-key-42.ts") === null);
  check(
    "a prefix-adjacent segment is rejected",
    resolveHlsFile("srs", key, `${base}-other-42.ts`) === null
  );
  check("a nested path is rejected", resolveHlsFile("srs", key, `live/${base}.m3u8`) === null);
  check("a non-manifest disguised as index.m3u8 is rejected", resolveHlsFile("srs", key, "index.m3u8.bak") === null);
  check(
    "Red5's underscore segment naming still passes the shared filter",
    resolveHlsFile("red5", key, `${base}_42.ts`) === `${base}_42.ts`
  );

  // SRT is a second protocol on MediaMTX's own ingest, so it must not cost a
  // second server or a second set of station paths — and the panel must open its
  // UDP port, because a TCP rule for the same number lets nothing through.
  const videoSource = fs.readFileSync(path.join(process.cwd(), "src/lib/video.ts"), "utf8");
  check(
    "MediaMTX is configured to accept SRT on its own port",
    /"srt: true",/.test(videoSource) && /`srtAddress: :\$\{SRT_PORT\}`/.test(videoSource)
  );
  check(
    "the SRT port has an env override and a default",
    /process\.env\.VIDEO_SRT_PORT \|\| 8890/.test(videoSource)
  );
  check(
    "only MediaMTX is offered SRT, so the other engines cannot advertise a dead URL",
    /srtPortFor[\s\S]{0,220}normalizeVideoEngine\(engine\) === "mediamtx" \? SRT_PORT : 0/.test(videoSource)
  );

  const route = fs.readFileSync(
    path.join(process.cwd(), "src/app/api/stations/[id]/video/route.ts"),
    "utf8"
  );
  check(
    "the video route resolves files through the tested helper",
    route.includes('resolveHlsFile(engine, st.streamKey ?? "", parsed.path)')
  );
  check(
    "and a rejected file becomes the normal 404",
    /if \(resolvedPath === null\)[\s\S]*?status: 404/.test(route)
  );

  section("SRS · on_publish refusal");
  const secret = "verify-srs-hook-secret";
  const prior = process.env.SRS_HOOK_SECRET;
  process.env.SRS_HOOK_SECRET = secret;
  try {
    check("the verifier's hook secret comes from the environment", srsHookSecret() === secret);

    const { POST } = await import("../src/app/api/video/srs-auth/route");
    const request = (token: string | null): Request => {
      const url = new URL("http://panel.invalid/api/video/srs-auth");
      if (token !== null) url.searchParams.set("token", token);
      return new Request(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "on_publish", app: "live", stream: base }),
      });
    };

    const bad = await POST(request("wrong-secret"));
    check("on_publish with a bad token is refused", bad.status === 403, bad.status);
    check("and the body is not SRS's allow value", (await bad.text()) === "denied");

    const missing = await POST(request(null));
    check("on_publish with no token is refused", missing.status === 403, missing.status);
  } finally {
    if (prior === undefined) delete process.env.SRS_HOOK_SECRET;
    else process.env.SRS_HOOK_SECRET = prior;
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

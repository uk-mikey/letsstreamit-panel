#!/usr/bin/env tsx
/**
 * Are the per-station engine caps real on this host?
 *
 *   npm run check:caps            # every station, human-readable
 *   npm run check:caps -- --json  # the same report as JSON
 *
 * This is the runtime diagnostic, not a unit test: it asks the kernel what each
 * engine's cgroup actually is (`/proc/<pid>/cgroup`) and what the limit files in
 * that cgroup read back as. Run it on the host after installing or upgrading —
 * a panel that could not get a delegated cgroup starts its engines uncapped and
 * says so here, with the reason, instead of leaving a process that only looks
 * capped.
 *
 * Exit status: 0 when every running engine is capped (or none is running), 1
 * when any is uncapped or only partly capped. A host that cannot cap at all is
 * reported as `unsupported` and exits 0 — that is a configuration, not a fault,
 * and the reason is printed.
 */
import { db } from "../src/lib/db";
import { stations } from "../src/lib/schema";
import { inspectStationCaps } from "../src/lib/engine-caps-report";
import { resolveEngineBase } from "../src/lib/engine-limits";

async function main() {
  const json = process.argv.includes("--json");
  const resolved = resolveEngineBase();

  let rows: { id: string; name: string; streamKey: string | null }[] = [];
  try {
    rows = await db()
      .select({ id: stations.id, name: stations.name, streamKey: stations.streamKey })
      .from(stations)
      .orderBy(stations.name);
  } catch (err) {
    console.error(`Could not list stations: ${(err as Error).message}`);
    console.error("Set DATABASE_URL (the panel's .env.local has it) and run again.");
    process.exit(2);
  }

  const reports = rows.map((st) => ({ station: st, report: inspectStationCaps(st) }));

  if (json) {
    console.log(
      JSON.stringify(
        {
          base: resolved.base,
          delegation: resolved.reason,
          uid: typeof process.getuid === "function" ? process.getuid() : null,
          stations: reports.map(({ station, report }) => ({
            id: station.id,
            name: station.name,
            verdict: report.verdict,
            detail: report.detail,
            engines: report.rows.map((row) => ({
              kind: row.kind,
              dir: row.dir,
              pids: row.pids,
              limits: row.limits,
              enforced: row.enforced,
              note: row.note,
            })),
          })),
        },
        null,
        2
      )
    );
  } else {
    console.log("Engine resource caps");
    console.log(`  uid:  ${typeof process.getuid === "function" ? process.getuid() : "?"}`);
    console.log(`  base: ${resolved.base ?? "none"}`);
    if (!resolved.base) console.log(`  why:  ${resolved.reason}`);
    console.log("");
    for (const { station, report } of reports) {
      const mark =
        report.verdict === "enforced"
          ? "ok   "
          : report.verdict === "idle" || report.verdict === "unsupported"
            ? "     "
            : "FAIL ";
      console.log(`${mark}${station.name} — ${report.verdict}`);
      console.log(`      ${report.detail}`);
    }
  }

  const bad = reports.filter(({ report }) => report.verdict === "uncapped" || report.verdict === "partial");
  if (bad.length > 0) {
    console.error(
      `\n${bad.length} station(s) have engines outside their cap. The engine log names the reason, ` +
        `and the panel's unit needs Delegate=yes (plus DelegateSubgroup=panel on systemd 254+).`
    );
    process.exit(1);
  }
  if (!resolved.base) {
    console.log(
      "\nNo cgroup was available, so engines run uncapped. That is reported, not hidden — see the reason above."
    );
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(2);
});

#!/usr/bin/env tsx
/**
 * Red5 · the JRE the panel launches it with.
 *
 * Red5 2.0.53 is compiled for Java 21 (class-file version 65). A host can still
 * have an older default: Ubuntu 22.04 ships Java 17 as /usr/bin/java and often
 * exports JAVA_HOME=…/java-17-openjdk-amd64, while install.sh adds Java 21
 * beside it. Red5's launcher only uses `${JAVA_HOME}/bin/java`, so it died with
 * UnsupportedClassVersionError even though the 21 tree was installed.
 *
 * This check builds fake Java 17 and Java 21 homes and a fake Red5 Free
 * distribution. The launcher records the JAVA_HOME it was given, which proves
 * the panel starts Red5 with the 21 home while the inherited JAVA_HOME is 17.
 * The resolver's other cases (distro discovery, PATH, explicit override and the
 * no-21 fallback) are checked directly against the module.
 *
 *   npx tsx scripts/verify-red5-java.ts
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

/** A JVM tree the resolver can read without running anything real. */
function fakeJvm(root: string, name: string, major: number): string {
  const home = path.join(root, name);
  fs.mkdirSync(path.join(home, "bin"), { recursive: true });
  fs.writeFileSync(path.join(home, "release"), `JAVA_VERSION="${major}.0.5"\n`);
  fs.writeFileSync(path.join(home, "bin", "java"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return home;
}

async function main(): Promise<void> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "lss-red5-java-"));
  const jvmRoot = path.join(home, "jvm");
  const jvmRootOnly17 = path.join(home, "jvm-only-17");
  const emptyRoot = path.join(home, "no-jvm");
  const java21 = fakeJvm(jvmRoot, "java-21-openjdk-amd64", 21);
  const java17 = fakeJvm(jvmRoot, "java-17-openjdk-amd64", 17);
  fakeJvm(jvmRootOnly17, "java-17-openjdk-amd64", 17);
  const javaOverride = fakeJvm(path.join(home, "custom"), "jdk-21", 21);

  // A `java` on PATH the panel could otherwise fall back to. The old code
  // preferred an inherited JAVA_HOME over this too, so it has to be a 21 tree
  // that still loses to nothing but the explicit override.
  const pathHome = fakeJvm(path.join(home, "path-jvm"), "custom", 21);
  const pathBin = path.join(home, "bin");
  fs.mkdirSync(pathBin, { recursive: true });
  fs.writeFileSync(
    path.join(pathBin, "java"),
    `#!/bin/sh\nprintf '    java.home = ${pathHome}\\n    java.specification.version = 21\\n'\n`,
    { mode: 0o755 }
  );

  // Red5 Free is enough for the launch path: both Red5 distributions go through
  // the same branch of spawnIngest() and only RED5_HOME differs.
  const red5 = path.join(home, "red5");
  const recordFile = path.join(home, "launch-java-home.txt");
  const ingress = path.join(BASE_DIR, "stations", "ingress");
  const pidFile = path.join(ingress, "red5free.pid");
  const logFile = path.join(ingress, "red5free.log");

  const priorPid = readPid(pidFile);
  if (priorPid && alive(priorPid)) {
    throw new Error("A real Red5 Free ingest is running; stop it before running verify:red5-java.");
  }

  const logExisted = fs.existsSync(logFile);
  const logSize = logExisted ? fs.statSync(logFile).size : 0;
  let video: typeof import("../src/lib/video") | undefined;

  try {
    fs.mkdirSync(path.join(red5, "conf"), { recursive: true });
    fs.mkdirSync(path.join(red5, "webapps", "live"), { recursive: true });
    fs.writeFileSync(path.join(red5, "conf", "red5.properties"), "rtmp.port=1935\nhttp.port=5080\n");
    fs.writeFileSync(
      path.join(red5, "red5.sh"),
      `#!/bin/sh\nprintf '%s\\n' "$JAVA_HOME" > "${recordFile}"\nexec sleep 120\n`,
      { mode: 0o755 }
    );

    // The host's environment still points Red5 at Java 17; the panel must not
    // hand that value to the launcher.
    process.env.RED5_FREE_HOME = red5;
    process.env.RED5_FREE_BIN = path.join(red5, "red5.sh");
    process.env.RED5_FREE_RTMP_PORT = "19391";
    process.env.RED5_FREE_HTTP_PORT = "15083";
    process.env.RED5_JAVA_HOME = javaOverride;
    process.env.JAVA_HOME = java17;

    video = await import("../src/lib/video");

    section("Red5 · Java home resolution");
    check(
      "an installed Java 21 wins over an inherited Java 17 JAVA_HOME",
      video.resolveRed5JavaHome({ JAVA_HOME: java17, PATH: "" }, [jvmRoot]) === java21,
      video.resolveRed5JavaHome({ JAVA_HOME: java17, PATH: "" }, [jvmRoot])
    );
    check("the Java 17 directory is not mistaken for a Java 21 tree", video.installedJava21Home([jvmRootOnly17]) === undefined);
    check(
      "a Java 21 JAVA_HOME is accepted when no 21 is installed in the distro root",
      video.resolveRed5JavaHome({ JAVA_HOME: javaOverride, PATH: "" }, [emptyRoot]) === javaOverride
    );
    check(
      "RED5_JAVA_HOME overrides the host's Java 17 JAVA_HOME",
      video.resolveRed5JavaHome(
        { RED5_JAVA_HOME: javaOverride, JAVA_HOME: java17, PATH: "" },
        [emptyRoot]
      ) === javaOverride
    );
    check(
      "a Java 21 on PATH is used when JAVA_HOME is 17",
      video.resolveRed5JavaHome({ JAVA_HOME: java17, PATH: pathBin }, [emptyRoot]) === pathHome,
      video.resolveRed5JavaHome({ JAVA_HOME: java17, PATH: pathBin }, [emptyRoot])
    );
    check(
      "with no Java 21 anywhere the inherited JAVA_HOME is still passed through",
      video.resolveRed5JavaHome({ JAVA_HOME: java17, PATH: "" }, [emptyRoot]) === java17
    );

    section("Red5 Free · launch environment");
    const started = await video.ensureIngest("red5free");
    check("the fake Red5 Free install starts", started.ok, started.ok ? "" : started.error);
    await waitFor(() => fs.existsSync(recordFile));
    check("the fake launcher ran", fs.existsSync(recordFile));
    const launchedWith = fs.existsSync(recordFile) ? fs.readFileSync(recordFile, "utf8").trim() : "";
    check(
      "Red5 is launched with the Java 21 home, not the host's Java 17 JAVA_HOME",
      launchedWith === javaOverride,
      launchedWith
    );
    const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").slice(logSize) : "";
    check("no Java 17 warning is written to the ingest log", !log.includes("needs Java 21"), log);
  } finally {
    if (video) video.stopIngest("red5free");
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

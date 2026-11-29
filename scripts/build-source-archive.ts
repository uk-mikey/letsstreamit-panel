/**
 * Writes the source tarball the installer downloads as a static asset.
 *
 * On a self-hosted panel `/source` is built on demand from the files on disk.
 * Cloudflare Workers have no filesystem, so the same archive has to exist
 * before the Worker is bundled: this script calls the route's own `GET` (one
 * allow-list, one tar writer), then writes the bytes to `public/source.tar.gz`.
 * `next.config.ts` rewrites `/source` to that file when it is present.
 *
 * Runs from `prebuild` and `predev`; the file is gitignored.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { GET } from "../src/app/source/route";

async function main(): Promise<void> {
  // The route only reads the URL on a host without a project tree; here the
  // tree exists, so any absolute request URL is a valid placeholder.
  const res = await GET(new Request("http://localhost/source"));
  if (!res.ok) {
    throw new Error(`source route returned ${res.status}: ${await res.text()}`);
  }
  const archive = Buffer.from(await res.arrayBuffer());
  const out = path.join(process.cwd(), "public", "source.tar.gz");
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, archive);
  console.log(`source archive: public/source.tar.gz (${archive.length} bytes)`);
}

main().catch((err: unknown) => {
  console.error(`source archive failed: ${(err as Error).message}`);
  process.exit(1);
});

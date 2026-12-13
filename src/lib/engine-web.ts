/**
 * The public status page a streaming engine serves on its own port.
 *
 * Icecast answers `http://host:port/` out of its `<webroot>`. The distro package
 * ships `status.xsl` (served at `/status.xsl`) but no `index.html`, so a plain
 * visit to the port answered **404** — there was no public page at all. The panel
 * now owns that directory instead of pointing Icecast at a path it does not
 * control:
 *
 *  - the distro's own templates are copied in, so `/status.xsl`,
 *    `/status-json.xsl` and `/admin/` keep behaving exactly as before;
 *  - our `index.html` renders the live stream information in the browser by
 *    reading the server's own `/status-json.xsl` (now playing, listeners, peak,
 *    bitrate, format, tune-in link) and keeps polling, so the page is never a
 *    stale snapshot.
 *
 * Shoutcast DNAS needs none of this: it serves its built-in status page to
 * browsers already (it redirects `/` to `/index.html?sid=1`).
 */
import fs from "node:fs";
import path from "node:path";

/** Distro layouts, newest packaging first. */
const WEB_CANDIDATES = [
  "/usr/share/icecast2/web",
  "/etc/icecast2/web",
  "/usr/share/icecast/web",
  "/usr/local/share/icecast/web",
  // Icecast KH (built from source by install.sh into /opt/icecast-kh) puts its
  // own web files here. It ships `status.xsl` but *not* the JSON transform, so
  // the assets it does have are worth copying and the rest come from the
  // distribution's Icecast 2 package — see the note in `icecastWebRoot`.
  "/opt/icecast-kh/share/icecast/web",
];

const ADMIN_CANDIDATES = [
  "/usr/share/icecast2/admin",
  "/etc/icecast2/admin",
  "/usr/share/icecast/admin",
  "/usr/local/share/icecast/admin",
];

// `/status-json.xsl` (with its helper `xml2json.xslt`) is what the panel itself
// reads for now-playing, listener counts and station health. Icecast KH does not
// ship it — Karl Heyes' fork builds `status.xsl` and leaves the JSON transforms
// to the operator — which is why the copy below is not a nicety on a KH station:
// an install that had only ever built KH had a station whose statistics could
// not be read at all. install.sh installs the distribution's Icecast 2 alongside
// it, and the files the panel copies out of that package are what the KH station
// serves. When neither is present the panel says so instead of leaving an
// operator to wonder why one engine's stations report nothing.
const JSON_STATUS_ASSETS = ["status-json.xsl", "xml2json.xslt"];

/**
 * Files the classic web UI needs. Copied only when we don't have our own copy
 * yet, so a package upgrade does not silently rewrite assets mid-flight.
 */
const TEMPLATE_ASSETS = [
  "status.xsl",
  "style.css",
  "status-json.xsl",
  "server_version.xsl",
  "auth.xsl",
  "xml2json.xslt",
  "icecast.png",
  "key.png",
  "tunein.png",
];

function firstExisting(dirs: string[]): string | null {
  for (const dir of dirs) {
    try {
      if (fs.statSync(dir).isDirectory()) return dir;
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

/** Keep the on-disk page in step with this module (upgrades, wording fixes). */
function writeIfChanged(file: string, content: string): void {
  try {
    if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === content) return;
    fs.writeFileSync(file, content, "utf8");
  } catch {
    /* best effort: a read-only data dir must not stop the engine from starting */
  }
}

/**
 * Prepare (once per call, idempotently) the directory Icecast serves from and
 * return its path. `baseDir` is the panel's data directory.
 */
export function icecastWebRoot(baseDir: string): string {
  const dir = path.join(baseDir, "web");
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* fall through — Icecast will report a missing webroot itself */
  }

  const source = firstExisting(WEB_CANDIDATES);
  if (source) {
    for (const name of TEMPLATE_ASSETS) {
      const from = path.join(/* turbopackIgnore: true */ source, name);
      const to = path.join(dir, name);
      try {
        if (fs.existsSync(/* turbopackIgnore: true */ to) || !fs.existsSync(/* turbopackIgnore: true */ from)) continue;
        fs.copyFileSync(from, to);
      } catch {
        /* one missing asset must not break the rest */
      }
    }
  }

  warnIfJsonStatusMissing(dir);
  writeIfChanged(path.join(dir, "index.html"), STATUS_PAGE_HTML);
  return dir;
}

/** Said once per process: a missing JSON transform is a real degradation. */
let jsonStatusWarned = false;

function warnIfJsonStatusMissing(dir: string): void {
  if (jsonStatusWarned) return;
  try {
    if (JSON_STATUS_ASSETS.every((name) => fs.existsSync(path.join(dir, name)))) return;
    jsonStatusWarned = true;
    console.warn(
      `[icecast] ${JSON_STATUS_ASSETS.join(" and ")} are missing from ${dir} — the panel reads ` +
        `now-playing and listener counts from /status-json.xsl, so stations on this server would ` +
        `report nothing. Installing the distribution's icecast2 package (or copying those two ` +
        `files from an Icecast 2 install) restores it; Icecast KH does not ship them.`
    );
  } catch {
    /* best effort — a read-only webroot must not stop a station starting */
  }
}

/** Icecast's admin UI templates, when the package shipped them. */
export function icecastAdminRoot(): string | null {
  return firstExisting(ADMIN_CANDIDATES);
}

/**
 * Self-contained status page: no external fonts, scripts or styles, so it works
 * on a server with no outbound network access. The inline script only talks to
 * the same origin's `/status-json.xsl`.
 */
export const STATUS_PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Stream status</title>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;background:#0b0d10;color:#eceef2;font:15px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.wrap{max-width:44rem;margin:0 auto;padding:2.5rem 1.25rem 3rem}
.brand{display:flex;align-items:center;gap:.6rem;font-weight:700;font-size:.95rem}
.dot{width:.6rem;height:.6rem;border-radius:99px;background:#3ecf8e;box-shadow:0 0 0 4px rgba(62,207,142,.16)}
.dot.off{background:#6b7382;box-shadow:0 0 0 4px rgba(107,115,130,.16)}
h1{margin:1.15rem 0 .35rem;font-size:1.65rem;letter-spacing:-.02em}
.sub{margin:0;color:#9aa3b2;font-size:.9rem}
.card{margin-top:1.25rem;border:1px solid #262b33;border-radius:.9rem;background:#171b21;padding:1.1rem 1.25rem}
.row{display:flex;flex-wrap:wrap;gap:.5rem 1.5rem;justify-content:space-between;align-items:flex-start}
.now{font-size:1.05rem;font-weight:650}
.meta{color:#9aa3b2;font-size:.72rem;text-transform:uppercase;letter-spacing:.09em}
.stats{margin:.95rem 0 0;display:grid;grid-template-columns:repeat(auto-fit,minmax(7rem,1fr));gap:.7rem}
.stat{background:#12151a;border:1px solid #262b33;border-radius:.6rem;padding:.6rem .7rem}
.stat b{display:block;font-size:1.15rem;letter-spacing:-.01em}
.stat span{color:#9aa3b2;font-size:.7rem;text-transform:uppercase;letter-spacing:.09em}
.actions{margin-top:1rem;display:flex;flex-wrap:wrap;gap:.6rem}
a.btn{display:inline-block;padding:.5rem 1rem;border-radius:.6rem;font-size:.85rem;font-weight:650;text-decoration:none;background:#ff6a1a;color:#fff}
a.btn.ghost{background:transparent;border:1px solid #262b33;color:#eceef2}
footer{margin-top:1.75rem;color:#6b7382;font-size:.78rem}
footer a{color:#9aa3b2;text-decoration:none}
footer a:hover{color:#eceef2}
.empty{margin-top:1.25rem;color:#9aa3b2}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.82rem;word-break:break-all;color:#9aa3b2}
</style>
</head>
<body>
<div class="wrap">
<div class="brand"><span class="dot" id="dot"></span><span id="server">Streaming server</span></div>
<h1 id="heading">Stream status</h1>
<p class="sub" id="sub">Loading status&hellip;</p>
<div id="mounts"></div>
<footer>
<a href="status.xsl">Classic status page</a> &middot; <a href="status-json.xsl">JSON status</a> &middot; Powered by LetsStreamIt
</footer>
</div>
<script>
(function () {
  var mounts = document.getElementById("mounts");
  var heading = document.getElementById("heading");
  var sub = document.getElementById("sub");
  var dot = document.getElementById("dot");
  var server = document.getElementById("server");
  var escaped = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

  function esc(value) {
    return String(value === undefined || value === null ? "" : value)
      .replace(/[&<>"']/g, function (c) { return escaped[c]; });
  }

  function sources(stats) {
    var src = stats && stats.source;
    if (!src) return [];
    return Array.isArray(src) ? src : [src];
  }

  function statRow(value, label) {
    return '<div class="stat"><b>' + esc(value) + '</b><span>' + esc(label) + '</span></div>';
  }

  // The visitor's browser is already talking to the right host and port, so a
  // relative mount path is always correct — Icecast's own listenurl is built
  // from the server's <hostname>, which is a private name like "localhost".
  function mountPath(source) {
    var raw = source.listenurl || "/";
    try { return new URL(raw, window.location.href).pathname; } catch (e) { return raw; }
  }

  function card(source) {
    var mount = mountPath(source);
    var playing = [source.artist, source.title].filter(Boolean).join(" - ");
    if (!playing || playing === "Unknown") playing = "Waiting for track metadata";
    var bitrate = source.bitrate ? source.bitrate + " kbps" : (source.audio_info || "-");
    var format = String(source.server_type || "audio").split("/").pop();
    var genre = source.genre && source.genre !== "various" ? source.genre : "";
    return '<div class="card">'
      + '<div class="row"><div><div class="meta">Now playing</div><div class="now">' + esc(playing) + '</div></div>'
      + '<div style="text-align:right"><div class="meta">' + esc(source.server_name || "Stream") + '</div>'
      + (genre ? '<div class="sub">' + esc(genre) + '</div>' : "") + '</div></div>'
      + '<div class="stats">'
      + statRow(source.listeners === undefined ? "-" : source.listeners, "Listeners")
      + statRow(source.listener_peak === undefined ? "-" : source.listener_peak, "Peak")
      + statRow(bitrate, "Bitrate")
      + statRow(format, "Format")
      + '</div>'
      + '<div class="actions">'
      + '<a class="btn" href="' + esc(mount) + '">Tune in</a>'
      + '<a class="btn ghost" href="status.xsl">Server status</a>'
      + '</div>'
      + '<div class="meta" style="margin-top:.85rem">Mount <code>' + esc(mount) + '</code></div>'
      + '</div>';
  }

  function render(data) {
    var stats = (data && data.icestats) || {};
    server.textContent = stats.server_id || "Streaming server";
    var list = sources(stats);
    if (list.length === 0) {
      dot.className = "dot off";
      heading.textContent = "Stream is offline";
      sub.textContent = "No source is connected to this server right now.";
      mounts.innerHTML = '<p class="empty">The status page refreshes itself every 5 seconds.</p>';
      return;
    }
    dot.className = "dot";
    heading.textContent = list[0].server_name || "Live stream";
    sub.textContent = list.length === 1 ? "One mount point on this server" : list.length + " mount points on this server";
    mounts.innerHTML = list.map(card).join("");
  }

  function offline() {
    dot.className = "dot off";
    heading.textContent = "Stream is offline";
    sub.textContent = "This server is not answering its status request right now.";
  }

  function load() {
    fetch("status-json.xsl?t=" + Date.now(), { cache: "no-store" })
      .then(function (res) { if (!res.ok) throw new Error(String(res.status)); return res.json(); })
      .then(render)
      .catch(offline);
  }

  load();
  setInterval(load, 5000);
})();
</script>
</body>
</html>
`;

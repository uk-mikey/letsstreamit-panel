import { musicPlatformLinksFor, type MusicPlatformSource } from "@/lib/music-platforms";

/**
 * A station's SoundCloud and Mixcloud, rendered with each platform's own
 * official widget.
 *
 * The embeds are plain iframes pointing at the platform's player — no API key,
 * no third-party script tag, and nothing rendered at all until the station has
 * saved a link, so an unconfigured station's page is byte-for-byte what it was
 * before this feature existed.
 */
export function MusicEmbeds({
  station,
  className = "",
}: {
  station: MusicPlatformSource;
  className?: string;
}) {
  const links = musicPlatformLinksFor(station);
  if (links.length === 0) return null;

  return (
    <div className={`grid gap-4 ${links.length > 1 ? "sm:grid-cols-2" : ""} ${className}`}>
      {links.map((link) => (
        <div
          key={link.platform}
          className="rounded-2xl border border-edge bg-panel/70 p-4 text-left backdrop-blur-md"
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold uppercase tracking-wider text-muted">{link.label}</h2>
            <a
              href={link.href}
              target="_blank"
              rel="noreferrer"
              className="rounded-lg border border-edge px-3 py-1 text-xs font-semibold text-muted transition hover:border-edge-strong hover:text-foreground"
            >
              Open
            </a>
          </div>
          <iframe
            src={link.embedUrl}
            title={`${link.label} player`}
            width="100%"
            height={link.embedHeight}
            loading="lazy"
            allow="autoplay; encrypted-media"
            style={{ border: 0, borderRadius: "0.5rem" }}
          />
          <p className="mt-2 truncate text-[11px] text-muted">{link.href}</p>
        </div>
      ))}
    </div>
  );
}

import type { ProviderId, ProviderOption } from "@/lib/oauth-providers";

/**
 * The "or continue with…" row under the password form.
 *
 * Rendered only for providers the server actually holds credentials for — the
 * list is computed in the server component and passed down, so an unconfigured
 * provider is simply absent rather than a button that fails at the redirect.
 *
 * The buttons are plain links (a GET to the start route): no JavaScript is
 * involved in beginning a social sign-in, so it works with the password form's
 * Turnstile widget and any script blockers on the page.
 *
 * The brand marks are inline SVG drawn here — no icon package and no CDN
 * request, the same rule the station's social icons follow.
 */
export function OAuthButtons({ providers, next }: { providers: ProviderOption[]; next?: string | null }) {
  if (providers.length === 0) return null;
  const suffix = next ? `?next=${encodeURIComponent(next)}` : "";

  return (
    <div className="mt-6">
      <div className="flex items-center gap-3">
        <span className="h-px flex-1 bg-edge" aria-hidden />
        <span className="text-xs uppercase tracking-wide text-muted">or</span>
        <span className="h-px flex-1 bg-edge" aria-hidden />
      </div>

      <div className="mt-4 space-y-2">
        {providers.map((provider) => (
          <a
            key={provider.id}
            href={`/api/auth/oauth/${provider.id}${suffix}`}
            className="btn btn-ghost w-full !py-2.5"
          >
            <Mark id={provider.id} />
            Continue with {provider.label}
          </a>
        ))}
      </div>
    </div>
  );
}

function Mark({ id }: { id: ProviderId }) {
  if (id === "google") {
    return (
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden focusable="false">
        <path
          fill="#4285F4"
          d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47a5.53 5.53 0 0 1-2.4 3.63v3h3.86c2.26-2.09 3.56-5.17 3.56-8.87Z"
        />
        <path
          fill="#34A853"
          d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09A11.99 11.99 0 0 0 12 24Z"
        />
        <path
          fill="#FBBC05"
          d="M5.27 14.29a7.2 7.2 0 0 1 0-4.58V6.62H1.29a12 12 0 0 0 0 10.76l3.98-3.09Z"
        />
        <path
          fill="#EA4335"
          d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.69 1.29 6.62l3.98 3.09C6.22 6.86 8.87 4.75 12 4.75Z"
        />
      </svg>
    );
  }

  if (id === "microsoft") {
    return (
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden focusable="false">
        <path fill="#F25022" d="M2 2h9.5v9.5H2z" />
        <path fill="#7FBA00" d="M12.5 2H22v9.5h-9.5z" />
        <path fill="#00A4EF" d="M2 12.5h9.5V22H2z" />
        <path fill="#FFB900" d="M12.5 12.5H22V22h-9.5z" />
      </svg>
    );
  }

  if (id === "facebook") {
    return (
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden focusable="false">
        <path
          fill="#1877F2"
          d="M24 12.07C24 5.4 18.63 0 12 0S0 5.4 0 12.07C0 18.1 4.39 23.09 10.13 24v-8.44H7.08v-3.49h3.05V9.41c0-3.02 1.79-4.69 4.53-4.69 1.31 0 2.68.24 2.68.24v2.97h-1.51c-1.49 0-1.96.93-1.96 1.89v2.26h3.33l-.53 3.49h-2.8V24C19.61 23.09 24 18.1 24 12.07Z"
        />
      </svg>
    );
  }

  // Apple: monochrome, so it inherits the button's own text colour in both themes.
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden focusable="false" fill="currentColor">
      <path d="M17.05 12.53c-.02-2.2 1.8-3.26 1.88-3.31-1.02-1.5-2.62-1.7-3.18-1.73-1.36-.14-2.65.8-3.34.8-.69 0-1.75-.78-2.88-.76-1.48.02-2.85.86-3.61 2.19-1.54 2.67-.39 6.62 1.1 8.79.73 1.06 1.6 2.25 2.75 2.21 1.1-.04 1.52-.71 2.85-.71 1.32 0 1.7.71 2.86.69 1.18-.02 1.93-1.08 2.65-2.15.84-1.23 1.18-2.43 1.2-2.49-.03-.01-2.29-.88-2.31-3.53Z" />
      <path d="M14.9 5.9c.61-.73 1.02-1.75.91-2.77-.88.04-1.94.58-2.57 1.31-.55.64-1.04 1.67-.91 2.66.98.08 1.96-.49 2.57-1.2Z" />
    </svg>
  );
}

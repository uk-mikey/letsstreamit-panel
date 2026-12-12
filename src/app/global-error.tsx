"use client";

/**
 * The last-resort page when the root layout itself fails.
 *
 * It must define its own <html> and <body>. It stays deliberately small: the
 * Freebuff Sites build has a 32 MiB Worker-and-cache budget, and Next's default
 * global error page is cached at 26 KB — enough to push this panel over it.
 */
export default function GlobalError() {
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          background: "#08090b",
          color: "#f5f6f7",
          fontFamily: "system-ui, -apple-system, 'Segoe UI', sans-serif",
        }}
      >
        <main style={{ maxWidth: 420, margin: "18vh auto", padding: "0 20px" }}>
          <h1 style={{ margin: 0, fontSize: 24 }}>Something went wrong</h1>
          <p style={{ marginTop: 12, color: "#9aa1ab", lineHeight: 1.5 }}>
            The page could not load. Reload it to try again.
          </p>
        </main>
      </body>
    </html>
  );
}

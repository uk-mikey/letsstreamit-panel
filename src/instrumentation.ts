/**
 * Next.js instrumentation hook — runs once when the server starts.
 * Applies DB migrations, seeds the admin user from env, starts the scheduler.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  try {
    const { ensureMigrations } = await import("./lib/migrate");
    await ensureMigrations();

    // Give pre-existing stations a public page slug
    try {
      const { backfillSlugs } = await import("./lib/slug");
      await backfillSlugs();
    } catch (err) {
      console.error("[letsstreamit] slug backfill failed:", (err as Error).message);
    }

    // Seed admin from env on first run
    const adminEmail = process.env.ADMIN_EMAIL;
    const adminPassword = process.env.ADMIN_PASSWORD;
    if (adminEmail && adminPassword) {
      const { db } = await import("./lib/db");
      const { users } = await import("./lib/schema");
      const { eq } = await import("drizzle-orm");
      const { hashPassword } = await import("./lib/auth");
      const existing = await db().select({ id: users.id }).from(users).where(eq(users.email, adminEmail.toLowerCase())).limit(1);
      if (existing.length === 0) {
        await db()
          .insert(users)
          .values({
            email: adminEmail.toLowerCase(),
            passwordHash: await hashPassword(adminPassword),
            name: "Admin",
            role: "admin",
            emailVerified: true,
          });
        console.log(`[letsstreamit] seeded admin user ${adminEmail}`);
      }
    }
  } catch (err) {
    console.error("[letsstreamit] startup init failed:", (err as Error).message);
  }

  try {
    const { startScheduler } = await import("./lib/scheduler");
    startScheduler();
  } catch (err) {
    console.error("[letsstreamit] scheduler failed to start:", (err as Error).message);
  }

  // Plugins (operator-installed feature modules, see plugins/README.md).
  // Best-effort: the panel runs without any plugins, so a loader failure is
  // logged and surfaced in Admin → Plugins, never fatal.
  try {
    const { loadPlugins } = await import("./lib/plugins/loader");
    await loadPlugins();
  } catch (err) {
    console.error("[letsstreamit] plugin load failed:", (err as Error).message);
  }

  // FTP access for music uploads (admin toggle in Server settings)
  try {
    const { startFtp } = await import("./lib/ftp");
    await startFtp();
  } catch (err) {
    console.error("[letsstreamit] ftp failed to start:", (err as Error).message);
  }

  // The ports the panel answers on (src/lib/panel-ports.ts). Next binds one port
  // — the one `install.sh` sets with PORT — so any second port an operator asked
  // for (typically 80, on a host whose provider blocks 3000) is a small listener
  // this starts here, proxying to the panel. A port that cannot be bound (no
  // privilege for a below-1024 port, or something else holding it) is reported
  // in Admin → System overview and in the setup wizard; it is never fatal.
  try {
    const { applySavedPanelPorts } = await import("./lib/panel-listener");
    const ports = await applySavedPanelPorts();
    if (ports && ports.extra.length > 0) {
      for (const one of ports.extra) console.log(`[letsstreamit] panel port ${one.port}: ${one.detail}`);
    }
  } catch (err) {
    console.error("[letsstreamit] panel ports failed to start:", (err as Error).message);
  }

  // Repair an nginx site that is already on disk when a certificate is usable:
  // the SSL page's Apply button used to write `server_name _` (so the domain
  // fell through to nginx's stock welcome page), and a renewed certificate has
  // to reach the site an earlier run left behind. A host without the site file
  // is not given one here.
  try {
    const { certificateUsable, nginxSitePath, syncNginxSite } = await import("./lib/nginx");
    const fs = await import("node:fs");
    const siteFile = nginxSitePath();
    if (siteFile && fs.existsSync(siteFile) && certificateUsable()) {
      const site = await syncNginxSite();
      if (!site.ok) {
        console.warn(`[letsstreamit] nginx site refresh: ${site.detail}`);
      } else {
        const { reloadWebServers, serviceStepsMessage } = await import("./lib/web-services");
        const steps = reloadWebServers();
        if (steps.some((step) => !step.ok)) {
          console.warn(`[letsstreamit] nginx reload: ${serviceStepsMessage(steps)}`);
        }
      }
    }
  } catch (err) {
    console.error("[letsstreamit] nginx site refresh failed:", (err as Error).message);
  }

  // The panel's own licence: validate a saved key when its last check is a day
  // old. Best effort and not awaited, so an unreachable licence server never
  // delays the server starting.
  void import("./lib/panel-license")
    .then(({ refreshPanelLicenseIfDue }) => refreshPanelLicenseIfDue())
    .catch((err) => {
      console.error("[letsstreamit] licence check failed:", (err as Error).message);
    });

  // The host firewall, opened for every port this install needs — the panel's own
  // ports, the station range, FTP and the RTMP ingest (src/lib/firewall.ts). Run at
  // boot so a host whose ufw was tightened, or whose station range was changed
  // since the install, gets its rules back without anyone copying commands out of
  // the port check; every rule is a no-op when it is already there. Only a ufw or
  // firewalld that is already running is touched, and `FIREWALL_AUTO=0` skips this
  // pass for a server whose rules are managed elsewhere. Never fatal.
  try {
    const { firewallAuto, openHostFirewall } = await import("./lib/firewall");
    // The same guard the ports routes use, so the boot pass and a ports save
    // cannot disagree about whether this install manages its own rules.
    if (firewallAuto()) {
      const firewall = await openHostFirewall();
      if (firewall.added.length > 0 || firewall.failed.length > 0) {
        console.log(`[letsstreamit] firewall (${firewall.kind}): ${firewall.detail}`);
      }
    }
  } catch (err) {
    console.error("[letsstreamit] firewall rules failed:", (err as Error).message);
  }
}

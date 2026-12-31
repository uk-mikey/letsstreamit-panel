"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert } from "@/components/ui";

/**
 * "App & alerts" card for the installed panel app.
 *
 * Two independent parts:
 *   - Install: shown only when the browser offers the install prompt
 *     (`beforeinstallprompt`, Chrome/Edge/Android). iOS and Firefox have no
 *     prompt API, so the card says how to add it by hand instead of hiding.
 *   - Alerts: one browser at a time. Enabling asks for notification
 *     permission, subscribes through the service worker with the panel's VAPID
 *     public key, and stores the subscription under the signed-in account.
 *
 * Alerts need a secure context (HTTPS or localhost), which is also where
 * service workers work at all — on plain HTTP the card says so.
 */

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

type PushState = "checking" | "insecure" | "unsupported" | "unavailable" | "blocked" | "off" | "on";

function urlBase64ToUint8Array(value: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  const iosStandalone = (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
  return iosStandalone || window.matchMedia("(display-mode: standalone)").matches;
}

export function PwaInstall() {
  const [installEvent, setInstallEvent] = useState<InstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(false);
  const [pushState, setPushState] = useState<PushState>("checking");
  const [publicKey, setPublicKey] = useState("");
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [wantsShift, setWantsShift] = useState(true);
  const [wantsAlerts, setWantsAlerts] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  // Install prompt: the browser fires this once it considers the panel
  // installable. Preventing the default keeps our own button as the trigger.
  useEffect(() => {
    setInstalled(isStandalone());
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstallEvent(e as InstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setInstallEvent(null);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  const load = useCallback(async () => {
    if (typeof window === "undefined") return;
    if (!window.isSecureContext) {
      setPushState("insecure");
      return;
    }
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      setPushState("unsupported");
      return;
    }
    try {
      const res = await fetch("/api/push/web", { cache: "no-store" });
      if (!res.ok) {
        setPushState("unavailable");
        return;
      }
      const data = (await res.json()) as {
        publicKey: string;
        wantsShift: boolean;
        wantsAlerts: boolean;
      };
      setPublicKey(data.publicKey);
      setWantsShift(data.wantsShift);
      setWantsAlerts(data.wantsAlerts);
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      setEndpoint(sub ? sub.endpoint : null);
      if (sub) setPushState("on");
      else if (Notification.permission === "denied") setPushState("blocked");
      else setPushState("off");
    } catch {
      setPushState("unavailable");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function install() {
    if (!installEvent) return;
    setBusy(true);
    try {
      await installEvent.prompt();
      const choice = await installEvent.userChoice;
      if (choice.outcome === "accepted") setInstalled(true);
      setInstallEvent(null);
    } finally {
      setBusy(false);
    }
  }

  async function enableAlerts() {
    setBusy(true);
    setError("");
    setNote("");
    try {
      if (!publicKey) throw new Error("Alert key is not ready. Reload the page and try again.");
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setPushState(permission === "denied" ? "blocked" : "off");
        setError(
          permission === "denied"
            ? "Notifications are blocked for this site. Allow them in your browser's site settings."
            : "Notification permission was not given."
        );
        return;
      }
      await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        });
      }
      const json = sub.toJSON();
      const res = await fetch("/api/push/web", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "subscribe",
          subscription: {
            endpoint: sub.endpoint,
            keys: { p256dh: json.keys?.p256dh ?? "", auth: json.keys?.auth ?? "" },
          },
          wantsShift,
          wantsAlerts,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "The subscription could not be saved.");
      setEndpoint(sub.endpoint);
      setPushState("on");
      setNote("Alerts are on for this browser.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Alerts could not be turned on.");
    } finally {
      setBusy(false);
    }
  }

  async function disableAlerts() {
    setBusy(true);
    setError("");
    setNote("");
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      const current = sub?.endpoint ?? endpoint;
      if (sub) await sub.unsubscribe();
      if (current) {
        await fetch("/api/push/web", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "unsubscribe", endpoint: current }),
        });
      }
      setEndpoint(null);
      setPushState("off");
      setNote("Alerts are off for this browser.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Alerts could not be turned off.");
    } finally {
      setBusy(false);
    }
  }

  async function savePrefs(next: { wantsShift?: boolean; wantsAlerts?: boolean }) {
    const nextShift = next.wantsShift ?? wantsShift;
    const nextAlerts = next.wantsAlerts ?? wantsAlerts;
    setWantsShift(nextShift);
    setWantsAlerts(nextAlerts);
    try {
      const res = await fetch("/api/push/web", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "preferences",
          endpoint: endpoint ?? undefined,
          wantsShift: nextShift,
          wantsAlerts: nextAlerts,
        }),
      });
      if (!res.ok) {
        const data = (await res.json()) as { error?: string };
        throw new Error(data.error || "The preference could not be saved.");
      }
    } catch (e) {
      setWantsShift(wantsShift);
      setWantsAlerts(wantsAlerts);
      setError(e instanceof Error ? e.message : "The preference could not be saved.");
    }
  }

  async function sendTest() {
    setBusy(true);
    setError("");
    setNote("");
    try {
      const res = await fetch("/api/push/web/test", { method: "POST" });
      const data = (await res.json()) as { error?: string; sent?: number; expired?: number; failed?: number };
      if (!res.ok) throw new Error(data.error || "The test notification was not sent.");
      if (data.sent) setNote("Test notification sent. Check this device's notifications.");
      else if (data.expired) setNote("This browser's subscription expired. Turn alerts off, then on again.");
      else setNote("The push service did not accept the test notification.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "The test notification was not sent.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card p-5" aria-label="App and alerts">
      <h2 className="flex items-center gap-2 font-bold">
        <span aria-hidden>📲</span> App &amp; alerts
      </h2>

      <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        {installed ? (
          <span className="badge badge-ok">Installed on this device</span>
        ) : installEvent ? (
          <button type="button" className="btn btn-primary !py-1.5 !text-sm" disabled={busy} onClick={() => void install()}>
            Install app
          </button>
        ) : (
          <span className="text-muted">
            Add to your home screen from the browser menu (Install app / Add to Home Screen).
          </span>
        )}
      </div>

      <div className="mt-4 border-t border-edge pt-4">
        <h3 className="text-sm font-semibold">Push alerts</h3>
        <p className="mt-1 text-xs leading-relaxed text-muted">
          Get a notification when your show starts and when a stream goes down. One browser at a time;
          alerts need HTTPS. On iPhone, add the app to the Home Screen first.
        </p>

        {pushState === "checking" ? <p className="mt-3 text-sm text-muted">Checking alert support…</p> : null}

        {pushState === "insecure" ? (
          <p className="mt-3 text-sm text-muted">Alerts need a secure connection (HTTPS) to this panel.</p>
        ) : null}

        {pushState === "unsupported" ? (
          <p className="mt-3 text-sm text-muted">This browser does not support push alerts.</p>
        ) : null}

        {pushState === "unavailable" ? (
          <p className="mt-3 text-sm text-muted">Sign in to manage alerts for this account.</p>
        ) : null}

        {pushState === "blocked" ? (
          <p className="mt-3 text-sm text-muted">
            Notifications are blocked for this site. Allow them in your browser&apos;s site settings, then reload.
          </p>
        ) : null}

        {pushState === "off" ? (
          <div className="mt-3">
            <button type="button" className="btn btn-primary !py-1.5 !text-sm" disabled={busy} onClick={() => void enableAlerts()}>
              {busy ? "Working…" : "Enable alerts"}
            </button>
          </div>
        ) : null}

        {pushState === "on" ? (
          <div className="mt-3 space-y-2">
            <span className="badge badge-ok">Alerts on for this browser</span>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={wantsShift}
                disabled={busy}
                onChange={(e) => void savePrefs({ wantsShift: e.target.checked })}
              />
              Shift reminders (shows starting soon)
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={wantsAlerts}
                disabled={busy}
                onChange={(e) => void savePrefs({ wantsAlerts: e.target.checked })}
              />
              Stream problem alerts
            </label>
            <div className="flex flex-wrap gap-2 pt-1">
              <button type="button" className="btn btn-ghost !py-1.5 !text-sm" disabled={busy} onClick={() => void sendTest()}>
                Send test
              </button>
              <button type="button" className="btn btn-ghost !py-1.5 !text-sm" disabled={busy} onClick={() => void disableAlerts()}>
                Turn off
              </button>
            </div>
          </div>
        ) : null}

        {error ? (
          <div className="mt-3">
            <Alert>{error}</Alert>
          </div>
        ) : null}
        {note ? (
          <p className="mt-3 text-xs text-muted" role="status">
            {note}
          </p>
        ) : null}
      </div>
    </section>
  );
}

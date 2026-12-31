/**
 * Web Push for the panel's installable app — sender and VAPID keys.
 *
 * Browser push (RFC 8030) needs no account and no vendor key: the browser
 * hands us an endpoint URL and a P-256 key pair, and we sign the request with
 * our own VAPID key pair (RFC 8292) and encrypt the payload to that pair
 * (RFC 8291, `aes128gcm`). Everything here is built on `node:crypto` alone so
 * the panel gains the feature without a new dependency.
 *
 * The VAPID pair is generated once on first use and stored in `settings` under
 * `web_push_vapid`. It is not per-station: every browser subscription is tied
 * to the panel origin, so one pair identifies this panel to every push service.
 */
import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "./db";
import { assertPublicHttpUrl } from "./net-guard";
import { settings } from "./schema";

const VAPID_KEY = "web_push_vapid";

/** Push services accept at most 4 KiB records; stay clear of the framing overhead. */
const MAX_PAYLOAD_BYTES = 3000;

export type VapidKeys = {
  /** Uncompressed P-256 public key (65 bytes) as base64url — also the `k=` header. */
  publicKey: string;
  /** PKCS#8 DER private key as base64url. Never sent anywhere but the JWT signature. */
  privateKey: string;
};

export type WebPushSubscription = {
  endpoint: string;
  p256dh: string;
  auth: string;
};

export type WebPushResult = {
  ok: boolean;
  status?: number;
  /** The push service says this subscription is gone (404/410); delete the row. */
  gone?: boolean;
  error?: string;
};

function generateVapidKeys(): VapidKeys {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  // SPKI DER for a P-256 key is a fixed 26-byte prefix plus the 65-byte point.
  const rawPublic = publicKey.export({ type: "spki", format: "der" }).subarray(-65);
  const derPrivate = privateKey.export({ type: "pkcs8", format: "der" });
  return { publicKey: rawPublic.toString("base64url"), privateKey: derPrivate.toString("base64url") };
}

function parseVapid(raw: string): VapidKeys | null {
  try {
    const parsed = JSON.parse(raw) as Partial<VapidKeys>;
    if (typeof parsed.publicKey !== "string" || typeof parsed.privateKey !== "string") return null;
    if (Buffer.from(parsed.publicKey, "base64url").length !== 65) return null;
    if (Buffer.from(parsed.privateKey, "base64url").length < 32) return null;
    return { publicKey: parsed.publicKey, privateKey: parsed.privateKey };
  } catch {
    return null;
  }
}

async function readVapid(): Promise<VapidKeys | null> {
  const rows = await db().select().from(settings).where(eq(settings.key, VAPID_KEY)).limit(1);
  return rows[0] ? parseVapid(rows[0].value) : null;
}

/**
 * The panel's VAPID key pair, generated on first use.
 *
 * Two requests arriving on a fresh install must not end up with different
 * keys (the browser keeps the public key it subscribed with), so the insert is
 * `ON CONFLICT DO NOTHING RETURNING`: whoever's row survives is the pair every
 * caller returns.
 */
export async function getVapidKeys(): Promise<VapidKeys> {
  const existing = await readVapid();
  if (existing) return existing;
  const generated = generateVapidKeys();
  const inserted = await db()
    .insert(settings)
    .values({ key: VAPID_KEY, value: JSON.stringify(generated) })
    .onConflictDoNothing()
    .returning({ key: settings.key });
  if (inserted.length > 0) return generated;
  const winner = await readVapid();
  if (winner) return winner;
  // A row exists but cannot be parsed: replace it rather than fail every push.
  await db()
    .insert(settings)
    .values({ key: VAPID_KEY, value: JSON.stringify(generated) })
    .onConflictDoUpdate({ target: settings.key, set: { value: JSON.stringify(generated) } });
  return generated;
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

/** Contact address carried in the VAPID token (`sub`). */
function vapidSubject(): string {
  const email = (process.env.ADMIN_EMAIL || "").trim();
  return email.includes("@") ? `mailto:${email}` : "mailto:admin@letsstreamit.local";
}

/**
 * Build and sign the VAPID JWT (ES256) for one push endpoint.
 *
 * `aud` is the push service's origin, not the full endpoint path — the
 * push service checks that the token was minted for it and for no one else.
 */
export function buildVapidAuth(endpoint: string, keys: VapidKeys, nowMs = Date.now()): string {
  const aud = new URL(endpoint).origin;
  const header = b64url(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const claims = b64url(
    JSON.stringify({
      aud,
      exp: Math.floor(nowMs / 1000) + 12 * 3600,
      sub: vapidSubject(),
    })
  );
  const signingInput = `${header}.${claims}`;
  const privateKey = crypto.createPrivateKey({
    key: Buffer.from(keys.privateKey, "base64url"),
    format: "der",
    type: "pkcs8",
  });
  const signature = crypto.sign("sha256", Buffer.from(signingInput), {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return `vapid t=${signingInput}.${b64url(signature)}, k=${keys.publicKey}`;
}

function hmacSha256(key: Buffer, data: Buffer): Buffer {
  return crypto.createHmac("sha256", key).update(data).digest();
}

/**
 * Encrypt one push message in the `aes128gcm` content encoding (RFC 8291).
 *
 * The steps are the RFC's, in its order: ECDH with an ephemeral key gives the
 * secret, HKDF (via HMAC-SHA-256, as the RFC specifies) derives the input key
 * material from the auth secret, and a second HKDF pass with a random salt
 * gives the content key and nonce. The returned buffer is the complete request
 * body: the 86-byte header (salt, record size, key id length, public key), the
 * ciphertext and the GCM tag. The 0x02 byte before the payload is the record
 * delimiter the format requires on the last (here: only) record.
 */
export function encryptPushPayload(sub: Pick<WebPushSubscription, "p256dh" | "auth">, payload: Buffer): Buffer {
  const uaPublic = Buffer.from(sub.p256dh, "base64url");
  const authSecret = Buffer.from(sub.auth, "base64url");
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) throw new Error("Invalid p256dh key.");
  if (authSecret.length !== 16) throw new Error("Invalid auth secret.");
  if (payload.length > MAX_PAYLOAD_BYTES) throw new Error("Push payload is too large.");

  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(uaPublic);

  const prkKey = hmacSha256(authSecret, ecdhSecret);
  const ikm = hmacSha256(
    prkKey,
    Buffer.concat([Buffer.from("WebPush: info\0", "ascii"), uaPublic, asPublic, Buffer.from([1])])
  );
  const salt = crypto.randomBytes(16);
  const prk = hmacSha256(salt, ikm);
  const cek = hmacSha256(prk, Buffer.concat([Buffer.from("Content-Encoding: aes128gcm\0", "ascii"), Buffer.from([1])])).subarray(0, 16);
  const nonce = hmacSha256(prk, Buffer.concat([Buffer.from("Content-Encoding: nonce\0", "ascii"), Buffer.from([1])])).subarray(0, 12);

  const cipher = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final()]);
  const tag = cipher.getAuthTag();

  const recordSize = Buffer.alloc(4);
  recordSize.writeUInt32BE(4096, 0);
  const header = Buffer.concat([salt, recordSize, Buffer.from([asPublic.length]), asPublic]);
  return Buffer.concat([header, ciphertext, tag]);
}

/**
 * Send one Web Push notification to one browser subscription.
 *
 * The endpoint is re-checked with the outbound guard immediately before the
 * request — a subscription URL is typed in by a signed-in account, so without
 * that check the panel could be pointed at an internal address. 404/410 mean
 * the browser dropped the subscription (`gone`), and the caller deletes it.
 */
export async function sendWebPush(
  sub: WebPushSubscription,
  payload: Record<string, unknown>,
  opts: { ttlSeconds?: number; urgency?: "very-low" | "low" | "normal" | "high" } = {}
): Promise<WebPushResult> {
  const guarded = await assertPublicHttpUrl(sub.endpoint);
  if (!guarded.ok) return { ok: false, error: guarded.error };
  const url = guarded.value;
  if (url.protocol !== "https:") return { ok: false, error: "Push endpoints must use https." };

  try {
    const keys = await getVapidKeys();
    const body = encryptPushPayload(sub, Buffer.from(JSON.stringify(payload), "utf8"));
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: buildVapidAuth(url.toString(), keys),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(opts.ttlSeconds ?? 86_400),
        Urgency: opts.urgency ?? "normal",
      },
      body: new Uint8Array(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return { ok: true, status: res.status };
    return { ok: false, status: res.status, gone: res.status === 404 || res.status === 410, error: `Push service answered ${res.status}.` };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

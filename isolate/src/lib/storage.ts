import { createHash, createHmac } from "node:crypto";
import { integrationValue } from "./integration-env";
import { parseHttpUrl, resolvePublicHost } from "./net-guard";

/**
 * Off-site uploads (features 3 & 13): recorded shows and backups leave the box
 * through one door — either an S3-compatible endpoint (AWS S3, Cloudflare R2,
 * Backblaze B2, Wasabi) signed with SigV4, or any HTTP(S) endpoint that
 * accepts an unsigned PUT (WebDAV, an upload gateway, a presigned URL host).
 *
 * Dependency-free on purpose: the panel ships small, and the signer is pure so
 * it can be checked against the published AWS example vectors.
 *
 * Credentials: S3_ENDPOINT, S3_BUCKET, S3_REGION, S3_ACCESS_KEY_ID and
 * S3_SECRET_ACCESS_KEY come from Admin → Integrations (the "Offsite archive"
 * card) or from the server's own environment, which wins per field. The
 * generic relay below is a server setting:
 *      UPLOAD_URL, UPLOAD_TOKEN (optional bearer)
 *      LSI_ALLOW_PRIVATE_UPLOAD=1 to permit a private endpoint (LAN MinIO/WebDAV)
 */

export type UploadResult = { ok: true; location: string } | { ok: false; error: string };

type S3Config = {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
};

export function s3Config(): S3Config | null {
  // The object-store credentials are the "Offsite archive" integration: saved in
  // Admin → Integrations (a server environment variable still wins per field).
  const S3_ENDPOINT = integrationValue("S3_ENDPOINT");
  const S3_BUCKET = integrationValue("S3_BUCKET");
  const S3_ACCESS_KEY_ID = integrationValue("S3_ACCESS_KEY_ID");
  const S3_SECRET_ACCESS_KEY = integrationValue("S3_SECRET_ACCESS_KEY");
  if (!S3_ENDPOINT || !S3_BUCKET || !S3_ACCESS_KEY_ID || !S3_SECRET_ACCESS_KEY) return null;
  return {
    endpoint: S3_ENDPOINT.replace(/\/+$/, ""),
    bucket: S3_BUCKET,
    region: integrationValue("S3_REGION") || "auto",
    accessKeyId: S3_ACCESS_KEY_ID,
    secretAccessKey: S3_SECRET_ACCESS_KEY,
  };
}

export function httpUploadUrl(): string | null {
  const url = process.env.UPLOAD_URL;
  return url ? url.replace(/\/+$/, "") : null;
}

export function remoteConfigured(): boolean {
  return !!s3Config() || !!httpUploadUrl();
}

/** Escape hatch for an endpoint that intentionally lives on the local network. */
function privateUploadsAllowed(): boolean {
  return /^(1|true|yes)$/i.test((process.env.LSI_ALLOW_PRIVATE_UPLOAD ?? "").trim());
}

/**
 * The upload destinations are operator-configured env, but a request built from
 * them still leaves the box, so they get the same treatment as user-supplied
 * URLs: http(s) only, no embedded credentials, and a public address.
 *
 * Self-hosting against MinIO or a WebDAV gateway on the LAN is a supported
 * setup, so that one case is opt-in with `LSI_ALLOW_PRIVATE_UPLOAD=1`.
 *
 * Returns the problem to report, or null when the target is fine.
 */
async function uploadTargetIssue(target: string): Promise<string | null> {
  const parsed = parseHttpUrl(target);
  if (!parsed.ok) return parsed.error;
  if (privateUploadsAllowed()) return null;
  const resolved = await resolvePublicHost(parsed.value.hostname);
  return resolved.ok ? null : resolved.error;
}

export function sha256Hex(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

/** S3 object path with each key segment URI-encoded (canonical URI form). */
export function s3ObjectPath(bucket: string, key: string): string {
  return `/${bucket}/${key.split("/").map(encodeURIComponent).join("/")}`;
}

export type SignInput = {
  method: string;
  /** Canonical URI, already URI-encoded per segment. */
  path: string;
  query?: string;
  host: string;
  region: string;
  service: string;
  accessKeyId: string;
  secretAccessKey: string;
  payloadHash: string;
  /** AWS timestamp form: YYYYMMDDTHHMMSSZ */
  amzDate: string;
  extraHeaders?: Record<string, string>;
};

/**
 * AWS Signature Version 4. Returns the full set of headers to send, including
 * Authorization. Pure function — no clock, no network — so the AWS published
 * example request reproduces byte-for-byte.
 */
export function signAwsRequest(input: SignInput): Record<string, string> {
  const headers: Record<string, string> = {
    host: input.host,
    "x-amz-content-sha256": input.payloadHash,
    "x-amz-date": input.amzDate,
    ...input.extraHeaders,
  };
  const canonical = Object.keys(headers)
    .map((k) => [k.toLowerCase(), String(headers[k]).trim()] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const canonicalHeaders = canonical.map(([k, v]) => `${k}:${v}\n`).join("");
  const signedHeaders = canonical.map(([k]) => k).join(";");
  const canonicalRequest = [
    input.method,
    input.path,
    input.query ?? "",
    canonicalHeaders,
    signedHeaders,
    input.payloadHash,
  ].join("\n");
  const scope = `${input.amzDate.slice(0, 8)}/${input.region}/${input.service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    input.amzDate,
    scope,
    sha256Hex(canonicalRequest),
  ].join("\n");
  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, input.amzDate.slice(0, 8)), input.region), input.service),
    "aws4_request"
  );
  const signature = createHmac("sha256", signingKey).update(stringToSign, "utf8").digest("hex");
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) out[k] = v;
  out.Authorization =
    `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return out;
}

export function amzDate(now = new Date()): string {
  return now.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[-:]/g, "");
}

/** Upload one object to the configured off-site destination. */
export async function uploadFile(
  key: string,
  body: Buffer,
  contentType = "application/octet-stream"
): Promise<UploadResult> {
  const s3 = s3Config();
  if (s3) {
    const issue = await uploadTargetIssue(s3.endpoint);
    if (issue) return { ok: false, error: `S3 endpoint rejected: ${issue}` };
    const base = new URL(s3.endpoint);
    const objectPath = `${base.pathname.replace(/\/$/, "")}${
      s3ObjectPath(s3.bucket, key).startsWith("/") ? s3ObjectPath(s3.bucket, key) : `/${s3ObjectPath(s3.bucket, key)}`
    }`;
    const payloadHash = sha256Hex(body);
    const headers = signAwsRequest({
      method: "PUT",
      path: objectPath,
      host: base.host,
      region: s3.region,
      service: "s3",
      accessKeyId: s3.accessKeyId,
      secretAccessKey: s3.secretAccessKey,
      payloadHash,
      amzDate: amzDate(),
      extraHeaders: { "content-type": contentType },
    });
    try {
      const res = await fetch(`${s3.endpoint}${objectPath}`, {
        method: "PUT",
        headers,
        body: new Uint8Array(body),
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) return { ok: false, error: `S3 endpoint responded ${res.status}` };
      return { ok: true, location: `${s3.endpoint}${objectPath}` };
    } catch (err) {
      return { ok: false, error: (err as Error).message.slice(0, 200) };
    }
  }

  const base = httpUploadUrl();
  if (base) {
    const issue = await uploadTargetIssue(base);
    if (issue) return { ok: false, error: `Upload endpoint rejected: ${issue}` };
    const target = `${base}/${key.split("/").map(encodeURIComponent).join("/")}`;
    const headers: Record<string, string> = { "Content-Type": contentType };
    if (process.env.UPLOAD_TOKEN) headers.Authorization = `Bearer ${process.env.UPLOAD_TOKEN}`;
    try {
      const res = await fetch(target, {
        method: "PUT",
        headers,
        body: new Uint8Array(body),
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) return { ok: false, error: `Upload endpoint responded ${res.status}` };
      return { ok: true, location: target };
    } catch (err) {
      return { ok: false, error: (err as Error).message.slice(0, 200) };
    }
  }

  return {
    ok: false,
    error:
      "Off-site storage is not configured — add an S3 endpoint, bucket and keys in Admin → Integrations.",
  };
}

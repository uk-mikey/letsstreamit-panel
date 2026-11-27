-- Push goes to Apple and Google directly (src/lib/push-providers.ts).
--
-- 0031 built the device registry and the send log assuming a notification
-- service sat in the middle. It no longer does: the panel talks to APNs and FCM
-- itself, with credentials saved in Admin → Integrations → Mobile push, and the
-- caller is authenticated by its own panel API key (`push` scope). Three columns
-- on push_devices are what that needs.
--
--   * `provider` is which service reaches this device: 'fcm', 'apns', or 'auto'
--     (the default — decided from the platform, then from the token's shape).
--     It has to be stored per device, because the same phone hands each service
--     a completely different token and guessing wrong means a notification that
--     silently goes nowhere. Existing rows default to 'auto', which is the
--     behaviour they had before this column existed.
--   * `last_error` / `last_error_at` are the last refusal the service gave for
--     this device's token, written by the send path. Only the phone knows its
--     own token is dead (APNs 410 Unregistered, FCM UNREGISTERED), so the answer
--     is kept on the device rather than only inside a send's history: an operator
--     sees "that phone uninstalled the app" beside the device instead of
--     retrying it forever. A delivery that succeeds clears both.
--
-- No data migration is needed: `transport` on push_notifications keeps its
-- meaning ("how this send went out") and simply gains new values — 'fcm',
-- 'apns', 'fcm+apns' for a mixed audience, or 'log' when no credential is saved.
ALTER TABLE push_devices ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'auto';
ALTER TABLE push_devices ADD COLUMN IF NOT EXISTS last_error text NOT NULL DEFAULT '';
ALTER TABLE push_devices ADD COLUMN IF NOT EXISTS last_error_at timestamptz;

-- Per-station disk allocation and HD sound (src/lib/station-limits.ts).
--
-- disk_quota_mb — how much of the volume one station's media library may use.
--   NULL means "use the server-wide quota" (Admin → Server settings → media
--   quota, or MEDIA_QUOTA_MB), which is what every existing station becomes, so
--   no library changes size because a column appeared. A station created with an
--   allocation of its own carries the number here and the upload guard reads it
--   first (src/lib/media-guard.ts, stationQuotaBytes).
--
-- hd_audio — the "HD sound" option on the create form: the AutoDJ encode is
--   pinned to 320 kbps at 48 kHz stereo. false is every existing station, which
--   keeps encoding at whatever `bitrate` says.
ALTER TABLE stations ADD COLUMN IF NOT EXISTS disk_quota_mb integer;
ALTER TABLE stations ADD COLUMN IF NOT EXISTS hd_audio boolean NOT NULL DEFAULT false;

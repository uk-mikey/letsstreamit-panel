-- Track the in-flight speech-to-text job for an episode so the scheduler can
-- poll it (see src/lib/recordings.ts).
ALTER TABLE recordings ADD COLUMN IF NOT EXISTS transcript_job_id text;

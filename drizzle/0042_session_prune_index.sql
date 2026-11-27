-- The hourly tune-out prune deletes by `ended_at` alone (src/lib/tune-out.ts), and
-- the existing index leads with `station_id`, so that delete could not use it and
-- would scan the whole table every hour. One small index makes the upkeep cheap.
CREATE INDEX IF NOT EXISTS listener_sessions_ended_idx ON listener_sessions(ended_at);

CREATE TABLE IF NOT EXISTS station_polls (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
 question text NOT NULL CHECK (char_length(question) BETWEEN 1 AND 200),
 options jsonb NOT NULL CHECK (jsonb_typeof(options) = 'array' AND jsonb_array_length(options) BETWEEN 2 AND 6),
 closed boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS station_poll_active_uq ON station_polls(station_id) WHERE NOT closed;
CREATE TABLE IF NOT EXISTS poll_votes (
 poll_id uuid NOT NULL REFERENCES station_polls(id) ON DELETE CASCADE,
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 option_index integer NOT NULL CHECK (option_index BETWEEN 0 AND 5),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (poll_id, user_id)
);

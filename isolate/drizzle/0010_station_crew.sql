-- DJ crew: let a station owner invite others to operate the station
-- (src/lib/crew.ts), and opt a station into the public directory.
CREATE TABLE IF NOT EXISTS station_crew (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  email text NOT NULL,
  role text NOT NULL DEFAULT 'dj',
  invited_by uuid REFERENCES users(id) ON DELETE SET NULL,
  invite_token_hash text UNIQUE,
  invited_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz
);

CREATE INDEX IF NOT EXISTS station_crew_station_idx ON station_crew (station_id);
CREATE INDEX IF NOT EXISTS station_crew_user_idx ON station_crew (user_id);
CREATE UNIQUE INDEX IF NOT EXISTS station_crew_email_uq ON station_crew (station_id, email);

-- Public directory listing (src/app/stations): opt-in only, with a genre.
ALTER TABLE stations ADD COLUMN IF NOT EXISTS genre text NOT NULL DEFAULT '';
ALTER TABLE stations ADD COLUMN IF NOT EXISTS directory_opt_in boolean NOT NULL DEFAULT false;

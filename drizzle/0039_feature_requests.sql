-- Feature requests: ideas submitted from the public /features page, triaged in
-- Admin → Requests. `status` is one of new | planned | in_progress | shipped |
-- declined; `hidden` keeps a request out of the public list without deleting it.
CREATE TABLE IF NOT EXISTS feature_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  name text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  area text NOT NULL DEFAULT '',
  title text NOT NULL,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'new',
  admin_note text NOT NULL DEFAULT '',
  hidden boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS feature_requests_status_idx ON feature_requests(status, created_at);

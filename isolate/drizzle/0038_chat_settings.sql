-- Live chat settings: who the station posts as, and the rooms a listener can
-- pick. Departments are JSON text ('' / '[]' = one unlabelled room), and each
-- message remembers the room it was posted in — legacy messages keep ''.
ALTER TABLE stations ADD COLUMN IF NOT EXISTS chat_username text NOT NULL DEFAULT '';
ALTER TABLE stations ADD COLUMN IF NOT EXISTS chat_departments text NOT NULL DEFAULT '[]';
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS department text NOT NULL DEFAULT '';

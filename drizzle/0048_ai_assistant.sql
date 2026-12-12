-- The AI section: one provider key per account, encrypted at rest.
--
-- A user brings their own key (Claude, ChatGPT, Gemini or Grok). The panel never
-- shows it back; it stores the ciphertext and the last four characters, which is
-- enough to tell one key from another without revealing it.

CREATE TABLE IF NOT EXISTS "ai_credentials" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "provider" text NOT NULL,
  "model" text NOT NULL DEFAULT '',
  "key_cipher" text NOT NULL,
  "key_hint" text NOT NULL DEFAULT '',
  "last_used_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("user_id")
);

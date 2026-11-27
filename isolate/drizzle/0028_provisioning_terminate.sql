-- Provisioning: deleting the client account must not erase the service mapping.
--
-- 0027 created provisioned_services.user_id NOT NULL with ON DELETE CASCADE, so
-- `terminate` with deleteClientAccount deleted the mapping row as a side effect
-- of deleting the user. That broke two promises the API makes:
--
--   * 0027's own note — "the row must survive … so a cancellation stays visible
--     rather than looking like a service that never existed" — held for the
--     station (ON DELETE SET NULL) but not for the account.
--   * provisioning_events.service_id references that row, so the FK refused the
--     terminate event: the one action that most needs an audit record was the
--     only one with none, and the failure was invisible because the event log is
--     best-effort. (Observed as `[provisioning] event log failed` on a real
--     terminate-with-account-deletion, with no row written.)
--
-- user_id becomes nullable and the FK nulls it instead of deleting the row, which
-- is exactly what station_id already does. A terminated service now stays on the
-- panel as `terminated` with no account, and re-ordering the same external id
-- reuses the row (the create path already expects that).
--
-- The FK is dropped by name lookup rather than by name: this table is created by
-- 0027 in plain SQL (Postgres names the constraint provisioned_services_user_id_fkey),
-- while an install created by `drizzle-kit push` carries Drizzle's own name
-- (provisioned_services_user_id_users_id_fk). Both must end up the same.
ALTER TABLE provisioned_services ALTER COLUMN user_id DROP NOT NULL;

DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT con.conname
      FROM pg_constraint con
      JOIN pg_attribute att
        ON att.attrelid = con.conrelid AND att.attnum = ANY (con.conkey)
     WHERE con.conrelid = 'provisioned_services'::regclass
       AND con.contype = 'f'
       AND att.attname = 'user_id'
  LOOP
    EXECUTE format('ALTER TABLE provisioned_services DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE provisioned_services
  ADD CONSTRAINT provisioned_services_user_id_users_id_fk
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;

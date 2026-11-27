-- G5 (docs/22), NFR-PRV-03: the audit log is kept for 2 years. It stays append-only (docs/08 §3.8): UPDATE is never
-- allowed, and DELETE only for rows older than 2 years inside a transaction that switched retention on with
-- `SET LOCAL cf.audit_retention = 'on'` (the retention job). The age check is in the database, so no application
-- bug can remove a recent row.
CREATE OR REPLACE FUNCTION audit_logs_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND current_setting('cf.audit_retention', true) = 'on'
     AND OLD.at < now() - interval '2 years' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_logs is append-only (% not allowed)', TG_OP;
END;
$$ LANGUAGE plpgsql;

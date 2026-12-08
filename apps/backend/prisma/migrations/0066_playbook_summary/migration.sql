-- docs/29 §9.3: the insight-summariser skill's prose for a playbook version (the numbers stay in insights, from SQL).
ALTER TABLE "client_playbooks" ADD COLUMN IF NOT EXISTS "summary" JSONB;

-- G3 (docs/22), FR-NIC-02: a client can lock its niche ({title, audience}). Runs for that client then skip the Niche
-- step and the script/research steps write for the locked niche. NULL = not locked.
ALTER TABLE "clients" ADD COLUMN "locked_niche" JSONB;
ALTER TABLE "clients" ADD CONSTRAINT "clients_locked_niche_shape"
  CHECK ("locked_niche" IS NULL OR (jsonb_typeof("locked_niche") = 'object' AND "locked_niche" ? 'title' AND "locked_niche" ? 'audience'));

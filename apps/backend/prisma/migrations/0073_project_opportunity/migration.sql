-- G38 (docs/35): a project made from an intel opportunity remembers it, so research reads that idea's own sources first.
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "opportunity_id" UUID;

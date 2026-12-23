-- G33 (docs/35): media can be archived (hidden from the library, kept) and renamed; delete is refused while in use.
ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "archived_at" TIMESTAMPTZ(3);

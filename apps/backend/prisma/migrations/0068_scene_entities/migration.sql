-- docs/29 §7 V6: the scene asset library. A client's recurring characters, settings and props are entities with a
-- description, an optional reference image, a fixed seed and a licence note; storyboard scenes reference them
-- (scenes.entity_ids), so the same presenter, kitchen or product looks the same across scenes and across videos.
CREATE TABLE IF NOT EXISTS "scene_entities" (
  "id"                 UUID           NOT NULL,
  "workspace_id"       UUID           NOT NULL,
  "client_id"          UUID           NOT NULL,
  "kind"               TEXT           NOT NULL,
  "name"               TEXT           NOT NULL,
  "aliases"            TEXT[]         NOT NULL DEFAULT '{}',
  "description"        TEXT           NOT NULL,
  "reference_asset_id" UUID,
  "seed"               INTEGER        NOT NULL,
  "licence"            TEXT,
  "is_default"         BOOLEAN        NOT NULL DEFAULT false,
  "created_by"         UUID,
  "created_at"         TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"         TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "archived_at"        TIMESTAMPTZ(3),
  CONSTRAINT "scene_entities_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "scene_entities_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "scene_entities_reference_asset_id_fkey" FOREIGN KEY ("reference_asset_id") REFERENCES "media_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "scene_entities_kind_valid" CHECK ("kind" IN ('character', 'setting', 'prop')),
  CONSTRAINT "scene_entities_name_len" CHECK (char_length("name") BETWEEN 1 AND 60),
  CONSTRAINT "scene_entities_default_character" CHECK (NOT "is_default" OR "kind" = 'character')
);
CREATE INDEX IF NOT EXISTS "scene_entities_workspace_idx" ON "scene_entities" ("workspace_id");
-- One live entity per name and kind in a client's library, and at most one default character.
CREATE UNIQUE INDEX IF NOT EXISTS "scene_entities_name_uq" ON "scene_entities" ("client_id", "kind", lower("name")) WHERE "archived_at" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "scene_entities_default_uq" ON "scene_entities" ("client_id") WHERE "is_default" AND "archived_at" IS NULL;

ALTER TABLE "scenes" ADD COLUMN IF NOT EXISTS "entity_ids" UUID[] NOT NULL DEFAULT '{}';

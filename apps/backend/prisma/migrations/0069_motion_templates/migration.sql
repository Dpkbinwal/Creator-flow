-- docs/29 §7 V10: the Motion template registry. A template is a named, versioned set of brand tokens and allowed
-- presets; every save is a new row (version + 1), so a run can record exactly which version it rendered with.
-- Projects pick a template by key and always use its latest live version.
CREATE TABLE IF NOT EXISTS "motion_templates" (
  "id"           UUID           NOT NULL,
  "workspace_id" UUID           NOT NULL,
  "key"          TEXT           NOT NULL,
  "version"      INTEGER        NOT NULL,
  "name"         TEXT           NOT NULL,
  "description"  TEXT,
  "tokens"       JSONB          NOT NULL DEFAULT '{}',
  "presets"      TEXT[]         NOT NULL,
  "created_by"   UUID,
  "created_at"   TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "archived_at"  TIMESTAMPTZ(3),
  CONSTRAINT "motion_templates_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "motion_templates_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "motion_templates_key_valid" CHECK ("key" ~ '^[a-z0-9][a-z0-9-]{1,38}$'),
  CONSTRAINT "motion_templates_version_positive" CHECK ("version" >= 1),
  CONSTRAINT "motion_templates_presets_nonempty" CHECK (cardinality("presets") >= 1)
);
CREATE UNIQUE INDEX IF NOT EXISTS "motion_templates_key_version_uq" ON "motion_templates" ("workspace_id", "key", "version");

ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "motion_template_key" TEXT;

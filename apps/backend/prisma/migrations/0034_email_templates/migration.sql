-- docs/25: branded HTML email templates editable from Admin → Email templates.
ALTER TABLE "outbound_messages" ADD COLUMN "html" TEXT, ADD COLUMN "template_key" TEXT, ADD COLUMN "template_version" INTEGER;
CREATE INDEX "outbound_messages_template_key_created_at_idx" ON "outbound_messages"("template_key", "created_at");

CREATE TABLE "email_templates" (
  "key" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "published_version" INTEGER,
  "draft" JSONB,
  "updated_by" UUID,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "email_templates_pkey" PRIMARY KEY ("key")
);

CREATE TABLE "email_template_versions" (
  "id" UUID NOT NULL,
  "key" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "content" JSONB NOT NULL,
  "note" TEXT,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "email_template_versions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "email_template_versions_key_version_key" ON "email_template_versions"("key", "version");
ALTER TABLE "email_template_versions" ADD CONSTRAINT "email_template_versions_key_fkey" FOREIGN KEY ("key") REFERENCES "email_templates"("key") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "email_layout" (
  "id" TEXT NOT NULL DEFAULT 'default',
  "data" JSONB NOT NULL,
  "updated_by" UUID,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "email_layout_pkey" PRIMARY KEY ("id")
);

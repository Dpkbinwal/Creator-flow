-- docs/38 §3.3 Product to ad: a product page read into a brief (facts, editable claims, the real photos imported into
-- the media library) and the ad variants written from it. A kept variant becomes a video (made_video_id).
CREATE TABLE IF NOT EXISTS "product_briefs" (
  "id" UUID PRIMARY KEY,
  "workspace_id" UUID NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "client_id" UUID NOT NULL REFERENCES "clients"("id") ON DELETE CASCADE,
  "url" TEXT NOT NULL,
  "final_url" TEXT,
  "title" TEXT,
  "description" TEXT,
  -- Decimal as text ("1299.5"): shown, never computed with.
  "price" TEXT,
  "currency" TEXT,
  "brand" TEXT,
  -- string[]; editable by the team before any variant is written.
  "claims" JSONB NOT NULL DEFAULT '[]',
  "claims_edited" BOOLEAN NOT NULL DEFAULT false,
  -- media_assets ids (kind image) in page order, at most 6.
  "image_asset_ids" JSONB NOT NULL DEFAULT '[]',
  "images_found" INTEGER NOT NULL DEFAULT 0,
  -- json-ld | open-graph | html
  "source" TEXT,
  -- queued | reading | ready | failed
  "status" TEXT NOT NULL DEFAULT 'queued',
  "error" TEXT,
  "provider_id" TEXT,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "product_briefs_ws_client_idx" ON "product_briefs" ("workspace_id", "client_id", "created_at");

CREATE TABLE IF NOT EXISTS "ad_variants" (
  "id" UUID PRIMARY KEY,
  "workspace_id" UUID NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "brief_id" UUID NOT NULL REFERENCES "product_briefs"("id") ON DELETE CASCADE,
  -- problem | story | unboxing | compare | offer
  "angle" TEXT NOT NULL,
  "hook" TEXT NOT NULL,
  "cover" TEXT NOT NULL,
  "style" TEXT NOT NULL,
  "length_sec" INTEGER NOT NULL,
  -- [{ text, caption, imageIndex }]: one line per scene.
  "lines" JSONB NOT NULL,
  "kept" BOOLEAN NOT NULL DEFAULT false,
  -- Customer story: the real review the team pasted; without one the variant is a labelled dramatisation.
  "review_text" TEXT,
  "dramatised" BOOLEAN NOT NULL DEFAULT false,
  "provider_id" TEXT,
  -- Set when "make" claims the variant (one video per variant).
  "made_at" TIMESTAMPTZ(3),
  "made_video_id" UUID REFERENCES "videos"("id") ON DELETE SET NULL,
  "made_run_id" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "ad_variants_brief_idx" ON "ad_variants" ("brief_id", "created_at");
CREATE INDEX IF NOT EXISTS "ad_variants_ws_idx" ON "ad_variants" ("workspace_id");

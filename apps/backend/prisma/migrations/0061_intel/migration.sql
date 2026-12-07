-- docs/29 §8: content intelligence, part 1. Per-client sources (RSS/Atom feeds and web pages) fetched by workers
-- through the SSRF-safe fetcher; items deduplicated by exact hash and SimHash; parent-child chunks searchable with
-- Postgres full-text search (GIN). Vectors come later: the dev/prod image (postgres:16-alpine) has no pgvector, so
-- chunks carry model_id / dimension for the embedding column a later migration adds once the image has the extension.

CREATE TABLE "intel_sources" (
  "id"             UUID        NOT NULL,
  "workspace_id"   UUID        NOT NULL,
  "client_id"      UUID        NOT NULL,
  "kind"           TEXT        NOT NULL,
  "url"            TEXT        NOT NULL,
  "title"          TEXT        NOT NULL,
  "status"         TEXT        NOT NULL DEFAULT 'active',
  "last_error"     TEXT,
  "fail_count"     INTEGER     NOT NULL DEFAULT 0,
  "etag"           TEXT,
  "last_modified"  TEXT,
  "fetch_every_min" INTEGER    NOT NULL DEFAULT 180,
  "next_fetch_at"  TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,
  "last_fetched_at" TIMESTAMPTZ(3),
  "lease_until"    TIMESTAMPTZ(3),
  "created_by"     UUID,
  "created_at"     TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"     TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "intel_sources_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "intel_sources_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "intel_sources_kind_valid" CHECK ("kind" IN ('rss', 'web')),
  CONSTRAINT "intel_sources_status_valid" CHECK ("status" IN ('active', 'paused', 'error'))
);
CREATE UNIQUE INDEX "intel_sources_client_id_url_key" ON "intel_sources"("client_id", "url");
CREATE INDEX "intel_sources_status_next_fetch_at_idx" ON "intel_sources"("status", "next_fetch_at");
CREATE INDEX "intel_sources_workspace_id_idx" ON "intel_sources"("workspace_id");

CREATE TABLE "intel_items" (
  "id"            UUID        NOT NULL,
  "workspace_id"  UUID        NOT NULL,
  "client_id"     UUID        NOT NULL,
  "source_id"     UUID        NOT NULL,
  "url"           TEXT        NOT NULL,
  "title"         TEXT        NOT NULL,
  "author"        TEXT,
  "published_at"  TIMESTAMPTZ(3),
  "text"          TEXT        NOT NULL,
  "content_hash"  TEXT        NOT NULL,
  "simhash"       BIGINT      NOT NULL,
  "keywords"      TEXT[]      NOT NULL DEFAULT ARRAY[]::TEXT[],
  "duplicate_of"  UUID,
  "fetched_at"    TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "tsv"           TSVECTOR GENERATED ALWAYS AS (setweight(to_tsvector('simple', coalesce("title", '')), 'A') || setweight(to_tsvector('simple', left("text", 20000)), 'B')) STORED,
  CONSTRAINT "intel_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "intel_items_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "intel_sources"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "intel_items_client_id_content_hash_key" ON "intel_items"("client_id", "content_hash");
CREATE INDEX "intel_items_client_id_fetched_at_idx" ON "intel_items"("client_id", "fetched_at");
CREATE INDEX "intel_items_tsv_idx" ON "intel_items" USING GIN ("tsv");

CREATE TABLE "intel_chunks" (
  "id"            UUID        NOT NULL,
  "workspace_id"  UUID        NOT NULL,
  "client_id"     UUID        NOT NULL,
  "item_id"       UUID        NOT NULL,
  "seq"           INTEGER     NOT NULL,
  "text"          TEXT        NOT NULL,
  "model_id"      TEXT,
  "dimension"     INTEGER,
  "tsv"           TSVECTOR GENERATED ALWAYS AS (to_tsvector('simple', "text")) STORED,
  CONSTRAINT "intel_chunks_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "intel_chunks_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "intel_items"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "intel_chunks_item_id_seq_key" ON "intel_chunks"("item_id", "seq");
CREATE INDEX "intel_chunks_client_id_idx" ON "intel_chunks"("client_id");
CREATE INDEX "intel_chunks_tsv_idx" ON "intel_chunks" USING GIN ("tsv");

CREATE TABLE "intel_opportunities" (
  "id"            UUID        NOT NULL,
  "workspace_id"  UUID        NOT NULL,
  "client_id"     UUID        NOT NULL,
  "cluster_key"   TEXT        NOT NULL,
  "title"         TEXT        NOT NULL,
  "angle"         TEXT        NOT NULL,
  "hooks"         JSONB       NOT NULL DEFAULT '[]',
  "format"        TEXT        NOT NULL,
  "length_s"      INTEGER     NOT NULL,
  "platform"      TEXT,
  "score"         INTEGER     NOT NULL,
  "relevance"     DOUBLE PRECISION NOT NULL,
  "velocity"      DOUBLE PRECISION NOT NULL,
  "novelty"       DOUBLE PRECISION NOT NULL,
  "prior"         DOUBLE PRECISION NOT NULL,
  "mentions"      INTEGER     NOT NULL,
  "sources"       INTEGER     NOT NULL,
  "item_ids"      UUID[]      NOT NULL DEFAULT ARRAY[]::UUID[],
  "citations"     JSONB       NOT NULL DEFAULT '[]',
  "status"        TEXT        NOT NULL DEFAULT 'new',
  "status_by"     UUID,
  "first_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_seen_at"  TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "intel_opportunities_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "intel_opportunities_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "intel_opportunities_status_valid" CHECK ("status" IN ('new', 'used', 'dismissed'))
);
CREATE UNIQUE INDEX "intel_opportunities_client_id_cluster_key_key" ON "intel_opportunities"("client_id", "cluster_key");
CREATE INDEX "intel_opportunities_client_id_status_score_idx" ON "intel_opportunities"("client_id", "status", "score");

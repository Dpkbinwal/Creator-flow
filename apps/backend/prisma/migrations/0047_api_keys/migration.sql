-- docs/29 §6.1: API keys. Only the SHA-256 of the key is stored; the key acts as its creator (RBAC still applies to
-- that user) and only on routes that allow keys, within its scopes.
CREATE TABLE "api_keys" (
  "id"           UUID        NOT NULL,
  "workspace_id" UUID        NOT NULL,
  "created_by"   UUID        NOT NULL,
  "name"         TEXT        NOT NULL,
  "prefix"       TEXT        NOT NULL,
  "token_hash"   TEXT        NOT NULL,
  "scopes"       TEXT[]      NOT NULL DEFAULT ARRAY[]::TEXT[],
  "expires_at"   TIMESTAMPTZ(3),
  "last_used_at" TIMESTAMPTZ(3),
  "revoked_at"   TIMESTAMPTZ(3),
  "created_at"   TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "api_keys_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "api_keys_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "api_keys_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "api_keys_token_hash_key" ON "api_keys"("token_hash");
CREATE INDEX "api_keys_workspace_id_idx" ON "api_keys"("workspace_id");

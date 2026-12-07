-- docs/29 §6.2: OAuth 2.1 authorization server for remote MCP clients (Claude connectors, Claude Code).
-- Clients: CIMD (client_id is an https URL to its metadata document, cached here) or dynamic registration (cfc_…).
-- A grant is one connection {client, user, workspace, scopes, resource}; tokens hang off it and only their SHA-256 is
-- stored. Refresh tokens rotate; presenting a used one again revokes the whole grant (replay = theft).
CREATE TABLE "oauth_clients" (
  "id"            TEXT        NOT NULL,
  "kind"          TEXT        NOT NULL,
  "name"          TEXT        NOT NULL,
  "redirect_uris" TEXT[]      NOT NULL DEFAULT ARRAY[]::TEXT[],
  "fetched_at"    TIMESTAMPTZ(3),
  "created_at"    TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "oauth_clients_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "oauth_clients_kind_valid" CHECK ("kind" IN ('cimd', 'dcr'))
);

CREATE TABLE "oauth_grants" (
  "id"           UUID        NOT NULL,
  "client_id"    TEXT        NOT NULL,
  "user_id"      UUID        NOT NULL,
  "workspace_id" UUID        NOT NULL,
  "scopes"       TEXT[]      NOT NULL DEFAULT ARRAY[]::TEXT[],
  "resource"     TEXT        NOT NULL,
  "last_used_at" TIMESTAMPTZ(3),
  "revoked_at"   TIMESTAMPTZ(3),
  "revoke_reason" TEXT,
  "created_at"   TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "oauth_grants_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "oauth_grants_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "oauth_clients"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "oauth_grants_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "oauth_grants_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "oauth_grants_workspace_id_idx" ON "oauth_grants"("workspace_id");
CREATE INDEX "oauth_grants_user_id_idx" ON "oauth_grants"("user_id");

CREATE TABLE "oauth_codes" (
  "code_hash"      TEXT        NOT NULL,
  "grant_id"       UUID        NOT NULL,
  "redirect_uri"   TEXT        NOT NULL,
  "code_challenge" TEXT        NOT NULL,
  "expires_at"     TIMESTAMPTZ(3) NOT NULL,
  "used_at"        TIMESTAMPTZ(3),
  CONSTRAINT "oauth_codes_pkey" PRIMARY KEY ("code_hash"),
  CONSTRAINT "oauth_codes_grant_id_fkey" FOREIGN KEY ("grant_id") REFERENCES "oauth_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "oauth_tokens" (
  "token_hash" TEXT        NOT NULL,
  "grant_id"   UUID        NOT NULL,
  "kind"       TEXT        NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "used_at"    TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "oauth_tokens_pkey" PRIMARY KEY ("token_hash"),
  CONSTRAINT "oauth_tokens_kind_valid" CHECK ("kind" IN ('access', 'refresh')),
  CONSTRAINT "oauth_tokens_grant_id_fkey" FOREIGN KEY ("grant_id") REFERENCES "oauth_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "oauth_tokens_grant_id_idx" ON "oauth_tokens"("grant_id");
CREATE INDEX "oauth_tokens_expires_at_idx" ON "oauth_tokens"("expires_at");

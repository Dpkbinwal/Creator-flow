-- docs/29 §8.3: fact-checking a generated script against the client's own sources. One row per factual claim of a
-- script version, with its verdict; evidence rows keep the exact quote (re-checked against the stored chunk) and the
-- chunk it came from. A contradicted claim holds the run at the fact_review gate until it is overridden with a reason.

CREATE TABLE "claims" (
  "id"              UUID        NOT NULL,
  "workspace_id"    UUID        NOT NULL,
  "client_id"       UUID        NOT NULL,
  "script_id"       UUID        NOT NULL,
  "seq"             INTEGER     NOT NULL,
  "sentence"        INTEGER     NOT NULL,
  "text"            TEXT        NOT NULL,
  "verdict"         TEXT        NOT NULL,
  "overridden_by"   UUID,
  "override_reason" TEXT,
  "overridden_at"   TIMESTAMPTZ(3),
  "created_at"      TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "claims_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "claims_script_id_fkey" FOREIGN KEY ("script_id") REFERENCES "scripts"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "claims_verdict_valid" CHECK ("verdict" IN ('supported', 'contradicted', 'unsupported'))
);
CREATE UNIQUE INDEX "claims_script_id_seq_key" ON "claims"("script_id", "seq");
CREATE INDEX "claims_workspace_id_idx" ON "claims"("workspace_id");

CREATE TABLE "claim_evidence" (
  "id"        UUID        NOT NULL,
  "claim_id"  UUID        NOT NULL,
  "chunk_id"  UUID,
  "url"       TEXT        NOT NULL,
  "title"     TEXT        NOT NULL,
  "quote"     TEXT        NOT NULL,
  "stance"    TEXT        NOT NULL,
  CONSTRAINT "claim_evidence_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "claim_evidence_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "claims"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "claim_evidence_chunk_id_fkey" FOREIGN KEY ("chunk_id") REFERENCES "intel_chunks"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "claim_evidence_stance_valid" CHECK ("stance" IN ('supports', 'contradicts'))
);
CREATE INDEX "claim_evidence_claim_id_idx" ON "claim_evidence"("claim_id");

-- Multi-tenant SaaS step 1: the workspace Owner role. Kept in its own migration because Postgres cannot use a newly
-- added enum value inside the same transaction that adds it (0016 backfills owners).
ALTER TYPE "MemberRole" ADD VALUE IF NOT EXISTS 'owner' BEFORE 'admin';

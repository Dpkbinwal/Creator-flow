-- docs/35 G28: the go-live checklist belongs to the installation, not to a customer workspace. One set of sign-offs,
-- kept under the nil UUID; platform staff see and sign it. UAT feedback stays per workspace (uat_feedback).
ALTER TABLE "launch_items" DROP CONSTRAINT IF EXISTS "launch_items_workspace_id_fkey";

-- Keep the newest sign-off of each item (and the go-live decision) as the installation's.
INSERT INTO "launch_items" ("workspace_id", "key", "status", "note", "by_user_id", "by_name", "at")
SELECT DISTINCT ON ("key") '00000000-0000-0000-0000-000000000000'::uuid, "key", "status", "note", "by_user_id", "by_name", "at"
FROM "launch_items" WHERE "workspace_id" <> '00000000-0000-0000-0000-000000000000'::uuid
ORDER BY "key", "at" DESC
ON CONFLICT ("workspace_id", "key") DO NOTHING;

DELETE FROM "launch_items" WHERE "workspace_id" <> '00000000-0000-0000-0000-000000000000'::uuid;

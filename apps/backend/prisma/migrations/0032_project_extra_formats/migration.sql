-- G3 (docs/22), FR-REN-04 (Could): a project can also get 1:1 and 16:9 versions of every render. Each is its own media
-- version (format '1x1' / '16x9', the same version number as the 9:16 master it is made from).
ALTER TABLE "projects" ADD COLUMN "extra_formats" TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE "projects" ADD CONSTRAINT "projects_extra_formats_valid" CHECK ("extra_formats" <@ ARRAY['1x1', '16x9']::text[]);

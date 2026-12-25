-- docs/37 phase C: the story's joined full cut (which video and version, chapter marks, description, QC).
ALTER TABLE stories ADD COLUMN IF NOT EXISTS full_cut JSONB;

-- Home dashboard mode switch (Shorts · Story · Audio): what kind of content a project makes.
-- shorts = the normal pipeline (one video per idea, usually 9:16); story = docs/37 Story Mode (a stories row, 16:9 chapters);
-- audio = reserved for Audio mode (podcast-style episodes), not produced yet.
ALTER TABLE projects ADD COLUMN kind text NOT NULL DEFAULT 'shorts';
ALTER TABLE projects ADD CONSTRAINT projects_kind_valid CHECK (kind IN ('shorts', 'story', 'audio'));
UPDATE projects SET kind = 'story' WHERE id IN (SELECT project_id FROM stories);
CREATE INDEX projects_workspace_kind_idx ON projects (workspace_id, kind);

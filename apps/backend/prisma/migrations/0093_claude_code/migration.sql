-- Claude Code on this laptop (AI models → Claude Code): the workspace switch. NULL = off; otherwise the model the
-- signed-in `claude` CLI uses for writing, Motion scenes and drawings. Billed to the person's own subscription.
ALTER TABLE workspaces ADD COLUMN claude_code text;
ALTER TABLE workspaces ADD CONSTRAINT workspaces_claude_code_valid CHECK (claude_code IS NULL OR claude_code IN ('sonnet', 'haiku', 'opus'));

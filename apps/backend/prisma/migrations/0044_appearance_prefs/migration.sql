-- Settings → Appearance: palette per mode, glass, pinned sidebar, font and UI scale. JSON so new options need no
-- migration; the API validates the shape (AppearancePrefs in @cf/shared) and fills missing keys with defaults.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "appearance" JSONB NOT NULL DEFAULT '{}';

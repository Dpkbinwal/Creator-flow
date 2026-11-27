-- Motion preview copy: the exact HTML plus a small player driver (play/pause/seek over postMessage) for the sandboxed preview.
ALTER TABLE "motion_versions" ADD COLUMN "preview_asset_id" UUID;

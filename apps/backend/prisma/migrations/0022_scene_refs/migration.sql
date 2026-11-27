-- G2 (docs/22). All additive and nullable / defaulted: no behaviour change until a project opts in.
-- FR-VID-02: a project can let Cheap-mode scenes use a matching stock clip (Pexels / Pixabay) before the Ken Burns still.
ALTER TABLE "projects" ADD COLUMN "stock_footage" BOOLEAN NOT NULL DEFAULT false;
-- FR-SB-03: one character reference image per storyboard, reused for every scene flagged as a character scene.
ALTER TABLE "storyboards" ADD COLUMN "character_ref_asset_id" UUID;
-- FR-MED-03: a scene can use a Media Library asset instead of generating its visual.
ALTER TABLE "scenes" ADD COLUMN "asset_id" UUID;

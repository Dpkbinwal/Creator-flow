-- G3 (docs/22), FR-REN-01: a client's videos can open and close on its logo (brand_kits.logo_asset_id, which exists
-- since 0001). Off by default; the Edit & render step adds a logo card before and after the scenes when on.
ALTER TABLE "brand_kits" ADD COLUMN "intro_outro" BOOLEAN NOT NULL DEFAULT false;

-- docs/26 caption styles: a brand kit picks the default animated caption look for its client's videos, and a video can
-- override it (NULL = the brand kit decides; a NULL brand kit = karaoke, the original look). Applied on the next render.
ALTER TABLE "brand_kits" ADD COLUMN "caption_style" TEXT;
ALTER TABLE "brand_kits" ADD CONSTRAINT "brand_kits_caption_style_valid" CHECK ("caption_style" IS NULL OR "caption_style" IN ('karaoke', 'word_pop', 'highlight', 'bounce', 'typewriter', 'clean'));
ALTER TABLE "videos" ADD COLUMN "caption_style" TEXT;
ALTER TABLE "videos" ADD CONSTRAINT "videos_caption_style_valid" CHECK ("caption_style" IS NULL OR "caption_style" IN ('karaoke', 'word_pop', 'highlight', 'bounce', 'typewriter', 'clean'));

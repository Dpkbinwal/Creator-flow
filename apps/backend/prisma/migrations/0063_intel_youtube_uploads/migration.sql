-- docs/29 §8 (Stage 5 exit: "RSS + uploads + YouTube sources"): a client's YouTube channels (their Atom feed) and
-- documents the team uploads become intel sources too. Uploads are never fetched (next_fetch_at stays NULL) and are
-- kept until removed, so the pruner skips their items.
ALTER TABLE "intel_sources" DROP CONSTRAINT "intel_sources_kind_valid";
ALTER TABLE "intel_sources" ADD CONSTRAINT "intel_sources_kind_valid" CHECK ("kind" IN ('rss', 'web', 'youtube', 'upload'));

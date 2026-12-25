// The ONLY importable surface of the intel module (docs/06 §4 boundary rules).
export { IntelModule } from '../intel.module';
export { IntelService } from '../internal/intel.service';
export { quoteMatches } from '../internal/extract';
// docs/38 §3.3: the page reader helpers (product pages in the ads module).
export { decodeEntities, htmlToText, robotsAllows } from '../internal/extract';
export { plainFetchError } from '../internal/fetch-errors';
// docs/38 §3.6 Trend and competitor radar.
export { RadarService } from '../internal/radar.service';

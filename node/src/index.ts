export {
  createGeoResolver,
  mergeRecords,
  srcOf,
  type GeoResolver,
  type GeoResolverOptions,
  type MergeMode,
  type Provenance,
} from "./resolver.js";
export {
  mapRecord,
  mapXdbRecord,
  normalizeCountry,
  subset,
  type GeoInfo,
  type GeoField,
  type RawCity,
  type RawXdb,
} from "./geo.js";
export {
  ensureDb,
  ensureIp2region,
  readDbBuffer,
  DEFAULT_ORIGIN,
  type GeoDbOptions,
  type EnsureResult,
} from "./db.js";
export { XdbReader, type XdbRecord } from "./xdb.js";
export type { GeoSource, SourceRecord } from "./source.js";
export { MaxmindSource } from "./maxmind-source.js";
export { Ip2regionSource } from "./ip2region-source.js";

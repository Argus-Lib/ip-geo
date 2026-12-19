/**
 * Source abstraction. A `GeoSource` wraps one database (MaxMind mmdb, ip2region xdb,
 * …) behind a uniform `lookup`, so the resolver can compose several and merge their
 * results without caring which reader is underneath. Adding a new format is a new
 * adapter file, not a change to the merge engine.
 */
import type { GeoInfo } from "./geo.js";

/** A source's answer for one IP: a GeoInfo plus the id of the source that produced it. */
export interface SourceRecord extends GeoInfo {
  /** Source id (e.g. "geolite2", "ip2region"). */
  src: string;
}

/** One addressable geo database. One instance is built per configured source. */
export interface GeoSource {
  /** Stable id, surfaced as `GeoInfo.src`. */
  readonly id: string;
  /**
   * Resolve one IP, or null when the source has no usable record. A source that
   * carries no coordinates (e.g. ip2region) must return `lat/lon` as null — the
   * merge fills those from a coordinate-bearing source.
   */
  lookup(ip: string | null | undefined): SourceRecord | null;
  /** The artifact version this source is reading. */
  version(): string;
}

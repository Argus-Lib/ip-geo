/**
 * MaxMind GeoLite2-City source: the global, English-named, coordinate-bearing
 * baseline. Wraps `mmdb-lib` so the dependency stays isolated to this one file.
 */
import { type CityResponse, Reader } from "mmdb-lib";
import { type GeoInfo, type RawCity, mapRecord } from "./geo.js";
import type { GeoSource, SourceRecord } from "./source.js";

export class MaxmindSource implements GeoSource {
  readonly id = "geolite2";
  private readonly reader: Reader<CityResponse>;
  private readonly ver: string;

  constructor(buf: Buffer, version: string) {
    this.reader = new Reader<CityResponse>(buf);
    this.ver = version;
  }

  lookup(ip: string | null | undefined): SourceRecord | null {
    if (!ip) return null;
    let rec: RawCity | null;
    try {
      rec = this.reader.get(ip) as RawCity | null;
    } catch {
      rec = null; // invalid IP literal → no record
    }
    if (!rec) return null;
    const geo: GeoInfo = mapRecord(rec);
    if (!geo.country && !geo.region && !geo.city && geo.lat === null && geo.lon === null) {
      return null; // nothing usable
    }
    return { ...geo, src: this.id };
  }

  version(): string {
    return this.ver;
  }
}

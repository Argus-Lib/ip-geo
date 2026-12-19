/**
 * ip2region source: a country/region/city database that is far denser than GeoLite2
 * at China province/city level (measured: CN region/city coverage 22/22 vs 5/22 on a
 * sample). It carries **no coordinates**, so it can only fill country/region/city. Its
 * names are kept verbatim (native language: Chinese for CN, English elsewhere).
 */
import { type GeoInfo, mapXdbRecord } from "./geo.js";
import type { GeoSource, SourceRecord } from "./source.js";
import { XdbReader } from "./xdb.js";

export class Ip2regionSource implements GeoSource {
  readonly id = "ip2region";
  private readonly reader: XdbReader;
  private readonly ver: string;

  constructor(buf: Buffer, version: string) {
    this.reader = new XdbReader(buf);
    this.ver = version;
  }

  lookup(ip: string | null | undefined): SourceRecord | null {
    const rec = this.reader.search(ip);
    if (!rec) return null;
    const geo: GeoInfo = mapXdbRecord(rec);
    if (!geo.country && !geo.region && !geo.city) return null; // e.g. "Reserved" rows
    return { ...geo, src: this.id };
  }

  version(): string {
    return this.ver;
  }
}

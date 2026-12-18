/**
 * The resolver: acquire the db once (async), then do synchronous, in-memory
 * geo lookups per request — no network on the hot path.
 *
 *   const geo = await createGeoResolver();               // installs db to local cache
 *   const where = geo.lookup("8.8.8.8");                 // {country:'US', region:null, ...}
 *
 * A restart finds the cached copy and touches the network zero times (see db.ts).
 */
import { readFileSync } from "node:fs";
import { Reader, type CityResponse } from "mmdb-lib";
import { ensureDb, type GeoDbOptions } from "./db.js";
import { mapRecord, subset, type GeoField, type GeoInfo, type RawCity } from "./geo.js";

export interface GeoResolverOptions extends GeoDbOptions {
  /** Return only these fields (full tuple is still computed). Default: all. */
  fields?: GeoField[];
}

export interface GeoResolver {
  /** Resolve country/region/city/lat/lon for an IP. Invalid/absent → all-null. */
  lookup(ip: string | null | undefined, countryHint?: string | null): GeoInfo;
  /** The artifact version the resolver is reading. */
  version(): string;
  /** Local path of the open database. */
  dbPath(): string;
  /** Re-acquire (may pick a new version) and reopen. */
  refresh(): Promise<void>;
  /** Release the loaded reader. After close(), lookup() throws. */
  close(): void;
}

const EMPTY: GeoInfo = { country: null, region: null, city: null, lat: null, lon: null };

/**
 * Build a resolver. Loads the whole database into memory once (~48 MB); `lookup`
 * is then a synchronous trie descent, so share one resolver across requests.
 */
export async function createGeoResolver(options: GeoResolverOptions = {}): Promise<GeoResolver> {
  let meta = await ensureDb(options);
  let reader: Reader<CityResponse> | null = new Reader<CityResponse>(readFileSync(meta.path));

  function lookup(ip: string | null | undefined, countryHint?: string | null): GeoInfo {
    if (!ip || !reader) return EMPTY;
    let rec: RawCity | null;
    try {
      rec = reader.get(ip) as RawCity | null;
    } catch {
      rec = null; // invalid IP literal → no record
    }
    const g = mapRecord(rec, countryHint);
    return options.fields ? subset(g, options.fields) : g;
  }

  return {
    lookup,
    version: () => meta.version,
    dbPath: () => meta.path,
    refresh: async () => {
      meta = await ensureDb({ ...options, force: true });
      reader = new Reader<CityResponse>(readFileSync(meta.path));
    },
    close: () => {
      reader = null;
    },
  };
}

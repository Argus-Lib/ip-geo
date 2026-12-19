/**
 * The resolver: acquire the configured databases once (async), then answer lookups
 * synchronously in memory — no network on the hot path.
 *
 *   const geo = await createGeoResolver();                 // GeoLite2 only
 *   geo.lookup("8.8.8.8");                                 // {country:'US', …}
 *
 *   const merged = await createGeoResolver({ ip2region: true });
 *   merged.lookup("114.114.114.114");  // {country:'CN', region:'江苏省', city:'南京市', src:'ip2region', …}
 *
 * With more than one source, fields are merged per-field in source order: the first
 * source that has a value wins (`country` first). GeoLite2 leads (global, English,
 * coordinates); ip2region fills the nulls it is denser on (China province/city).
 * A single source reproduces the original behavior exactly (no `src`).
 */
import { readFileSync } from "node:fs";
import { type GeoDbOptions, ensureDb, ensureIp2region } from "./db.js";
import { type GeoField, type GeoInfo, normalizeCountry, subset } from "./geo.js";
import { Ip2regionSource } from "./ip2region-source.js";
import { MaxmindSource } from "./maxmind-source.js";
import type { GeoSource, SourceRecord } from "./source.js";

/** Which source leads when merging. "prefer" = GeoLite2 wins (default). */
export type MergeMode = "prefer" | "fallback";

/** Per-field source id after a merge (null where no source had a value). */
export interface Provenance {
  country: string | null;
  region: string | null;
  city: string | null;
  lat: string | null;
  lon: string | null;
}

export interface GeoResolverOptions extends GeoDbOptions {
  /** Return only these fields (full tuple is still computed). Default: all. */
  fields?: GeoField[];
  /**
   * Enable the second source (ip2region, an 11 MB CN-dense xdb). Default false —
   * with it off the resolver behaves exactly as before (GeoLite2 only, no `src`).
   */
  ip2region?: boolean;
  /** "prefer" (default): GeoLite2 leads. "fallback": ip2region leads, GeoLite2 fills. */
  prefer?: MergeMode;
  /** Fully override the source list (advanced / tests). Bypasses ensure*+fetch. */
  sources?: GeoSource[];
}

export interface GeoResolver {
  /** Resolve country/region/city/lat/lon for an IP. Invalid/absent → all-null. */
  lookup(ip: string | null | undefined, countryHint?: string | null): GeoInfo;
  /** Per-field source ids behind `lookup(ip)` (all-null for absent/invalid input). */
  provenance(ip: string | null | undefined): Provenance;
  /** Resolve many IPs in order (same result as calling `lookup` on each). */
  lookupBatch(ips: ReadonlyArray<string | null | undefined>): GeoInfo[];
  /** Source ids in merge order (e.g. ["geolite2", "ip2region"]). */
  sourceIds(): string[];
  /** The artifact version a given source is reading, or null if unknown. */
  sourceVersion(id: string): string | null;
  /** The primary source's artifact version (GeoLite2). */
  version(): string;
  /** Local path of the open primary database. */
  dbPath(): string;
  /** Re-acquire (may pick a new version) and reopen all sources. */
  refresh(): Promise<void>;
  /** Release the loaded readers. After close(), lookup() returns all-null. */
  close(): void;
}

const EMPTY: GeoInfo = { country: null, region: null, city: null, lat: null, lon: null };
const NULL_PROV: Provenance = { country: null, region: null, city: null, lat: null, lon: null };

/**
 * Merge per-field across ordered sources: the first source with a non-null value
 * wins for that field. Pure + exported so the rule is unit-testable without a DB.
 */
export function mergeRecords(recs: ReadonlyArray<SourceRecord | null | undefined>): {
  geo: GeoInfo;
  prov: Provenance;
} {
  const list = recs.filter((r): r is SourceRecord => r != null);
  if (list.length === 0) return { geo: { ...EMPTY }, prov: { ...NULL_PROV } };
  const pick = <K extends GeoField>(field: K): { v: GeoInfo[K]; s: string | null } => {
    for (const r of list) {
      const v = r[field];
      if (v !== null && v !== undefined) return { v, s: r.src };
    }
    return { v: null, s: null };
  };
  const country = pick("country");
  const region = pick("region");
  const city = pick("city");
  const lat = pick("lat");
  const lon = pick("lon");
  const geo: GeoInfo = {
    country: country.v as string | null,
    region: region.v as string | null,
    city: city.v as string | null,
    lat: lat.v as number | null,
    lon: lon.v as number | null,
  };
  return {
    geo,
    prov: { country: country.s, region: region.s, city: city.s, lat: lat.s, lon: lon.s },
  };
}

/** Attach only the requested fields (a fresh 5-field object; `src` added by caller). */
function narrow(g: GeoInfo, fields: GeoField[] | undefined): GeoInfo {
  return fields ? subset(g, fields) : { ...g };
}

/**
 * Which source id should back the `src` scalar: the source of the MOST SPECIFIC
 * populated field among those the caller actually requested (city → region →
 * country → lat → lon). Pure + exported. Returns null when nothing matched.
 */
export function srcOf(prov: Provenance, fields?: GeoField[]): string | null {
  const order: GeoField[] = ["city", "region", "country", "lat", "lon"];
  const allowed = fields ? new Set(fields) : null;
  for (const f of order) {
    if ((!allowed || allowed.has(f)) && prov[f]) return prov[f];
  }
  return null;
}

/**
 * Build a resolver. Loads each configured database into memory once (~48 MB for
 * GeoLite2, ~11 MB more with ip2region); `lookup` is then synchronous, so share one
 * resolver across requests.
 */
export async function createGeoResolver(options: GeoResolverOptions = {}): Promise<GeoResolver> {
  let sources: GeoSource[] = [];
  let paths: Record<string, string> = {};
  let closed = false;

  async function acquire(): Promise<void> {
    if (options.sources) {
      sources = [...options.sources];
      paths = {};
      return;
    }
    const mmdb = await ensureDb(options);
    const built: GeoSource[] = [new MaxmindSource(readFileSync(mmdb.path), mmdb.version)];
    const p: Record<string, string> = { geolite2: mmdb.path };
    if (options.ip2region) {
      const xdb = await ensureIp2region(options);
      built.push(new Ip2regionSource(readFileSync(xdb.path), xdb.version));
      p.ip2region = xdb.path;
    }
    // "prefer" → GeoLite2 first; "fallback" → ip2region first (GeoLite2 fills nulls).
    sources = options.prefer === "fallback" ? built.reverse() : built;
    paths = p;
  }

  await acquire();
  const mergeEnabled = sources.length > 1;

  function resolve(
    ip: string | null | undefined,
    countryHint?: string | null,
  ): { geo: GeoInfo; prov: Provenance } {
    // Falsy input → all-null (a hint never fabricates a record from nothing).
    if (closed || sources.length === 0 || !ip) {
      return { geo: { ...EMPTY }, prov: { ...NULL_PROV } };
    }
    const recs = sources.map((s) => s.lookup(ip));
    const { geo, prov } = mergeRecords(recs);
    if (!mergeEnabled) {
      // Legacy single-source path: hint fills a missing country.
      geo.country = geo.country ?? normalizeCountry(countryHint);
      return { geo, prov };
    }
    if (!geo.country) {
      const hint = normalizeCountry(countryHint);
      if (hint) {
        geo.country = hint;
        prov.country = "hint";
      }
    }
    return { geo, prov };
  }

  /** `lookup` core: subset to `fields`, attaching `src` only in merged mode. */
  function lookup(ip: string | null | undefined, countryHint?: string | null): GeoInfo {
    const { geo, prov } = resolve(ip, countryHint);
    const out = narrow(geo, options.fields);
    if (mergeEnabled) out.src = srcOf(prov, options.fields);
    return out;
  }

  return {
    lookup,
    provenance: (ip) => resolve(ip).prov,
    lookupBatch: (ips) => ips.map((ip) => lookup(ip)),
    sourceIds: () => sources.map((s) => s.id),
    sourceVersion: (id) => sources.find((s) => s.id === id)?.version() ?? null,
    version: () => sources[0]?.version() ?? "unknown",
    dbPath: () => paths[sources[0]?.id ?? ""] ?? "",
    refresh: async () => {
      await acquire();
      closed = false; // a refresh after close() fully revives the resolver
    },
    close: () => {
      closed = true;
      sources = [];
    },
  };
}

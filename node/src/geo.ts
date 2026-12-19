/**
 * @argus-lib/ip-geo — IP → {country, region, city, lat, lon} from a GeoLite2-City
 * database. Parse rules are field-for-field identical to the openplatform
 * `mapCityRecord` (MaxMind record → GeoInfo) so a consumer can swap the two
 * without any result drift. Reference: spec/README.md.
 */

/** A resolved geo record. Every field is null when the DB has no value for it. */
export interface GeoInfo {
  /** ISO 3166-1 alpha-2 country code, or null when unknown. */
  country: string | null;
  /** Province / state / first subdivision name. */
  region: string | null;
  /** City name. */
  city: string | null;
  /** Latitude, rounded to 4 decimals (≈11 m). */
  lat: number | null;
  /** Longitude, rounded to 4 decimals. */
  lon: number | null;
  /**
   * Source id behind the **most specific populated field** of a multi-source merge
   * (city → region → country → lat → lon), so `src` names whichever source pinned
   * the place most precisely. Absent on a single-source resolve, so a plain GeoLite2
   * record is unchanged. Use `resolver.provenance()` for the per-field breakdown.
   */
  src?: string | null;
}

/** Minimal shape of a GeoLite2-City record (only the fields we read). */
interface RawCity {
  country?: { iso_code?: string };
  registered_country?: { iso_code?: string };
  subdivisions?: Array<{ names?: Record<string, string> }>;
  city?: { names?: Record<string, string> };
  location?: { latitude?: number; longitude?: number };
}

/** Minimal shape of an ip2region row (see `./xdb.js`). */
interface RawXdb {
  countryCode?: string | null;
  country?: string | null;
  region?: string | null;
  city?: string | null;
}

const NULL_GEO: GeoInfo = { country: null, region: null, city: null, lat: null, lon: null };

/**
 * ip2region's sentinel for non-routable / reserved ranges (loopback, private,
 * multicast, …). The MaxMind DB returns *no* record for these (→ all-null), so we
 * map the literal here too, keeping the two sources consistent.
 */
const RESERVED = "Reserved";

/** Uppercase ISO-2 only; MaxMind's placeholder codes (XX/T1/ZZ) and anything else → null. */
export function normalizeCountry(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cc = raw.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc) || cc === "XX" || cc === "T1" || cc === "ZZ") return null;
  return cc;
}

/** 4-decimal round (≈11 m, statistics-grade); non-finite → null; `-0` normalised to `0`. */
function coord(v: number | undefined): number | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  const r = Math.round(v * 10_000) / 10_000;
  return r === 0 ? 0 : r; // avoid -0
}

/**
 * Map a MaxMind City record to GeoInfo. Pure + exported so the rules
 * (country / registered_country fallback, first-subdivision region, English
 * names, coordinate rounding) are unit-testable without a database and can be
 * pinned by conformance vectors.
 *
 * `countryHint` (e.g. a Cloudflare `CF-IPCountry` captured cheaply upstream) is a
 * country-only fallback used when the DB yields no country.
 */
export function mapRecord(rec: RawCity | null | undefined, countryHint?: string | null): GeoInfo {
  const country =
    normalizeCountry(rec?.country?.iso_code) ||
    normalizeCountry(rec?.registered_country?.iso_code) ||
    normalizeCountry(countryHint);
  if (!rec && !country) return NULL_GEO;
  return {
    country,
    region: rec?.subdivisions?.[0]?.names?.en ?? null,
    city: rec?.city?.names?.en ?? null,
    lat: coord(rec?.location?.latitude),
    lon: coord(rec?.location?.longitude),
  };
}

/**
 * Map an ip2region row to GeoInfo. Pure + exported like `mapRecord`. ip2region is a
 * country/region/city source only — it carries **no coordinates**, so lat/lon are
 * always null. Names are kept as-is (the source's native language: Chinese for CN,
 * English elsewhere). For a non-routable row (country `Reserved`, e.g. loopback /
 * private / multicast) we return all-null to match MaxMind's "no record".
 */
export function mapXdbRecord(rec: RawXdb | null | undefined): GeoInfo {
  const country = normalizeCountry(rec?.countryCode) ?? normalizeCountry(rec?.country ?? null);
  if (!rec || country === RESERVED || rec.country === RESERVED) return NULL_GEO;
  return {
    country,
    region: rec.region ?? null,
    city: rec.city ?? null,
    lat: null,
    lon: null,
  };
}

/** The five core fields a caller can request via `subset` (never `src`). */
export type GeoField = "country" | "region" | "city" | "lat" | "lon";

/** Narrow a full record to the caller's requested fields (omitted keys → null). */
export function subset(g: GeoInfo, fields: GeoField[]): GeoInfo {
  const want = new Set(fields);
  return {
    country: want.has("country") ? g.country : null,
    region: want.has("region") ? g.region : null,
    city: want.has("city") ? g.city : null,
    lat: want.has("lat") ? g.lat : null,
    lon: want.has("lon") ? g.lon : null,
  };
}

export type { RawCity, RawXdb };

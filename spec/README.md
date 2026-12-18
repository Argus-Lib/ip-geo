# ip-geo — specification (language-neutral)

Resolve an IP address to `{ country, region, city, lat, lon }` from a
**GeoLite2-City** database. This is the contract every port (Node first, then
Go/Rust/Python/…) must satisfy so results are identical across languages.

## Model: single versioned file, installed locally

There is **no sharding**. The whole `GeoLite2-City.mmdb` (~48 MB, global,
City-level) is the artifact. Each consumer:

1. Ensures the db exists **locally** — cached copy if present (zero network),
   otherwise fetch the versioned artifact from the origin, **verify sha256**,
   atomically install it.
2. Opens it with any MaxMind reader and answers lookups in memory.

A restart finds the cached copy and never re-hits the network. This is the whole
"put the data in one directory on GitHub, every project reads it (through its
local cache)" model — for a single file instead of 53k shards, which fits a
persistent backend far better. (A `shard` mode may be added later for
edge/low-memory consumers; `lookup` stays identical, so it's non-breaking.)

## Data source & license

- **Primary:** MaxMind GeoLite2-City (edition `GeoLite2-City`, `ip_version=6`,
  languages incl. `en`). Global: 240+ territories, ~200k cities.
- **License:** the data is **CC BY-SA 4.0** (via the GeoLite2 EULA) —
  redistributable with **attribution** and **share-alike**. See `NOTICE` and
  `LICENSE-DATA.md`. Code in this repo is Apache-2.0.
- **Coverage caveat (measured):** GeoLite2 is strong globally but sparse for
  **China city-level** (many CN IPs give country only). Consumers needing CN
  depth can later merge an additional CC-BY-SA source; each merged record carries
  a `src` provenance id (reserved) and a source-priority rule.

## Output shape

```
GeoInfo {
  country: string|null   // ISO 3166-1 alpha-2, uppercase
  region:  string|null   // first subdivision name (English)
  city:    string|null   // city name (English)
  lat:     number|null   // latitude, rounded to 4 decimals (≈11 m)
  lon:     number|null   // longitude, rounded to 4 decimals
}
```

## Parse rules (MAXIMUM-PRIORITY — must match exactly)

Given the record `rec` that the reader returns for the IP (`null` if no match):

```
normalizeCountry(raw):
    if raw is empty/whitespace → null
    cc = uppercase(trim(raw))
    if not /^[A-Z]{2}$/   → null
    if cc in {XX, T1, ZZ} → null            // MaxMind placeholder codes
    return cc

country = normalizeCountry(rec.country.iso_code)
       || normalizeCountry(rec.registered_country.iso_code)     // fallback
       || normalizeCountry(countryHint)                          // caller hint (optional)

region  = rec.subdivisions[0].names["en"]  || null    // FIRST subdivision, English only
city    = rec.city.names["en"]             || null    // English only — never zh-CN etc.
lat     = round4(rec.location.latitude)    || null
lon     = round4(rec.location.longitude)   || null

rec == null → all fields null (a hint may still set country, if the port applies hints)
```

- `round4(v)` = `Math.round(v * 10000) / 10000`, non-finite → null, and `-0` → `0`.
- Missing nested objects/keys are treated as absent (never throw).
- Invalid IP literals and reserved ranges (loopback, private, multicast) are
  simply not present in GeoLite2 → the reader returns null → all-null result.

## IP input handling

The port must accept IPv4 and IPv6 text forms, including:
- IPv4-mapped IPv6 `::ffff:a.b.c.d` → resolved to the embedded IPv4.
- 6to4 `2002:xxxx:xxxx::/...` and other MaxMind-embedded-IPv4 ranges → whatever
  the reference reader returns for that string. **Do not pre-demapping by hand**
  if you use a compliant reader — it is handled internally. (The Node port relies
  on `mmdb-lib`; other ports must reproduce its demap/embed behavior so vectors
  match.)

## Artifact contract — `version.json`

Published alongside the db (Release asset / Pages path / orphan `data` branch):

```json
{
  "version":   "2026.12.01",                 // cache-namespace key (build date)
  "file":      "GeoLite2-City.mmdb",          // primary artifact name at origin
  "gz":        "GeoLite2-City.mmdb.gz",        // optional compressed form
  "sha256":    "<hex>",                        // of the uncompressed mmdb
  "bytes":     50342380,
  "source":    { "type": "GeoLite2-City", "build_epoch": "…",
                 "license": "CC-BY-SA-4.0", "attribution": "This product includes GeoLite2 data created by MaxMind, available from https://www.maxmind.com" }
}
```

Resolution rules for a port's `ensure`:
- explicit local path → use as-is.
- else cached `<cacheDir>/<version>/GeoLite2-City.mmdb` with matching sha256 → use (offline).
- else fetch `origin/<file>` (or `<version>/…`), gunzip if the body starts with
  the gzip magic (`1f 8b`), verify sha256, `write tmp → rename` (atomic).
- fetch failure → serve the stale cache if any (never throw over a network blip).
- read-only cache FS → fall back to a temp dir; still succeed.

## Conformance

`spec/vectors/geo-lookup-v1.json` — curated IPs (continents, IPv6, `::ffff:`,
6to4, loopback/private/invalid) with `expect` generated from a **specific build**
(`version` recorded in the file). A port passes when its `lookup` reproduces each
`expect` **on the same database build**. Regenerate with `make vectors`.

Edge families the vectors pin:
- IPv6 `2001:4860:4860::8888` and `2002:0808:0808::1` (6to4 of 8.8.8.8) → same as
  the embedded IPv4.
- `::ffff:8.8.8.8` → identical to `8.8.8.8`.
- `127.0.0.1`, `10.0.0.1`, `256.1.1.1`, `""` → all-null.

## Measured (Node port, GeoLite2-City build 2026-12-01)

- load: ~54 ms (single 48 MB `readFileSync` + open); ~30 µs/lookup.
- parity: `ip-geo.lookup` == independently-written `mapCityRecord` rules over
  thousands of real records (see `test/golden.test.ts`).

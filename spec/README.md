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
  languages incl. `en`). Global: 240+ territories, ~200k cities. License **CC BY-SA
  4.0** (via the GeoLite2 EULA).
- **Secondary (optional):** ip2region v4 (`.xdb`), a country/region/city source
  **dense for China**. License **Apache-2.0 OR MIT** (permissive). Served as its own
  artifact; merged in memory at lookup time (see "Multi-source merge").
- **Coverage (measured, GeoLite2-City 2026-12-01 vs ip2region v4 2026-10-14):** on a
  22-IP CN sample GeoLite2 gave country/region/city 22/**5**/**5** and ip2region
  22/**22**/**22**; country agreed 22/22. Globally ip2region's `region` coverage is
  also higher. So the two compose well: GeoLite2 leads (global, English, coordinates),
  ip2region fills the nulls it is denser on. See `NOTICE` and `LICENSE-DATA.md`.

## Output shape

```
GeoInfo {
  country: string|null   // ISO 3166-1 alpha-2, uppercase
  region:  string|null   // first subdivision name
  city:    string|null   // city name
  lat:     number|null   // latitude, rounded to 4 decimals (≈11 m)
  lon:     number|null   // longitude, rounded to 4 decimals
  src?:    string|null    // source id behind the most specific field — MERGED MODE ONLY
}
```

`region`/`city` are the **GeoLite2 (English) names** on the single-source path. In
merged mode an ip2region-filled `region`/`city` is kept in the source's own language
(Chinese for CN) — the one deliberate divergence from "English only", since that name
is what the second source actually provides. `src` is omitted entirely (not `null`)
on the single-source path.

## Multi-source merge

A resolver may hold more than one source. Order matters: **sources are tried
left-to-right per field, and the first non-null value wins** (`country` first, then
`region`, `city`, `lat`, `lon`):

```
merge([recA, recB, …]):
  for each field in [country, region, city, lat, lon]:
    geo[field] = first rec[i][field] that is non-null
    prov[field] = that rec[i].src
  geo.src = prov.city ?? prov.region ?? prov.country ?? prov.lat ?? prov.lon ?? null
```

Default order is `[geolite2, ip2region]` (`prefer: "prefer"`): GeoLite2 supplies
country/coordinates and any English region/city it has; ip2region fills only what
GeoLite2 left null (its CN province/city). `prefer: "fallback"` reverses the order.
Per-field source ids are exposed via `provenance()`; `lookupBatch(ips)` maps `lookup`.
A hint (`countryHint`) only fills `country` when both sources left it null.

## ip2region artifact (`ip2region_v4.xdb`)

The reader is part of this package (no external dependency). Format (structure v3,
IPv4), all little-endian:

```
header (256 B): u16 version@0, u16 cacheType@2, u32 generationTime@4,
                u32 indexBase@8, u32 indexEnd@12
segment index : 14 B/segment, sorted asc by startIP, non-overlapping —
                { startIPv4 u32@0, endIPv4 u32@4, dataLen u16@8, dataPtr u32@10 }
                start/end are stored byte-reversed, i.e. readUInt32LE already
                yields the plain big-endian IPv4 value (compare directly)
data region   : at dataPtr, dataLen bytes UTF-8 "country|region|city|isp|iso"
```

Row rules: a column that is empty or the literal `"0"` → null; `country` is taken
from the ISO column (`iso`), falling back to the country-name column only via the
ISO code (names are not used for `country`). A row whose country is the sentinel
`Reserved` (loopback/private/multicast, e.g. `127.0.0.1`) maps to **all-null**, to
match GeoLite2's "no record". `::ffff:` and 6to4 literals are demapped to their
embedded IPv4; a pure IPv6 literal has no ip2region row (GeoLite2 supplies it).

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
                 "license": "CC-BY-SA-4.0", "attribution": "…" },
  "ip2region":          "2026.10.14",          // second-source build (optional)
  "ip2region_file":     "ip2region_v4.xdb",
  "ip2region_sha256":   "<hex>",
  "ip2region_bytes":    11122642,
  "ip2region_source":   { "type": "ip2region-v4", "build_epoch": "…",
                          "license": "Apache-2.0 OR MIT", "attribution": "…" }
}
```

Resolution rules for a port's `ensure`:
- explicit local path → use as-is.
- else cached `<cacheDir>/<version>/<artifact>` with matching sha256 → use (offline).
- else fetch `origin/<file>` (or `<version>/…`), gunzip if the body starts with
  the gzip magic (`1f 8b`), verify sha256, `write tmp → rename` (atomic).
- fetch failure → serve the stale cache if any (never throw over a network blip).
- read-only cache FS → fall back to a temp dir; still succeed.

## Conformance

- `spec/vectors/geo-lookup-v1.json` — the **single-source** contract: curated IPs
  (continents, IPv6, `::ffff:`, 6to4, loopback/private/invalid) with `expect`
  generated from a **specific GeoLite2-City build** (`version` in the file). A port
  passes when its `lookup` reproduces each `expect` on the same build. Regenerate
  with `make vectors`.
- `spec/vectors/geo-lookup-v2.json` — the **merged** contract: the same families
  plus CN IPs that exercise the ip2region fill. `expect` includes the `src` field,
  and the file carries a `sources` block (each artifact's version + sha256 + license).
  Regenerate with `make vectors-v2`.

Edge families the vectors pin:
- IPv6 `2001:4860:4860::8888` and `2002:0808:0808::1` (6to4 of 8.8.8.8) → same as
  the embedded IPv4.
- `::ffff:8.8.8.8` → identical to `8.8.8.8`.
- `127.0.0.1`, `10.0.0.1`, `256.1.1.1`, `""` → all-null.
- (v2) `114.114.114.114` → `region`/`city` from ip2region (`南京市`) with `src:"ip2region"`.

## Measured (Node port, GeoLite2-City build 2026-12-01)

- load: ~54 ms (single 48 MB `readFileSync` + open); ~30 µs/lookup.
- parity: `ip-geo.lookup` == independently-written `mapCityRecord` rules over
  thousands of real records (see `test/golden.test.ts`).

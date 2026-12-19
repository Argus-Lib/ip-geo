# @argus-lib/ip-geo

Resolve an IP address to **country / region / city / lat-lon** — global, offline,
from **versioned GeoLite2-City** (and optionally **ip2region**) databases that the
resolver installs to a local cache at startup. After the first boot, a restart reads
the local files and touches the network **zero times**.

> Part of the [Argus](https://github.com/Argus-Lib) security family. This is the
> **Node/TypeScript** package. See [`spec/README.md`](spec/README.md) for the
> language-neutral contract + conformance vectors.

## Why

Every Argus project that wants "where is this IP from" (region monitoring,
geo-fencing, audit context) would otherwise each download and hold a 48 MB MaxMind
database, with no shared version, no checksum, no distribution point. `ip-geo`
makes that data a **single versioned artifact** with a tiny resolver in front of it:
fetch once → verify `sha256` → cache locally → look up in memory.

It deliberately does **not** shard the data. For a persistent backend that needs
*global* coverage, one file you open once beats 53k segment files fetched lazily —
simpler, no index/manifest, and the reader already handles IPv4-mapped / 6to4 / IPv6.

GeoLite2 is global but **sparse at China province/city level** (measured: country only
for 17/22 CN IPs, vs 0/22 for ip2region). Opt into the second source (**ip2region**,
Apache-2.0 OR MIT) and the two are merged per-field at lookup time: GeoLite2 keeps its
English names and coordinates, ip2region fills the CN region/city GeoLite2 lacks —
with per-field `src` provenance. Single-source behavior is unchanged.

## Install

```bash
pnpm add @argus-lib/ip-geo          # pulls mmdb-lib (MIT), the only runtime dep
```

## Get the databases (repo / CI)

The dbs are **not** committed (GeoLite2 is 48 MB CC BY-SA, ip2region 11 MB
Apache/MIT). Vendor them once:

```bash
make fetch                 # official MaxMind feed (needs MAXMIND_LICENSE_KEY) + ip2region
make fetch -- --redist     # no-key npm mirror (geolite2-city), CC BY-SA + ip2region
```

This downloads `data/GeoLite2-City.mmdb` and `data/ip2region_v4.xdb` and writes
`data/version.json` (`{version, file, sha256, bytes, source…, ip2region,
ip2region_sha256, ip2region_source…}`). In production, `origin` points at the
published copy of those same artifacts (GitHub Pages / Release asset).

## Quick start

```ts
import { createGeoResolver } from "@argus-lib/ip-geo";

// Once at boot: uses data/ (or a cached copy), or fetches+verifies from origin.
const geo = await createGeoResolver({
  // dbPath: "./data/GeoLite2-City.mmdb",   // or explicit local file
  origin: "https://argus-lib.github.io/ip-geo",
});

// Per call — synchronous, in-memory:
geo.lookup("223.5.5.5");
// → { country: 'CN', region: 'Zhejiang', city: 'Hangzhou', lat: 30.2943, lon: 120.1663 }

geo.lookup("8.8.8.8", /* countryHint */ "US");   // hint = country-only fallback
geo.lookup("::ffff:223.5.5.5");                   // IPv4-mapped → same record
geo.lookup("127.0.0.1");                          // → all-null (not in the db)

geo.version();  // "2026.12.01"
geo.close();    // release the loaded buffer
```

Chain it after `@argus-lib/real-ip` to resolve the **real** client IP first, then
its region:

```ts
const client = realIp(req.socket.remoteAddress!, req.headers);
const where  = geo.lookup(client);
```

## API

```
createGeoResolver(opts?): Promise<GeoResolver>
  .lookup(ip, countryHint?): GeoInfo        // sync; all-null on miss/invalid
  .lookupBatch(ips): GeoInfo[]              // map lookup over many IPs
  .provenance(ip): Provenance               // per-field source id (merged mode)
  .sourceIds() / .sourceVersion(id)
  .version(): string
  .dbPath(): string
  .refresh(): Promise<void>                 // re-acquire + reopen (may pick new version)
  .close(): void

mapRecord(record, countryHint?): GeoInfo    // pure: a raw mmdb record → GeoInfo
mapXdbRecord(record): GeoInfo               // pure: a raw ip2region row → GeoInfo
mergeRecords(records): {geo, prov}          // pure: ordered per-field merge
normalizeCountry(raw): string|null
ensureDb(opts?) / ensureIp2region(opts?)    // fetch/verify/cache, no reader
```

### Options

| option | default | meaning |
|---|---|---|
| `dbPath` / `ip2regionPath` | — | explicit local `.mmdb` / `.xdb`; when present, never fetched |
| `ip2region` | `false` | enable the second source (CN-dense; adds `src`) |
| `prefer` | `"prefer"` | `"prefer"` = GeoLite2 leads; `"fallback"` = ip2region leads |
| `origin` | Pages URL | serving `version.json` + the artifacts, or a direct `.mmdb(.gz)`/`.xdb` URL |
| `version` / `sha256` / `ip2regionSha256` | probe | pin + verify the artifact(s) |
| `cacheDir` | `~/.cache/argus-ip-geo` | local install location (`$ARGUS_GEO_CACHE`) |
| `persist` | `true` | write fetched db to `cacheDir` (degrades to tmpdir if read-only) |
| `force` | `false` | re-fetch even if cached |
| `fields` | all | subset the returned `GeoInfo` keys |
| `fetch` | global | injectable for tests |

## Behavior notes

- **Restart = offline.** Each artifact's cache is content-addressed by `version`;
  if the file is there, no network at all.
- **Stale-on-error.** A failed fetch/refresh keeps serving the last good copy.
- **Parse rules** are field-for-field the standard MaxMind `mapCityRecord`
  semantics (country with `registered_country` fallback, first subdivision,
  English names, XX/T1/ZZ dropped, coords rounded to 4 dp) — pinned by
  `spec/vectors/geo-lookup-v1.json` and a golden test.
- **Merge (opt-in).** With `{ ip2region: true }` the two sources are merged
  per-field, first non-null source wins (`country` first). GeoLite2 keeps its
  English names + coordinates; ip2region fills the CN region/city it is denser on
  (its names are the source's native Chinese — the one divergence from
  "English only"). Each field's source is exposed via `provenance()`, and
  `GeoInfo.src` names the source of the most specific field. Pinned by
  `spec/vectors/geo-lookup-v2.json`.
- **Reserved ranges** (loopback/private/multicast) resolve to all-null in both
  sources.

## License

- Code: Apache-2.0 (`LICENSE`).
- Data — two files, two licenses, never merged on disk (merged in memory at lookup):
  - `GeoLite2-City.mmdb`: **CC BY-SA 4.0**, MaxMind attribution required.
  - `ip2region_v4.xdb`: **Apache-2.0 OR MIT** (permissive), ip2region contributors.
  Both are downloaded per-install and are not redistributed inside the npm package —
  see `NOTICE` and `LICENSE-DATA.md`.

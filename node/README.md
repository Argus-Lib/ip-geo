# @argus-lib/ip-geo

Resolve an IP to **country / region / city / lat-lon** — global, offline, from
versioned **GeoLite2-City** (and optionally **ip2region**) databases the resolver
installs to a local cache at startup. After the first boot a restart reads the local
files and hits the network **zero times**.

> Part of the [Argus](https://github.com/Argus-Lib) security family (Node/TS port).
> Language-neutral contract + conformance vectors: [`../spec/README.md`](../spec/README.md).

## Why

Every service wanting "where is this IP from" would otherwise each download a 48 MB
MaxMind database — no shared version, no checksum, no distribution point. `ip-geo`
turns that into **one versioned artifact** behind a tiny resolver: fetch once →
verify `sha256` → cache locally → look up in memory.

It deliberately does **not shard** the data. For a persistent backend that needs
*global* coverage, one file opened once beats 53k lazily-fetched shards — simpler,
no index/manifest, and the reader already handles IPv4-mapped / 6to4 / IPv6.

GeoLite2 is global but **sparse at China province/city level** (many CN IPs give
country only). Opt into a second source, **ip2region**, and the two are merged
per-field at lookup time — GeoLite2 keeps its English names and coordinates,
ip2region fills the CN region/city GeoLite2 lacks. On a 22-IP CN sample: GeoLite2
country/region/city **22/5/5** vs ip2region **22/22/22** (country agrees 22/22).

## Install

```bash
npm install @argus-lib/ip-geo        # or pnpm add / yarn add
```

One runtime dependency: `mmdb-lib` (MIT). The databases are **not** bundled — you
supply or fetch them. The ip2region `.xdb` reader is built in (no extra package).

## Get the databases

```bash
# Vendor them once into the repo's data/ (used by `make test` / local dev):
make fetch -- --redist          # GeoLite2 via no-key npm mirror (CC BY-SA) + ip2region
MAXMIND_LICENSE_KEY=xxx make fetch   # official GeoLite2 feed (freshest) + ip2region
```

Or point the resolver at any path / published artifact:

```ts
const geo = await createGeoResolver({ dbPath: "./GeoLite2-City.mmdb" });
// or fetch + verify from a versioned origin (GitHub Pages / a Release):
const geo = await createGeoResolver({ origin: "https://argus-lib.github.io/ip-geo" });
```

## Quick start

```ts
import { createGeoResolver } from "@argus-lib/ip-geo";

const geo = await createGeoResolver();          // uses a cached db, else fetch+verify

geo.lookup("223.5.5.5");
// → { country: 'CN', region: 'Zhejiang', city: 'Hangzhou', lat: 30.2943, lon: 120.1663 }

geo.lookup("8.8.8.8", /* countryHint */ "US");  // hint = country-only fallback
geo.lookup("::ffff:223.5.5.5");                 // IPv4-mapped → same record
geo.lookup("127.0.0.1");                         // → all null (not in the db)
```

### China / merged mode

```ts
// Fetch both artifacts and merge them per-field:
const geo = await createGeoResolver({ ip2region: true });
// or with an explicit local second source:
const geo2 = await createGeoResolver({
  dbPath: "./data/GeoLite2-City.mmdb",
  ip2regionPath: "./data/ip2region_v4.xdb",
  ip2region: true,
});

geo.lookup("114.114.114.114");
// → { country: 'CN', region: '江苏省', city: '南京市',
//     lat: 34.7732, lon: 113.722, src: 'ip2region' }

geo.provenance("114.114.114.114");
// → { country: 'geolite2', region: 'ip2region', city: 'ip2region',
//     lat: 'geolite2', lon: 'geolite2' }   // which source owns each field
```

`src` = the source of the **most specific** populated field (city → region →
country → ...). Use `provenance()` for the per-field breakdown. ip2region's CN names
are **Chinese** (that is the source's native value); English names stay where
GeoLite2 has them (`223.5.5.5` → `src: "geolite2"`).

Chain it after [`@argus-lib/real-ip`](https://www.npmjs.com/package/@argus-lib/real-ip)
to resolve the **real** client IP first, then its region:

```ts
import { createResolver } from "@argus-lib/real-ip";
const realIp = await createResolver({ auto: true });
const client = realIp(req.socket.remoteAddress!, req.headers);
const where  = geo.lookup(client);              // { country, region, city, lat, lon }
```

## API

```
createGeoResolver(opts?): Promise<GeoResolver>
  .lookup(ip, countryHint?): GeoInfo     // sync; all-null on miss/invalid
  .lookupBatch(ips): GeoInfo[]           // map lookup over many IPs, in order
  .provenance(ip): Provenance            // per-field source id (merged mode)
  .sourceIds(): string[]                 // e.g. ["geolite2","ip2region"]
  .sourceVersion(id): string | null
  .version(): string                     // primary (GeoLite2) artifact version
  .dbPath(): string
  .refresh(): Promise<void>              // re-acquire + reopen (may pick a new version)
  .close(): void

mapRecord(record, countryHint?): GeoInfo // pure: raw mmdb record → GeoInfo
mapXdbRecord(record): GeoInfo            // pure: raw ip2region row → GeoInfo
mergeRecords(records): { geo, prov }     // pure: ordered per-field merge
normalizeCountry(raw): string | null
ensureDb(opts?): Promise<{ path, version }>         // fetch/verify/cache, no reader
ensureIp2region(opts?): Promise<{ path, version }>  // ditto, for the xdb

GeoInfo = { country: string|null; region: string|null; city: string|null;
            lat: number|null; lon: number|null; src?: string|null }
```

### Options

| option | default | meaning |
|---|---|---|
| `dbPath` | — | explicit local `.mmdb`; when present, never fetched |
| `ip2regionPath` | — | explicit local `.xdb`; when present, never fetched |
| `ip2region` | `false` | enable the second source (loads ~11 MB more, adds `src`) |
| `prefer` | `"prefer"` | `"prefer"` = GeoLite2 leads; `"fallback"` = ip2region leads |
| `origin` | Pages URL | serving `version.json` + the artifacts, or a direct `.mmdb(.gz)`/`.xdb` URL |
| `version` / `sha256` | probe | pin + verify the mmdb (skips the `version.json` probe) |
| `ip2regionSha256` | probe | verify the ip2region xdb when fetching |
| `cacheDir` | `~/.cache/argus-ip-geo` | local install location (`$ARGUS_GEO_CACHE`) |
| `persist` | `true` | write the fetched db to `cacheDir` (falls back to tmpdir if read-only) |
| `force` | `false` | re-fetch even when cached |
| `fields` | all | subset the returned `GeoInfo` keys |
| `fetch` | global | injectable, for tests |

## Behavior

- **Restart = offline** — each artifact's cache is content-addressed by `version`.
- **Stale-on-error** — a failed fetch keeps serving the last good copy.
- **Parse rules** — MaxMind `mapCityRecord` semantics: `country.iso_code || registered_country.iso_code` (XX/T1/ZZ dropped), first subdivision + city in **English**, coordinates rounded to 4 dp. Pinned by `spec/vectors/geo-lookup-v1.json` and a golden test.
- **Merge** — in merged mode fields are taken per-field, first non-null source wins (`country` first). A single source reproduces the original record exactly (no `src`). Pinned by `spec/vectors/geo-lookup-v2.json`.
- **Reserved ranges** — loopback/private/multicast resolve to all-null in both sources (ip2region's `Reserved` rows are dropped).

## Data & license

- **Code:** Apache-2.0.
- **Data (two files, two licenses, never merged on disk):**
  - `GeoLite2-City.mmdb` — **CC BY-SA 4.0** (MaxMind attribution required).
  - `ip2region_v4.xdb` — **Apache-2.0 OR MIT** (permissive; ip2region contributors).
  Both are downloaded per-install and are **not** redistributed inside this npm
  package. Merging happens in memory at lookup time, so no combined artifact is
  produced. See the repo [`NOTICE`](../NOTICE) and [`LICENSE-DATA.md`](../LICENSE-DATA.md).

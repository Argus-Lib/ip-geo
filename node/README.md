# @argus-lib/ip-geo

Resolve an IP to **country / region / city / lat-lon** — global, offline, from a
versioned **GeoLite2-City** database the resolver installs to a local cache at
startup. After the first boot a restart reads the local file and hits the network
**zero times**.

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

## Install

```bash
npm install @argus-lib/ip-geo        # or pnpm add / yarn add
```

One runtime dependency: `mmdb-lib` (MIT). The database is **not** bundled — you
supply or fetch it.

## Get a database

```bash
# Vendor it once into the repo's data/ (used by `make test` / local dev):
make fetch -- --redist          # no-key npm mirror (CC BY-SA)
MAXMIND_LICENSE_KEY=xxx make fetch   # official feed (freshest)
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
  .version(): string
  .dbPath(): string
  .refresh(): Promise<void>              // re-acquire + reopen (may pick a new version)
  .close(): void

mapRecord(record, countryHint?): GeoInfo // pure: raw mmdb record → GeoInfo (unit-testable)
normalizeCountry(raw): string | null
ensureDb(opts?): Promise<{ path, version }>  // fetch/verify/cache, without a reader

GeoInfo = { country: string|null; region: string|null; city: string|null; lat: number|null; lon: number|null }
```

### Options

| option | default | meaning |
|---|---|---|
| `dbPath` | — | explicit local `.mmdb`; when present, never fetched |
| `origin` | Pages URL | serving `version.json` + the db, or a direct `.mmdb(.gz)` URL |
| `version` / `sha256` | probe | pin the artifact + verify (skips the `version.json` probe) |
| `cacheDir` | `~/.cache/argus-ip-geo` | local install location (`$ARGUS_GEO_CACHE`) |
| `persist` | `true` | write the fetched db to `cacheDir` (falls back to tmpdir if read-only) |
| `force` | `false` | re-fetch even when cached |
| `fields` | all | subset the returned `GeoInfo` keys |
| `fetch` | global | injectable, for tests |

## Behavior

- **Restart = offline** — the cache is content-addressed by `version`.
- **Stale-on-error** — a failed fetch keeps serving the last good copy.
- **Parse rules** — MaxMind `mapCityRecord` semantics: `country.iso_code || registered_country.iso_code` (XX/T1/ZZ dropped), first subdivision + city in **English only**, coordinates rounded to 4 dp. Pinned by `spec/vectors` and a golden test.
- **Global, with one caveat** — GeoLite2 is strong worldwide but sparse for **China city-level**; the schema reserves a per-record `src` provenance id so a second CC BY-SA source can be merged later without changing this API.

## Data & license

- **Code:** Apache-2.0.
- **Data:** GeoLite2 is **CC BY-SA 4.0** (MaxMind attribution required). The db is
  downloaded per-install and is **not** redistributed inside this npm package. See the
  repo [`NOTICE`](../NOTICE) and [`LICENSE-DATA.md`](../LICENSE-DATA.md).

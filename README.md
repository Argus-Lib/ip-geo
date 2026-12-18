# @argus-lib/ip-geo

Resolve an IP address to **country / region / city / lat-lon** — global, offline,
from a **versioned GeoLite2-City** database that the resolver installs to a local
cache at startup. After the first boot, a restart reads the local file and touches
the network **zero times**.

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

## Install

```bash
pnpm add @argus-lib/ip-geo          # pulls mmdb-lib (MIT), the only runtime dep
```

## Get the database (repo / CI)

The db is **not** committed (it's 48 MB, CC BY-SA). Vendor it once:

```bash
make fetch                 # official MaxMind feed (needs MAXMIND_LICENSE_KEY)
make fetch -- --redist     # no-key npm mirror (geolite2-city), CC BY-SA
```

This downloads into `data/GeoLite2-City.mmdb` + writes `data/version.json`
(`{version, file, sha256, bytes, source…}`). In production, `origin` points at the
published copy of that same artifact (GitHub Pages / Release asset).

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
  .version(): string
  .dbPath(): string
  .refresh(): Promise<void>                 // re-acquire + reopen (may pick new version)
  .close(): void

mapRecord(record, countryHint?): GeoInfo    // pure: a raw record → GeoInfo (testable)
normalizeCountry(raw): string|null
ensureDb(opts?): Promise<{path, version}>   // fetch/verify/cache, no reader
```

### Options

| option | default | meaning |
|---|---|---|
| `dbPath` | — | explicit local `.mmdb`; when present, never fetched |
| `origin` | Pages URL | serving `version.json` + the db, or a direct `.mmdb(.gz)` URL |
| `version` / `sha256` | probe | pin artifact + verify; skip the `version.json` probe |
| `cacheDir` | `~/.cache/argus-ip-geo` | local install location (`$ARGUS_GEO_CACHE`) |
| `persist` | `true` | write fetched db to `cacheDir` (degrades to tmpdir if read-only) |
| `force` | `false` | re-fetch even if cached |
| `fields` | all | subset the returned `GeoInfo` keys |
| `fetch` | global | injectable for tests |

## Behavior notes

- **Restart = offline.** The cache is content-addressed by `version`; if the file
  is there, no network at all.
- **Stale-on-error.** A failed fetch/refresh keeps serving the last good copy.
- **Parse rules** are field-for-field the standard MaxMind `mapCityRecord`
  semantics (country with `registered_country` fallback, first subdivision,
  English names, XX/T1/ZZ dropped, coords rounded to 4 dp) — pinned by
  `spec/vectors` and a golden test.
- **Global, with a China caveat:** GeoLite2 is strong worldwide but sparse for
  CN city-level. The schema reserves a per-record `src` provenance field so an
  additional CC-BY-SA source can be merged later without changing this API.

## License

- Code: Apache-2.0 (`LICENSE`).
- Data (the fetched GeoLite2-City and any derived copies): **CC BY-SA 4.0**, MaxMind
  attribution required — see `NOTICE` and `LICENSE-DATA.md`. The db is downloaded
  per-install and is not redistributed inside the npm package.

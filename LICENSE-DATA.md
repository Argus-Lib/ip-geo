# Data license

`data/` (and the orphan `data` branch that GitHub Pages serves as the resolver's
origin) holds **two separate artifacts with different licenses**. They are kept as
distinct files and are **never merged on disk** — the merge happens in memory at
lookup time — so each file retains its own terms. `data/version.json` records both.

| Artifact | What it is | License |
|---|---|---|
| `GeoLite2-City.mmdb` | global country/region/city + coordinates | **CC BY-SA 4.0** (GeoLite2 EULA) |
| `ip2region_v4.xdb` | country/region/city, dense for China | **Apache-2.0 OR MIT** |

## GeoLite2-City (CC BY-SA 4.0)

A **derived work of MaxMind GeoLite2-City**, licensed under the **Creative Commons
Attribution-ShareAlike 4.0 International (CC BY-SA 4.0)** — the terms MaxMind applies
to GeoLite2 — and subject to the [GeoLite2 End User License Agreement][eula].

[eula]: https://www.maxmind.com/en/geolite2/eula
[ccby-sa]: https://creativecommons.org/licenses/by-sa/4.0/

Full license text: <https://creativecommons.org/licenses/by-sa/4.0/legalcode>

- **Attribution (BY)** — you must credit:
  > This product includes GeoLite2 data created by MaxMind, available from
  > https://www.maxmind.com
  Keep this repository's `NOTICE` and the `source.attribution` field in
  `version.json` with any copy you redistribute.
- **ShareAlike (SA)** — if you redistribute this file (or a further derived
  dataset), you must do so under CC BY-SA 4.0 (or a compatible license). You may
  **not** relicense it more restrictively.
- **Commercial use permitted** under CC BY-SA, with attribution + share-alike.

## ip2region (Apache-2.0 OR MIT)

`ip2region_v4.xdb` is the upstream ip2region v4 data
([lionsoul2014/ip2region](https://github.com/lionsoul2014/ip2region)), distributed
under **Apache-2.0 OR MIT** — a permissive, universally redistributable license.
Attribution:

> ip2region data, (c) lionsoul2014/ip2region contributors,
> https://github.com/lionsoul2014/ip2region

Because it is served as its **own file** and is not combined on disk with the
GeoLite2 file, merging the two in memory does **not** create a combined work and
does **not** impose ShareAlike on the ip2region data.

## What this does NOT cover

- **Source data we may not publicly mirror.** If you additionally overlay a
  *commercial* database (MaxMind GeoIP2 Precision, Digital Envoy NetAcuity,
  IPinfo, ipip.net, …), those are **internal-use / seat-licensed and forbid public
  redistribution**. They can be used to *generate* data in a private pipeline, but
  the resulting data **cannot** be published to the shared public directory. The
  public `ip-geo` dataset therefore uses only redistributable sources.
- **Code.** Everything under `node/`, `scripts/`, `spec/` is Apache-2.0
  (see `LICENSE`), separate from the data licenses.

## Merging further sources

A new source may be added if it is **redistributable** — CC BY-SA–compatible (to
enrich the GeoLite2 file) **or** any permissive license (served as its own
artifact, like ip2region). Each merged record is traceable per field via the `src`
provenance id (`GeoInfo.src` / `resolver.provenance()`; see `spec/README.md`), so
license and source stay attributable per record. Avoid merging a source whose
license forbids redistribution into any public artifact.

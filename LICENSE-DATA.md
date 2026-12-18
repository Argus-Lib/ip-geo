# Data license (GeoLite2-derived shards)

The generated IP→geo shards under `data/` (and published on the orphan `data`
branch) are a **derived work of MaxMind GeoLite2-City**. They are licensed
under the **Creative Commons Attribution-ShareAlike 4.0 International
(CC BY-SA 4.0)** — the same terms MaxMind applies to GeoLite2 — and remain
subject to the [GeoLite2 End User License Agreement][eula].

[eula]: https://www.maxmind.com/en/geolite2/eula
[ccby-sa]: https://creativecommons.org/licenses/by-sa/4.0/

Full license text: <https://creativecommons.org/licenses/by-sa/4.0/legalcode>

## What this means for consumers

- **Attribution (BY)** — you must credit:
  > This product includes GeoLite2 data created by MaxMind, available from
  > https://www.maxmind.com
  Keep this repository's `NOTICE` and the `manifest.source.attribution` field
  with any copy of the data you redistribute.
- **ShareAlike (SA)** — if you redistribute the shards (or a further derived
  dataset), you must do so under CC BY-SA 4.0 (or a compatible license). You
  may **not** relicense the data more restrictively. This is why `data/` can
  live in a public, read-by-everyone directory: it is itself CC BY-SA.
- **Commercial use permitted** under CC BY-SA, with attribution + share-alike.

## What this does NOT cover

- **Source data we may not publicly mirror.** If you additionally overlay a
  *commercial* database (MaxMind GeoIP2 Precision, Digital Envoy NetAcuity,
  IPinfo, ipip.net, …), those are **internal-use / seat-licensed and forbid
  public redistribution**. They can be used to *generate* data in a private
  pipeline, but the resulting shards **cannot** be published to the shared
  public directory. The public `ip-geo` dataset therefore uses only
  redistributable (CC BY-SA) sources.
- **Code.** Everything under `node/`, `scripts/`, `spec/` is Apache-2.0
  (see `LICENSE`), separate from the data license.

## Merging future sources

When a new redistributable global source is added (e.g. IP2Location LITE, also
CC BY-SA), it must be CC BY-SA–compatible, and each merged record carries a
`src` provenance id in the shard dictionary (see `spec/README.md`) so license
and source are traceable per record.

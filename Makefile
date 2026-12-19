# ip-geo — versioned geo source (GeoLite2 + ip2region) + Node resolver
#
# The repo owns its data: `make fetch` downloads GeoLite2-City + ip2region_v4.xdb
# into ./data (gitignored). Tests/vectors read that repo-local copy by default;
# override with GEOIP_DB_PATH / IP2REGION_XDB_PATH / DB.
DB ?= $(CURDIR)/data/GeoLite2-City.mmdb
XDB ?= $(CURDIR)/data/ip2region_v4.xdb
NODE = node

.PHONY: deps fetch vectors vectors-v2 golden build lint test check clean bench clean-bench

deps:                 ## install deps (mmdb-lib runtime; tsup/vitest/typescript dev)
	cd $(NODE) && pnpm install

fetch:                ## pull GeoLite2-City + ip2region_v4.xdb + write data/version.json for publishing
	cd $(NODE) && node ../scripts/fetch-db.mjs

vectors:              ## regenerate spec/vectors/geo-lookup-v1.json (GeoLite2 only)
	cd $(NODE) && GEOIP_DB_PATH="$(DB)" node gen-vectors.mjs

vectors-v2:           ## regenerate spec/vectors/geo-lookup-v2.json (merged + src)
	cd $(NODE) && GEOIP_DB_PATH="$(DB)" IP2REGION_XDB_PATH="$(XDB)" node gen-vectors.mjs --mode v2

golden:               ## golden parity: ip-geo.lookup vs openplatform mapCityRecord over sampled IPs
	cd $(NODE) && GEOIP_DB_PATH="$(DB)" pnpm exec vitest run test/golden.test.ts

build:                ## tsup ESM + d.ts
	cd $(NODE) && pnpm run build

lint:                 ## biome ci (format + lint)
	cd $(NODE) && pnpm exec biome ci .

test: build           ## run the node test suite
	cd $(NODE) && pnpm run test

check: lint build test golden   ## full gate

bench:                ## performance + stress benchmarks (needs make fetch)
	cd $(NODE) && GEOIP_DB_PATH="$(DB)" IP2REGION_XDB_PATH="$(XDB)" node bench.mjs

clean:
	rm -rf $(NODE)/dist $(NODE)/.tsup data/

clean-bench:
	rm -rf $(NODE)/bench-results

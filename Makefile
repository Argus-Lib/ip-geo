# ip-geo — single-file GeoLite2 source + Node resolver
#
# The repo owns its data: `make fetch` downloads GeoLite2-City into ./data (gitignored).
# Tests/vectors read that repo-local copy by default; override with GEOIP_DB_PATH/DB.
DB ?= $(CURDIR)/data/GeoLite2-City.mmdb
NODE = node

.PHONY: deps fetch vectors golden build test check clean

deps:                 ## install deps (mmdb-lib runtime; tsup/vitest/typescript dev)
	cd $(NODE) && pnpm install

fetch:                ## pull GeoLite2-City + emit dist/version.json (sha256, source) for publishing
	cd $(NODE) && node ../scripts/fetch-db.mjs

vectors:              ## regenerate spec/vectors from the reference db
	cd $(NODE) && GEOIP_DB_PATH="$(DB)" node gen-vectors.mjs

golden:               ## golden parity: ip-geo.lookup vs openplatform mapCityRecord over sampled IPs
	cd $(NODE) && GEOIP_DB_PATH="$(DB)" pnpm exec vitest run test/golden.test.ts

build:                ## tsup ESM + d.ts
	cd $(NODE) && pnpm run build

test: build           ## run the node test suite
	cd $(NODE) && pnpm run test

check: build test golden   ## full gate

clean:
	rm -rf $(NODE)/dist $(NODE)/.tsup data/

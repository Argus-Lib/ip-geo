// Regenerate spec/vectors/geo-lookup-v1.json {ip -> expect} from the Node reference
// against a specific GeoLite2-City build, so every language port can check its
// parse rules + demap behaviour reproduce identical output on the SAME database.
// Inputs are curated by hand (edge families); only `expect` is generated.
//   cd node && GEOIP_DB_PATH=/abs/GeoLite2-City.mmdb node gen-vectors.mjs
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createGeoResolver } from "./dist/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const outPath = join(here, "../spec/vectors/geo-lookup-v1.json");

// Curated inputs: continents, IPv6, the demap/embedded families, and null cases.
const IPS = [
  "8.8.8.8", "1.1.1.1", "223.5.5.5", "114.114.114.114",
  "208.67.222.222", "9.9.9.9", "77.88.8.8", "185.199.108.153",
  "2001:4860:4860::8888", "2606:4700:4700::1111", "2a00:1450::",
  "::ffff:8.8.8.8", "::ffff:223.5.5.5", "2002:0808:0808::1",
  "127.0.0.1", "10.0.0.1", "192.168.1.1", "256.1.1.1", "", "garbage",
];

const dbPath = process.env.GEOIP_DB_PATH || join(here, "../data/GeoLite2-City.mmdb");
if (!existsSync(dbPath)) {
  console.error(`database not found: ${dbPath} — run \`make fetch\` first (or set GEOIP_DB_PATH).`);
  process.exit(1);
}
const geo = await createGeoResolver({ dbPath });

// Stamp the actual build (from the vendored version.json) when available.
let stamp = geo.version();
const vj = join(here, "../data/version.json");
if (existsSync(vj)) {
  try {
    stamp = JSON.parse(readFileSync(vj, "utf8")).version ?? stamp;
  } catch {
    /* keep geo.version() */
  }
}

const cases = IPS.map((ip) => ({ ip, expect: geo.lookup(ip) }));
const doc = {
  _comment:
    "Conformance vectors for ip-geo. `expect` is generated from a specific GeoLite2-City " +
    "build (see version); other ports must run against the SAME build to match exactly.",
  version: stamp,
  cases,
};
writeFileSync(outPath, JSON.stringify(doc, null, 2) + "\n");
console.log(`wrote ${cases.length} cases → ${outPath} (build ${stamp})`);
geo.close();

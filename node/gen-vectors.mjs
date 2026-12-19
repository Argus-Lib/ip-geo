// Regenerate the ip-geo conformance vectors from the Node reference.
//
//   cd node && GEOIP_DB_PATH=/abs/GeoLite2-City.mmdb node gen-vectors.mjs            # v1 (GeoLite2 only)
//   cd node && IP2REGION_XDB_PATH=/abs/ip2region_v4.xdb node gen-vectors.mjs --mode v2   # v2 (merged + src)
//
// v1 = the original single-source contract (GeoLite2 only, no `src`); other language
// ports replay it against the SAME GeoLite2 build. v2 = the merged result (GeoLite2 +
// ip2region) including the `src` provenance field and a `sources` block. The two
// files are independent; regenerating one never touches the other.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createGeoResolver } from "./dist/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const mode = (argVal("--mode") || "v1").toLowerCase();
function argVal(flag) {
  const i = args.indexOf(flag);
  return i !== -1 ? args[i + 1] : null;
}
const outPath = join(here, `../spec/vectors/geo-lookup-${mode}.json`);

// v1 keeps its ORIGINAL curated inputs so the committed geo-lookup-v1.json stays
// byte-identical. v2 extends it with CN IPs that exercise the ip2region fill.
const V1_IPS = [
  "8.8.8.8",
  "1.1.1.1",
  "223.5.5.5",
  "114.114.114.114",
  "208.67.222.222",
  "9.9.9.9",
  "77.88.8.8",
  "185.199.108.153",
  "2001:4860:4860::8888",
  "2606:4700:4700::1111",
  "2a00:1450::",
  "::ffff:8.8.8.8",
  "::ffff:223.5.5.5",
  "2002:0808:0808::1",
  "127.0.0.1",
  "10.0.0.1",
  "192.168.1.1",
  "256.1.1.1",
  "",
  "garbage",
];
const V2_IPS = [
  ...V1_IPS.slice(0, 8),
  "202.96.128.86",
  "61.135.169.121",
  "210.28.33.1", // CN: ip2region adds region/city
  ...V1_IPS.slice(8),
];

const dbPath = process.env.GEOIP_DB_PATH || join(here, "../data/GeoLite2-City.mmdb");
if (!existsSync(dbPath)) {
  console.error(`database not found: ${dbPath} — run \`make fetch\` first (or set GEOIP_DB_PATH).`);
  process.exit(1);
}

let versionJson = {};
const vj = join(here, "../data/version.json");
if (existsSync(vj)) {
  try {
    versionJson = JSON.parse(readFileSync(vj, "utf8"));
  } catch {
    /* keep {} */
  }
}

let geo;
let doc;
if (mode === "v2") {
  const xdbPath = process.env.IP2REGION_XDB_PATH || join(here, "../data/ip2region_v4.xdb");
  if (!existsSync(xdbPath)) {
    console.error(
      `ip2region xdb not found: ${xdbPath} — run \`make fetch\` first (or set IP2REGION_XDB_PATH).`,
    );
    process.exit(1);
  }
  geo = await createGeoResolver({ dbPath, ip2regionPath: xdbPath, ip2region: true });
  const cases = V2_IPS.map((ip) => ({ ip, expect: geo.lookup(ip) }));
  doc = {
    _comment:
      "Merged conformance vectors for ip-geo (GeoLite2-City + ip2region v4). `expect` includes " +
      "the `src` provenance field; ports must run against the SAME two builds to match exactly.",
    version: versionJson.version ?? geo.version(),
    sources: {
      geolite2: {
        version: versionJson.version ?? null,
        sha256: versionJson.sha256 ?? null,
        license: "CC-BY-SA-4.0",
      },
      ip2region: {
        version: versionJson.ip2region ?? null,
        sha256: versionJson.ip2region_sha256 ?? null,
        license: "Apache-2.0 OR MIT",
      },
    },
    cases,
  };
} else {
  geo = await createGeoResolver({ dbPath });
  const cases = V1_IPS.map((ip) => ({ ip, expect: geo.lookup(ip) }));
  doc = {
    _comment:
      "Conformance vectors for ip-geo. `expect` is generated from a specific GeoLite2-City " +
      "build (see version); other ports must run against the SAME build to match exactly.",
    version: versionJson.version ?? geo.version(),
    cases,
  };
}

writeFileSync(outPath, `${JSON.stringify(doc, null, 2)}\n`);
console.log(`wrote ${doc.cases.length} cases (${mode}) → ${outPath}`);
geo.close();

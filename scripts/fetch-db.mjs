// Fetch a GeoLite2-City database and emit the versioned artifact contract that
// consumers (the ip-geo resolver) pin against:
//
//   node scripts/fetch-db.mjs                 # official MaxMind (needs MAXMIND_LICENSE_KEY)
//   node scripts/fetch-db.mjs --redist        # no-key: geolite2-city npm redistribution (CC BY-SA)
//   MAXMIND_LICENSE_KEY=xxx node scripts/fetch-db.mjs --out ./data
//
// Writes: <out>/GeoLite2-City.mmdb  and  <out>/version.json
//   { version, file, sha256, bytes, source{type,build_epoch,license,attribution} }
//
// The .mmdb itself is LARGE and must NOT be committed to `main` — publish it as a
// GitHub Release asset / on the orphan `data` branch / Pages. version.json is small
// and is the pointer. (See LICENSE-DATA.md for the redistribution terms.)
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { gunzipSync, gzipSync } from "node:zlib";
import { execSync } from "node:child_process";
import { createRequire } from "node:module";

const ATTRIBUTION =
  "This product includes GeoLite2 data created by MaxMind, available from https://www.maxmind.com";
const LICENSE = "CC-BY-SA-4.0";
const REDIST_TGZ = "https://registry.npmjs.org/geolite2-city/-/geolite2-city-1.0.121.tgz";

const args = process.argv.slice(2);
const redist = args.includes("--redist");
const outDir = argVal("--out") || join(import.meta.dirname, "..", "data");
function argVal(flag) {
  const i = args.indexOf(flag);
  return i !== -1 ? args[i + 1] : null;
}

async function fetchBuffer(url, opts = {}) {
  const res = await fetch(url, opts);
  if (!res.ok) throw new Error(`fetch ${url} failed (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

async function getMmdb() {
  if (redist) {
    console.log("fetching geolite2-city npm redistribution (no key)…");
    const tgz = await fetchBuffer(REDIST_TGZ);
    // pull just the inner gz member out of the npm tarball (no shell glob portability issues)
    const tmp = join(tmpdir(), `ipgeo-redist-${process.pid}`);
    mkdirSync(tmp, { recursive: true });
    writeFileSync(join(tmp, "p.tgz"), tgz);
    execSync(`tar -xzf ${JSON.stringify(join(tmp, "p.tgz"))} -C ${JSON.stringify(tmp)} ` +
      `package/GeoLite2-City.mmdb.gz`);
    return gunzipSync(readFileSync(join(tmp, "package", "GeoLite2-City.mmdb.gz")));
  }
  const key = process.env.MAXMIND_LICENSE_KEY;
  if (!key) {
    console.error("ERROR: set MAXMIND_LICENSE_KEY (official) or pass --redist (npm mirror).");
    process.exit(1);
  }
  console.log("downloading official GeoLite2-City (~68 MB)…");
  const url =
    "https://download.maxmind.com/app/geoip_download?edition_id=GeoLite2-City" +
    `&license_key=${encodeURIComponent(key)}&suffix=tar.gz`;
  const tar = await fetchBuffer(url);
  const tmp = join(tmpdir(), `ipgeo-official-${process.pid}`);
  mkdirSync(tmp, { recursive: true });
  writeFileSync(join(tmp, "d.tar.gz"), tar);
  execSync(`tar -xzf ${JSON.stringify(join(tmp, "d.tar.gz"))} -C ${JSON.stringify(tmp)}`);
  const path = execSync(`find ${JSON.stringify(tmp)} -name GeoLite2-City.mmdb -type f`)
    .toString().trim().split("\n")[0];
  return readFileSync(path);
}

const mmdb = await getMmdb();
const sha256 = createHash("sha256").update(mmdb).digest("hex");
let buildEpoch = "unknown";
let dbType = "GeoLite2-City";
try {
  // Resolve mmdb-lib from the node/ package (where it is installed), not from scripts/.
  const req = createRequire(join(import.meta.dirname, "..", "node", "noop.cjs"));
  const { Reader } = req("mmdb-lib");
  const m = new Reader(mmdb).metadata;
  buildEpoch = m.buildEpoch ? new Date(m.buildEpoch).toISOString() : "unknown";
  dbType = m.databaseType || dbType;
} catch {
  /* metadata optional for versioning */
}
const version = buildEpoch.slice(0, 10).replace(/-/g, ".") || new Date().toISOString().slice(0, 10);

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "GeoLite2-City.mmdb"), mmdb);
writeFileSync(join(outDir, "GeoLite2-City.mmdb.gz"), gzipSync(mmdb, { level: 9 }));
const doc = {
  version,
  file: "GeoLite2-City.mmdb",
  gz: "GeoLite2-City.mmdb.gz",
  sha256,
  bytes: mmdb.length,
  source: { type: dbType, build_epoch: buildEpoch, license: LICENSE, attribution: ATTRIBUTION },
};
writeFileSync(join(outDir, "version.json"), JSON.stringify(doc, null, 2) + "\n");

console.log(`\nDone.\n  mmdb : ${outDir}/GeoLite2-City.mmdb  (${(mmdb.length / 1048576).toFixed(1)} MB)`);
console.log(`  sha256: ${sha256}`);
console.log(`  build : ${buildEpoch}`);
console.log(`  version.json → ${JSON.stringify(doc.source)}`);
console.log("\nPublish the .mmdb(.gz) + version.json as a GitHub Release asset / Pages path;");
console.log("never commit the binary to `main` history.");

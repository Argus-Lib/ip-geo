// Performance + stress harness for @argus-lib/ip-geo.
//
//   make bench                       # or: GEOIP_DB_PATH=… IP2REGION_XDB_PATH=… node bench.mjs
//
// Measures: cold load time, per-lookup latency (p50/p90/p99), single-thread
// throughput (mmdb-only vs merged), lookupBatch, merge overhead, memory footprint,
// a sustained 5M-lookup stress run with periodic RSS sampling (leak check), and
// adversarial input families. Synchronous lookups (the resolver's hot path).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createGeoResolver } from "./dist/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const MMDB = process.env.GEOIP_DB_PATH || join(here, "../data/GeoLite2-City.mmdb");
const XDB = process.env.IP2REGION_XDB_PATH || join(here, "../data/ip2region_v4.xdb");

const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
const rss = () => process.memoryUsage().rss;
const hrms = (a, b) => Number(b - a) / 1e6;
const now = () => process.hrtime.bigint();

/** Deterministic PRNG (mulberry32) so runs are reproducible. */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A spread of realistic public IPv4 strings (first octet 1..223, not private). */
function makeIps(n, seed = 1) {
  const r = rng(seed);
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    let a = 1 + Math.floor(r() * 223); // 1..223
    if (a === 10 || a === 127) a = 8; // avoid obvious private/loopback
    out[i] = `${a}.${Math.floor(r() * 256)}.${Math.floor(r() * 256)}.${Math.floor(r() * 256)}`;
  }
  return out;
}

function percentile(sorted, p) {
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

function line(label) {
  console.log(`\n━━ ${label} ${"━".repeat(Math.max(0, 58 - label.length))}`);
}

console.log("ip-geo bench");
console.log(
  `  node ${process.version}  ${process.platform}/${process.arch}  cpus=${(await import("node:os")).cpus().length}`,
);
console.log(`  mmdb ${MMDB}`);
console.log(`  xdb  ${XDB}`);

// ── 1. Cold load ────────────────────────────────────────────────────────────
line("cold load");
const baseRss = rss();
let t = now();
const single = await createGeoResolver({ dbPath: MMDB });
const singleLoad = hrms(t, now());
const afterSingle = rss();
t = now();
const merged = await createGeoResolver({ dbPath: MMDB, ip2regionPath: XDB, ip2region: true });
const mergedLoad = hrms(t, now());
const afterMerged = rss();
console.log(
  `  GeoLite2 only      : ${singleLoad.toFixed(0)} ms   RSS +${mb(afterSingle - baseRss)}`,
);
console.log(
  `  + ip2region merged : ${mergedLoad.toFixed(0)} ms   RSS +${mb(afterMerged - baseRss)}`,
);
console.log(`  sources            : ${merged.sourceIds().join(" + ")}`);

// ── 2. Latency (30k samples each) ─────────────────────────────────────────────
line("per-lookup latency");
const LAT_N = 30_000;
const ipsLat = makeIps(LAT_N, 7);

function latency(label, fn, ipset) {
  for (const ip of ipset) fn(ip); // warm
  const samples = new Float64Array(ipset.length);
  let hits = 0;
  for (let i = 0; i < ipset.length; i++) {
    const a = now();
    const g = fn(ipset[i]);
    samples[i] = Number(now() - a) / 1000; // ns -> µs
    if (g.country) hits++;
  }
  const sorted = Array.from(samples).sort((x, y) => x - y);
  const sum = sorted.reduce((s, v) => s + v, 0);
  console.log(
    `  ${label.padEnd(22)} mean ${(sum / sorted.length).toFixed(2)} µs   ` +
      `p50 ${percentile(sorted, 50).toFixed(2)}  p90 ${percentile(sorted, 90).toFixed(2)}  ` +
      `p99 ${percentile(sorted, 99).toFixed(2)} µs   hit ${((hits / ipset.length) * 100).toFixed(0)}%`,
  );
}
latency("GeoLite2 only", (ip) => single.lookup(ip), ipsLat);
latency("merged (v4/ip2region)", (ip) => merged.lookup(ip), ipsLat);
latency(
  "merged + provenance",
  (ip) => {
    merged.provenance(ip);
    return merged.lookup(ip);
  },
  ipsLat,
);

// ── 3. Throughput (single thread) ─────────────────────────────────────────────
line("throughput (single thread)");
const N = 1_000_000;
const ips = makeIps(N, 42);
function throughput(label, fn) {
  const a = now();
  let acc = 0;
  for (let i = 0; i < N; i++) if (fn(ips[i]).country) acc++;
  const ms = hrms(a, now());
  console.log(
    `  ${label.padEnd(22)} ${N.toLocaleString()} in ${ms.toFixed(0)} ms  =  ${Math.round(N / (ms / 1000)).toLocaleString()} lookups/s  ` +
      `(${((ms * 1000) / N).toFixed(2)} µs/lookup, ${acc} hits)`,
  );
}
throughput("GeoLite2 only", (ip) => single.lookup(ip));
throughput("merged", (ip) => merged.lookup(ip));

// ── 4. Batch ──────────────────────────────────────────────────────────────────
line("lookupBatch");
const B = 500_000;
const batchIps = makeIps(B, 99);
t = now();
const batch = merged.lookupBatch(batchIps);
const bms = hrms(t, now());
console.log(
  `  ${B.toLocaleString()} ips in ${bms.toFixed(0)} ms  =  ${Math.round(B / (bms / 1000)).toLocaleString()} lookups/s  (${batch.length} rows)`,
);
merged.lookupBatch([]); // empty
console.log(`  empty batch       : ok (${merged.lookupBatch([]).length} rows)`);

// ── 5. Adversarial families ───────────────────────────────────────────────────
line("adversarial inputs (1M each)");
const families = {
  "all reserved": () => "10.1.2.3",
  "all invalid": () => "not-an-ip",
  "all IPv6": () => "2001:4860:4860::8888",
  "all 6to4": () => "2002:0808:0808::1",
  "all empty": () => "",
  "all null": () => null,
};
const ADV = 1_000_000;
for (const [name, make] of Object.entries(families)) {
  const a = now();
  for (let i = 0; i < ADV; i++) merged.lookup(make());
  const ms = hrms(a, now());
  console.log(
    `  ${name.padEnd(22)} ${ADV.toLocaleString()} in ${ms.toFixed(0)} ms = ${Math.round(ADV / (ms / 1000)).toLocaleString()} lookups/s`,
  );
}

// ── 6. Stress: sustained lookups + heap leak check (gc-settled) ───────────────
line("stress (3M mixed lookups, heap leak check)");
const STRESS = 3_000_000;
const stressIps = makeIps(STRESS, 123);
global.gc?.();
const heap0 = process.memoryUsage().heapUsed;
t = now();
let hits = 0;
for (let i = 0; i < STRESS; i++) {
  if (merged.lookup(stressIps[i]).country) hits++;
  if (i > 0 && i % 1_000_000 === 0) {
    const el = hrms(t, now());
    console.log(
      `    @${(i / 1e6).toFixed(0)}M  ${el.toFixed(0)} ms  ${Math.round(i / (el / 1000)).toLocaleString()} lookups/s  RSS ${mb(rss())}`,
    );
  }
}
const stressMs = hrms(t, now());
global.gc?.(); // settle: any transient garbage should be collected
const heap1 = process.memoryUsage().heapUsed;
console.log(
  `  total ${STRESS.toLocaleString()} in ${stressMs.toFixed(0)} ms = ${Math.round(STRESS / (stressMs / 1000)).toLocaleString()} lookups/s, hits ${hits}`,
);
const heapDelta = heap1 - heap0;
console.log(
  `  heapUsed (gc-settled): ${mb(heap0)} → ${mb(heap1)}  (Δ ${mb(heapDelta)}` +
    `${heapDelta < 2 * 1048576 ? " — stable, no leak" : " — INCREASING, investigate"})`,
);

// ── 7. Concurrency: many resolvers in flight ──────────────────────────────────
line("concurrency (async, 16 concurrent batches)");
t = now();
const conc = await Promise.all(
  Array.from({ length: 16 }, async (_, k) => {
    const g = await createGeoResolver({ dbPath: MMDB, ip2regionPath: XDB, ip2region: true });
    const r = g.lookupBatch(makeIps(50_000, 200 + k));
    g.close();
    return r.length;
  }),
);
console.log(
  `  16 resolvers × 50k lookups in ${hrms(t, now()).toFixed(0)} ms  (rows: ${conc.reduce((a, b) => a + b, 0)})`,
);

single.close();
merged.close();
console.log("\ndone.");

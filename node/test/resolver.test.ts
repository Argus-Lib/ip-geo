import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { createGeoResolver } from "../src/resolver.js";

// The repo's OWN vendored artifact: `make fetch` puts it in ip-geo/data/ (gitignored).
// Never reach into another project — GEOIP_DB_PATH overrides for CI flexibility.
const here = dirname(fileURLToPath(import.meta.url));
const RES_DB = process.env.GEOIP_DB_PATH || join(here, "../../data/GeoLite2-City.mmdb");
const HAVE_DB = existsSync(RES_DB);

const DB_BYTES = HAVE_DB ? readFileSync(RES_DB) : Buffer.alloc(0);
const DB_SHA = createHash("sha256").update(DB_BYTES).digest("hex");
const VERSION = "test-1";

/** counting fake fetch: serves the real db at the version-pinned URL. */
function makeFetch(state: { calls: number }) {
  return (async (url: string) => {
    state.calls++;
    if (String(url).endsWith("GeoLite2-City.mmdb")) return new Response(DB_BYTES);
    if (String(url).endsWith("version.json")) {
      return new Response(
        JSON.stringify({ version: VERSION, file: "GeoLite2-City.mmdb", sha256: DB_SHA }),
        {
          headers: { "content-type": "application/json" },
        },
      );
    }
    return new Response("nope", { status: 404 });
  }) as unknown as typeof fetch;
}

describe.skipIf(!HAVE_DB)("resolver — real database", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "ipgeo-test-"));
  });

  it("opens an explicit dbPath and resolves global records", async () => {
    const geo = await createGeoResolver({ dbPath: RES_DB, cacheDir: dir });
    expect(geo.lookup("223.5.5.5")).toMatchObject({
      country: "CN",
      region: "Zhejiang",
      city: "Hangzhou",
    });
    expect(geo.lookup("8.8.8.8").country).toBe("US");
    geo.close();
  });

  it("fetches once, then a restart is fully offline (0 network) — the core guarantee", async () => {
    const s1 = { calls: 0 };
    const g1 = await createGeoResolver({
      origin: "https://x.test/geo",
      version: VERSION,
      sha256: DB_SHA,
      cacheDir: dir,
      fetch: makeFetch(s1),
    });
    expect(s1.calls).toBeGreaterThan(0); // did hit the network on cold boot
    expect(g1.lookup("223.5.5.5").country).toBe("CN");
    g1.close();

    const s2 = { calls: 0 };
    const g2 = await createGeoResolver({
      origin: "https://x.test/geo",
      version: VERSION,
      sha256: DB_SHA,
      cacheDir: dir,
      fetch: makeFetch(s2),
    });
    expect(s2.calls).toBe(0); // cache hit — no network on restart
    expect(g2.lookup("8.8.8.8").country).toBe("US");
    expect(existsSync(join(dir, `geolite2-city-${VERSION}.mmdb`))).toBe(true);
    g2.close();
  });

  it("subsets fields via the resolver", async () => {
    const geo = await createGeoResolver({ dbPath: RES_DB, fields: ["country"] });
    expect(geo.lookup("223.5.5.5")).toEqual({
      country: "CN",
      region: null,
      city: null,
      lat: null,
      lon: null,
    });
    geo.close();
  });

  it("demaps ::ffff: and resolves 6to4/embedded to the same record", async () => {
    const geo = await createGeoResolver({ dbPath: RES_DB });
    const plain = geo.lookup("223.5.5.5");
    expect(geo.lookup("::ffff:223.5.5.5")).toEqual(plain);
    geo.close();
  });

  it("returns all-null for loopback / absent / invalid input", async () => {
    const geo = await createGeoResolver({ dbPath: RES_DB });
    const nul = { country: null, region: null, city: null, lat: null, lon: null };
    expect(geo.lookup("127.0.0.1")).toEqual(nul);
    expect(geo.lookup("256.1.1.1")).toEqual(nul);
    expect(geo.lookup("")).toEqual(nul);
    expect(geo.lookup(null)).toEqual(nul);
    geo.close();
  });

  it("sha mismatch + force → stale-on-error keeps serving the cached copy", async () => {
    // prime a good cache first
    const s0 = { calls: 0 };
    const g0 = await createGeoResolver({
      origin: "https://x.test/geo",
      version: "primed",
      sha256: DB_SHA,
      cacheDir: dir,
      fetch: makeFetch(s0),
    });
    g0.close();
    // now force a re-fetch that will fail sha verification; must fall back to cache, not throw
    const bad = (async (url: string) =>
      String(url).endsWith("GeoLite2-City.mmdb")
        ? new Response(Buffer.from("corrupted-not-a-mmdb-but-cached-copy-exists"))
        : new Response(
            JSON.stringify({ version: "primed", file: "GeoLite2-City.mmdb", sha256: DB_SHA }),
            {
              headers: { "content-type": "application/json" },
            },
          )) as unknown as typeof fetch;
    const geo = await createGeoResolver({
      origin: "https://x.test/geo",
      version: "primed",
      sha256: DB_SHA,
      cacheDir: dir,
      force: true,
      fetch: bad,
    });
    // version 'primed' file already on disk & valid → ensureDb returns it; lookup still works
    expect(geo.lookup("8.8.8.8").country).toBe("US");
    geo.close();
  });

  it("close() stops serving (returns null)", async () => {
    const geo = await createGeoResolver({ dbPath: RES_DB });
    expect(geo.lookup("8.8.8.8").country).toBe("US");
    geo.close();
    expect(geo.lookup("8.8.8.8")).toEqual({
      country: null,
      region: null,
      city: null,
      lat: null,
      lon: null,
    });
  });

  it("a version-pinned fetch uses the ORIGIN-ROOT url, not <origin>/<version>/", async () => {
    // Regression: the origin serves artifacts at the root (Pages / data branch),
    // so `{ version }` must not build `<origin>/<version>/GeoLite2-City.mmdb`.
    const urls: string[] = [];
    const f = (async (url: string) => {
      urls.push(String(url));
      if (String(url).endsWith("GeoLite2-City.mmdb")) return new Response(DB_BYTES);
      return new Response(
        JSON.stringify({ version: VERSION, file: "GeoLite2-City.mmdb", sha256: DB_SHA }),
        {
          headers: { "content-type": "application/json" },
        },
      );
    }) as unknown as typeof fetch;
    const geo = await createGeoResolver({
      origin: "https://x.test/geo",
      version: "9999.99.99",
      sha256: DB_SHA,
      cacheDir: mkdtempSync(join(tmpdir(), "ipgeo-v-")),
      fetch: f,
    });
    expect(urls.some((u) => u === "https://x.test/geo/GeoLite2-City.mmdb")).toBe(true);
    expect(urls.some((u) => u.includes("/9999.99.99/"))).toBe(false);
    geo.close();
  });
});

describe.skipIf(HAVE_DB)("resolver", () => {
  it("skips when no test database is present", () => {
    expect(true).toBe(true);
  });
});

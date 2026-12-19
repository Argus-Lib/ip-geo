import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { type GeoResolver, createGeoResolver } from "../src/resolver.js";

// Both repo-local artifacts (make fetch). Skip the whole block if either is absent.
const here = dirname(fileURLToPath(import.meta.url));
const MMDB = process.env.GEOIP_DB_PATH || join(here, "../../data/GeoLite2-City.mmdb");
const XDB = process.env.IP2REGION_XDB_PATH || join(here, "../../data/ip2region_v4.xdb");
const HAVE = existsSync(MMDB) && existsSync(XDB);

describe.skipIf(!HAVE)("merged resolver — GeoLite2 + ip2region", () => {
  let geo: GeoResolver;
  beforeAll(async () => {
    geo = await createGeoResolver({ dbPath: MMDB, ip2regionPath: XDB, ip2region: true });
  });

  it("lists both sources in merge order", () => {
    expect(geo.sourceIds()).toEqual(["geolite2", "ip2region"]);
  });

  it("fills CN region/city that GeoLite2 lacks, with per-field provenance", () => {
    // 114.114.114.114: GeoLite2 gives CN only; ip2region adds 江苏省/南京市.
    const got = geo.lookup("114.114.114.114");
    expect(got.country).toBe("CN");
    expect(got.region).toBe("江苏省");
    expect(got.city).toBe("南京市");
    expect(got.src).toBe("ip2region"); // most specific field's source
    const prov = geo.provenance("114.114.114.114");
    expect(prov.country).toBe("geolite2");
    expect(prov.region).toBe("ip2region");
    expect(prov.city).toBe("ip2region");
  });

  it("keeps GeoLite2's English names where it has them (src=geolite2)", () => {
    const got = geo.lookup("223.5.5.5");
    expect(got.region).toBe("Zhejiang");
    expect(got.city).toBe("Hangzhou");
    expect(got.src).toBe("geolite2");
  });

  it("merged tuple is identical for plain v4, ::ffff:, and 6to4", () => {
    const plain = geo.lookup("223.5.5.5");
    expect(geo.lookup("::ffff:223.5.5.5")).toEqual(plain);
    expect(geo.lookup("2002:0808:0808::1")).toEqual(geo.lookup("8.8.8.8"));
  });

  it("reserved/loopback stay all-null (no 'Reserved' leak)", () => {
    const nul = { country: null, region: null, city: null, lat: null, lon: null, src: null };
    expect(geo.lookup("127.0.0.1")).toEqual(nul);
    expect(geo.lookup("10.0.0.1")).toEqual(nul);
  });

  it("lookupBatch matches per-IP lookups in order", () => {
    const ips = ["8.8.8.8", "114.114.114.114", "127.0.0.1"];
    expect(geo.lookupBatch(ips)).toEqual(ips.map((ip) => geo.lookup(ip)));
  });

  it("ip2region:false reproduces the GeoLite2-only record (no src, no CN city)", async () => {
    const only = await createGeoResolver({ dbPath: MMDB });
    const got = only.lookup("114.114.114.114");
    expect(got).toEqual({ country: "CN", region: null, city: null, lat: 34.7732, lon: 113.722 });
    expect("src" in got).toBe(false);
  });

  it("a falsy IP yields all-null even with a countryHint (no record from nothing)", async () => {
    for (const bad of [null, undefined, ""]) {
      expect(geo.lookup(bad, "US")).toEqual({
        country: null,
        region: null,
        city: null,
        lat: null,
        lon: null,
        src: null,
      });
    }
  });

  it("refresh() after close() revives lookups", async () => {
    const g = await createGeoResolver({ dbPath: MMDB, ip2regionPath: XDB, ip2region: true });
    expect(g.lookup("8.8.8.8").country).toBe("US");
    g.close();
    expect(g.lookup("8.8.8.8").country).toBeNull();
    await g.refresh();
    expect(g.lookup("8.8.8.8").country).toBe("US");
  });

  it("`src` reflects the most specific REQUESTED field (fields subset)", async () => {
    const g = await createGeoResolver({
      dbPath: MMDB,
      ip2regionPath: XDB,
      ip2region: true,
      fields: ["country"],
    });
    // only country requested → src is the country's source, not ip2region (region/city)
    expect(g.lookup("114.114.114.114")).toEqual({
      country: "CN",
      region: null,
      city: null,
      lat: null,
      lon: null,
      src: "geolite2",
    });
  });

  it("prefer:'fallback' leads with ip2region names, GeoLite2 supplies coords", async () => {
    const g = await createGeoResolver({
      dbPath: MMDB,
      ip2regionPath: XDB,
      ip2region: true,
      prefer: "fallback",
    });
    expect(g.sourceIds()).toEqual(["ip2region", "geolite2"]);
    const got = g.lookup("223.5.5.5");
    expect(got.region).toBe("浙江省"); // ip2region (Chinese) wins
    expect(got.city).toBe("杭州市");
    expect(got.lat).toBe(30.2943); // still GeoLite2 (ip2region has no coords)
    expect(got.src).toBe("ip2region");
  });
});

describe.skipIf(HAVE)("merged resolver", () => {
  it("skips when the databases are absent", () => {
    expect(true).toBe(true);
  });
});

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Reader } from "mmdb-lib";
import { beforeAll, describe, expect, it } from "vitest";
import { mapRecord } from "../src/geo.js";
import { createGeoResolver } from "../src/resolver.js";

// ip-geo's own vendored artifact (make fetch → data/); no cross-project dependency.
const here = dirname(fileURLToPath(import.meta.url));
const RES_DB = process.env.GEOIP_DB_PATH || join(here, "../../data/GeoLite2-City.mmdb");
const HAVE_DB = existsSync(RES_DB);

/**
 * An INDEPENDENT reimplementation of openplatform's `mapCityRecord` rules (from
 * src/utils/geo.ts), written here on purpose so the comparison is not
 * "ip-geo equals ip-geo". If our normalization ever drifts, this test fails.
 */
function refNormalize(c: unknown): string | null {
  if (!c) return null;
  const cc = String(c).trim().toUpperCase();
  return !/^[A-Z]{2}$/.test(cc) || cc === "XX" || cc === "T1" || cc === "ZZ" ? null : cc;
}
interface RawRec {
  country?: { iso_code?: string };
  registered_country?: { iso_code?: string };
  subdivisions?: Array<{ names?: Record<string, string> }>;
  city?: { names?: Record<string, string> };
}
function refMap(rec: RawRec | null | undefined): {
  country: string | null;
  region: string | null;
  city: string | null;
} {
  const country =
    refNormalize(rec?.country?.iso_code) || refNormalize(rec?.registered_country?.iso_code);
  const region = rec?.subdivisions?.[0]?.names?.en || null;
  const city = rec?.city?.names?.en || null;
  return { country, region, city };
}

function isPublic(v4: string): boolean {
  const [x = 0, y = 0] = v4.split(".").map(Number);
  if (x === 0 || x === 10 || x === 127) return false;
  if (x === 100 && y >= 64 && y <= 127) return false; // CGNAT
  if (x === 169 && y === 254) return false;
  if (x === 172 && y >= 16 && y <= 31) return false;
  if (x === 192 && y === 168) return false;
  if (x >= 224) return false; // multicast/reserved
  return true;
}

/** Stratified public IPv4s: a spread across every present first octet + random tail. */
function sampleIps(n: number): string[] {
  const out: string[] = [];
  for (let i = 0; out.length < n && i < n * 8; i++) {
    const ip = `${(i * 7 + 1) & 255}.${(i * 131) & 255}.${(i * 17) & 255}.${(i * 251 + 3) & 255}`;
    if (isPublic(ip)) out.push(ip);
  }
  return out;
}

describe.skipIf(!HAVE_DB)(
  "golden parity — ip-geo vs openplatform rules (real GeoLite2-City)",
  () => {
    let ref: Reader;
    beforeAll(() => {
      ref = new Reader(readFileSync(RES_DB));
    });

    it("mapRecord matches the reference rules over thousands of real records", async () => {
      const geo = await createGeoResolver({ dbPath: RES_DB });
      let checked = 0;
      for (const ip of sampleIps(4000)) {
        const raw = ref.get(ip);
        const mine = geo.lookup(ip);
        const want = refMap(raw);
        // ip-geo (country/region/city) must equal the independently-written reference rules.
        expect([mine.country, mine.region, mine.city]).toEqual([
          want.country,
          want.region,
          want.city,
        ]);
        checked++;
      }
      expect(checked).toBeGreaterThan(1000);
      geo.close();
    });

    it("ip-geo.mapRecord equals the reference on raw records too", () => {
      const geo = ref.get("223.5.5.5");
      expect(mapRecord(geo)).toEqual({
        ...refMap(geo),
        lat: expect.any(Number),
        lon: expect.any(Number),
      });
    });

    it("global coverage sanity: majority of public IPs resolve to a country", async () => {
      const geo = await createGeoResolver({ dbPath: RES_DB });
      const ips = sampleIps(1500);
      const withCountry = ips.filter((ip) => geo.lookup(ip).country).length;
      expect(withCountry / ips.length).toBeGreaterThan(0.55);
      geo.close();
    });

    it("continent ground-truths", async () => {
      const geo = await createGeoResolver({ dbPath: RES_DB });
      expect(geo.lookup("8.8.8.8").country).toBe("US");
      expect(geo.lookup("223.5.5.5")).toMatchObject({
        country: "CN",
        region: "Zhejiang",
        city: "Hangzhou",
      });
      expect(geo.lookup("114.114.114.114").country).toBe("CN");
      expect(geo.lookup("2001:4860:4860::8888").country).toBe("US"); // IPv6
      geo.close();
    });
  },
);

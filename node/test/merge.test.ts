import { describe, expect, it } from "vitest";
import { mapXdbRecord } from "../src/geo.js";
import { mergeRecords } from "../src/resolver.js";
import type { SourceRecord } from "../src/source.js";

const g = (over: Partial<SourceRecord>): SourceRecord => ({
  country: null,
  region: null,
  city: null,
  lat: null,
  lon: null,
  src: "geolite2",
  ...over,
});

describe("mergeRecords — per-field fallback", () => {
  it("no records → all-null", () => {
    const { geo, prov } = mergeRecords([null, undefined]);
    expect(geo).toEqual({ country: null, region: null, city: null, lat: null, lon: null });
    expect(prov).toEqual({ country: null, region: null, city: null, lat: null, lon: null });
  });

  it("first source wins where it has a value; later source fills only the nulls", () => {
    const geolite = g({ country: "CN", lat: 34.7732, lon: 113.722 });
    const ip2 = g({ src: "ip2region", country: "CN", region: "江苏省", city: "南京市" });
    const { geo, prov } = mergeRecords([geolite, ip2]);
    expect(geo).toEqual({
      country: "CN",
      region: "江苏省", // filled by ip2region
      city: "南京市",
      lat: 34.7732, // geolite2
      lon: 113.722,
    });
    expect(prov).toEqual({
      country: "geolite2",
      region: "ip2region",
      city: "ip2region",
      lat: "geolite2",
      lon: "geolite2",
    });
  });

  it("respects source order (fallback mode: ip2region leads)", () => {
    const ip2 = g({ src: "ip2region", country: "CN", region: "浙江省", city: "杭州市" });
    const geolite = g({
      country: "CN",
      region: "Zhejiang",
      city: "Hangzhou",
      lat: 30.29,
      lon: 120.16,
    });
    const { geo, prov } = mergeRecords([ip2, geolite]);
    expect([geo.region, geo.city, geo.lat]).toEqual(["浙江省", "杭州市", 30.29]);
    expect(prov.region).toBe("ip2region");
    expect(prov.lat).toBe("geolite2");
  });
});

describe("mapXdbRecord", () => {
  it("maps the ISO code column and keeps native names", () => {
    expect(mapXdbRecord({ countryCode: "CN", region: "浙江省", city: "杭州市" })).toEqual({
      country: "CN",
      region: "浙江省",
      city: "杭州市",
      lat: null,
      lon: null,
    });
  });

  it("drops a 'Reserved' row to all-null (matches MaxMind's no-record)", () => {
    const nul = { country: null, region: null, city: null, lat: null, lon: null };
    expect(mapXdbRecord({ country: "Reserved", region: "Reserved", city: "Reserved" })).toEqual(
      nul,
    );
    // countryName may be Chinese while code is absent for reserved; treated the same
    expect(mapXdbRecord({ country: "Reserved" })).toEqual(nul);
  });

  it("null row → all-null", () => {
    expect(mapXdbRecord(null)).toEqual({
      country: null,
      region: null,
      city: null,
      lat: null,
      lon: null,
    });
  });
});

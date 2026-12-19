import { describe, expect, it } from "vitest";
import { mapRecord, normalizeCountry, subset } from "../src/geo.js";

describe("normalizeCountry", () => {
  it("uppercases + trims a valid code", () => {
    expect(normalizeCountry(" us ")).toBe("US");
    expect(normalizeCountry("cn")).toBe("CN");
  });
  it("drops MaxMind placeholders, malformed, and empty", () => {
    for (const bad of ["XX", "T1", "ZZ", "", "   ", "USA", "1", "U", undefined, null]) {
      expect(normalizeCountry(bad as string | null | undefined)).toBeNull();
    }
  });
});

describe("coord rounding", () => {
  it("rounds to 4 decimals", () => {
    expect(mapRecord({ location: { latitude: 31.230416, longitude: 121.473701 } }).lat).toBe(
      31.2304,
    );
    expect(mapRecord({ location: { latitude: 31.230416, longitude: 121.473701 } }).lon).toBe(
      121.4737,
    );
  });
  it("normalises -0 to 0 and rejects non-finite", () => {
    expect(mapRecord({ location: { latitude: -0.00001, longitude: 0 } }).lat).toBe(0);
    expect(
      mapRecord({ location: { latitude: Number.NaN, longitude: Number.POSITIVE_INFINITY } }).lat,
    ).toBeNull();
  });
});

describe("mapRecord", () => {
  it("null record → all-null", () => {
    expect(mapRecord(null)).toEqual({
      country: null,
      region: null,
      city: null,
      lat: null,
      lon: null,
    });
  });
  it("maps country + first subdivision + city (en only)", () => {
    const rec = {
      country: { iso_code: "CN" },
      subdivisions: [{ names: { en: "Zhejiang" } }, { names: { en: "Other" } }],
      city: { names: { en: "Hangzhou" } },
      location: { latitude: 30.2943, longitude: 120.1663 },
    };
    expect(mapRecord(rec)).toEqual({
      country: "CN",
      region: "Zhejiang",
      city: "Hangzhou",
      lat: 30.2943,
      lon: 120.1663,
    });
  });
  it("falls back to registered_country when country is a placeholder", () => {
    expect(
      mapRecord({ country: { iso_code: "XX" }, registered_country: { iso_code: "US" } }).country,
    ).toBe("US");
    expect(mapRecord({ country: { iso_code: "XX" } }).country).toBeNull();
  });
  it("prefers country over registered_country", () => {
    const g = mapRecord({ country: { iso_code: "JP" }, registered_country: { iso_code: "US" } });
    expect(g.country).toBe("JP");
  });
  it("uses countryHint as a country-only fallback", () => {
    expect(mapRecord(null, "FR").country).toBe("FR");
    expect(mapRecord({ country: { iso_code: "US" } }, "FR").country).toBe("US"); // hint doesn't override
    expect(mapRecord(null, "XX").country).toBeNull();
  });
  it("missing names → null (never zh-CN)", () => {
    const g = mapRecord({ city: { names: { "zh-CN": "杭州" } as Record<string, string> } });
    expect(g.city).toBeNull();
  });
});

describe("subset", () => {
  it("keeps only requested fields, others null", () => {
    const full = mapRecord({ country: { iso_code: "CN" }, city: { names: { en: "Hangzhou" } } });
    expect(subset(full, ["country"])).toEqual({
      country: "CN",
      region: null,
      city: null,
      lat: null,
      lon: null,
    });
    expect(subset(full, ["country", "city"]).city).toBe("Hangzhou");
  });
});

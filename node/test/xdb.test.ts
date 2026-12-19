import { describe, expect, it } from "vitest";
import { XdbReader } from "../src/xdb.js";

/** Pack a dotted quad into the big-endian u32 the segment index stores. */
function u32(ip: string): number {
  let key = 0;
  for (const oct of ip.split(".")) key = ((key << 8) >>> 0) | (Number(oct) & 0xff);
  return key >>> 0;
}

/**
 * Build a minimal but valid xdb v3 buffer: 256-byte header, one 14-byte segment
 * index, then the data region. Writing the file ourselves is the endianness proof —
 * if the reader's field offsets/order were wrong, nothing would round-trip.
 */
function makeXdb(rows: Array<{ start: string; end: string; text: string }>): Buffer {
  const header = Buffer.alloc(256);
  header.writeUInt16LE(3, 0); // version
  header.writeUInt16LE(1, 2); // cacheType
  header.writeUInt32LE(1_730_000_000, 4); // generationTime
  const indexBase = 256;
  const segLen = 14;
  const indexBytes = Buffer.alloc(rows.length * segLen);
  let dataPtr = indexBase + indexBytes.length;
  const datas: Buffer[] = [];
  rows.forEach((r, i) => {
    const text = Buffer.from(r.text, "utf8");
    const off = i * segLen;
    indexBytes.writeUInt32LE(u32(r.start), off);
    indexBytes.writeUInt32LE(u32(r.end), off + 4);
    indexBytes.writeUInt16LE(text.length, off + 8); // dataLen @8
    indexBytes.writeUInt32LE(dataPtr, off + 10); // dataPtr @10
    datas.push(text);
    dataPtr += text.length;
  });
  header.writeUInt32LE(indexBase, 8);
  header.writeUInt32LE(indexBase + (rows.length - 1) * segLen, 12); // indexEnd = START of last segment
  return Buffer.concat([header, indexBytes, ...datas]);
}

describe("XdbReader — synthetic round-trip (pins field offsets + endianness)", () => {
  const buf = makeXdb([
    { start: "1.2.3.0", end: "1.2.3.255", text: "中国|浙江省|杭州市|阿里|CN" },
    { start: "8.8.8.0", end: "8.8.8.255", text: "United States|California|0|Google LLC|US" },
    { start: "10.0.0.0", end: "10.255.255.255", text: "Reserved|Reserved|Reserved|0|0" },
  ]);
  const reader = new XdbReader(buf);

  it("parses the header", () => {
    expect(reader.segments()).toBe(3);
    expect(reader.buildTime()).toBe(new Date(1_730_000_000 * 1000).toISOString());
  });

  it("resolves a hit (Chinese CN row) and maps columns positionally", () => {
    expect(reader.search("1.2.3.4")).toEqual({
      country: "中国",
      region: "浙江省",
      city: "杭州市",
      isp: "阿里",
      countryCode: "CN",
    });
  });

  it("treats the '0' placeholder as null (English row)", () => {
    expect(reader.search("8.8.8.8")).toEqual({
      country: "United States",
      region: "California",
      city: null, // "0" → null
      isp: "Google LLC",
      countryCode: "US",
    });
  });

  it("misses outside every range", () => {
    expect(reader.search("1.2.4.1")).toBeNull();
    expect(reader.search("9.9.9.9")).toBeNull();
  });

  it("reaches the LAST segment (indexEnd = start of last; the +1 off-by-one guard)", () => {
    // The 3rd row (10.0.0.0/8) is the highest; a segCount off-by-one would drop it.
    expect(reader.search("10.255.255.255")).toEqual({
      country: "Reserved",
      region: "Reserved",
      city: "Reserved",
      isp: null,
      countryCode: null,
    });
  });

  it("demaps ::ffff: and 6to4 (incl. zero-padded forms) to the same row", () => {
    expect(reader.search("::ffff:1.2.3.4")).toEqual(reader.search("1.2.3.4"));
    expect(reader.search("2002:0102:0304::1")).toEqual(reader.search("1.2.3.4"));
    expect(reader.search("2002:102:304::1")).toEqual(reader.search("1.2.3.4")); // zero-padded groups
  });

  it("returns null for invalid/empty/pure-IPv6 input (never throws)", () => {
    for (const bad of ["garbage", "", "999.1.1.1", "2001:4860:4860::8888", null, undefined]) {
      expect(reader.search(bad)).toBeNull();
    }
  });

  it("rejects a truncated header", () => {
    expect(() => new XdbReader(Buffer.alloc(10))).toThrow();
  });

  it("bounds-guards a corrupt dataPtr (returns null, no OOB read)", () => {
    const bad = makeXdb([{ start: "1.2.3.0", end: "1.2.3.255", text: "x|y|z|0|CN" }]);
    bad.writeUInt32LE(bad.length + 9999, 256 + 10); // dataPtr past EOF
    expect(new XdbReader(bad).search("1.2.3.4")).toBeNull();
  });
});

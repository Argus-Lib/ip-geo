/**
 * A minimal, zero-dependency reader for the ip2region `.xdb` format (structure v3,
 * vector-index policy). We do NOT depend on the `ip2region` npm package: its v4
 * reader requires Node ≥22.12 and bundles ~48 MB of data, which would duplicate the
 * artifact we already distribute from our own origin. This reader is ~150 lines,
 * loads a single 11 MB IPv4 file, and mirrors the parse rules confirmed against the
 * official reader (12/12 IPs byte-identical + `::ffff:`/6to4 demap parity).
 *
 * Format (v3), all little-endian:
 *   header (256 B): u16 version@0, u16 cacheType@2, u32 generationTime@4,
 *                   u32 indexBase@8, u32 indexEnd@12
 *   segment index : 14 B/segment, sorted asc by startIP, non-overlapping —
 *                   { startIPv4 u32@0, endIPv4 u32@4, dataLen u16@8, dataPtr u32@10 }
 *                   start/end are stored byte-reversed, i.e. readUInt32LE already
 *                   yields the plain big-endian IPv4 value. Compare directly.
 *   data region   : at dataPtr, `dataLen` bytes of UTF-8 "country|region|city|isp|iso".
 *
 * The layout is IPv4 (structure v3, 14-byte segments). IPv6 files (38-byte segments)
 * are not handled here — pure IPv6 literals resolve to null (the MaxMind source fills
 * those in the merged resolver).
 */
import { isIPv4, isIPv6 } from "node:net";

/** One ip2region row. Every column is null when absent/empty or the literal "0". */
export interface XdbRecord {
  country: string | null;
  region: string | null;
  city: string | null;
  isp: string | null;
  /** ISO 3166-1 alpha-2 code column (raw; normalise upstream). */
  countryCode: string | null;
}

const HEADER_LEN = 256;
const SEGMENT_LEN = 14;
/** ip2region's "no value" placeholder in a column. */
const ZERO = "0";

/** Normalise a column: empty/whitespace and the "0" placeholder → null. */
function cell(s: string | undefined): string | null {
  if (s === undefined) return null;
  const t = s.trim();
  return t === "" || t === ZERO ? null : t;
}

/**
 * Demap an IP literal to its embedded IPv4 (dotted quad), or null when it has none.
 * Matches the ranges mmdb-lib resolves internally so both sources stay deterministic:
 * `::ffff:a.b.c.d` (IPv4-mapped), `2002:aabb:ccdd::` (6to4), and bare IPv4.
 */
function toIPv4(ip: string): string | null {
  if (isIPv4(ip)) return ip;
  if (!isIPv6(ip)) return null;
  const s = ip.toLowerCase();
  const mapped = s.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped?.[1]) return mapped[1];
  // 6to4: 2002:<2 bytes>:<2 bytes>:: — each group is 1-4 hex digits, so accept
  // zero-padded forms (`2002:102:304::` → 1.2.3.4) the official parser also demaps.
  const six2four = s.match(/^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4})[:.]/);
  if (six2four?.[1] && six2four[2]) {
    const hi = Number.parseInt(six2four[1], 16);
    const lo = Number.parseInt(six2four[2], 16);
    return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
  }
  return null;
}

/** Pack a dotted quad into the big-endian u32 the segment index compares against. */
function ipv4Key(ip: string): number {
  let key = 0;
  for (const oct of ip.split(".")) key = ((key << 8) >>> 0) | (Number(oct) & 0xff);
  return key >>> 0;
}

/**
 * Read an ip2region IPv4 `.xdb` buffer. Construct once and share it: the whole file
 * is kept in memory and `search` is a synchronous binary search (no I/O).
 */
export class XdbReader {
  private readonly buf: Buffer;
  private readonly indexBase: number;
  private readonly segCount: number;

  constructor(buf: Buffer) {
    this.buf = buf;
    if (buf.length < HEADER_LEN) throw new Error("ip-geo: xdb file too small");
    const indexBase = buf.readUInt32LE(8);
    const indexEnd = buf.readUInt32LE(12);
    if (indexBase < HEADER_LEN || indexEnd < indexBase || indexEnd > buf.length) {
      throw new Error("ip-geo: malformed xdb header (bad index bounds)");
    }
    this.indexBase = indexBase;
    // `indexEnd` is the START of the LAST segment (inclusive-count convention:
    // count = (indexEnd - indexBase) / 14 + 1). Using `+1`/floor instead drops the
    // highest range (verified against the shipped file: the final 255.255.0.0/16).
    this.segCount = Math.floor((indexEnd - indexBase) / SEGMENT_LEN) + 1;
  }

  /** Header build time as an ISO string, or null when unknown. */
  buildTime(): string | null {
    const t = this.buf.readUInt32LE(4);
    return t > 0 ? new Date(t * 1000).toISOString() : null;
  }

  /** Segment count (≈ number of IP ranges). */
  segments(): number {
    return this.segCount;
  }

  /**
   * Resolve an IP literal (IPv4, `::ffff:`, or 6to4; pure IPv6 → null) to its record,
   * or null when the address has no row. Never throws — invalid input yields null,
   * matching mmdb-lib's silent-null contract.
   */
  search(ip: string | null | undefined): XdbRecord | null {
    if (!ip) return null;
    const v4 = toIPv4(ip);
    if (!v4) return null;
    try {
      const text = this.lookupText(ipv4Key(v4));
      if (text === null) return null;
      const [country, region, city, isp, cc] = text.split("|");
      return {
        country: cell(country),
        region: cell(region),
        city: cell(city),
        isp: cell(isp),
        countryCode: cell(cc),
      };
    } catch {
      return null;
    }
  }

  /** Binary search the segment index; return the row's UTF-8 text or null. */
  private lookupText(key: number): string | null {
    let lo = 0;
    let hi = this.segCount - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const start = this.buf.readUInt32LE(this.indexBase + mid * SEGMENT_LEN);
      if (start <= key) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (found < 0) return null;
    const off = this.indexBase + found * SEGMENT_LEN;
    const end = this.buf.readUInt32LE(off + 4);
    if (end < key) return null;
    const dataLen = this.buf.readUInt16LE(off + 8);
    const dataPtr = this.buf.readUInt32LE(off + 10);
    // Bounds guard: a truncated/corrupt file must not read out of range.
    if (dataPtr < HEADER_LEN || dataPtr + dataLen > this.buf.length) return null;
    return this.buf.subarray(dataPtr, dataPtr + dataLen).toString("utf8");
  }
}

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { ensureDb, ensureIp2region } from "../src/db.js";

/** A fetch that serves a chosen version.json body + artifact bytes. */
function fakeFetch(versionJson: unknown, body = "data") {
  return (async (url: string) =>
    String(url).endsWith("version.json")
      ? new Response(JSON.stringify(versionJson), {
          headers: { "content-type": "application/json" },
        })
      : new Response(body)) as unknown as typeof fetch;
}

describe("ensureArtifact — cache path safety", () => {
  it("sanitises a path-traversal version so the cache write stays inside cacheDir", async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "ipgeo-sec-"));
    const evil = { version: "../../../../tmp/pwned", file: "GeoLite2-City.mmdb", sha256: null };
    const r = await ensureDb({ origin: "https://x.test/geo", cacheDir, fetch: fakeFetch(evil) });
    // the file must land directly in cacheDir — no `../` escape into a parent dir
    expect(dirname(r.path)).toBe(cacheDir);
  });

  it("leaves a normal version untouched", async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "ipgeo-sec2-"));
    const ok = {
      version: "2026.10.14",
      ip2region: "2026.10.14",
      ip2region_file: "ip2region_v4.xdb",
      ip2region_sha256: null,
    };
    const r = await ensureIp2region({
      origin: "https://x.test/geo",
      cacheDir,
      fetch: fakeFetch(ok),
    });
    expect(r.path).toBe(join(cacheDir, "ip2region-v4-2026.10.14.xdb"));
  });
});

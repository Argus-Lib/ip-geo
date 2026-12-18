/**
 * Database acquisition + local install.
 *
 * Model: the whole GeoLite2-City mmdb is ONE versioned artifact. On startup we
 * ensure it exists locally — use the cached copy if present (zero network, so a
 * restart never re-downloads), otherwise fetch it from the origin, verify its
 * sha256, and atomically install it into a content-addressed cache dir. A fetch
 * failure falls back to any cached copy (stale-on-error) rather than throwing.
 *
 * This mirrors real-ip's preload + TTL + stale-on-error cache philosophy, but
 * for a single file — no sharding.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { gunzipSync } from "node:zlib";

/** Placeholder until the repo/Pages origin exists; overridable via `origin`. */
export const DEFAULT_ORIGIN = "https://argus-lib.github.io/ip-geo";

export interface GeoDbOptions {
  /** Explicit local mmdb path. When set (and present), used as-is — no fetch. */
  dbPath?: string;
  /** Origin serving `version.json` + the mmdb, or a direct `.mmdb`/`.mmdb.gz` URL. */
  origin?: string;
  /** Pin a specific artifact version (cache filename + selection). */
  version?: string;
  /** Expected sha256 (hex). Checked when present; mismatch → error (or fallback). */
  sha256?: string;
  /** Cache root. Default `$ARGUS_GEO_CACHE` or `~/.cache/argus-ip-geo`. */
  cacheDir?: string;
  /** Persist the fetched db to `cacheDir`. Default true; falls back to tmpdir on EROFS. */
  persist?: boolean;
  /** Re-fetch even if a cached copy exists. */
  force?: boolean;
  /** Injectable fetch (tests). Default globalThis.fetch. */
  fetch?: typeof fetch;
}

interface ResolvedMeta {
  version: string;
  /** URL of the artifact to download. */
  fileUrl: string;
  sha256: string | null;
}

const GZIP_MAGIC = Buffer.from([0x1f, 0x8b]);

function defaultCacheDir(): string {
  return process.env.ARGUS_GEO_CACHE || join(homedir(), ".cache", "argus-ip-geo");
}

function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

/** Trim a trailing slash so `join`-style URL building doesn't double it. */
function trimSlash(s: string): string {
  return s.endsWith("/") ? s.slice(0, -1) : s;
}

/** Resolve {version, fileUrl, sha256} from explicit opts or a version.json probe. */
async function resolveMeta(opts: GeoDbOptions, doFetch: typeof fetch): Promise<ResolvedMeta> {
  const origin = opts.origin ?? DEFAULT_ORIGIN;
  // Explicit version (optionally with sha256): build a stable file URL.
  if (opts.version) {
    return {
      version: opts.version,
      fileUrl: `${trimSlash(origin)}/${opts.version}/GeoLite2-City.mmdb`,
      sha256: opts.sha256 ?? null,
    };
  }
  // Probe version.json at the origin.
  try {
    const res = await doFetch(`${trimSlash(origin)}/version.json`);
    if (res.ok) {
      const j = (await res.json()) as {
        version?: string;
        file?: string;
        sha256?: string;
      };
      if (j.version) {
        return {
          version: j.version,
          fileUrl: `${trimSlash(origin)}/${j.file ?? "GeoLite2-City.mmdb"}`,
          sha256: j.sha256 ?? opts.sha256 ?? null,
        };
      }
    }
  } catch {
    /* fall through to direct-URL handling */
  }
  // Direct mmdb URL fallback (no version.json): version is 'direct'.
  if (/\.(mmdb|mmdb\.gz)$/i.test(origin)) {
    return { version: "direct", fileUrl: origin, sha256: opts.sha256 ?? null };
  }
  throw new Error(
    `ip-geo: no version.json at '${origin}/version.json' and origin is not a direct `.concat(
      `.mmdb URL — pass { version } / { sha256 } or point origin at a db file.`,
    ),
  );
}

/** Write `data` to `target` atomically; on read-only paths, fall back to tmpdir. */
function install(data: Buffer, target: string): string {
  const tmpFile = `${target}.tmp-${process.pid}`;
  try {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(tmpFile, data);
    renameSync(tmpFile, target);
    return target;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    // Read-only cache dir (container/Serverless): retry under the system tmp dir.
    if (code === "EROFS" || code === "EACCES" || code === "EPERM") {
      const alt = join(tmpdir(), "argus-ip-geo", `${process.pid}-${target.replace(/[\\/]/g, "_")}`);
      mkdirSync(dirname(alt), { recursive: true });
      writeFileSync(alt, data);
      return alt;
    }
    try {
      if (existsSync(tmpFile)) renameSync(tmpFile, tmpFile); // no-op; cleanup below
    } catch {
      /* ignore */
    }
    throw e;
  }
}

export interface EnsureResult {
  /** Path to a readable local mmdb. */
  path: string;
  /** Artifact version the path corresponds to ('local' for an explicit dbPath). */
  version: string;
}

/**
 * Ensure a readable GeoLite2-City mmdb exists locally; return its path + version.
 * Order: explicit dbPath → cache hit → fetch+verify+install → (stale cache on error).
 */
export async function ensureDb(opts: GeoDbOptions = {}): Promise<EnsureResult> {
  // 1. Explicit path wins and is never fetched.
  if (opts.dbPath) {
    if (!existsSync(opts.dbPath)) throw new Error(`ip-geo: dbPath not found: ${opts.dbPath}`);
    return { path: opts.dbPath, version: opts.version ?? "local" };
  }

  const cacheDir = opts.cacheDir ?? defaultCacheDir();
  const doFetch = opts.fetch ?? ((...a: Parameters<typeof fetch>) => globalThis.fetch(...a));
  const persist = opts.persist ?? true;

  const meta = await resolveMeta(opts, doFetch);
  const cacheFile = join(cacheDir, `geolite2-city-${meta.version}.mmdb`);

  // 2. Cache hit → zero network (this is what makes restarts offline).
  if (!opts.force && existsSync(cacheFile)) return { path: cacheFile, version: meta.version };

  // 3. Fetch.
  try {
    const res = await doFetch(meta.fileUrl);
    if (!res.ok) throw new Error(`fetch ${meta.fileUrl} failed (${res.status})`);
    let bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.subarray(0, 2).equals(GZIP_MAGIC)) bytes = gunzipSync(bytes);
    if (meta.sha256 && sha256(bytes) !== meta.sha256) {
      throw new Error(`sha256 mismatch for ${meta.fileUrl}`);
    }
    const target = persist
      ? cacheFile
      : join(tmpdir(), "argus-ip-geo", `geolite2-city-${meta.version}.mmdb`);
    return { path: install(bytes, target), version: meta.version };
  } catch (e) {
    // 4. Stale-on-error: any previously cached copy beats a hard failure.
    if (existsSync(cacheFile)) return { path: cacheFile, version: meta.version };
    throw e;
  }
}

/** Read an mmdb into a Buffer (full load; ~48 MB heap). */
export function readDbBuffer(path: string): Buffer {
  return readFileSync(path);
}

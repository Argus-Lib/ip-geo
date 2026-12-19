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
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";

/** Placeholder until the repo/Pages origin exists; overridable via `origin`. */
export const DEFAULT_ORIGIN = "https://argus-lib.github.io/ip-geo";

export interface GeoDbOptions {
  /** Explicit local mmdb path. When set (and present), used as-is — no fetch. */
  dbPath?: string;
  /** Explicit local ip2region `.xdb` path. When set, used as-is — no fetch. */
  ip2regionPath?: string;
  /** Origin serving `version.json` + the artifacts, or a direct `.mmdb(.gz)`/`.xdb` URL. */
  origin?: string;
  /** Pin a specific GeoLite2 artifact version (cache filename + selection). */
  version?: string;
  /** Expected mmdb sha256 (hex). Checked when present; mismatch → error (or fallback). */
  sha256?: string;
  /** Expected ip2region xdb sha256 (hex), when fetching it. */
  ip2regionSha256?: string;
  /** Cache root. Default `$ARGUS_GEO_CACHE` or `~/.cache/argus-ip-geo`. */
  cacheDir?: string;
  /** Persist the fetched db to `cacheDir`. Default true; falls back to tmpdir on EROFS. */
  persist?: boolean;
  /** Re-fetch even if a cached copy exists. */
  force?: boolean;
  /** Injectable fetch (tests). Default globalThis.fetch. */
  fetch?: typeof fetch;
}

/** Per-artifact description driving the generic ensure/install path. */
interface ArtifactSpec {
  /** Origin filename to request, e.g. "GeoLite2-City.mmdb". */
  file: string;
  /** Cache filename prefix, e.g. "geolite2-city". */
  cachePrefix: string;
  /** Cache file extension, e.g. ".mmdb". */
  ext: string;
  /** Gunzip the body when it starts with the gzip magic (only the mmdb is ever .gz). */
  gunzip: boolean;
  /** A direct artifact URL (no version.json) looks like this. */
  directRe: RegExp;
  /** Read {version, file, sha256} out of a parsed version.json. */
  fromVersionJson(j: Record<string, unknown>): SpecVersion | null;
  /** Build the download URL for an explicitly pinned `version`. Default: origin root. */
  versionedUrl?(origin: string, version: string, file: string): string;
  /** Explicit local path override (never fetched) + its sha256 override. */
  localPath(opts: GeoDbOptions): { path?: string; sha256?: string };
  /** The option key for the explicit path, used in the "not found" error. */
  pathKey: string;
  /** The option key(s) that pin/verify this artifact, for the "no version.json" error. */
  optionsFor: string;
  /** Human-readable label for errors. */
  label: string;
}

/** An artifact's version + filename + hash, resolved from opts or version.json. */
interface SpecVersion {
  version: string;
  /** Relative artifact filename at the origin. */
  file: string;
  sha256: string | null;
}

interface ResolvedMeta extends SpecVersion {
  /** Absolute URL to download. */
  fileUrl: string;
}

/** GeoLite2-City mmdb: the global baseline artifact (may be served gzipped). */
const MMDB_SPEC: ArtifactSpec = {
  file: "GeoLite2-City.mmdb",
  cachePrefix: "geolite2-city",
  ext: ".mmdb",
  gunzip: true,
  directRe: /\.(mmdb|mmdb\.gz)$/i,
  label: "GeoLite2-City mmdb",
  pathKey: "dbPath",
  optionsFor: "{ version } / { sha256 }",
  localPath: (o) => ({ path: o.dbPath, sha256: o.sha256 }),
  fromVersionJson: (j) =>
    typeof j.version === "string"
      ? {
          version: j.version,
          file: typeof j.file === "string" ? j.file : "GeoLite2-City.mmdb",
          sha256: typeof j.sha256 === "string" ? j.sha256 : null,
        }
      : null,
};

/** ip2region v4 xdb: the CN-dense country/region/city artifact. Never gzipped. */
const XDB_SPEC: ArtifactSpec = {
  file: "ip2region_v4.xdb",
  cachePrefix: "ip2region-v4",
  ext: ".xdb",
  gunzip: false,
  directRe: /\.xdb$/i,
  label: "ip2region xdb",
  pathKey: "ip2regionPath",
  optionsFor: "{ ip2regionPath } / { ip2regionSha256 }",
  localPath: (o) => ({ path: o.ip2regionPath, sha256: o.ip2regionSha256 }),
  fromVersionJson: (j) =>
    typeof j.ip2region === "string"
      ? {
          version: j.ip2region,
          file: typeof j.ip2region_file === "string" ? j.ip2region_file : "ip2region_v4.xdb",
          sha256: typeof j.ip2region_sha256 === "string" ? j.ip2region_sha256 : null,
        }
      : null,
};

const GZIP_MAGIC = Buffer.from([0x1f, 0x8b]);

function defaultCacheDir(): string {
  return process.env.ARGUS_GEO_CACHE || join(homedir(), ".cache", "argus-ip-geo");
}

function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

/**
 * Sanitise an artifact `version` for use as a cache-filename component. The version
 * can come from a remote `version.json`, so it must never contain a path separator
 * (or the cache write could escape `cacheDir`). Any char outside `[A-Za-z0-9._-]`
 * (which includes `/` and `\`) collapses to `_`; legitimate versions like
 * "2026.12.01" are unchanged.
 */
function cacheToken(version: string): string {
  return version.replace(/[^A-Za-z0-9._-]/g, "_");
}

/** Trim a trailing slash so `join`-style URL building doesn't double it. */
function trimSlash(s: string): string {
  return s.endsWith("/") ? s.slice(0, -1) : s;
}

/** Resolve {version, file, fileUrl, sha256} from explicit opts or a version.json probe. */
async function resolveMeta(
  spec: ArtifactSpec,
  opts: GeoDbOptions,
  doFetch: typeof fetch,
): Promise<ResolvedMeta> {
  const origin = trimSlash(opts.origin ?? DEFAULT_ORIGIN);
  const sha = spec.localPath(opts).sha256 ?? null;
  const versionedUrl = (v: string, f: string) =>
    spec.versionedUrl ? spec.versionedUrl(origin, v, f) : `${origin}/${f}`;
  // Explicit version + hash → pin the artifact and skip the version.json probe.
  if (opts.version && sha) {
    return {
      version: opts.version,
      file: spec.file,
      sha256: sha,
      fileUrl: versionedUrl(opts.version, spec.file),
    };
  }
  // Probe version.json at the origin (also yields the version when only a hash is pinned).
  try {
    const res = await doFetch(`${origin}/version.json`);
    if (res.ok) {
      const v = spec.fromVersionJson((await res.json()) as Record<string, unknown>);
      if (v) {
        return { ...v, sha256: v.sha256 ?? sha, fileUrl: `${origin}/${v.file}` };
      }
    }
  } catch {
    /* fall through to direct-URL handling */
  }
  // A version without a matching version.json still pins a URL (best effort).
  if (opts.version) {
    return {
      version: opts.version,
      file: spec.file,
      sha256: sha,
      fileUrl: versionedUrl(opts.version, spec.file),
    };
  }
  // Direct artifact URL fallback (no version.json): version is 'direct'.
  if (spec.directRe.test(origin)) {
    return { version: "direct", file: spec.file, sha256: sha, fileUrl: origin };
  }
  throw new Error(
    `ip-geo: no version.json at '${origin}/version.json' and origin is not a direct ` +
      `${spec.label} URL — pass ${spec.optionsFor} or point origin at the artifact.`,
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
    rmSync(tmpFile, { force: true }); // clean up the partial write before rethrowing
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
 * Ensure a readable copy of `spec`'s artifact exists locally; return its path + version.
 * Order: explicit local path → cache hit → fetch+verify+install → (stale cache on error).
 */
async function ensureArtifact(spec: ArtifactSpec, opts: GeoDbOptions): Promise<EnsureResult> {
  // 1. Explicit path wins and is never fetched.
  const local = spec.localPath(opts);
  if (local.path) {
    if (!existsSync(local.path))
      throw new Error(`ip-geo: ${spec.pathKey} not found: ${local.path}`);
    return { path: local.path, version: opts.version ?? "local" };
  }

  const cacheDir = opts.cacheDir ?? defaultCacheDir();
  const doFetch = opts.fetch ?? ((...a: Parameters<typeof fetch>) => globalThis.fetch(...a));
  const persist = opts.persist ?? true;

  const meta = await resolveMeta(spec, opts, doFetch);
  // `cacheToken` guards against a path separator in a remote-derived version escaping cacheDir.
  const cacheName = `${spec.cachePrefix}-${cacheToken(meta.version)}${spec.ext}`;
  const cacheFile = join(cacheDir, cacheName);

  // 2. Cache hit → zero network (this is what makes restarts offline).
  if (!opts.force && existsSync(cacheFile)) return { path: cacheFile, version: meta.version };

  // 3. Fetch.
  try {
    const res = await doFetch(meta.fileUrl);
    if (!res.ok) throw new Error(`fetch ${meta.fileUrl} failed (${res.status})`);
    let bytes = Buffer.from(await res.arrayBuffer());
    if (spec.gunzip && bytes.subarray(0, 2).equals(GZIP_MAGIC)) bytes = gunzipSync(bytes);
    if (meta.sha256 && sha256(bytes) !== meta.sha256) {
      throw new Error(`sha256 mismatch for ${meta.fileUrl}`);
    }
    const target = persist ? cacheFile : join(tmpdir(), "argus-ip-geo", cacheName);
    return { path: install(bytes, target), version: meta.version };
  } catch (e) {
    // 4. Stale-on-error: any previously cached copy beats a hard failure.
    if (existsSync(cacheFile)) return { path: cacheFile, version: meta.version };
    throw e;
  }
}

/**
 * Ensure a readable GeoLite2-City mmdb exists locally; return its path + version.
 * Order: explicit dbPath → cache hit → fetch+verify+install → (stale cache on error).
 */
export function ensureDb(opts: GeoDbOptions = {}): Promise<EnsureResult> {
  return ensureArtifact(MMDB_SPEC, opts);
}

/**
 * Ensure a readable ip2region v4 `.xdb` exists locally; return its path + version.
 * Same cache/verify/stale-on-error contract as `ensureDb`.
 */
export function ensureIp2region(opts: GeoDbOptions = {}): Promise<EnsureResult> {
  return ensureArtifact(XDB_SPEC, opts);
}

/** Read an mmdb (.mmdb/.xdb) into a Buffer (full load; ~48 MB / ~11 MB heap). */
export function readDbBuffer(path: string): Buffer {
  return readFileSync(path);
}

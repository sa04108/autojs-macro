"use strict";

/**
 * Runtime-only Release Packager for AutoJs6 OTA Updater
 * Builds a deterministic ZIP archive (project.json, main.js, floating_service.js,
 * updater.js, build_info.json, src/**) + manifest.json + SHA256SUMS.txt.
 * Zero external dependencies — uses Node.js built-ins only.
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const {
  parseSemver,
  formatSemver,
  computeVersionCode,
  findLatestSemverTag,
  listGitTags
} = require("./bump_version");

const RUNTIME_ROOT_FILES = ["project.json", "main.js", "floating_service.js", "updater.js"];

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosDateTime(isoDate) {
  const date = isoDate ? new Date(isoDate) : new Date();
  const safe = Number.isNaN(date.getTime()) ? new Date("2026-01-01T00:00:00Z") : date;
  const year = Math.max(1980, safe.getUTCFullYear());
  const month = safe.getUTCMonth() + 1;
  const day = safe.getUTCDate();
  const hours = safe.getUTCHours();
  const minutes = safe.getUTCMinutes();
  const seconds = Math.floor(safe.getUTCSeconds() / 2);

  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

/**
 * Creates a deterministic PKZIP buffer from sorted { name, data } entries.
 */
function createZipBuffer(entries, options) {
  const opts = options || {};
  const { dosTime, dosDate } = toDosDateTime(opts.publishedAt);
  const sorted = (entries || []).slice().sort((a, b) => a.name.localeCompare(b.name));

  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const entry of sorted) {
    const posixName = String(entry.name || "").replace(/\\/g, "/").replace(/^\/+/, "");
    if (!posixName || posixName.includes("..")) {
      throw new Error(`Unsafe ZIP entry name: "${entry.name}"`);
    }

    const nameBuf = Buffer.from(posixName, "utf8");
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data || ""), "utf8");
    const crc = crc32(rawBuf);

    let compressed = rawBuf;
    let method = 0; // STORE
    if (rawBuf.length > 0) {
      const deflated = zlib.deflateRawSync(rawBuf, { level: 9 });
      if (deflated.length < rawBuf.length) {
        compressed = deflated;
        method = 8; // DEFLATE
      }
    }

    // Local File Header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed: 2.0
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra len

    localChunks.push(localHeader, nameBuf, compressed);

    // Central Directory File Header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE((3 << 8) | 20, 4); // made by Unix + v2.0
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra len
    centralHeader.writeUInt16LE(0, 32); // comment len
    centralHeader.writeUInt16LE(0, 34); // disk number
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42);

    centralChunks.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDirBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // central dir start disk
  eocd.writeUInt16LE(sorted.length, 8);
  eocd.writeUInt16LE(sorted.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment len

  return Buffer.concat([...localChunks, centralDirBuf, eocd]);
}

function collectRuntimeFiles(repoRoot) {
  const root = path.resolve(repoRoot || process.cwd());
  const entries = [];

  for (const rel of RUNTIME_ROOT_FILES) {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      throw new Error(`Missing required runtime file: ${rel}`);
    }
    entries.push({
      name: rel,
      data: fs.readFileSync(abs)
    });
  }

  const srcDir = path.join(root, "src");
  if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) {
    throw new Error("Missing required runtime directory: src/");
  }

  function walk(dir) {
    const dirEntries = fs.readdirSync(dir, { withFileTypes: true });
    dirEntries.sort((a, b) => a.name.localeCompare(b.name));
    for (const item of dirEntries) {
      if (item.name.startsWith(".")) {
        continue;
      }
      const abs = path.join(dir, item.name);
      if (item.isDirectory()) {
        walk(abs);
      } else if (item.isFile()) {
        const ext = path.extname(item.name).toLowerCase();
        if (ext === ".js" || ext === ".json") {
          const rel = path.relative(root, abs).split(path.sep).join("/");
          entries.push({
            name: rel,
            data: fs.readFileSync(abs)
          });
        }
      }
    }
  }

  walk(srcDir);
  entries.sort((a, b) => a.name.localeCompare(b.name));
  return entries;
}

function resolveBaseVersion(projectJson, repoRoot, opts) {
  if (opts.version && String(opts.version).trim()) {
    return formatSemver(parseSemver(opts.version));
  }
  if (projectJson && typeof projectJson.versionName === "string" && projectJson.versionName.trim()) {
    return formatSemver(parseSemver(projectJson.versionName));
  }
  const latestFromTags = findLatestSemverTag(listGitTags(repoRoot));
  return latestFromTags !== "0.0.0" ? latestFromTags : "0.1.0";
}

function resolveVersionCode(projectJson, baseVersion, opts) {
  const explicitCode = Number(opts.versionCode);
  if (Number.isInteger(explicitCode) && explicitCode >= 1) {
    return explicitCode;
  }
  const projectCode = projectJson ? Number(projectJson.versionCode) : NaN;
  if (Number.isInteger(projectCode) && projectCode >= 1) {
    return projectCode;
  }
  return computeVersionCode(baseVersion);
}

function buildReleaseArtifacts(options) {
  const opts = options || {};
  const repoRoot = path.resolve(opts.repoRoot || process.cwd());
  const outDir = path.resolve(opts.outDir || path.join(repoRoot, "dist"));
  const channel = String(opts.channel || "development").trim().toLowerCase();

  if (channel !== "development" && channel !== "production") {
    throw new Error(`Invalid release channel "${channel}". Expected "development" or "production"`);
  }

  const projectJson = JSON.parse(fs.readFileSync(path.join(repoRoot, "project.json"), "utf8"));
  const baseVersion = resolveBaseVersion(projectJson, repoRoot, opts);
  const versionCode = resolveVersionCode(projectJson, baseVersion, opts);

  const commit = String(opts.commit || "0000000000000000000000000000000000000000").trim();
  const shortCommit = commit.slice(0, 7) || "unknown";
  const runNumber = Number(opts.runNumber || 0) || 0;
  const publishedAt = String(opts.publishedAt || new Date().toISOString());

  const tag =
    opts.tag && String(opts.tag).trim()
      ? String(opts.tag).trim()
      : channel === "development"
        ? "development"
        : `v${baseVersion}`;

  const version = channel === "development" ? `${baseVersion}-dev.${shortCommit}` : baseVersion;
  const zipFile =
    channel === "development"
      ? `autojs-macro-dev-${shortCommit}.zip`
      : `autojs-macro-v${baseVersion}.zip`;

  const buildInfo = {
    schemaVersion: 1,
    channel,
    tag,
    version,
    versionName: baseVersion,
    versionCode,
    commit,
    shortCommit,
    runNumber,
    publishedAt
  };

  // Inject release version metadata into the packaged project.json without modifying Git working tree
  const packagedProjectJson = Object.assign({}, projectJson, {
    versionName: baseVersion,
    versionCode
  });
  const packagedProjectBuf = Buffer.from(JSON.stringify(packagedProjectJson, null, 2) + "\n", "utf8");

  const runtimeEntries = collectRuntimeFiles(repoRoot).map((entry) =>
    entry.name === "project.json"
      ? { name: "project.json", data: packagedProjectBuf }
      : entry
  );
  const allEntries = runtimeEntries.concat([
    {
      name: "build_info.json",
      data: Buffer.from(JSON.stringify(buildInfo, null, 2) + "\n", "utf8")
    }
  ]);

  const zipBuffer = createZipBuffer(allEntries, { publishedAt });
  const sha256 = crypto.createHash("sha256").update(zipBuffer).digest("hex");

  fs.mkdirSync(outDir, { recursive: true });
  const zipPath = path.join(outDir, zipFile);
  fs.writeFileSync(zipPath, zipBuffer);

  const fileList = allEntries.map((e) => e.name).sort();
  const manifest = {
    schemaVersion: 1,
    channel,
    tag,
    version,
    versionCode,
    commit,
    shortCommit,
    runNumber,
    zipFile,
    sha256,
    sizeBytes: zipBuffer.length,
    fileCount: fileList.length,
    files: fileList,
    publishedAt
  };

  const manifestPath = path.join(outDir, "manifest.json");
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

  const shaSumsPath = path.join(outDir, "SHA256SUMS.txt");
  fs.writeFileSync(shaSumsPath, `${sha256}  ${zipFile}\n`, "utf8");

  return {
    outDir,
    zipFile,
    zipPath,
    manifestPath,
    shaSumsPath,
    manifest,
    buildInfo
  };
}

function parseCliArgs(argv) {
  const parsed = {
    repoRoot: process.cwd(),
    outDir: path.join(process.cwd(), "dist"),
    channel: "development",
    version: "",
    versionCode: "",
    tag: "",
    commit: process.env.GITHUB_SHA || "",
    runNumber: process.env.GITHUB_RUN_NUMBER || "0",
    publishedAt: "",
    githubOutput: ""
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--root" && argv[i + 1] !== undefined) {
      parsed.repoRoot = argv[i + 1];
      i += 1;
    } else if (arg === "--out-dir" && argv[i + 1] !== undefined) {
      parsed.outDir = argv[i + 1];
      i += 1;
    } else if (arg === "--channel" && argv[i + 1] !== undefined) {
      parsed.channel = argv[i + 1];
      i += 1;
    } else if (arg === "--version" && argv[i + 1] !== undefined) {
      parsed.version = argv[i + 1];
      i += 1;
    } else if (arg === "--version-code" && argv[i + 1] !== undefined) {
      parsed.versionCode = argv[i + 1];
      i += 1;
    } else if (arg === "--tag" && argv[i + 1] !== undefined) {
      parsed.tag = argv[i + 1];
      i += 1;
    } else if (arg === "--commit" && argv[i + 1] !== undefined) {
      parsed.commit = argv[i + 1];
      i += 1;
    } else if (arg === "--run-number" && argv[i + 1] !== undefined) {
      parsed.runNumber = argv[i + 1];
      i += 1;
    } else if (arg === "--published-at" && argv[i + 1] !== undefined) {
      parsed.publishedAt = argv[i + 1];
      i += 1;
    } else if (arg === "--github-output" && argv[i + 1] !== undefined) {
      parsed.githubOutput = argv[i + 1];
      i += 1;
    }
  }

  return parsed;
}

function main() {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const result = buildReleaseArtifacts(opts);
    if (opts.githubOutput) {
      const lines = [
        `zip_file=${result.zipFile}`,
        `sha256=${result.manifest.sha256}`,
        `version=${result.manifest.version}`,
        `version_code=${result.manifest.versionCode}`,
        `tag=${result.manifest.tag}`,
        `short_commit=${result.manifest.shortCommit}`
      ];
      fs.appendFileSync(opts.githubOutput, lines.join("\n") + "\n", "utf8");
    }
    console.log(JSON.stringify(result.manifest, null, 2));
  } catch (err) {
    console.error(`[package_release] ERROR: ${err.message}`);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  RUNTIME_ROOT_FILES,
  crc32,
  createZipBuffer,
  collectRuntimeFiles,
  buildReleaseArtifacts
};

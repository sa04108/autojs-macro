"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");

const { createAutoJsAdapter } = require("../src/adapters/autojs_adapter");
const { BROADCAST_EVENTS } = require("../src/ui/floating_service");
const {
  buildManifestUrl,
  buildZipUrl,
  validateManifest,
  compareSemver,
  compareBuildState,
  isAllowedArchiveEntry,
  createOtaUpdater
} = require("../src/updater/ota_updater");
const { buildReleaseArtifacts, createZipBuffer } = require("../scripts/package_release");

/**
 * Node-backed IO implementation matching the AutoJsUpdateIo contract for E2E temp-dir tests.
 */
function createNodeTestUpdateIo(options) {
  const opts = options || {};
  const projectRoot = opts.projectRoot;
  const manifestMap = opts.manifestMap || {};
  const zipBytesMap = opts.zipBytesMap || {};
  const shouldFailMove = typeof opts.shouldFailMove === "function" ? opts.shouldFailMove : null;

  function extractZipEntriesFromBuffer(zipBuffer) {
    let eocdOffset = -1;
    for (let i = zipBuffer.length - 22; i >= 0; i -= 1) {
      if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset === -1) {
      throw new Error("Invalid ZIP archive (missing EOCD)");
    }
    const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
    const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
    const entries = [];
    let ptr = cdOffset;

    for (let i = 0; i < totalEntries; i += 1) {
      const method = zipBuffer.readUInt16LE(ptr + 10);
      const compSize = zipBuffer.readUInt32LE(ptr + 20);
      const nameLen = zipBuffer.readUInt16LE(ptr + 28);
      const extraLen = zipBuffer.readUInt16LE(ptr + 30);
      const commentLen = zipBuffer.readUInt16LE(ptr + 32);
      const localOffset = zipBuffer.readUInt32LE(ptr + 42);
      const name = zipBuffer.slice(ptr + 46, ptr + 46 + nameLen).toString("utf8");
      ptr += 46 + nameLen + extraLen + commentLen;

      const localNameLen = zipBuffer.readUInt16LE(localOffset + 26);
      const localExtraLen = zipBuffer.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + localNameLen + localExtraLen;
      const slice = zipBuffer.slice(start, start + compSize);
      const data = method === 0 ? slice : zlib.inflateRawSync(slice);
      entries.push({ name, data });
    }
    return entries;
  }

  return {
    resolveProjectRoot: () => projectRoot,
    exists: (p) => fs.existsSync(p),
    isDirectory: (p) => fs.existsSync(p) && fs.statSync(p).isDirectory(),
    mkdirs: (p) => {
      fs.mkdirSync(p, { recursive: true });
      return true;
    },
    readText: (p) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8") : ""),
    deleteRecursive: (p) => {
      fs.rmSync(p, { recursive: true, force: true });
      return true;
    },
    copyRecursive: (src, dst) => {
      fs.cpSync(src, dst, { recursive: true });
      return true;
    },
    movePath: (src, dst) => {
      if (shouldFailMove && shouldFailMove(src, dst)) {
        throw new Error("Simulated FUSE move failure");
      }
      if (fs.existsSync(dst)) {
        fs.rmSync(dst, { recursive: true, force: true });
      }
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.renameSync(src, dst);
      return true;
    },
    fetchJson: (url) => {
      const cleanUrl = url.split("?")[0];
      if (manifestMap[cleanUrl]) {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify(manifestMap[cleanUrl]),
          json: manifestMap[cleanUrl]
        };
      }
      return { ok: false, status: 404, body: "Not Found", json: null };
    },
    downloadFileWithSha256: (url, destPath) => {
      const buf = zipBytesMap[url];
      if (!buf) {
        return { ok: false, status: 404, bytes: 0, sha256: "" };
      }
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.writeFileSync(destPath, buf);
      const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
      return { ok: true, status: 200, bytes: buf.length, sha256 };
    },
    extractZipSafe: (zipPath, destDir) => {
      const zipBuf = fs.readFileSync(zipPath);
      const entries = extractZipEntriesFromBuffer(zipBuf);
      const destRoot = path.resolve(destDir);
      fs.mkdirSync(destRoot, { recursive: true });
      const extractedFiles = [];

      for (const entry of entries) {
        if (!isAllowedArchiveEntry(entry.name)) {
          throw new Error(`Disallowed archive entry: ${entry.name}`);
        }
        const outPath = path.resolve(destRoot, entry.name);
        if (!outPath.startsWith(destRoot + path.sep)) {
          throw new Error(`Zip Slip blocked: ${entry.name}`);
        }
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, entry.data);
        extractedFiles.push(entry.name);
      }
      return { ok: true, extractedFiles, totalBytes: zipBuf.length };
    }
  };
}

function seedLocalProject(rootDir, opts) {
  const o = opts || {};
  fs.mkdirSync(path.join(rootDir, "src", "core"), { recursive: true });
  fs.mkdirSync(path.join(rootDir, "macros"), { recursive: true });
  fs.mkdirSync(path.join(rootDir, "logs"), { recursive: true });

  fs.writeFileSync(
    path.join(rootDir, "project.json"),
    JSON.stringify(
      {
        name: "autojs-macro",
        main: "main.js",
        versionName: o.versionName || "0.1.0",
        versionCode: o.versionCode || 1
      },
      null,
      2
    ),
    "utf8"
  );
  fs.writeFileSync(path.join(rootDir, "main.js"), "// old main\n", "utf8");
  fs.writeFileSync(path.join(rootDir, "floating_service.js"), "// old service\n", "utf8");
  fs.writeFileSync(path.join(rootDir, "updater.js"), "// old updater\n", "utf8");
  fs.writeFileSync(path.join(rootDir, "src", "obsolete_module.js"), "// should be removed on swap\n", "utf8");
  fs.writeFileSync(path.join(rootDir, "macros", "user_meal.json"), '{"id":"user_meal"}\n', "utf8");
  fs.writeFileSync(path.join(rootDir, "logs", "trace.jsonl"), '{"step":1}\n', "utf8");

  if (o.buildInfo) {
    fs.writeFileSync(path.join(rootDir, "build_info.json"), JSON.stringify(o.buildInfo, null, 2), "utf8");
  }
}

test("buildManifestUrl and buildZipUrl construct public GitHub Release URLs without tokens", () => {
  assert.equal(
    buildManifestUrl({ channel: "production", cacheBust: 123 }),
    "https://github.com/sa04108/autojs-macro/releases/latest/download/manifest.json?t=123"
  );
  assert.equal(
    buildManifestUrl({ channel: "development", cacheBust: 456 }),
    "https://github.com/sa04108/autojs-macro/releases/download/development/manifest.json?t=456"
  );
  assert.equal(
    buildZipUrl({ tag: "v0.2.0", zipFile: "autojs-macro-v0.2.0.zip" }),
    "https://github.com/sa04108/autojs-macro/releases/download/v0.2.0/autojs-macro-v0.2.0.zip"
  );
});

test("validateManifest, compareSemver, compareBuildState, and isAllowedArchiveEntry enforce rules", () => {
  const validProd = {
    channel: "production",
    tag: "v0.2.0",
    version: "0.2.0",
    versionCode: 2,
    zipFile: "autojs-macro-v0.2.0.zip",
    sha256: "a".repeat(64)
  };
  assert.equal(validateManifest(validProd, "production").valid, true);
  assert.equal(validateManifest(validProd, "development").valid, false);
  assert.equal(validateManifest({ channel: "production" }, "production").valid, false);

  assert.equal(compareSemver("0.2.0", "0.1.9"), 1);
  assert.equal(compareSemver("0.1.0", "0.1.0"), 0);
  assert.equal(compareSemver("0.1.0", "0.2.0"), -1);

  // Channel switch always triggers update
  assert.deepEqual(
    compareBuildState({ channel: "production", versionName: "0.2.0", versionCode: 2 }, {
      channel: "development",
      commit: "1234567890",
      version: "0.2.0-dev.1234567",
      versionCode: 2
    }, "development"),
    { updateAvailable: true, reason: "channel_switch" }
  );

  // Development checks commit SHA
  assert.deepEqual(
    compareBuildState({ channel: "development", commit: "" }, { commit: "abcdef1234567" }, "development"),
    { updateAvailable: true, reason: "initial_dev_sync" }
  );
  assert.deepEqual(
    compareBuildState({ channel: "development", commit: "aaaa111" }, { commit: "bbbb222" }, "development"),
    { updateAvailable: true, reason: "new_dev_commit" }
  );
  assert.deepEqual(
    compareBuildState({ channel: "development", commit: "aaaa111" }, { commit: "aaaa111" }, "development"),
    { updateAvailable: false, reason: "up_to_date" }
  );

  // Production checks versionCode / SemVer
  assert.deepEqual(
    compareBuildState({ channel: "production", versionName: "0.1.0", versionCode: 1 }, validProd, "production"),
    { updateAvailable: true, reason: "newer_version" }
  );
  assert.deepEqual(
    compareBuildState({ channel: "production", versionName: "0.2.0", versionCode: 2 }, validProd, "production"),
    { updateAvailable: false, reason: "up_to_date" }
  );

  // Archive entry allowlist
  assert.equal(isAllowedArchiveEntry("main.js"), true);
  assert.equal(isAllowedArchiveEntry("src/updater/ota_updater.js"), true);
  assert.equal(isAllowedArchiveEntry("../evil.js"), false);
  assert.equal(isAllowedArchiveEntry("src/../../evil.js"), false);
  assert.equal(isAllowedArchiveEntry("src\\evil.js"), false);
  assert.equal(isAllowedArchiveEntry("/etc/passwd"), false);
  assert.equal(isAllowedArchiveEntry(".git/config"), false);
  assert.equal(isAllowedArchiveEntry("macros/user.json"), false);
  assert.equal(isAllowedArchiveEntry("tests/foo.test.js"), false);
});

test("applyUpdate performs E2E atomic swap, stops floating service, removes obsolete files, preserves user data, and supports rollback", () => {
  const repoRoot = path.resolve(__dirname, "..");
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "autojs-ota-e2e-"));

  try {
    const distDir = path.join(tmpBase, "dist");
    const devArtifacts = buildReleaseArtifacts({
      repoRoot,
      outDir: distDir,
      channel: "development",
      commit: "deadbeef1234567890abcdef1234567890abcdef",
      runNumber: 12,
      publishedAt: "2026-11-29T05:00:00Z"
    });
    const devZipBytes = fs.readFileSync(devArtifacts.zipPath);

    const localRoot = path.join(tmpBase, "device_project");
    seedLocalProject(localRoot, { versionName: "0.1.0", versionCode: 1 });

    const manifestUrl = "https://github.com/sa04108/autojs-macro/releases/download/development/manifest.json";
    const zipUrl = buildZipUrl({
      tag: devArtifacts.manifest.tag,
      zipFile: devArtifacts.zipFile
    });

    let serviceRunning = true;
    const emittedEvents = [];
    const adapter = createAutoJsAdapter({
      now: (() => {
        let t = 1000;
        return () => {
          t += 50;
          return t;
        };
      })(),
      sleep: () => {},
      broadcastEmit: (evt) => {
        emittedEvents.push(evt);
        if (evt === BROADCAST_EVENTS.STOP_SERVICE) {
          serviceRunning = false;
        }
        return true;
      }
    });
    const floatingServiceStub = {
      BROADCAST_EVENTS,
      isFloatingServiceRunning: () => serviceRunning
    };

    const io = createNodeTestUpdateIo({
      projectRoot: localRoot,
      manifestMap: { [manifestUrl]: devArtifacts.manifest },
      zipBytesMap: { [zipUrl]: devZipBytes }
    });

    const updater = createOtaUpdater({
      adapter,
      io,
      floatingService: floatingServiceStub
    });

    const progressStages = [];
    const res = updater.applyUpdate("development", {
      onProgress: (p) => progressStages.push(p.stage)
    });

    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.updated, true);
    assert.equal(res.channel, "development");
    assert.equal(res.restartRequired, true);
    assert.ok(emittedEvents.includes(BROADCAST_EVENTS.STOP_SERVICE));
    assert.ok(progressStages.includes("verify"));
    assert.ok(progressStages.includes("swap"));

    // Obsolete src file deleted, new files installed, staging cleaned, backup created
    assert.equal(fs.existsSync(path.join(localRoot, "src", "obsolete_module.js")), false);
    assert.equal(fs.existsSync(path.join(localRoot, "src", "updater", "ota_updater.js")), true);
    assert.equal(fs.existsSync(path.join(localRoot, "build_info.json")), true);
    assert.equal(fs.existsSync(path.join(localRoot, ".update_tmp")), false);
    assert.equal(updater.hasBackup(), true);

    // User data MUST remain untouched
    assert.equal(fs.readFileSync(path.join(localRoot, "macros", "user_meal.json"), "utf8"), '{"id":"user_meal"}\n');
    assert.equal(fs.readFileSync(path.join(localRoot, "logs", "trace.jsonl"), "utf8"), '{"step":1}\n');

    // Subsequent check on same commit reports up_to_date
    const secondCheck = updater.checkForUpdate("development");
    assert.equal(secondCheck.ok, true);
    assert.equal(secondCheck.updateAvailable, false);
    assert.equal(secondCheck.reason, "up_to_date");

    // Rollback restores previous local files while still preserving user data
    const rb = updater.rollbackUpdate();
    assert.equal(rb.ok, true);
    assert.equal(rb.rolledBack, true);
    assert.equal(fs.readFileSync(path.join(localRoot, "main.js"), "utf8"), "// old main\n");
    assert.equal(fs.existsSync(path.join(localRoot, "src", "obsolete_module.js")), true);
    assert.equal(fs.readFileSync(path.join(localRoot, "macros", "user_meal.json"), "utf8"), '{"id":"user_meal"}\n');
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test("applyUpdate aborts on SHA-256 mismatch and rolls back automatically on swap failure", () => {
  const repoRoot = path.resolve(__dirname, "..");
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "autojs-ota-fail-"));

  try {
    const distDir = path.join(tmpBase, "dist");
    const prodArtifacts = buildReleaseArtifacts({
      repoRoot,
      outDir: distDir,
      channel: "production",
      commit: "9999999888888777777666666555555444444333",
      runNumber: 5
    });
    const badManifest = Object.assign({}, prodArtifacts.manifest, {
      version: "9.9.9",
      versionCode: 99,
      sha256: "f".repeat(64)
    });
    const prodZipBytes = fs.readFileSync(prodArtifacts.zipPath);
    const manifestUrl = "https://github.com/sa04108/autojs-macro/releases/latest/download/manifest.json";
    const zipUrl = buildZipUrl({ tag: badManifest.tag, zipFile: badManifest.zipFile });

    const localRoot = path.join(tmpBase, "device");
    seedLocalProject(localRoot, { versionName: "0.1.0", versionCode: 1 });

    // 1. SHA-256 mismatch
    const ioBadHash = createNodeTestUpdateIo({
      projectRoot: localRoot,
      manifestMap: { [manifestUrl]: badManifest },
      zipBytesMap: { [zipUrl]: prodZipBytes }
    });
    const updaterBadHash = createOtaUpdater({ io: ioBadHash });
    const hashRes = updaterBadHash.applyUpdate("production");
    assert.equal(hashRes.ok, false);
    assert.equal(hashRes.code, "SHA256_MISMATCH");
    assert.equal(fs.readFileSync(path.join(localRoot, "main.js"), "utf8"), "// old main\n");

    // 2. Simulated failure mid-swap restores original files from .update_backup
    const validManifest = Object.assign({}, prodArtifacts.manifest, {
      version: "0.2.0",
      versionCode: 2
    });
    const ioSwapFail = createNodeTestUpdateIo({
      projectRoot: localRoot,
      manifestMap: { [manifestUrl]: validManifest },
      zipBytesMap: { [zipUrl]: prodZipBytes },
      shouldFailMove: (src, dst) =>
        src.replace(/\\/g, "/").includes(".update_tmp/extracted") &&
        dst.replace(/\\/g, "/").endsWith("/src")
    });
    const updaterSwapFail = createOtaUpdater({ io: ioSwapFail });
    const swapRes = updaterSwapFail.applyUpdate("production");
    assert.equal(swapRes.ok, false);
    assert.equal(swapRes.code, "SWAP_FAILED_ROLLED_BACK");
    assert.equal(swapRes.rolledBack, true);
    assert.equal(fs.readFileSync(path.join(localRoot, "main.js"), "utf8"), "// old main\n");
    assert.equal(fs.existsSync(path.join(localRoot, "src", "obsolete_module.js")), true);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test("updater.js loads cleanly in Node.js without executing and main.js wires Card 6 update UI", () => {
  assert.doesNotThrow(() => require("../updater.js"));
  const mainSource = fs.readFileSync(path.resolve(__dirname, "..", "main.js"), "utf8");
  assert.ok(mainSource.includes("spUpdateChannel"));
  assert.ok(mainSource.includes("btnUpdateApp"));
  assert.ok(mainSource.includes("btnRollbackUpdate"));
  assert.ok(mainSource.includes("tvUpdateVersion"));
  assert.ok(mainSource.includes("tvUpdateStatus"));
});

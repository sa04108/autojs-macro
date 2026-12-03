"use strict";

/**
 * AutoJs6 OTA Updater (Public GitHub Release / Rolling Pre-release)
 * - Supports "production" (releases/latest) and "development" (releases/download/development).
 * - Downloads zip + verifies SHA-256 and Zip Slip safety before touching workspace files.
 * - Stops floating_service.js prior to swapping managed files (project.json, main.js,
 *   floating_service.js, updater.js, build_info.json, src/).
 * - Never touches user data directories (macros/, logs/, dumps/, captures/) or storages.
 * - Pure Rhino-compatible ES5/ES6 with full DI for PC Node.js unit tests.
 */

const DEFAULT_REPO_OWNER = "sa04108";
const DEFAULT_REPO_NAME = "autojs-macro";
const UPDATE_CHANNELS = ["production", "development"];

const MANAGED_ROOT_FILES = [
  "project.json",
  "main.js",
  "floating_service.js",
  "updater.js",
  "build_info.json"
];
const MANAGED_DIRS = ["src"];
const REQUIRED_EXTRACTED_FILES = [
  "project.json",
  "main.js",
  "floating_service.js"
];

const STAGING_DIR = ".update_tmp";
const BACKUP_DIR = ".update_backup";
const ROLLBACK_TMP_DIR = ".update_rollback_tmp";

const MAX_ARCHIVE_ENTRIES = 300;
const MAX_ARCHIVE_UNCOMPRESSED_BYTES = 20 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30000;

function normalizeChannel(channel) {
  const ch = String(channel || "production").trim().toLowerCase();
  return UPDATE_CHANNELS.indexOf(ch) !== -1 ? ch : "production";
}

function buildManifestUrl(options) {
  const opts = options || {};
  const owner = String(opts.repoOwner || DEFAULT_REPO_OWNER).trim();
  const repo = String(opts.repoName || DEFAULT_REPO_NAME).trim();
  const channel = normalizeChannel(opts.channel);
  const ts = opts.cacheBust !== undefined ? opts.cacheBust : Date.now();

  if (channel === "development") {
    return `https://github.com/${owner}/${repo}/releases/download/development/manifest.json?t=${encodeURIComponent(String(ts))}`;
  }
  return `https://github.com/${owner}/${repo}/releases/latest/download/manifest.json?t=${encodeURIComponent(String(ts))}`;
}

function buildZipUrl(options) {
  const opts = options || {};
  const owner = String(opts.repoOwner || DEFAULT_REPO_OWNER).trim();
  const repo = String(opts.repoName || DEFAULT_REPO_NAME).trim();
  const tag = String(opts.tag || "").trim();
  const zipFile = String(opts.zipFile || "").trim();
  if (!tag || !zipFile) {
    throw new Error("tag and zipFile are required to build zip URL");
  }
  return `https://github.com/${owner}/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(zipFile)}`;
}

function validateManifest(manifest, expectedChannel) {
  const errors = [];
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return { valid: false, errors: ["manifest must be a JSON object"] };
  }

  const ch = String(manifest.channel || "").trim().toLowerCase();
  if (UPDATE_CHANNELS.indexOf(ch) === -1) {
    errors.push(`Invalid manifest channel: ${manifest.channel}`);
  } else if (expectedChannel && ch !== normalizeChannel(expectedChannel)) {
    errors.push(`Manifest channel mismatch: expected ${normalizeChannel(expectedChannel)}, got ${ch}`);
  }

  if (typeof manifest.tag !== "string" || !manifest.tag.trim()) {
    errors.push("manifest.tag is required");
  }
  if (typeof manifest.version !== "string" || !manifest.version.trim()) {
    errors.push("manifest.version is required");
  }
  if (typeof manifest.versionCode !== "number" || !isFinite(manifest.versionCode) || manifest.versionCode < 1) {
    errors.push("manifest.versionCode must be a positive number");
  }
  if (typeof manifest.zipFile !== "string" || !/^[a-zA-Z0-9._-]+\.zip$/.test(manifest.zipFile)) {
    errors.push(`Invalid manifest.zipFile: ${manifest.zipFile}`);
  }
  if (typeof manifest.sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(manifest.sha256)) {
    errors.push("manifest.sha256 must be a 64-char hex SHA-256 digest");
  }
  if (ch === "development" && (typeof manifest.commit !== "string" || manifest.commit.trim().length < 7)) {
    errors.push("development manifest requires commit SHA");
  }

  return {
    valid: errors.length === 0,
    errors: errors
  };
}

function parseSemverParts(versionStr) {
  const cleaned = String(versionStr || "").trim().replace(/^v/i, "").split("-")[0];
  const m = cleaned.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!m) {
    return null;
  }
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compareSemver(a, b) {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  if (!pa || !pb) {
    return 0;
  }
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] > pb[i]) {
      return 1;
    }
    if (pa[i] < pb[i]) {
      return -1;
    }
  }
  return 0;
}

function compareBuildState(localInfo, remoteManifest, targetChannel) {
  const channel = normalizeChannel(targetChannel);
  const local = localInfo || {};
  const localChannel = local.channel ? normalizeChannel(local.channel) : "";

  if (localChannel && localChannel !== channel) {
    return {
      updateAvailable: true,
      reason: "channel_switch"
    };
  }

  if (channel === "development") {
    const localCommit = String(local.commit || "").trim().toLowerCase();
    const remoteCommit = String(remoteManifest.commit || "").trim().toLowerCase();
    if (!localCommit) {
      return {
        updateAvailable: true,
        reason: "initial_dev_sync"
      };
    }
    if (remoteCommit && localCommit !== remoteCommit) {
      return {
        updateAvailable: true,
        reason: "new_dev_commit"
      };
    }
    return {
      updateAvailable: false,
      reason: "up_to_date"
    };
  }

  // production comparison
  const localCode = Number(local.versionCode || 0);
  const remoteCode = Number(remoteManifest.versionCode || 0);
  if (remoteCode > localCode || compareSemver(remoteManifest.version, local.versionName) > 0) {
    return {
      updateAvailable: true,
      reason: "newer_version"
    };
  }

  return {
    updateAvailable: false,
    reason: "up_to_date"
  };
}

function isAllowedArchiveEntry(entryName) {
  const raw = String(entryName || "");
  if (!raw || raw.indexOf("\0") !== -1 || raw.indexOf("\\") !== -1) {
    return false;
  }
  if (raw.charAt(0) === "/") {
    return false;
  }

  const trimmed = raw.replace(/\/+$/, "");
  if (!trimmed) {
    return false;
  }

  const segments = trimmed.split("/");
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (!seg || seg === "." || seg === ".." || seg.charAt(0) === ".") {
      return false;
    }
  }

  if (segments.length === 1) {
    return MANAGED_ROOT_FILES.indexOf(segments[0]) !== -1;
  }

  return segments[0] === "src";
}

function joinFsPath(base, child) {
  const cleanBase = String(base || "").replace(/[\\/]+$/, "");
  const cleanChild = String(child || "").replace(/^[\\/]+/, "");
  if (!cleanBase) {
    return cleanChild;
  }
  if (!cleanChild) {
    return cleanBase;
  }
  return cleanBase + "/" + cleanChild;
}

function createAutoJsUpdateIo() {
  function requireJavaFile() {
    if (typeof java === "undefined" || !java || !java.io || !java.io.File) {
      throw new Error("Java File API is unavailable outside AutoJs6 runtime");
    }
    return java.io.File;
  }

  function requireOkHttp() {
    if (typeof Packages === "undefined" || !Packages.okhttp3) {
      throw new Error("OkHttp3 is unavailable outside AutoJs6 runtime");
    }
    return Packages.okhttp3;
  }

  function buildHttpClient(timeoutMs) {
    const okhttp3 = requireOkHttp();
    const TimeUnit = java.util.concurrent.TimeUnit;
    const t = timeoutMs || DEFAULT_TIMEOUT_MS;
    return new okhttp3.OkHttpClient.Builder()
      .connectTimeout(t, TimeUnit.MILLISECONDS)
      .readTimeout(t, TimeUnit.MILLISECONDS)
      .writeTimeout(t, TimeUnit.MILLISECONDS)
      .followRedirects(true)
      .followSslRedirects(true)
      .build();
  }

  function resolveProjectRoot() {
    try {
      if (typeof engines !== "undefined" && engines && typeof engines.myEngine === "function") {
        const eng = engines.myEngine();
        if (eng && typeof eng.cwd === "function") {
          const engCwd = String(eng.cwd() || "").trim();
          if (engCwd) {
            return engCwd;
          }
        }
      }
    } catch (err) {
      // Fallback to files.cwd()
    }
    if (typeof files !== "undefined" && files && typeof files.cwd === "function") {
      return String(files.cwd() || "");
    }
    return "";
  }

  function exists(p) {
    const File = requireJavaFile();
    return Boolean(new File(String(p)).exists());
  }

  function isDirectory(p) {
    const File = requireJavaFile();
    return Boolean(new File(String(p)).isDirectory());
  }

  function mkdirs(p) {
    const File = requireJavaFile();
    const f = new File(String(p));
    if (f.exists()) {
      return Boolean(f.isDirectory());
    }
    return Boolean(f.mkdirs());
  }

  function readText(p) {
    const File = requireJavaFile();
    const f = new File(String(p));
    if (!f.exists() || !f.isFile()) {
      return "";
    }
    if (typeof files !== "undefined" && files && typeof files.read === "function") {
      return String(files.read(String(f.getAbsolutePath())));
    }
    const scanner = new java.util.Scanner(f, "UTF-8").useDelimiter("\\A");
    try {
      return scanner.hasNext() ? String(scanner.next()) : "";
    } finally {
      scanner.close();
    }
  }

  function deleteRecursive(p) {
    const File = requireJavaFile();
    const target = new File(String(p));
    if (!target.exists()) {
      return true;
    }
    if (target.isDirectory()) {
      const children = target.listFiles();
      if (children) {
        for (let i = 0; i < children.length; i += 1) {
          deleteRecursive(String(children[i].getAbsolutePath()));
        }
      }
    }
    return Boolean(target.delete());
  }

  function copyFileBinary(srcFile, dstFile) {
    const parent = dstFile.getParentFile();
    if (parent && !parent.exists()) {
      parent.mkdirs();
    }
    const buffer = java.lang.reflect.Array.newInstance(java.lang.Byte.TYPE, 8192);
    const input = new java.io.FileInputStream(srcFile);
    const output = new java.io.FileOutputStream(dstFile);
    try {
      let readLen;
      while ((readLen = input.read(buffer)) !== -1) {
        output.write(buffer, 0, readLen);
      }
      output.flush();
    } finally {
      try {
        input.close();
      } catch (e1) {
        // Ignore close error
      }
      try {
        output.close();
      } catch (e2) {
        // Ignore close error
      }
    }
  }

  function copyRecursive(srcPath, dstPath) {
    const File = requireJavaFile();
    const src = new File(String(srcPath));
    const dst = new File(String(dstPath));
    if (!src.exists()) {
      throw new Error(`Source does not exist: ${srcPath}`);
    }
    if (src.isDirectory()) {
      if (!dst.exists() && !dst.mkdirs()) {
        throw new Error(`Failed to create directory: ${dstPath}`);
      }
      const children = src.listFiles();
      if (children) {
        for (let i = 0; i < children.length; i += 1) {
          const child = children[i];
          copyRecursive(
            String(child.getAbsolutePath()),
            String(new File(dst, child.getName()).getAbsolutePath())
          );
        }
      }
      return true;
    }
    copyFileBinary(src, dst);
    return true;
  }

  function movePath(srcPath, dstPath) {
    const File = requireJavaFile();
    const src = new File(String(srcPath));
    const dst = new File(String(dstPath));
    if (!src.exists()) {
      throw new Error(`Cannot move missing path: ${srcPath}`);
    }
    if (dst.exists()) {
      deleteRecursive(String(dst.getAbsolutePath()));
    }
    const parent = dst.getParentFile();
    if (parent && !parent.exists()) {
      parent.mkdirs();
    }
    if (src.renameTo(dst)) {
      return true;
    }
    copyRecursive(String(src.getAbsolutePath()), String(dst.getAbsolutePath()));
    deleteRecursive(String(src.getAbsolutePath()));
    return true;
  }

  function fetchJson(url, timeoutMs) {
    const okhttp3 = requireOkHttp();
    const client = buildHttpClient(timeoutMs);
    const request = new okhttp3.Request.Builder()
      .url(String(url))
      .get()
      .header("Cache-Control", "no-cache")
      .header("User-Agent", "autojs-macro-updater/1.0")
      .build();

    const call = client.newCall(request);
    const response = call.execute();
    try {
      const status = Number(response.code());
      const bodyObj = response.body();
      const bodyText = bodyObj ? String(bodyObj.string()) : "";
      if (status < 200 || status >= 300) {
        return {
          ok: false,
          status: status,
          body: bodyText,
          json: null
        };
      }
      return {
        ok: true,
        status: status,
        body: bodyText,
        json: JSON.parse(bodyText)
      };
    } finally {
      response.close();
    }
  }

  function bytesToHex(byteArray) {
    const hexChars = [];
    for (let i = 0; i < byteArray.length; i += 1) {
      const b = byteArray[i] & 0xff;
      const hex = b.toString(16);
      hexChars.push(hex.length === 1 ? "0" + hex : hex);
    }
    return hexChars.join("");
  }

  function downloadFileWithSha256(url, destPath, timeoutMs) {
    const File = requireJavaFile();
    const okhttp3 = requireOkHttp();
    const client = buildHttpClient(timeoutMs);

    const destFile = new File(String(destPath));
    const parent = destFile.getParentFile();
    if (parent && !parent.exists()) {
      parent.mkdirs();
    }

    const request = new okhttp3.Request.Builder()
      .url(String(url))
      .get()
      .header("User-Agent", "autojs-macro-updater/1.0")
      .build();

    const call = client.newCall(request);
    const response = call.execute();
    try {
      const status = Number(response.code());
      if (status < 200 || status >= 300) {
        return {
          ok: false,
          status: status,
          bytes: 0,
          sha256: ""
        };
      }
      const body = response.body();
      if (!body) {
        return {
          ok: false,
          status: status,
          bytes: 0,
          sha256: ""
        };
      }

      const digest = java.security.MessageDigest.getInstance("SHA-256");
      const buffer = java.lang.reflect.Array.newInstance(java.lang.Byte.TYPE, 8192);
      const input = body.byteStream();
      const output = new java.io.FileOutputStream(destFile);
      let totalBytes = 0;
      try {
        let readLen;
        while ((readLen = input.read(buffer)) !== -1) {
          digest.update(buffer, 0, readLen);
          output.write(buffer, 0, readLen);
          totalBytes += readLen;
        }
        output.flush();
      } finally {
        try {
          input.close();
        } catch (e1) {
          // Ignore close error
        }
        try {
          output.close();
        } catch (e2) {
          // Ignore close error
        }
      }

      return {
        ok: true,
        status: status,
        bytes: totalBytes,
        sha256: bytesToHex(digest.digest())
      };
    } finally {
      response.close();
    }
  }

  function extractZipSafe(zipPath, destDir, options) {
    const File = requireJavaFile();
    const opts = options || {};
    const maxEntries = opts.maxEntries || MAX_ARCHIVE_ENTRIES;
    const maxBytes = opts.maxBytes || MAX_ARCHIVE_UNCOMPRESSED_BYTES;

    const destRoot = new File(String(destDir));
    if (!destRoot.exists()) {
      destRoot.mkdirs();
    }
    const destCanonical = String(destRoot.getCanonicalPath());
    const destPrefix = destCanonical.endsWith(File.separator)
      ? destCanonical
      : destCanonical + File.separator;

    const zis = new java.util.zip.ZipInputStream(
      new java.io.BufferedInputStream(new java.io.FileInputStream(String(zipPath)))
    );
    const buffer = java.lang.reflect.Array.newInstance(java.lang.Byte.TYPE, 8192);
    const extractedFiles = [];
    let entryCount = 0;
    let totalBytes = 0;

    try {
      let entry;
      while ((entry = zis.getNextEntry()) !== null) {
        try {
          const entryName = String(entry.getName() || "").replace(/\\/g, "/");
          if (entry.isDirectory()) {
            const cleanDir = entryName.replace(/\/+$/, "");
            if (cleanDir && !isAllowedArchiveEntry(cleanDir)) {
              throw new Error(`Disallowed archive directory entry: ${entryName}`);
            }
            continue;
          }

          entryCount += 1;
          if (entryCount > maxEntries) {
            throw new Error(`Archive exceeds maximum entry count (${maxEntries})`);
          }
          if (!isAllowedArchiveEntry(entryName)) {
            throw new Error(`Disallowed archive entry: ${entryName}`);
          }

          const outFile = new File(destRoot, entryName);
          const outCanonical = String(outFile.getCanonicalPath());
          if (outCanonical.indexOf(destPrefix) !== 0) {
            throw new Error(`Zip Slip path traversal blocked: ${entryName}`);
          }

          const parent = outFile.getParentFile();
          if (parent && !parent.exists()) {
            parent.mkdirs();
          }

          const fos = new java.io.FileOutputStream(outFile);
          try {
            let len;
            while ((len = zis.read(buffer)) !== -1) {
              totalBytes += len;
              if (totalBytes > maxBytes) {
                throw new Error(`Archive exceeds max uncompressed size (${maxBytes} bytes)`);
              }
              fos.write(buffer, 0, len);
            }
            fos.flush();
          } finally {
            try {
              fos.close();
            } catch (closeErr) {
              // Ignore
            }
          }

          extractedFiles.push(entryName);
        } finally {
          zis.closeEntry();
        }
      }
    } finally {
      try {
        zis.close();
      } catch (err) {
        // Ignore
      }
    }

    return {
      ok: true,
      extractedFiles: extractedFiles,
      totalBytes: totalBytes
    };
  }

  return {
    resolveProjectRoot: resolveProjectRoot,
    exists: exists,
    isDirectory: isDirectory,
    mkdirs: mkdirs,
    readText: readText,
    deleteRecursive: deleteRecursive,
    copyRecursive: copyRecursive,
    movePath: movePath,
    fetchJson: fetchJson,
    downloadFileWithSha256: downloadFileWithSha256,
    extractZipSafe: extractZipSafe
  };
}

function createOtaUpdater(options) {
  const opts = options || {};
  const adapter = opts.adapter || null;
  const io = opts.io || createAutoJsUpdateIo();
  const floatingService = opts.floatingService || null;
  const repoOwner = opts.repoOwner || DEFAULT_REPO_OWNER;
  const repoName = opts.repoName || DEFAULT_REPO_NAME;
  const timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;

  function emitProgress(onProgress, stage, message) {
    if (typeof onProgress === "function") {
      onProgress({ stage: stage, message: message });
    }
  }

  function getProjectRoot() {
    if (opts.projectRoot) {
      return String(opts.projectRoot);
    }
    return String(io.resolveProjectRoot() || "");
  }

  function validateProjectRoot(rootPath) {
    if (!rootPath) {
      return { valid: false, reason: "프로젝트 경로를 확인할 수 없습니다." };
    }
    const projectJsonPath = joinFsPath(rootPath, "project.json");
    if (!io.exists(projectJsonPath)) {
      return { valid: false, reason: "현재 폴더에 project.json이 없습니다." };
    }
    try {
      const parsed = JSON.parse(io.readText(projectJsonPath));
      if (!parsed || parsed.main !== "main.js") {
        return { valid: false, reason: "project.json의 main 엔트리가 main.js가 아닙니다." };
      }
      return { valid: true, projectJson: parsed };
    } catch (err) {
      return { valid: false, reason: `project.json 파싱 실패: ${err.message}` };
    }
  }

  function getLocalBuildInfo() {
    const root = getProjectRoot();
    const validation = validateProjectRoot(root);
    const info = {
      valid: validation.valid,
      projectRoot: root,
      versionName: validation.valid ? String(validation.projectJson.versionName || "0.0.0") : "0.0.0",
      versionCode: validation.valid ? Number(validation.projectJson.versionCode || 0) : 0,
      channel: "",
      tag: "",
      version: validation.valid ? String(validation.projectJson.versionName || "0.0.0") : "0.0.0",
      commit: "",
      shortCommit: "",
      publishedAt: ""
    };

    if (!validation.valid) {
      return info;
    }

    const buildInfoPath = joinFsPath(root, "build_info.json");
    if (io.exists(buildInfoPath)) {
      try {
        const parsed = JSON.parse(io.readText(buildInfoPath));
        if (parsed && typeof parsed === "object") {
          if (parsed.versionName) {
            info.versionName = String(parsed.versionName);
          }
          if (
            parsed.versionCode !== undefined &&
            parsed.versionCode !== null &&
            Number(parsed.versionCode) > 0
          ) {
            info.versionCode = Number(parsed.versionCode);
          }
          info.channel = parsed.channel ? normalizeChannel(parsed.channel) : "";
          info.tag = String(parsed.tag || "");
          info.version = String(parsed.version || info.versionName);
          info.commit = String(parsed.commit || "");
          info.shortCommit = String(parsed.shortCommit || (info.commit ? info.commit.slice(0, 7) : ""));
          info.publishedAt = String(parsed.publishedAt || "");
        }
      } catch (err) {
        // Ignore corrupted build_info.json and rely on project.json
      }
    }

    return info;
  }

  function hasBackup() {
    const root = getProjectRoot();
    if (!root) {
      return false;
    }
    const backupRoot = joinFsPath(root, BACKUP_DIR);
    return (
      io.exists(joinFsPath(backupRoot, "project.json")) &&
      io.exists(joinFsPath(backupRoot, "main.js")) &&
      io.exists(joinFsPath(backupRoot, "src"))
    );
  }

  function stopFloatingServiceIfRunning() {
    if (!adapter || !floatingService) {
      return false;
    }
    if (typeof floatingService.isFloatingServiceRunning !== "function") {
      return false;
    }
    if (!floatingService.isFloatingServiceRunning(adapter)) {
      return false;
    }
    const stopEvent =
      (floatingService.BROADCAST_EVENTS && floatingService.BROADCAST_EVENTS.STOP_SERVICE) ||
      "autojs_macro:service:stop";
    adapter.broadcastEmit(stopEvent, { source: "ota_updater" });

    const deadline = adapter.now() + 2000;
    while (adapter.now() < deadline) {
      if (!floatingService.isFloatingServiceRunning(adapter)) {
        return true;
      }
      adapter.sleep(100);
    }
    return true;
  }

  function checkForUpdate(channel, checkOpts) {
    const targetChannel = normalizeChannel(channel);
    const cOpts = checkOpts || {};
    const localInfo = getLocalBuildInfo();
    if (!localInfo.valid) {
      return {
        ok: false,
        code: "INVALID_PROJECT_ROOT",
        error: "유효한 autojs-macro 프로젝트 루트가 아닙니다.",
        localInfo: localInfo
      };
    }

    const url = buildManifestUrl({
      repoOwner: repoOwner,
      repoName: repoName,
      channel: targetChannel,
      cacheBust: adapter ? adapter.now() : Date.now()
    });

    let manifest = cOpts.manifest || null;
    if (!manifest) {
      const res = io.fetchJson(url, timeoutMs);
      if (!res || !res.ok || !res.json) {
        return {
          ok: false,
          code: "MANIFEST_FETCH_FAILED",
          status: res ? res.status : 0,
          error: `업데이트 매니페스트 조회 실패 (HTTP ${res ? res.status : "ERR"})`,
          localInfo: localInfo
        };
      }
      manifest = res.json;
    }

    const validation = validateManifest(manifest, targetChannel);
    if (!validation.valid) {
      return {
        ok: false,
        code: "INVALID_MANIFEST",
        error: validation.errors.join("; "),
        localInfo: localInfo
      };
    }

    const comparison = compareBuildState(localInfo, manifest, targetChannel);
    return {
      ok: true,
      channel: targetChannel,
      updateAvailable: comparison.updateAvailable,
      reason: comparison.reason,
      localInfo: localInfo,
      manifest: manifest
    };
  }

  function getManagedItemNames() {
    return MANAGED_ROOT_FILES.concat(MANAGED_DIRS);
  }

  function restoreFromBackup(rootPath, backupRoot) {
    const managed = getManagedItemNames();
    for (let i = 0; i < managed.length; i += 1) {
      const name = managed[i];
      const livePath = joinFsPath(rootPath, name);
      if (io.exists(livePath)) {
        io.deleteRecursive(livePath);
      }
    }
    for (let j = 0; j < managed.length; j += 1) {
      const name = managed[j];
      const backupItem = joinFsPath(backupRoot, name);
      if (io.exists(backupItem)) {
        io.movePath(backupItem, joinFsPath(rootPath, name));
      }
    }
  }

  function applyUpdate(channel, applyOpts) {
    const aOpts = applyOpts || {};
    const targetChannel = normalizeChannel(channel);
    const onProgress = aOpts.onProgress;

    emitProgress(onProgress, "check", "최신 버전 정보를 확인하는 중...");
    const check = checkForUpdate(targetChannel, { manifest: aOpts.manifest });
    if (!check.ok) {
      return check;
    }

    const localInfo = check.localInfo;
    const manifest = check.manifest;
    if (!check.updateAvailable && !aOpts.force) {
      return {
        ok: true,
        updated: false,
        reason: "up_to_date",
        channel: targetChannel,
        localInfo: localInfo,
        manifest: manifest
      };
    }

    const rootPath = localInfo.projectRoot;
    const stagingRoot = joinFsPath(rootPath, STAGING_DIR);
    const zipDest = joinFsPath(stagingRoot, "release.zip");
    const extractedRoot = joinFsPath(stagingRoot, "extracted");
    const backupRoot = joinFsPath(rootPath, BACKUP_DIR);

    io.deleteRecursive(stagingRoot);
    io.mkdirs(stagingRoot);

    try {
      const zipUrl = buildZipUrl({
        repoOwner: repoOwner,
        repoName: repoName,
        tag: manifest.tag,
        zipFile: manifest.zipFile
      });

      emitProgress(onProgress, "download", `패키지 다운로드 중 (${manifest.version})...`);
      const dl = io.downloadFileWithSha256(zipUrl, zipDest, timeoutMs);
      if (!dl || !dl.ok) {
        return {
          ok: false,
          code: "DOWNLOAD_FAILED",
          status: dl ? dl.status : 0,
          error: `패키지 다운로드 실패 (HTTP ${dl ? dl.status : "ERR"})`
        };
      }

      emitProgress(onProgress, "verify", "SHA-256 무결성 검증 중...");
      const actualHash = String(dl.sha256 || "").trim().toLowerCase();
      const expectedHash = String(manifest.sha256 || "").trim().toLowerCase();
      if (actualHash !== expectedHash) {
        return {
          ok: false,
          code: "SHA256_MISMATCH",
          expectedSha256: expectedHash,
          actualSha256: actualHash,
          error: "패키지 SHA-256 검증에 실패했습니다. 업데이트를 중단합니다."
        };
      }

      emitProgress(onProgress, "extract", "스테이징 폴더에 압축 해제 중...");
      io.extractZipSafe(zipDest, extractedRoot, {
        maxEntries: MAX_ARCHIVE_ENTRIES,
        maxBytes: MAX_ARCHIVE_UNCOMPRESSED_BYTES
      });

      for (let r = 0; r < REQUIRED_EXTRACTED_FILES.length; r += 1) {
        const reqFile = REQUIRED_EXTRACTED_FILES[r];
        if (!io.exists(joinFsPath(extractedRoot, reqFile))) {
          return {
            ok: false,
            code: "INCOMPLETE_PACKAGE",
            error: `압축 해제 결과에 필수 파일이 누락되었습니다: ${reqFile}`
          };
        }
      }
      if (!io.isDirectory(joinFsPath(extractedRoot, "src"))) {
        return {
          ok: false,
          code: "INCOMPLETE_PACKAGE",
          error: "압축 해제 결과에 src/ 디렉토리가 누락되었습니다."
        };
      }

      const extractedProjectValidation = validateProjectRoot(extractedRoot);
      if (!extractedProjectValidation.valid) {
        return {
          ok: false,
          code: "INVALID_EXTRACTED_PROJECT",
          error: extractedProjectValidation.reason
        };
      }

      emitProgress(onProgress, "stop_service", "실행 중인 매크로 종료 중...");
      stopFloatingServiceIfRunning();

      emitProgress(onProgress, "swap", "백업 생성 및 파일 교체 중...");
      io.deleteRecursive(backupRoot);
      io.mkdirs(backupRoot);

      const managed = getManagedItemNames();
      try {
        for (let b = 0; b < managed.length; b += 1) {
          const name = managed[b];
          const liveItem = joinFsPath(rootPath, name);
          if (io.exists(liveItem)) {
            io.movePath(liveItem, joinFsPath(backupRoot, name));
          }
        }

        for (let m = 0; m < managed.length; m += 1) {
          const name = managed[m];
          const stagedItem = joinFsPath(extractedRoot, name);
          if (io.exists(stagedItem)) {
            io.movePath(stagedItem, joinFsPath(rootPath, name));
          }
        }
      } catch (swapErr) {
        let rolledBack = false;
        try {
          restoreFromBackup(rootPath, backupRoot);
          rolledBack = true;
        } catch (rollbackErr) {
          rolledBack = false;
        }
        return {
          ok: false,
          code: rolledBack ? "SWAP_FAILED_ROLLED_BACK" : "SWAP_AND_ROLLBACK_FAILED",
          rolledBack: rolledBack,
          error: `파일 교체 중 오류 발생: ${swapErr.message}`
        };
      }

      return {
        ok: true,
        updated: true,
        channel: targetChannel,
        reason: check.reason,
        fromVersion: localInfo.version,
        toVersion: manifest.version,
        versionCode: manifest.versionCode,
        commit: manifest.commit || "",
        shortCommit: manifest.shortCommit || "",
        restartRequired: true
      };
    } catch (err) {
      return {
        ok: false,
        code: "UPDATE_ERROR",
        error: err && err.message ? err.message : String(err)
      };
    } finally {
      io.deleteRecursive(stagingRoot);
    }
  }

  function rollbackUpdate(rollbackOpts) {
    const rOpts = rollbackOpts || {};
    const onProgress = rOpts.onProgress;
    const rootPath = getProjectRoot();
    const validation = validateProjectRoot(rootPath);
    if (!validation.valid) {
      return {
        ok: false,
        code: "INVALID_PROJECT_ROOT",
        error: validation.reason
      };
    }

    const backupRoot = joinFsPath(rootPath, BACKUP_DIR);
    if (!hasBackup()) {
      return {
        ok: false,
        code: "NO_BACKUP",
        error: "복원할 이전 백업(.update_backup)이 없습니다."
      };
    }

    emitProgress(onProgress, "stop_service", "실행 중인 매크로 종료 중...");
    stopFloatingServiceIfRunning();

    const tempCurrentRoot = joinFsPath(rootPath, ROLLBACK_TMP_DIR);
    io.deleteRecursive(tempCurrentRoot);
    io.mkdirs(tempCurrentRoot);

    emitProgress(onProgress, "rollback", "이전 백업 버전으로 복원 중...");
    const managed = getManagedItemNames();
    try {
      for (let i = 0; i < managed.length; i += 1) {
        const name = managed[i];
        const liveItem = joinFsPath(rootPath, name);
        if (io.exists(liveItem)) {
          io.movePath(liveItem, joinFsPath(tempCurrentRoot, name));
        }
      }
      for (let j = 0; j < managed.length; j += 1) {
        const name = managed[j];
        const backupItem = joinFsPath(backupRoot, name);
        if (io.exists(backupItem)) {
          io.movePath(backupItem, joinFsPath(rootPath, name));
        }
      }

      const restoredInfo = getLocalBuildInfo();
      return {
        ok: true,
        rolledBack: true,
        version: restoredInfo.version,
        channel: restoredInfo.channel,
        restartRequired: true
      };
    } catch (err) {
      try {
        restoreFromBackup(rootPath, tempCurrentRoot);
      } catch (e2) {
        // Best-effort restore
      }
      return {
        ok: false,
        code: "ROLLBACK_FAILED",
        error: err && err.message ? err.message : String(err)
      };
    } finally {
      io.deleteRecursive(tempCurrentRoot);
    }
  }

  return {
    getProjectRoot: getProjectRoot,
    validateProjectRoot: validateProjectRoot,
    getLocalBuildInfo: getLocalBuildInfo,
    hasBackup: hasBackup,
    checkForUpdate: checkForUpdate,
    applyUpdate: applyUpdate,
    rollbackUpdate: rollbackUpdate
  };
}

module.exports = {
  DEFAULT_REPO_OWNER: DEFAULT_REPO_OWNER,
  DEFAULT_REPO_NAME: DEFAULT_REPO_NAME,
  UPDATE_CHANNELS: UPDATE_CHANNELS,
  MANAGED_ROOT_FILES: MANAGED_ROOT_FILES,
  MANAGED_DIRS: MANAGED_DIRS,
  REQUIRED_EXTRACTED_FILES: REQUIRED_EXTRACTED_FILES,
  STAGING_DIR: STAGING_DIR,
  BACKUP_DIR: BACKUP_DIR,
  normalizeChannel: normalizeChannel,
  buildManifestUrl: buildManifestUrl,
  buildZipUrl: buildZipUrl,
  validateManifest: validateManifest,
  compareSemver: compareSemver,
  compareBuildState: compareBuildState,
  isAllowedArchiveEntry: isAllowedArchiveEntry,
  createAutoJsUpdateIo: createAutoJsUpdateIo,
  createOtaUpdater: createOtaUpdater
};

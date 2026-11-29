"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");

const {
  stripCodeForStaticCheck,
  checkSourceContent,
  validateProjectManifest,
  runCompatCheck
} = require("../scripts/check_rhino_compat");
const {
  parseSemver,
  bumpSemver,
  computeNextVersion,
  applyVersionBump
} = require("../scripts/bump_version");
const {
  crc32,
  createZipBuffer,
  buildReleaseArtifacts
} = require("../scripts/package_release");

/**
 * Minimal ZIP reader using Central Directory to verify createZipBuffer / buildReleaseArtifacts
 * produces standard compliant PKZIP archives with valid CRC-32 and DEFLATE streams.
 */
function readZipEntries(zipBuffer) {
  let eocdOffset = -1;
  for (let i = zipBuffer.length - 22; i >= 0; i -= 1) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  assert.notEqual(eocdOffset, -1, "EOCD signature not found");

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
  const entries = {};

  let ptr = cdOffset;
  for (let idx = 0; idx < totalEntries; idx += 1) {
    assert.equal(zipBuffer.readUInt32LE(ptr), 0x02014b50, "Central directory signature mismatch");
    const method = zipBuffer.readUInt16LE(ptr + 10);
    const expectedCrc = zipBuffer.readUInt32LE(ptr + 16);
    const compSize = zipBuffer.readUInt32LE(ptr + 20);
    const uncompSize = zipBuffer.readUInt32LE(ptr + 24);
    const nameLen = zipBuffer.readUInt16LE(ptr + 28);
    const extraLen = zipBuffer.readUInt16LE(ptr + 30);
    const commentLen = zipBuffer.readUInt16LE(ptr + 32);
    const localHeaderOffset = zipBuffer.readUInt32LE(ptr + 42);

    const name = zipBuffer.slice(ptr + 46, ptr + 46 + nameLen).toString("utf8");
    ptr += 46 + nameLen + extraLen + commentLen;

    assert.equal(zipBuffer.readUInt32LE(localHeaderOffset), 0x04034b50, "Local header signature mismatch");
    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compSlice = zipBuffer.slice(dataStart, dataStart + compSize);

    const raw = method === 0 ? compSlice : zlib.inflateRawSync(compSlice);
    assert.equal(raw.length, uncompSize);
    assert.equal(crc32(raw), expectedCrc);
    entries[name] = raw;
  }

  return entries;
}

test("check_rhino_compat passes on the current repository", () => {
  const repoRoot = path.resolve(__dirname, "..");
  const report = runCompatCheck(repoRoot);
  assert.equal(report.ok, true, JSON.stringify(report.violations));
  assert.ok(report.checkedFiles.includes("main.js"));
  assert.ok(report.checkedFiles.includes("floating_service.js"));
  assert.ok(report.checkedFiles.includes("updater.js"));
  assert.ok(report.checkedFiles.includes("src/updater/ota_updater.js"));
});

test("check_rhino_compat detects Rhino syntax hazards, forbidden APIs, and ignores comments/strings", () => {
  const cleanWithComments = [
    "// eval('should be ignored') obj?.foo ?? 'bar'",
    "/* async function ignored() { await fetch('x'); } */",
    'const msg = "eval(1); fetch(2); a?.b ?? c";',
    "const ternary = flag ? .5 : 1;",
    "module.exports = { msg: msg, ternary: ternary };"
  ].join("\n");
  assert.deepEqual(checkSourceContent("safe.js", cleanWithComments), []);

  const badCode = [
    "const x = obj?.nested;",
    "const y = val ?? 0;",
    "let z = 1; z ??= 2;",
    "async function run() { await work(); }",
    "const fs = require('fs');",
    "eval('1+1');",
    "new Function('return 1')();",
    "fetch('https://example.com');",
    "window.location = '/';",
    'const k = "AIzaSyDummyHardcodedKey1234567890";'
  ].join("\n");

  const violations = checkSourceContent("bad.js", badCode);
  const rules = new Set(violations.map((v) => v.rule));
  assert.ok(rules.has("RHINO_OPTIONAL_CHAINING"));
  assert.ok(rules.has("RHINO_NULLISH_COALESCING"));
  assert.ok(rules.has("RHINO_LOGICAL_ASSIGNMENT"));
  assert.ok(rules.has("RHINO_ASYNC_FUNCTION"));
  assert.ok(rules.has("RHINO_AWAIT"));
  assert.ok(rules.has("FORBIDDEN_NODE_BUILTIN"));
  assert.ok(rules.has("FORBIDDEN_EVAL"));
  assert.ok(rules.has("FORBIDDEN_NEW_FUNCTION"));
  assert.ok(rules.has("FORBIDDEN_FETCH"));
  assert.ok(rules.has("FORBIDDEN_BROWSER_DOM"));
  assert.ok(rules.has("HARDCODED_API_KEY"));

  // stripCodeForStaticCheck preserves ${...} inside template literals
  const strippedTpl = stripCodeForStaticCheck("const s = `hello ${obj?.x}`;");
  assert.ok(strippedTpl.includes("?."));
});

test("validateProjectManifest validates project.json constraints", () => {
  assert.deepEqual(
    validateProjectManifest({ name: "autojs-macro", main: "main.js", versionName: "0.1.0", versionCode: 1 }),
    []
  );
  const errs = validateProjectManifest({ name: "", main: "index.js", versionName: "v1.0", versionCode: 0 });
  assert.equal(errs.length, 4);
});

test("bump_version handles patch, minor, major, none, customVersion, and file persistence", () => {
  assert.deepEqual(parseSemver("v1.2.3"), { major: 1, minor: 2, patch: 3 });
  assert.equal(bumpSemver("0.1.0", "patch"), "0.1.1");
  assert.equal(bumpSemver("0.1.5", "minor"), "0.2.0");
  assert.equal(bumpSemver("0.2.5", "major"), "1.0.0");
  assert.equal(bumpSemver("0.2.5", "none"), "0.2.5");

  const base = { name: "autojs-macro", main: "main.js", versionName: "0.1.0", versionCode: 1 };
  const patchRes = computeNextVersion(base, { bump: "patch" });
  assert.equal(patchRes.versionName, "0.1.1");
  assert.equal(patchRes.versionCode, 2);
  assert.equal(patchRes.tag, "v0.1.1");
  assert.equal(patchRes.changed, true);

  const noneRes = computeNextVersion(base, { bump: "none" });
  assert.equal(noneRes.changed, false);
  assert.equal(noneRes.versionName, "0.1.0");
  assert.equal(noneRes.versionCode, 1);

  const customRes = computeNextVersion(base, { bump: "patch", customVersion: "2.0.0" });
  assert.equal(customRes.versionName, "2.0.0");
  assert.equal(customRes.versionCode, 2);
  assert.equal(customRes.tag, "v2.0.0");

  assert.throws(() => bumpSemver("0.1.0", "invalid"), /Invalid bump type/);
  assert.throws(() => parseSemver("1.2"), /Invalid SemVer/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "autojs-bump-"));
  try {
    const pjPath = path.join(tmpDir, "project.json");
    fs.writeFileSync(pjPath, JSON.stringify(base, null, 2), "utf8");
    applyVersionBump(pjPath, { bump: "minor" });
    const saved = JSON.parse(fs.readFileSync(pjPath, "utf8"));
    assert.equal(saved.versionName, "0.2.0");
    assert.equal(saved.versionCode, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("package_release creates valid ZIP, manifest.json, build_info.json, and SHA256SUMS excluding tests/docs", () => {
  const repoRoot = path.resolve(__dirname, "..");
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), "autojs-pkg-"));

  try {
    const devResult = buildReleaseArtifacts({
      repoRoot,
      outDir: path.join(tmpOut, "dev"),
      channel: "development",
      commit: "abcdef1234567890abcdef1234567890abcdef12",
      runNumber: 42,
      publishedAt: "2026-11-29T05:00:00Z"
    });

    assert.equal(devResult.zipFile, "autojs-macro-dev-abcdef1.zip");
    assert.equal(devResult.manifest.tag, "development");
    assert.equal(devResult.manifest.channel, "development");
    assert.equal(devResult.manifest.shortCommit, "abcdef1");

    const devZipBuf = fs.readFileSync(devResult.zipPath);
    const actualSha = crypto.createHash("sha256").update(devZipBuf).digest("hex");
    assert.equal(actualSha, devResult.manifest.sha256);

    const shaFile = fs.readFileSync(devResult.shaSumsPath, "utf8").trim();
    assert.equal(shaFile, `${actualSha}  ${devResult.zipFile}`);

    const entries = readZipEntries(devZipBuf);
    assert.ok(entries["project.json"]);
    assert.ok(entries["main.js"]);
    assert.ok(entries["floating_service.js"]);
    assert.ok(entries["updater.js"]);
    assert.ok(entries["build_info.json"]);
    assert.ok(entries["src/updater/ota_updater.js"]);

    // Non-runtime directories must never be packaged
    const names = Object.keys(entries);
    assert.equal(names.some((n) => n.startsWith("tests/")), false);
    assert.equal(names.some((n) => n.startsWith("docs/")), false);
    assert.equal(names.some((n) => n.startsWith("scripts/")), false);
    assert.equal(names.some((n) => n.startsWith("macros/")), false);

    const buildInfo = JSON.parse(entries["build_info.json"].toString("utf8"));
    assert.equal(buildInfo.channel, "development");
    assert.equal(buildInfo.commit, "abcdef1234567890abcdef1234567890abcdef12");
    assert.equal(buildInfo.runNumber, 42);

    // Production packaging
    const prodResult = buildReleaseArtifacts({
      repoRoot,
      outDir: path.join(tmpOut, "prod"),
      channel: "production",
      commit: "1111111222222233333334444444555555566666",
      runNumber: 7
    });
    assert.equal(prodResult.manifest.channel, "production");
    assert.ok(prodResult.zipFile.startsWith("autojs-macro-v"));
    assert.ok(prodResult.manifest.tag.startsWith("v"));
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});

test("createZipBuffer rejects unsafe zip paths", () => {
  assert.throws(
    () => createZipBuffer([{ name: "../evil.js", data: "x" }]),
    /Unsafe ZIP entry/
  );
});

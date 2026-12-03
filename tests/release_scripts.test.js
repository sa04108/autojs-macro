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
  computeVersionCode,
  findLatestSemverTag,
  computeNextVersionFromTags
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

test("validateProjectManifest validates project.json constraints with optional version fields", () => {
  assert.deepEqual(
    validateProjectManifest({ name: "autojs-macro", main: "main.js" }),
    []
  );
  assert.deepEqual(
    validateProjectManifest({ name: "autojs-macro", main: "main.js", versionName: "0.1.0", versionCode: 1 }),
    []
  );
  const errs = validateProjectManifest({ name: "", main: "index.js", versionName: "v1.0", versionCode: 0 });
  assert.equal(errs.length, 4);
});

test("bump_version computes next SemVer and deterministic versionCode from Git tags", () => {
  assert.deepEqual(parseSemver("v1.2.3"), { major: 1, minor: 2, patch: 3 });
  assert.equal(bumpSemver("0.1.0", "patch"), "0.1.1");
  assert.equal(bumpSemver("0.1.5", "minor"), "0.2.0");
  assert.equal(bumpSemver("0.2.5", "major"), "1.0.0");
  assert.equal(bumpSemver("0.2.5", "none"), "0.2.5");

  assert.equal(computeVersionCode("1.0.1"), 10001);
  assert.equal(computeVersionCode("1.0.2"), 10002);
  assert.equal(computeVersionCode("1.2.0"), 10200);
  assert.equal(computeVersionCode("2.0.0"), 20000);

  assert.equal(findLatestSemverTag(["development", "v1.0.0", "v1.0.1", "v0.9.9"]), "1.0.1");
  assert.equal(findLatestSemverTag(["development"]), "0.0.0");

  const patchRes = computeNextVersionFromTags(["development", "v1.0.0", "v1.0.1"], { bump: "patch" });
  assert.equal(patchRes.previousVersionName, "1.0.1");
  assert.equal(patchRes.versionName, "1.0.2");
  assert.equal(patchRes.versionCode, 10002);
  assert.equal(patchRes.tag, "v1.0.2");
  assert.equal(patchRes.changed, true);

  const minorRes = computeNextVersionFromTags(["v1.0.1"], { bump: "minor" });
  assert.equal(minorRes.versionName, "1.1.0");
  assert.equal(minorRes.versionCode, 10100);
  assert.equal(minorRes.tag, "v1.1.0");

  const customRes = computeNextVersionFromTags(["v1.0.1"], { bump: "patch", customVersion: "2.0.0" });
  assert.equal(customRes.versionName, "2.0.0");
  assert.equal(customRes.versionCode, 20000);
  assert.equal(customRes.tag, "v2.0.0");

  const initialRes = computeNextVersionFromTags([], { bump: "minor" });
  assert.equal(initialRes.previousVersionName, "0.0.0");
  assert.equal(initialRes.versionName, "0.1.0");
  assert.equal(initialRes.versionCode, 100);

  assert.throws(() => bumpSemver("0.1.0", "invalid"), /Invalid bump type/);
  assert.throws(() => parseSemver("1.2"), /Invalid SemVer/);
});

test("package_release creates valid ZIP with injected project.json version, manifest.json, build_info.json, and SHA256SUMS", () => {
  const repoRoot = path.resolve(__dirname, "..");
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), "autojs-pkg-"));

  try {
    // Repo project.json should not carry hardcoded version fields
    const repoProjectJson = JSON.parse(fs.readFileSync(path.join(repoRoot, "project.json"), "utf8"));
    assert.equal(repoProjectJson.versionName, undefined);
    assert.equal(repoProjectJson.versionCode, undefined);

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
    assert.ok(devResult.manifest.versionCode >= 1);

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

    const packagedDevProject = JSON.parse(entries["project.json"].toString("utf8"));
    assert.equal(packagedDevProject.versionName, buildInfo.versionName);
    assert.equal(packagedDevProject.versionCode, buildInfo.versionCode);

    // Production packaging with explicit version injection
    const prodResult = buildReleaseArtifacts({
      repoRoot,
      outDir: path.join(tmpOut, "prod"),
      channel: "production",
      version: "1.2.3",
      versionCode: 10203,
      tag: "v1.2.3",
      commit: "1111111222222233333334444444555555566666",
      runNumber: 7
    });
    assert.equal(prodResult.manifest.channel, "production");
    assert.equal(prodResult.zipFile, "autojs-macro-v1.2.3.zip");
    assert.equal(prodResult.manifest.tag, "v1.2.3");
    assert.equal(prodResult.manifest.version, "1.2.3");
    assert.equal(prodResult.manifest.versionCode, 10203);

    const prodEntries = readZipEntries(fs.readFileSync(prodResult.zipPath));
    const packagedProdProject = JSON.parse(prodEntries["project.json"].toString("utf8"));
    assert.equal(packagedProdProject.versionName, "1.2.3");
    assert.equal(packagedProdProject.versionCode, 10203);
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

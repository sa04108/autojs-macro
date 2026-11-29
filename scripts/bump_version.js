"use strict";

/**
 * SemVer Bump Utility for project.json
 * Zero external dependencies — uses Node.js built-ins only.
 */

const fs = require("fs");
const path = require("path");

const VALID_BUMP_TYPES = new Set(["patch", "minor", "major", "none"]);

function parseSemver(versionStr) {
  const normalized = String(versionStr || "").trim().replace(/^v/i, "");
  const match = normalized.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) {
    throw new Error(`Invalid SemVer string "${versionStr}". Expected X.Y.Z`);
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3])
  };
}

function formatSemver(parsed) {
  return `${parsed.major}.${parsed.minor}.${parsed.patch}`;
}

function bumpSemver(currentVersion, bumpType) {
  const parsed = parseSemver(currentVersion);
  const type = String(bumpType || "").trim().toLowerCase();
  if (!VALID_BUMP_TYPES.has(type)) {
    throw new Error(`Invalid bump type "${bumpType}". Allowed: patch, minor, major, none`);
  }

  if (type === "none") {
    return formatSemver(parsed);
  }
  if (type === "major") {
    return formatSemver({ major: parsed.major + 1, minor: 0, patch: 0 });
  }
  if (type === "minor") {
    return formatSemver({ major: parsed.major, minor: parsed.minor + 1, patch: 0 });
  }
  return formatSemver({ major: parsed.major, minor: parsed.minor, patch: parsed.patch + 1 });
}

function computeNextVersion(projectObj, options) {
  if (!projectObj || typeof projectObj !== "object" || Array.isArray(projectObj)) {
    throw new Error("project.json must be a JSON object");
  }
  const opts = options || {};
  const currentVersionName = formatSemver(parseSemver(projectObj.versionName));
  const currentVersionCode = Number(projectObj.versionCode);
  if (!Number.isInteger(currentVersionCode) || currentVersionCode < 1) {
    throw new Error(`Invalid project.json versionCode: ${projectObj.versionCode}`);
  }

  const customVersion = String(opts.customVersion || "").trim();
  const bump = String(opts.bump || "patch").trim().toLowerCase();

  let nextVersionName = currentVersionName;
  let nextVersionCode = currentVersionCode;
  let changed = false;

  if (customVersion) {
    nextVersionName = formatSemver(parseSemver(customVersion));
    if (nextVersionName !== currentVersionName) {
      nextVersionCode = currentVersionCode + 1;
      changed = true;
    }
  } else {
    nextVersionName = bumpSemver(currentVersionName, bump);
    if (bump !== "none") {
      nextVersionCode = currentVersionCode + 1;
      changed = true;
    }
  }

  return {
    previousVersionName: currentVersionName,
    previousVersionCode: currentVersionCode,
    versionName: nextVersionName,
    versionCode: nextVersionCode,
    tag: `v${nextVersionName}`,
    changed
  };
}

function applyVersionBump(projectJsonPath, options) {
  const opts = options || {};
  const resolved = path.resolve(projectJsonPath || path.join(process.cwd(), "project.json"));
  const raw = fs.readFileSync(resolved, "utf8");
  const projectObj = JSON.parse(raw);

  const result = computeNextVersion(projectObj, opts);
  if (result.changed && !opts.dryRun) {
    const updated = Object.assign({}, projectObj, {
      versionName: result.versionName,
      versionCode: result.versionCode
    });
    fs.writeFileSync(resolved, JSON.stringify(updated, null, 2) + "\n", "utf8");
  }

  return result;
}

function parseCliArgs(argv) {
  const parsed = {
    bump: "patch",
    customVersion: "",
    projectPath: path.join(process.cwd(), "project.json"),
    dryRun: false,
    githubOutput: ""
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--bump" && argv[i + 1] !== undefined) {
      parsed.bump = argv[i + 1];
      i += 1;
    } else if (arg === "--custom-version" && argv[i + 1] !== undefined) {
      parsed.customVersion = argv[i + 1];
      i += 1;
    } else if (arg === "--project" && argv[i + 1] !== undefined) {
      parsed.projectPath = argv[i + 1];
      i += 1;
    } else if (arg === "--dry-run") {
      parsed.dryRun = true;
    } else if (arg === "--github-output" && argv[i + 1] !== undefined) {
      parsed.githubOutput = argv[i + 1];
      i += 1;
    }
  }

  return parsed;
}

function writeGithubOutput(outputPath, values) {
  if (!outputPath) {
    return;
  }
  const lines = Object.keys(values).map((k) => `${k}=${values[k]}`);
  fs.appendFileSync(outputPath, lines.join("\n") + "\n", "utf8");
}

function main() {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const result = applyVersionBump(opts.projectPath, opts);
    writeGithubOutput(opts.githubOutput, {
      version_name: result.versionName,
      version_code: String(result.versionCode),
      tag: result.tag,
      changed: result.changed ? "true" : "false"
    });
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.error(`[bump_version] ERROR: ${err.message}`);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  VALID_BUMP_TYPES,
  parseSemver,
  formatSemver,
  bumpSemver,
  computeNextVersion,
  applyVersionBump
};

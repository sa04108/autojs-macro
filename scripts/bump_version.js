"use strict";

/**
 * Tag-based SemVer Resolver & Bump Utility
 * Computes the next release version from Git SemVer tags (vX.Y.Z) without
 * modifying or committing project.json.
 * Zero external dependencies — uses Node.js built-ins only.
 */

const childProcess = require("child_process");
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

function tryParseSemver(versionStr) {
  try {
    return parseSemver(versionStr);
  } catch (err) {
    return null;
  }
}

function formatSemver(parsed) {
  return `${parsed.major}.${parsed.minor}.${parsed.patch}`;
}

function compareSemver(a, b) {
  const pa = typeof a === "string" ? parseSemver(a) : a;
  const pb = typeof b === "string" ? parseSemver(b) : b;
  if (pa.major !== pb.major) {
    return pa.major > pb.major ? 1 : -1;
  }
  if (pa.minor !== pb.minor) {
    return pa.minor > pb.minor ? 1 : -1;
  }
  if (pa.patch !== pb.patch) {
    return pa.patch > pb.patch ? 1 : -1;
  }
  return 0;
}

/**
 * Computes a deterministic, monotonically increasing Android-compatible integer
 * versionCode from SemVer X.Y.Z (major * 10000 + minor * 100 + patch, min 1).
 */
function computeVersionCode(versionStr) {
  const parsed = parseSemver(versionStr);
  return Math.max(1, parsed.major * 10000 + parsed.minor * 100 + parsed.patch);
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

function findLatestSemverTag(tags) {
  const list = Array.isArray(tags) ? tags : [];
  let best = null;
  for (let i = 0; i < list.length; i += 1) {
    const raw = String(list[i] || "").trim();
    if (!/^v?\d+\.\d+\.\d+$/.test(raw)) {
      continue;
    }
    const parsed = tryParseSemver(raw);
    if (!parsed) {
      continue;
    }
    if (!best || compareSemver(parsed, best) > 0) {
      best = parsed;
    }
  }
  return best ? formatSemver(best) : "0.0.0";
}

function listGitTags(repoRoot) {
  try {
    const cwd = path.resolve(repoRoot || process.cwd());
    const stdout = childProcess.execFileSync("git", ["tag", "--list"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    });
    return String(stdout || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  } catch (err) {
    return [];
  }
}

function computeNextVersionFromTags(tags, options) {
  const opts = options || {};
  const previousVersionName = opts.baseVersion
    ? formatSemver(parseSemver(opts.baseVersion))
    : findLatestSemverTag(tags);
  const previousVersionCode =
    previousVersionName === "0.0.0" ? 0 : computeVersionCode(previousVersionName);

  const customVersion = String(opts.customVersion || "").trim();
  const bump = String(opts.bump || "patch").trim().toLowerCase();

  let nextVersionName = previousVersionName;
  if (customVersion) {
    nextVersionName = formatSemver(parseSemver(customVersion));
  } else {
    nextVersionName = bumpSemver(previousVersionName, bump);
  }

  if (nextVersionName === "0.0.0") {
    throw new Error('Next version cannot be "0.0.0". Provide a bump type or --custom-version.');
  }

  const nextVersionCode = computeVersionCode(nextVersionName);
  return {
    previousVersionName,
    previousVersionCode,
    versionName: nextVersionName,
    versionCode: nextVersionCode,
    tag: `v${nextVersionName}`,
    changed: nextVersionName !== previousVersionName
  };
}

function parseCliArgs(argv) {
  const parsed = {
    bump: "patch",
    customVersion: "",
    baseVersion: "",
    repoRoot: process.cwd(),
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
    } else if (arg === "--base-version" && argv[i + 1] !== undefined) {
      parsed.baseVersion = argv[i + 1];
      i += 1;
    } else if (arg === "--root" && argv[i + 1] !== undefined) {
      parsed.repoRoot = argv[i + 1];
      i += 1;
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
    const tags = opts.baseVersion ? [] : listGitTags(opts.repoRoot);
    const result = computeNextVersionFromTags(tags, opts);
    writeGithubOutput(opts.githubOutput, {
      previous_version_name: result.previousVersionName,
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
  compareSemver,
  computeVersionCode,
  bumpSemver,
  findLatestSemverTag,
  listGitTags,
  computeNextVersionFromTags
};

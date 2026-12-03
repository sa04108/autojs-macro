"use strict";

/**
 * Rhino / AutoJs6 Compatibility & Safety Static Checker
 * Zero external dependencies — uses Node.js built-ins only.
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const REQUIRED_RUNTIME_ROOT_FILES = ["main.js", "floating_service.js", "updater.js"];

const FORBIDDEN_NODE_BUILTINS = [
  "fs",
  "path",
  "http",
  "https",
  "child_process",
  "crypto",
  "os",
  "net",
  "tls",
  "stream",
  "zlib",
  "vm"
];

/**
 * Collects all runtime JavaScript files: root entrypoints + src/**\/*.js.
 */
function collectRuntimeJsFiles(repoRoot) {
  const files = [];
  const missing = [];

  for (const rel of REQUIRED_RUNTIME_ROOT_FILES) {
    const abs = path.join(repoRoot, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      files.push({ relPath: rel, absPath: abs });
    } else {
      missing.push(rel);
    }
  }

  const srcDir = path.join(repoRoot, "src");
  if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) {
    missing.push("src/");
  } else {
    walkDir(srcDir, (absPath) => {
      if (path.extname(absPath) === ".js") {
        const relPath = path.relative(repoRoot, absPath).split(path.sep).join("/");
        files.push({ relPath, absPath });
      }
    });
  }

  files.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return { files, missing };
}

function walkDir(dir, onFile) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name.startsWith(".")) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkDir(full, onFile);
    } else if (entry.isFile()) {
      onFile(full);
    }
  }
}

/**
 * Strips comments, single/double-quoted string contents, regex literal contents,
 * and static text in template literals (while preserving ${...} expressions)
 * and preserving exact line breaks so line numbers remain accurate.
 */
function stripCodeForStaticCheck(source) {
  const code = String(source || "");
  const out = [];
  const len = code.length;
  let i = 0;
  let lastSignificantToken = "";
  let lastWord = "";

  const regexPrevTokens = new Set([
    "",
    "(",
    "[",
    "{",
    ",",
    ";",
    ":",
    "=",
    "!",
    "&",
    "|",
    "?",
    "+",
    "-",
    "*",
    "%",
    "^",
    "~",
    "<",
    ">",
    "\n"
  ]);
  const regexPrevWords = new Set([
    "return",
    "throw",
    "case",
    "delete",
    "void",
    "typeof",
    "instanceof",
    "in",
    "of",
    "new",
    "else",
    "do"
  ]);

  function pushPreservingNewlines(text, replacementChar) {
    for (let k = 0; k < text.length; k += 1) {
      out.push(text[k] === "\n" ? "\n" : replacementChar || " ");
    }
  }

  function scanTemplateExpression() {
    let braceDepth = 1;
    let exprStart = i;
    while (i < len && braceDepth > 0) {
      const ch = code[i];
      if (ch === "{") {
        braceDepth += 1;
        i += 1;
      } else if (ch === "}") {
        braceDepth -= 1;
        if (braceDepth === 0) {
          const inner = code.slice(exprStart, i);
          out.push(stripCodeForStaticCheck(inner));
          out.push(" ");
          i += 1;
          return;
        }
        i += 1;
      } else if (ch === "'" || ch === '"') {
        const quote = ch;
        i += 1;
        while (i < len) {
          if (code[i] === "\\") {
            i += 2;
          } else if (code[i] === quote) {
            i += 1;
            break;
          } else {
            i += 1;
          }
        }
      } else if (ch === "`") {
        i += 1;
        while (i < len) {
          if (code[i] === "\\") {
            i += 2;
          } else if (code[i] === "$" && code[i + 1] === "{") {
            i += 2;
            let nested = 1;
            while (i < len && nested > 0) {
              if (code[i] === "{") nested += 1;
              else if (code[i] === "}") nested -= 1;
              i += 1;
            }
          } else if (code[i] === "`") {
            i += 1;
            break;
          } else {
            i += 1;
          }
        }
      } else if (ch === "/" && code[i + 1] === "/") {
        while (i < len && code[i] !== "\n") i += 1;
      } else if (ch === "/" && code[i + 1] === "*") {
        i += 2;
        while (i < len && !(code[i] === "*" && code[i + 1] === "/")) i += 1;
        i += 2;
      } else {
        i += 1;
      }
    }
    if (braceDepth > 0) {
      out.push(stripCodeForStaticCheck(code.slice(exprStart)));
    }
  }

  while (i < len) {
    const ch = code[i];

    // Line comment
    if (ch === "/" && code[i + 1] === "/") {
      const start = i;
      i += 2;
      while (i < len && code[i] !== "\n") {
        i += 1;
      }
      pushPreservingNewlines(code.slice(start, i), " ");
      continue;
    }

    // Block comment
    if (ch === "/" && code[i + 1] === "*") {
      const start = i;
      i += 2;
      while (i < len && !(code[i] === "*" && code[i + 1] === "/")) {
        i += 1;
      }
      if (i < len) {
        i += 2;
      }
      pushPreservingNewlines(code.slice(start, i), " ");
      continue;
    }

    // Single or double-quoted string literal: preserve quotes, blank interior
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out.push(quote);
      i += 1;
      while (i < len) {
        const c = code[i];
        if (c === "\\") {
          const seq = code.slice(i, Math.min(i + 2, len));
          pushPreservingNewlines(seq, " ");
          i += seq.length;
        } else if (c === quote) {
          out.push(quote);
          i += 1;
          break;
        } else {
          out.push(c === "\n" ? "\n" : " ");
          i += 1;
        }
      }
      lastSignificantToken = quote;
      lastWord = "";
      continue;
    }

    // Template literal: blank static parts, preserve ${...} expressions
    if (ch === "`") {
      out.push('"');
      i += 1;
      while (i < len) {
        const c = code[i];
        if (c === "\\") {
          const seq = code.slice(i, Math.min(i + 2, len));
          pushPreservingNewlines(seq, " ");
          i += seq.length;
        } else if (c === "$" && code[i + 1] === "{") {
          out.push('"');
          out.push(" ");
          out.push(" ");
          i += 2;
          scanTemplateExpression();
          out.push('"');
        } else if (c === "`") {
          out.push('"');
          i += 1;
          break;
        } else {
          out.push(c === "\n" ? "\n" : " ");
          i += 1;
        }
      }
      lastSignificantToken = "`";
      lastWord = "";
      continue;
    }

    // Possible regex literal
    if (
      ch === "/" &&
      (regexPrevTokens.has(lastSignificantToken) || regexPrevWords.has(lastWord))
    ) {
      out.push("/");
      i += 1;
      let inClass = false;
      while (i < len) {
        const c = code[i];
        if (c === "\\") {
          const seq = code.slice(i, Math.min(i + 2, len));
          pushPreservingNewlines(seq, " ");
          i += seq.length;
        } else if (c === "[") {
          inClass = true;
          out.push(" ");
          i += 1;
        } else if (c === "]") {
          inClass = false;
          out.push(" ");
          i += 1;
        } else if (c === "/" && !inClass) {
          out.push("/");
          i += 1;
          while (i < len && /[a-zA-Z]/.test(code[i])) {
            out.push(code[i]);
            i += 1;
          }
          break;
        } else if (c === "\n") {
          out.push("\n");
          i += 1;
          break;
        } else {
          out.push(" ");
          i += 1;
        }
      }
      lastSignificantToken = "/";
      lastWord = "";
      continue;
    }

    // Identifier / keyword tracking for regex disambiguation
    if (/[a-zA-Z_$]/.test(ch)) {
      const start = i;
      while (i < len && /[a-zA-Z0-9_$]/.test(code[i])) {
        i += 1;
      }
      const word = code.slice(start, i);
      out.push(word);
      lastWord = word;
      lastSignificantToken = word;
      continue;
    }

    if (/\s/.test(ch)) {
      out.push(ch);
      if (ch === "\n") {
        if (lastSignificantToken !== "." && lastSignificantToken !== "(" && lastSignificantToken !== "[") {
          lastSignificantToken = "\n";
        }
      }
      i += 1;
      continue;
    }

    out.push(ch);
    lastSignificantToken = ch;
    lastWord = "";
    i += 1;
  }

  return out.join("");
}

function getLineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === "\n") {
      line += 1;
    }
  }
  return line;
}

function findPatternViolations(source, rule) {
  const results = [];
  const flags = rule.regex.flags.includes("g") ? rule.regex.flags : rule.regex.flags + "g";
  const re = new RegExp(rule.regex.source, flags);
  let match;
  while ((match = re.exec(source)) !== null) {
    results.push({
      rule: rule.id,
      message: rule.message,
      line: getLineNumberAt(source, match.index),
      snippet: match[0].trim()
    });
    if (match.index === re.lastIndex) {
      re.lastIndex += 1;
    }
  }
  return results;
}

/**
 * Checks a single JS file string for Node vm syntax validity, Rhino syntax hazards,
 * forbidden runtime APIs, and hardcoded API key literals.
 */
function checkSourceContent(relPath, rawCode) {
  const code = String(rawCode || "");
  const violations = [];

  // 1. JavaScript parse check via vm.Script (CommonJS wrapper)
  try {
    new vm.Script(
      "(function(exports, require, module, __filename, __dirname){\n" + code + "\n})",
      { filename: relPath }
    );
  } catch (syntaxErr) {
    violations.push({
      file: relPath,
      rule: "SYNTAX_ERROR",
      line: syntaxErr && typeof syntaxErr.lineNumber === "number" ? syntaxErr.lineNumber : 1,
      message: `JavaScript syntax error: ${syntaxErr.message}`
    });
  }

  // 2. Hardcoded Gemini API key check against raw file
  const apiKeyRegex = /AIza[0-9A-Za-z_-]{20,}/g;
  let keyMatch;
  while ((keyMatch = apiKeyRegex.exec(code)) !== null) {
    violations.push({
      file: relPath,
      rule: "HARDCODED_API_KEY",
      line: getLineNumberAt(code, keyMatch.index),
      message: "Potential hardcoded Gemini API key literal found"
    });
  }

  // 3. Forbidden Node built-in require() check against raw code with comments stripped
  const codeWithoutComments = code
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:\\])\/\/[^\n]*/g, (m, prefix) => prefix + " ".repeat(m.length - prefix.length));

  const nodeRequireRegex = new RegExp(
    `require\\s*\\(\\s*["'](?:node:)?(?:${FORBIDDEN_NODE_BUILTINS.join("|")})["']\\s*\\)`,
    "g"
  );
  let reqMatch;
  while ((reqMatch = nodeRequireRegex.exec(codeWithoutComments)) !== null) {
    violations.push({
      file: relPath,
      rule: "FORBIDDEN_NODE_BUILTIN",
      line: getLineNumberAt(codeWithoutComments, reqMatch.index),
      message: `Forbidden Node.js built-in module in AutoJs6 runtime: ${reqMatch[0]}`
    });
  }

  // 4. Stripped-code checks for Rhino-incompatible syntax and forbidden globals/APIs
  const stripped = stripCodeForStaticCheck(code);

  const rules = [
    {
      id: "RHINO_OPTIONAL_CHAINING",
      regex: /(?<![0-9])\?\.(?![0-9])/g,
      message: "Optional chaining (?.) is not supported in target AutoJs6 Rhino engine"
    },
    {
      id: "RHINO_NULLISH_COALESCING",
      regex: /\?\?(?!=)/g,
      message: "Nullish coalescing (??) is not supported in target AutoJs6 Rhino engine"
    },
    {
      id: "RHINO_LOGICAL_ASSIGNMENT",
      regex: /(?:&&|\|\||\?\?)=/g,
      message: "Logical assignment operators (&&=, ||=, ??=) are not supported in Rhino"
    },
    {
      id: "RHINO_ASYNC_FUNCTION",
      regex: /\basync\s+(?:function\b|\([^)]*\)\s*=>|[a-zA-Z_$][a-zA-Z0-9_$]*\s*=>)/g,
      message: "async functions are not supported in AutoJs6 Rhino engine"
    },
    {
      id: "RHINO_AWAIT",
      regex: /\bawait\b/g,
      message: "await keyword is not supported in AutoJs6 Rhino engine"
    },
    {
      id: "ESM_SYNTAX",
      regex: /^\s*(?:import|export)\s+(?:[\w*{]|\bdefault\b)/gm,
      message: "ES Module import/export is forbidden; use CommonJS require/module.exports"
    },
    {
      id: "FORBIDDEN_EVAL",
      regex: /(?<![.\w$])eval\s*\(/g,
      message: "eval() is forbidden by security rules (AGENTS.md)"
    },
    {
      id: "FORBIDDEN_NEW_FUNCTION",
      regex: /\bnew\s+Function\s*\(/g,
      message: "new Function() is forbidden by security rules (AGENTS.md)"
    },
    {
      id: "FORBIDDEN_FETCH",
      regex: /(?<![.\w$])fetch\s*\(/g,
      message: "Browser fetch() is unavailable in AutoJs6; use OkHttp3 transport"
    },
    {
      id: "FORBIDDEN_BROWSER_DOM",
      regex: /(?<![.\w$])(?:window|document)\./g,
      message: "Browser window/document globals are unavailable in AutoJs6"
    }
  ];

  for (const rule of rules) {
    const found = findPatternViolations(stripped, rule);
    for (const item of found) {
      violations.push({
        file: relPath,
        rule: item.rule,
        line: item.line,
        message: item.message
      });
    }
  }

  return violations;
}

/**
 * Validates project.json manifest format and required fields.
 */
function validateProjectManifest(manifestObj) {
  const errors = [];
  if (!manifestObj || typeof manifestObj !== "object" || Array.isArray(manifestObj)) {
    return ["project.json must be a JSON object"];
  }
  if (manifestObj.main !== "main.js") {
    errors.push('project.json "main" must equal "main.js"');
  }
  if (typeof manifestObj.name !== "string" || !manifestObj.name.trim()) {
    errors.push('project.json "name" must be a non-empty string');
  }
  if (
    manifestObj.versionName !== undefined &&
    (typeof manifestObj.versionName !== "string" || !/^\d+\.\d+\.\d+$/.test(manifestObj.versionName))
  ) {
    errors.push('project.json "versionName" must match SemVer X.Y.Z');
  }
  if (
    manifestObj.versionCode !== undefined &&
    (typeof manifestObj.versionCode !== "number" ||
      !Number.isInteger(manifestObj.versionCode) ||
      manifestObj.versionCode < 1)
  ) {
    errors.push('project.json "versionCode" must be a positive integer');
  }
  return errors;
}

function runCompatCheck(repoRoot) {
  const root = path.resolve(repoRoot || process.cwd());
  const violations = [];

  // Validate project.json
  const projectPath = path.join(root, "project.json");
  if (!fs.existsSync(projectPath)) {
    violations.push({
      file: "project.json",
      rule: "MISSING_PROJECT_JSON",
      line: 1,
      message: "project.json does not exist at repository root"
    });
  } else {
    try {
      const parsed = JSON.parse(fs.readFileSync(projectPath, "utf8"));
      const manifestErrors = validateProjectManifest(parsed);
      for (const msg of manifestErrors) {
        violations.push({
          file: "project.json",
          rule: "INVALID_PROJECT_JSON",
          line: 1,
          message: msg
        });
      }
    } catch (parseErr) {
      violations.push({
        file: "project.json",
        rule: "INVALID_JSON",
        line: 1,
        message: `Failed to parse project.json: ${parseErr.message}`
      });
    }
  }

  const collected = collectRuntimeJsFiles(root);
  for (const missingPath of collected.missing) {
    violations.push({
      file: missingPath,
      rule: "MISSING_RUNTIME_FILE",
      line: 1,
      message: `Required runtime entrypoint/directory is missing: ${missingPath}`
    });
  }

  for (const fileInfo of collected.files) {
    const content = fs.readFileSync(fileInfo.absPath, "utf8");
    const fileViolations = checkSourceContent(fileInfo.relPath, content);
    for (const v of fileViolations) {
      violations.push(v);
    }
  }

  return {
    ok: violations.length === 0,
    checkedFiles: collected.files.map((f) => f.relPath),
    violations
  };
}

function main() {
  const args = process.argv.slice(2);
  let repoRoot = process.cwd();
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--root" && args[i + 1]) {
      repoRoot = path.resolve(args[i + 1]);
      i += 1;
    }
  }

  const report = runCompatCheck(repoRoot);
  if (!report.ok) {
    console.error(`[check_rhino_compat] FAILED with ${report.violations.length} violation(s):`);
    for (const v of report.violations) {
      console.error(`  - ${v.file}:${v.line} [${v.rule}] ${v.message}`);
    }
    process.exit(1);
  }

  console.log(
    `[check_rhino_compat] PASS (${report.checkedFiles.length} runtime JS files + project.json verified)`
  );
}

if (require.main === module) {
  main();
}

module.exports = {
  REQUIRED_RUNTIME_ROOT_FILES,
  FORBIDDEN_NODE_BUILTINS,
  collectRuntimeJsFiles,
  stripCodeForStaticCheck,
  checkSourceContent,
  validateProjectManifest,
  runCompatCheck
};

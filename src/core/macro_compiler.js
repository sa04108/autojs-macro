"use strict";

/**
 * Macro Compiler
 * - Converts a successful AI exploration trace into a reusable, parameterized Macro JSON (schemaVersion: 1).
 * - Strictly removes all volatile nodeIndex references and normalizes selectors
 *   from resolvedNodeSnapshot (priority: id -> text -> desc -> className).
 * - Guarantees compiled output passes schemas.validateMacroDefinition().
 */

const schemas = require("../ai/schemas");

function CompileError(code, message, details) {
  const err = new Error(message || code);
  err.name = "CompileError";
  err.code = code || "COMPILE_ERROR";
  if (details !== undefined) {
    err.details = details;
  }
  return err;
}

function deepClone(val) {
  if (val === null || val === undefined || typeof val !== "object") {
    return val;
  }
  if (Array.isArray(val)) {
    const arr = [];
    for (let i = 0; i < val.length; i += 1) {
      arr.push(deepClone(val[i]));
    }
    return arr;
  }
  const out = {};
  const keys = Object.keys(val);
  for (let j = 0; j < keys.length; j += 1) {
    out[keys[j]] = deepClone(val[keys[j]]);
  }
  return out;
}

function stripVolatileNodeIndex(obj) {
  if (obj === null || obj === undefined || typeof obj !== "object") {
    return obj;
  }
  if (Array.isArray(obj)) {
    const arr = [];
    for (let i = 0; i < obj.length; i += 1) {
      arr.push(stripVolatileNodeIndex(obj[i]));
    }
    return arr;
  }
  const out = {};
  const keys = Object.keys(obj);
  for (let j = 0; j < keys.length; j += 1) {
    const k = keys[j];
    if (k === "nodeIndex") {
      continue;
    }
    out[k] = stripVolatileNodeIndex(obj[k]);
  }
  return out;
}

function hasStableIdentity(sel) {
  if (!sel || typeof sel !== "object") {
    return false;
  }
  return Boolean(
    (typeof sel.id === "string" && sel.id.trim()) ||
      (typeof sel.text === "string" && sel.text.trim()) ||
      (typeof sel.textContains === "string" && sel.textContains.trim()) ||
      (typeof sel.desc === "string" && sel.desc.trim()) ||
      (typeof sel.descContains === "string" && sel.descContains.trim()) ||
      (typeof sel.className === "string" && sel.className.trim()) ||
      (Array.isArray(sel.bounds) && sel.bounds.length >= 4)
  );
}

function normalizeSelectorFromSnapshot(selector, snapshot) {
  const cleaned = stripVolatileNodeIndex(selector || {});

  if (hasStableIdentity(cleaned)) {
    return cleaned;
  }

  const snap = snapshot && typeof snapshot === "object" ? snapshot : null;
  if (!snap) {
    throw CompileError(
      "UNSTABLE_SELECTOR",
      "Cannot compile volatile selector without resolvedNodeSnapshot"
    );
  }

  // Strict priority: id -> text -> desc -> className
  if (typeof snap.id === "string" && snap.id.trim()) {
    cleaned.id = snap.id.trim();
  } else if (typeof snap.text === "string" && snap.text.trim()) {
    cleaned.text = snap.text.trim();
  } else if (typeof snap.desc === "string" && snap.desc.trim()) {
    cleaned.desc = snap.desc.trim();
  } else if (typeof snap.className === "string" && snap.className.trim()) {
    cleaned.className = snap.className.trim();
    if (snap.clickable) {
      cleaned.clickable = true;
    }
    if (snap.editable) {
      cleaned.editable = true;
    }
    if (snap.scrollable) {
      cleaned.scrollable = true;
    }
  }

  if (!hasStableIdentity(cleaned)) {
    throw CompileError(
      "UNSTABLE_SELECTOR",
      "Unable to derive any stable selector attribute from resolvedNodeSnapshot",
      { snapshot: snap }
    );
  }

  return cleaned;
}

function extractTemplateParamNames(obj) {
  const found = {};
  const list = [];

  function scan(val) {
    if (typeof val === "string") {
      const re = /\{\{\s*([a-zA-Z0-9_-]+)(?:\.[a-zA-Z0-9_.-]+)?\s*\}\}/g;
      let match = re.exec(val);
      while (match) {
        const rootName = match[1];
        if (!found[rootName]) {
          found[rootName] = true;
          list.push(rootName);
        }
        match = re.exec(val);
      }
      return;
    }
    if (Array.isArray(val)) {
      for (let i = 0; i < val.length; i += 1) {
        scan(val[i]);
      }
      return;
    }
    if (val && typeof val === "object") {
      const keys = Object.keys(val);
      for (let j = 0; j < keys.length; j += 1) {
        scan(val[keys[j]]);
      }
    }
  }

  scan(obj);
  return list;
}

function applyParamRulesToValue(val, rules) {
  if (!Array.isArray(rules) || rules.length === 0) {
    return val;
  }

  if (typeof val === "string" || typeof val === "number") {
    const strVal = String(val);
    for (let i = 0; i < rules.length; i += 1) {
      const rule = rules[i];
      if (!rule || !rule.paramName || rule.matchValue === undefined || rule.matchValue === null) {
        continue;
      }
      const matchStr = String(rule.matchValue);
      if (!matchStr) {
        continue;
      }
      if (strVal === matchStr) {
        return `{{${rule.paramName}}}`;
      }
      if (typeof val === "string" && strVal.indexOf(matchStr) !== -1) {
        return strVal.split(matchStr).join(`{{${rule.paramName}}}`);
      }
    }
    return val;
  }

  if (Array.isArray(val)) {
    const arr = [];
    for (let j = 0; j < val.length; j += 1) {
      arr.push(applyParamRulesToValue(val[j], rules));
    }
    return arr;
  }

  if (val && typeof val === "object") {
    const out = {};
    const keys = Object.keys(val);
    for (let k = 0; k < keys.length; k += 1) {
      const key = keys[k];
      out[key] = applyParamRulesToValue(val[key], rules);
    }
    return out;
  }

  return val;
}

function defaultOnFailureForAction(actionType, fallbackPolicy) {
  if (
    actionType === "compute" ||
    actionType === "confirm_user" ||
    actionType === "ask_user" ||
    actionType === "finish"
  ) {
    return "abort";
  }
  return fallbackPolicy || "ai_heal";
}

function generateDefaultMacroId(nowMs) {
  return `macro_${nowMs}`;
}

function compileTraceToMacro(options) {
  const opts = options || {};
  const trace = Array.isArray(opts.trace) ? opts.trace : [];
  const paramRules = Array.isArray(opts.paramRules) ? opts.paramRules : [];
  const defaultTimeoutMs =
    typeof opts.defaultTimeoutMs === "number" && opts.defaultTimeoutMs > 0
      ? opts.defaultTimeoutMs
      : 8000;
  const defaultRetryPolicy = opts.defaultRetryPolicy || { maxRetries: 2, delayMs: 500 };
  const nowMs = typeof opts.now === "number" ? opts.now : Date.now();

  const steps = [];
  const saveAsVars = {};
  const declaredParamsMap = {};
  const paramsList = [];
  let inferredPackage = opts.targetPackage ? String(opts.targetPackage).trim() : "";

  function registerParam(def) {
    if (!def || !def.name) {
      return;
    }
    const name = String(def.name).trim();
    if (!name || declaredParamsMap[name]) {
      return;
    }
    declaredParamsMap[name] = true;
    const paramEntry = {
      name: name,
      type: def.type || "string",
      required: def.required !== undefined ? Boolean(def.required) : true
    };
    if (def.default !== undefined) {
      paramEntry.default = def.default;
    }
    paramsList.push(paramEntry);
  }

  // Register explicit paramRules first
  for (let r = 0; r < paramRules.length; r += 1) {
    const rule = paramRules[r];
    if (rule && rule.paramName) {
      registerParam({
        name: rule.paramName,
        type: rule.type || "string",
        required: rule.required !== undefined ? rule.required : true,
        default: rule.default
      });
    }
  }

  for (let i = 0; i < trace.length; i += 1) {
    const entry = trace[i];
    if (!entry || entry.ok === false || !entry.action || typeof entry.action !== "object") {
      continue;
    }

    if (!inferredPackage && typeof entry.packageName === "string" && entry.packageName.trim()) {
      inferredPackage = entry.packageName.trim();
    }

    let step = deepClone(entry.action);
    schemas.normalizeActionJsonFields(step);

    // One-time recording disambiguation (clarify_once) should not re-prompt on replay
    if (
      opts.omitClarifyOnce !== false &&
      step.type === "ask_user" &&
      step.askPurpose === "clarify_once"
    ) {
      continue;
    }

    // Normalize primary selector from resolvedNodeSnapshot
    if (step.selector !== undefined) {
      step.selector = normalizeSelectorFromSnapshot(step.selector, entry.resolvedNodeSnapshot);
    }

    // Strip any remaining volatile nodeIndex across nested fields
    step = stripVolatileNodeIndex(step);

    // Apply parameterization rules
    if (paramRules.length > 0) {
      step = applyParamRulesToValue(step, paramRules);
    }

    // Track variables produced at runtime via saveAs or ask_user
    if (typeof step.saveAs === "string" && step.saveAs.trim()) {
      saveAsVars[step.saveAs.trim()] = true;
    }
    if (step.type === "ask_user" && Array.isArray(step.fields)) {
      for (let f = 0; f < step.fields.length; f += 1) {
        const fld = step.fields[f];
        const fName = typeof fld === "string" ? fld : fld && fld.name;
        if (fName) {
          saveAsVars[fName] = true;
        }
      }
    }

    // Attach standard replay control metadata
    if (step.timeoutMs === undefined) {
      step.timeoutMs = defaultTimeoutMs;
    }
    if (step.retryPolicy === undefined) {
      step.retryPolicy = {
        maxRetries: defaultRetryPolicy.maxRetries,
        delayMs: defaultRetryPolicy.delayMs
      };
    }
    if (step.onFailure === undefined) {
      step.onFailure = defaultOnFailureForAction(step.type, opts.defaultOnFailure);
    }

    steps.push(step);
  }

  if (steps.length === 0) {
    throw CompileError("EMPTY_TRACE", "No successful steps available to compile into a macro");
  }

  // Register any {{param}} referenced in steps that is not produced by runtime saveAs
  const referencedParams = extractTemplateParamNames(steps);
  for (let p = 0; p < referencedParams.length; p += 1) {
    const pName = referencedParams[p];
    if (!saveAsVars[pName]) {
      registerParam({ name: pName, type: "string", required: true });
    }
  }

  const macro = {
    schemaVersion: schemas.MACRO_SCHEMA_VERSION,
    id: opts.id ? String(opts.id).trim() : generateDefaultMacroId(nowMs),
    name: opts.name ? String(opts.name).trim() : "저장된 매크로",
    targetPackage: inferredPackage,
    createdAt: new Date(nowMs).toISOString(),
    params: paramsList,
    steps: steps
  };

  const validation = schemas.validateMacroDefinition(macro);
  if (!validation.valid) {
    throw CompileError(
      "INVALID_COMPILED_MACRO",
      `Compiled macro failed schema validation: ${validation.errors.join("; ")}`,
      { errors: validation.errors }
    );
  }

  return macro;
}

module.exports = {
  CompileError: CompileError,
  normalizeSelectorFromSnapshot: normalizeSelectorFromSnapshot,
  stripVolatileNodeIndex: stripVolatileNodeIndex,
  extractTemplateParamNames: extractTemplateParamNames,
  compileTraceToMacro: compileTraceToMacro
};

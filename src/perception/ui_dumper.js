"use strict";

/**
 * UI Tree Dumper & Compressor
 * - Excludes self-package overlay windows and Android System UI / IME packages
 * - Normalizes both AutoJs6 UiObject (method-based) and plain JS test nodes
 * - Compresses redundant wrapper layouts while preserving Row/group hierarchy
 * - Assigns 1-based nodeIndex and [left, top, right, bottom] bounds
 * - Masks PII patterns (RRN, card, phone, bank account) before external use
 * - Computes deterministic pure-JS FNV-1a structure hash
 */

const SYSTEM_UI_PACKAGES = [
  "com.android.systemui",
  "com.google.android.inputmethod.latin",
  "com.samsung.android.honeyboard",
  "com.sec.android.inputmethod",
  "com.android.inputmethod.latin",
  "com.lge.ime",
  "com.naver.android.nboard"
];

function maskPiiText(input) {
  if (typeof input !== "string" || !input) {
    return input;
  }

  let text = input;

  // Korean Resident Registration Number (e.g. 900101-1234567)
  text = text.replace(/\b\d{6}[-\s]?[1-4]\d{6}\b/g, "[MASKED_RRN]");

  // Card numbers (16 digits with hyphens/spaces or continuous)
  text = text.replace(/\b(?:\d{4}[-\s]){3}\d{4}\b/g, "[MASKED_CARD]");
  text = text.replace(/\b\d{16}\b/g, "[MASKED_CARD]");

  // Korean mobile phone numbers (010-1234-5678, 01012345678)
  text = text.replace(/\b01[016789][-.\s]?\d{3,4}[-.\s]?\d{4}\b/g, "[MASKED_PHONE]");

  // Bank account numbers (hyphenated 3-4 segments or 11-15 consecutive digits)
  text = text.replace(/\b\d{3,4}-\d{2,6}-\d{4,6}(?:-\d{1,3})?\b/g, "[MASKED_ACCOUNT]");
  text = text.replace(/\b\d{11,15}\b/g, "[MASKED_ACCOUNT]");

  return text;
}

function isSystemUiPackage(packageName) {
  if (!packageName) {
    return false;
  }
  const normalized = String(packageName).trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  for (let i = 0; i < SYSTEM_UI_PACKAGES.length; i += 1) {
    if (SYSTEM_UI_PACKAGES[i] === normalized) {
      return true;
    }
  }
  return normalized.indexOf("systemui") !== -1;
}

function readProp(rawNode, propNames) {
  if (!rawNode || typeof rawNode !== "object") {
    return undefined;
  }
  const names = Array.isArray(propNames) ? propNames : Array.prototype.slice.call(arguments, 1);
  for (let i = 0; i < names.length; i += 1) {
    const name = names[i];
    if (!name) {
      continue;
    }
    try {
      if (typeof rawNode[name] === "function") {
        const val = rawNode[name]();
        if (val !== undefined && val !== null) {
          return val;
        }
      } else if (rawNode[name] !== undefined && rawNode[name] !== null) {
        return rawNode[name];
      }
    } catch (err) {
      // Try next candidate property/method
    }
  }
  return undefined;
}

function normalizeBounds(rawBounds) {
  if (!rawBounds) {
    return [0, 0, 0, 0];
  }
  if (Array.isArray(rawBounds) && rawBounds.length >= 4) {
    return [
      Number(rawBounds[0]) || 0,
      Number(rawBounds[1]) || 0,
      Number(rawBounds[2]) || 0,
      Number(rawBounds[3]) || 0
    ];
  }
  if (typeof rawBounds === "object") {
    return [
      Number(rawBounds.left) || 0,
      Number(rawBounds.top) || 0,
      Number(rawBounds.right) || 0,
      Number(rawBounds.bottom) || 0
    ];
  }
  return [0, 0, 0, 0];
}

function readBounds(rawNode) {
  const direct = readProp(rawNode, ["bounds"]);
  if (direct !== undefined && direct !== null) {
    return normalizeBounds(direct);
  }
  if (rawNode && typeof rawNode.getBoundsInScreen === "function") {
    try {
      const rect =
        typeof android !== "undefined" && android.graphics && android.graphics.Rect
          ? new android.graphics.Rect()
          : { left: 0, top: 0, right: 0, bottom: 0 };
      rawNode.getBoundsInScreen(rect);
      return normalizeBounds(rect);
    } catch (err) {
      return [0, 0, 0, 0];
    }
  }
  return [0, 0, 0, 0];
}

function normalizeRawNode(rawNode, depth) {
  if (!rawNode || typeof rawNode !== "object") {
    return null;
  }

  const currentDepth = typeof depth === "number" ? depth : 0;
  if (currentDepth > 64) {
    return null;
  }

  const rawText = readProp(rawNode, ["text", "getText"]);
  const rawDesc = readProp(rawNode, ["desc", "contentDescription", "getContentDescription"]);
  const rawId = readProp(rawNode, ["id", "resourceId", "getViewIdResourceName"]);
  const rawClassName = readProp(rawNode, ["className", "getClassName"]);
  const rawPackageName = readProp(rawNode, ["packageName", "getPackageName"]);
  const rawVisible = readProp(rawNode, ["visibleToUser", "isVisibleToUser"]);
  const rawEnabled = readProp(rawNode, ["enabled", "isEnabled"]);

  const node = {
    text: rawText !== undefined && rawText !== null ? String(rawText) : "",
    desc: rawDesc !== undefined && rawDesc !== null ? String(rawDesc) : "",
    id: rawId !== undefined && rawId !== null ? String(rawId) : "",
    className: rawClassName !== undefined && rawClassName !== null ? String(rawClassName) : "",
    packageName: rawPackageName !== undefined && rawPackageName !== null ? String(rawPackageName) : "",
    clickable: Boolean(readProp(rawNode, ["clickable", "isClickable"])),
    editable: Boolean(readProp(rawNode, ["editable", "isEditable"])),
    scrollable: Boolean(readProp(rawNode, ["scrollable", "isScrollable"])),
    checkable: Boolean(readProp(rawNode, ["checkable", "isCheckable"])),
    checked: Boolean(readProp(rawNode, ["checked", "isChecked"])),
    enabled: rawEnabled === undefined ? true : Boolean(rawEnabled),
    visibleToUser: rawVisible === undefined ? true : Boolean(rawVisible),
    bounds: readBounds(rawNode),
    children: [],
    _raw: rawNode
  };

  if (typeof rawNode.childCount === "function" && typeof rawNode.child === "function") {
    let count = 0;
    try {
      count = Number(rawNode.childCount()) || 0;
    } catch (err) {
      count = 0;
    }
    for (let i = 0; i < count; i += 1) {
      let childRaw = null;
      try {
        childRaw = rawNode.child(i);
      } catch (err2) {
        childRaw = null;
      }
      const normalizedChild = normalizeRawNode(childRaw, currentDepth + 1);
      if (normalizedChild) {
        node.children.push(normalizedChild);
      }
    }
  } else if (typeof rawNode.getChildCount === "function" && typeof rawNode.getChild === "function") {
    let nativeCount = 0;
    try {
      nativeCount = Number(rawNode.getChildCount()) || 0;
    } catch (err3) {
      nativeCount = 0;
    }
    for (let k = 0; k < nativeCount; k += 1) {
      let nativeChild = null;
      try {
        nativeChild = rawNode.getChild(k);
      } catch (err4) {
        nativeChild = null;
      }
      const normalizedNativeChild = normalizeRawNode(nativeChild, currentDepth + 1);
      if (normalizedNativeChild) {
        node.children.push(normalizedNativeChild);
      }
    }
  } else if (Array.isArray(rawNode.children)) {
    for (let j = 0; j < rawNode.children.length; j += 1) {
      const normalizedChild = normalizeRawNode(rawNode.children[j], currentDepth + 1);
      if (normalizedChild) {
        node.children.push(normalizedChild);
      }
    }
  }

  return node;
}

function isMeaningfulNode(node) {
  if (!node || typeof node !== "object") {
    return false;
  }
  const hasText = typeof node.text === "string" && node.text.trim().length > 0;
  const hasDesc = typeof node.desc === "string" && node.desc.trim().length > 0;
  const hasId = typeof node.id === "string" && node.id.trim().length > 0;
  return Boolean(
    hasText ||
      hasDesc ||
      hasId ||
      node.clickable ||
      node.editable ||
      node.scrollable ||
      node.checkable
  );
}

function isProgressIndicator(node) {
  if (!node || typeof node !== "object") {
    return false;
  }
  if (node.visibleToUser === false) {
    return false;
  }
  const cls = String(node.className || "").toLowerCase();
  const id = String(node.id || "").toLowerCase();
  const desc = String(node.desc || "").toLowerCase();

  if (
    cls.indexOf("progressbar") !== -1 ||
    cls.indexOf("progressindicator") !== -1 ||
    cls.indexOf("loadingview") !== -1
  ) {
    return true;
  }
  if (
    id.indexOf("progress_bar") !== -1 ||
    id.indexOf("progressbar") !== -1 ||
    id.indexOf("loading_indicator") !== -1 ||
    id.indexOf("loading_spinner") !== -1
  ) {
    return true;
  }
  if (desc === "loading" || desc === "로딩 중" || desc === "불러오는 중") {
    return true;
  }
  return false;
}

function fnv1a32Hex(str) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    // 32-bit FNV prime multiplication: hash * 16777619 (safe in JS IEEE-754)
    hash = (hash + ((hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24))) >>> 0;
  }
  const hex = hash.toString(16);
  return ("00000000" + hex).slice(-8);
}

function computeStructureHash(nodes, meta) {
  const list = Array.isArray(nodes) ? nodes : [];
  const info = meta || {};
  const parts = [];

  parts.push(`pkg:${info.packageName || ""}`);
  parts.push(`count:${list.length}`);

  for (let i = 0; i < list.length; i += 1) {
    const n = list[i];
    if (!n) {
      continue;
    }
    const b = Array.isArray(n.bounds) ? n.bounds : [0, 0, 0, 0];
    const flags = [
      n.clickable ? "c" : "",
      n.editable ? "e" : "",
      n.scrollable ? "s" : "",
      n.checkable ? "k" : "",
      n.checked ? "v" : "",
      n.enabled === false ? "d" : ""
    ].join("");

    parts.push(
      `${n.id || ""}|${n.text || ""}|${n.desc || ""}|${n.className || ""}|${flags}|${b[0]},${b[1]},${b[2]},${b[3]}`
    );
  }

  return fnv1a32Hex(parts.join("\n"));
}

function unwrapWindowRoot(item) {
  if (!item || typeof item !== "object") {
    return null;
  }
  if (typeof item.getRoot === "function") {
    try {
      return item.getRoot();
    } catch (err) {
      return null;
    }
  }
  if (typeof item.root === "function") {
    try {
      return item.root();
    } catch (err2) {
      return null;
    }
  }
  if (item.root && typeof item.root === "object") {
    return item.root;
  }
  return item;
}

function simplifyClassName(className) {
  if (!className) {
    return "";
  }
  const idx = className.lastIndexOf(".");
  return idx !== -1 ? className.slice(idx + 1) : className;
}

function compressTree(rootInput, options) {
  const opts = options || {};
  const selfPackage = opts.selfPackage ? String(opts.selfPackage).trim().toLowerCase() : "";
  const maskPii = opts.maskPii !== undefined ? Boolean(opts.maskPii) : true;
  const maxNodes = typeof opts.maxNodes === "number" && opts.maxNodes > 0 ? opts.maxNodes : 200;
  const includeInvisible = Boolean(opts.includeInvisible);

  const rawRoots = Array.isArray(rootInput) ? rootInput : rootInput ? [rootInput] : [];
  const nodes = [];
  const rawNodeMap = {};
  const compressedRoots = [];

  let nextIndex = 1;
  let hasLoadingIndicator = false;
  let primaryPackage = "";
  const stats = {
    totalRawNodes: 0,
    meaningfulNodes: 0,
    excludedWindows: 0,
    excludedSystemNodes: 0,
    truncated: false
  };

  function isExcludedPackage(pkg) {
    if (!pkg) {
      return false;
    }
    const lower = String(pkg).trim().toLowerCase();
    if (selfPackage && lower === selfPackage) {
      return true;
    }
    return isSystemUiPackage(lower);
  }

  function visit(normNode) {
    if (!normNode) {
      return [];
    }

    if (nodes.length >= maxNodes) {
      stats.truncated = true;
      return [];
    }

    stats.totalRawNodes += 1;

    if (isExcludedPackage(normNode.packageName)) {
      stats.excludedSystemNodes += 1;
      return [];
    }

    if (!includeInvisible && normNode.visibleToUser === false) {
      return [];
    }

    if (!primaryPackage && normNode.packageName) {
      primaryPackage = normNode.packageName;
    }

    if (isProgressIndicator(normNode)) {
      hasLoadingIndicator = true;
    }

    const meaningful = isMeaningfulNode(normNode);

    if (meaningful) {
      if (nodes.length >= maxNodes) {
        stats.truncated = true;
        return [];
      }

      const idx = nextIndex;
      nextIndex += 1;
      stats.meaningfulNodes += 1;

      const textVal = maskPii ? maskPiiText(normNode.text) : normNode.text;
      const descVal = maskPii ? maskPiiText(normNode.desc) : normNode.desc;

      const compact = {
        nodeIndex: idx,
        className: simplifyClassName(normNode.className),
        bounds: normNode.bounds.slice()
      };

      if (textVal) {
        compact.text = textVal;
      }
      if (descVal) {
        compact.desc = descVal;
      }
      if (normNode.id) {
        compact.id = normNode.id;
      }
      if (normNode.clickable) {
        compact.clickable = true;
      }
      if (normNode.editable) {
        compact.editable = true;
      }
      if (normNode.scrollable) {
        compact.scrollable = true;
      }
      if (normNode.checkable) {
        compact.checkable = true;
      }
      if (normNode.checked) {
        compact.checked = true;
      }
      if (normNode.enabled === false) {
        compact.enabled = false;
      }

      // Pre-order: register node before visiting children
      nodes.push(compact);
      rawNodeMap[idx] = normNode._raw;

      const childResults = [];
      for (let i = 0; i < normNode.children.length; i += 1) {
        if (nodes.length >= maxNodes) {
          stats.truncated = true;
          break;
        }
        const sub = visit(normNode.children[i]);
        for (let j = 0; j < sub.length; j += 1) {
          childResults.push(sub[j]);
        }
      }

      if (childResults.length > 0) {
        compact.children = childResults;
      }

      return [compact];
    }

    // Non-meaningful container: visit children and preserve Row grouping
    const groupChildren = [];
    for (let c = 0; c < normNode.children.length; c += 1) {
      if (nodes.length >= maxNodes) {
        stats.truncated = true;
        break;
      }
      const subGroup = visit(normNode.children[c]);
      for (let m = 0; m < subGroup.length; m += 1) {
        groupChildren.push(subGroup[m]);
      }
    }

    if (groupChildren.length === 0) {
      return [];
    }
    if (groupChildren.length === 1) {
      return groupChildren;
    }

    const groupNode = {
      group: true,
      className: simplifyClassName(normNode.className) || "Group",
      bounds: normNode.bounds.slice(),
      children: groupChildren
    };
    return [groupNode];
  }

  for (let r = 0; r < rawRoots.length; r += 1) {
    const unwrapped = unwrapWindowRoot(rawRoots[r]);
    if (!unwrapped) {
      continue;
    }
    const normalizedRoot = normalizeRawNode(unwrapped, 0);
    if (!normalizedRoot) {
      continue;
    }
    if (isExcludedPackage(normalizedRoot.packageName)) {
      stats.excludedWindows += 1;
      continue;
    }
    const resultNodes = visit(normalizedRoot);
    for (let k = 0; k < resultNodes.length; k += 1) {
      compressedRoots.push(resultNodes[k]);
    }
  }

  const screenHash = computeStructureHash(nodes, { packageName: primaryPackage });

  return {
    packageName: primaryPackage,
    screenHash: screenHash,
    hasLoadingIndicator: hasLoadingIndicator,
    tree: compressedRoots,
    nodes: nodes,
    rawNodeMap: rawNodeMap,
    stats: stats
  };
}

function dumpCurrentScreen(adapter, options) {
  if (!adapter) {
    throw new Error("dumpCurrentScreen requires an adapter");
  }

  const opts = options || {};
  const selfPackage =
    opts.selfPackage !== undefined
      ? opts.selfPackage
      : typeof adapter.getSelfPackageName === "function"
        ? adapter.getSelfPackageName()
        : "";

  let rawRoots = [];
  if (typeof adapter.getWindows === "function") {
    const windows = adapter.getWindows();
    if (Array.isArray(windows) && windows.length > 0) {
      rawRoots = windows;
    }
  }

  if (rawRoots.length === 0 && typeof adapter.getRootNode === "function") {
    const root = adapter.getRootNode();
    if (root) {
      rawRoots = [root];
    }
  }

  let compressed = compressTree(rawRoots, {
    selfPackage: selfPackage,
    maskPii: opts.maskPii !== undefined ? opts.maskPii : true,
    maxNodes: opts.maxNodes,
    includeInvisible: opts.includeInvisible
  });

  if (compressed.nodes.length === 0 && typeof adapter.getRootNode === "function") {
    const fallbackRoot = adapter.getRootNode();
    if (fallbackRoot) {
      const fallbackCompressed = compressTree([fallbackRoot], {
        selfPackage: selfPackage,
        maskPii: opts.maskPii !== undefined ? opts.maskPii : true,
        maxNodes: opts.maxNodes,
        includeInvisible: opts.includeInvisible
      });
      if (
        fallbackCompressed.nodes.length > 0 ||
        (!compressed.packageName && fallbackCompressed.packageName)
      ) {
        compressed = fallbackCompressed;
      }
    }
  }

  if (!compressed.packageName && typeof adapter.getCurrentPackage === "function") {
    const currentPkg = adapter.getCurrentPackage();
    const normalizedCurrent = String(currentPkg || "").trim().toLowerCase();
    const normalizedSelf = String(selfPackage || "").trim().toLowerCase();
    if (normalizedCurrent && !isSystemUiPackage(normalizedCurrent) && normalizedCurrent !== normalizedSelf) {
      compressed.packageName = String(currentPkg).trim();
      compressed.screenHash = computeStructureHash(compressed.nodes, {
        packageName: compressed.packageName
      });
    }
  }

  compressed.timestamp = typeof adapter.now === "function" ? adapter.now() : Date.now();
  return compressed;
}

module.exports = {
  SYSTEM_UI_PACKAGES: SYSTEM_UI_PACKAGES,
  maskPiiText: maskPiiText,
  isSystemUiPackage: isSystemUiPackage,
  isMeaningfulNode: isMeaningfulNode,
  isProgressIndicator: isProgressIndicator,
  computeStructureHash: computeStructureHash,
  normalizeRawNode: normalizeRawNode,
  compressTree: compressTree,
  dumpCurrentScreen: dumpCurrentScreen
};

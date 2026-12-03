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

const MAX_TREE_DEPTH = 128;
const DEFAULT_MAX_NODES = 200;
const ACTION_CLICK_ID = 16;

const WEBVIEW_CLASS_HINTS = ["webview", "xwalkview", "geckoview"];
const OPAQUE_VIEW_HINTS = ["surfaceview", "textureview", "flutterview", "canvas"];
const INTERACTIVE_CHROME_ROLES = [
  "button",
  "link",
  "textfield",
  "searchbox",
  "checkbox",
  "radiobutton",
  "switch",
  "tab",
  "menuitem",
  "combobox",
  "slider",
  "togglebutton",
  "listitem",
  "option"
];

function isWebViewClass(className) {
  if (!className) {
    return false;
  }
  const lower = String(className).toLowerCase();
  for (let i = 0; i < WEBVIEW_CLASS_HINTS.length; i += 1) {
    if (lower.indexOf(WEBVIEW_CLASS_HINTS[i]) !== -1) {
      return true;
    }
  }
  return false;
}

function isOpaqueViewClass(className) {
  if (!className) {
    return false;
  }
  const lower = String(className).toLowerCase();
  for (let i = 0; i < OPAQUE_VIEW_HINTS.length; i += 1) {
    if (lower.indexOf(OPAQUE_VIEW_HINTS[i]) !== -1) {
      return true;
    }
  }
  return false;
}

function hasInteractiveChromeRole(chromeRole) {
  if (!chromeRole) {
    return false;
  }
  const lower = String(chromeRole).trim().toLowerCase();
  return INTERACTIVE_CHROME_ROLES.indexOf(lower) !== -1;
}

function hasNodeLabel(node) {
  if (!node || typeof node !== "object") {
    return false;
  }
  const fields = [node.text, node.desc, node.hintText, node.tooltipText, node.paneTitle];
  for (let i = 0; i < fields.length; i += 1) {
    if (typeof fields[i] === "string" && fields[i].trim().length > 0) {
      return true;
    }
  }
  return false;
}

function hasPositiveArea(bounds) {
  return (
    Array.isArray(bounds) &&
    bounds.length >= 4 &&
    bounds[2] > bounds[0] &&
    bounds[3] > bounds[1]
  );
}

function isOffScreenNode(bounds, screenMetrics) {
  if (!screenMetrics || !(screenMetrics.width > 0) || !(screenMetrics.height > 0)) {
    return false;
  }
  if (!hasPositiveArea(bounds)) {
    return false;
  }
  return (
    bounds[2] <= 0 ||
    bounds[3] <= 0 ||
    bounds[0] >= screenMetrics.width ||
    bounds[1] >= screenMetrics.height
  );
}

function computeVisibleAreaRatio(bounds, refWidth, refHeight) {
  if (!hasPositiveArea(bounds) || !(refWidth > 0) || !(refHeight > 0)) {
    return null;
  }
  const left = Math.max(0, Math.min(refWidth, bounds[0]));
  const top = Math.max(0, Math.min(refHeight, bounds[1]));
  const right = Math.max(0, Math.min(refWidth, bounds[2]));
  const bottom = Math.max(0, Math.min(refHeight, bounds[3]));
  if (right <= left || bottom <= top) {
    return 0;
  }
  const ratio = ((right - left) * (bottom - top)) / (refWidth * refHeight);
  return Math.round(Math.min(1, ratio) * 1000) / 1000;
}

function readExtraString(extras, keys) {
  if (!extras || typeof extras !== "object") {
    return "";
  }
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    let val;
    try {
      if (typeof extras.getCharSequence === "function") {
        val = extras.getCharSequence(key);
      }
      if ((val === undefined || val === null) && typeof extras.getString === "function") {
        val = extras.getString(key);
      }
      if ((val === undefined || val === null) && typeof extras.get === "function") {
        val = extras.get(key);
      }
      if ((val === undefined || val === null) && Object.prototype.hasOwnProperty.call(extras, key)) {
        val = extras[key];
      }
    } catch (err) {
      val = undefined;
    }
    if (val !== undefined && val !== null) {
      const str = String(val).trim();
      if (str) {
        return str;
      }
    }
  }
  return "";
}

function readNodeExtras(rawNode) {
  const empty = { chromeRole: "", roleDescription: "", hasTargetUrl: false };
  if (!rawNode || typeof rawNode !== "object") {
    return empty;
  }
  let extras = null;
  try {
    if (typeof rawNode.getExtras === "function") {
      extras = rawNode.getExtras();
    } else if (rawNode.extras && typeof rawNode.extras === "object") {
      extras = rawNode.extras;
    }
  } catch (err) {
    extras = null;
  }
  if (!extras || typeof extras !== "object") {
    return empty;
  }
  const chromeRole = readExtraString(extras, [
    "AccessibilityNodeInfo.chromeRole",
    "chromeRole"
  ]);
  const roleDescription = readExtraString(extras, [
    "AccessibilityNodeInfo.roleDescription",
    "roleDescription"
  ]);
  const targetUrl = readExtraString(extras, [
    "AccessibilityNodeInfo.targetUrl",
    "targetUrl"
  ]);
  return {
    chromeRole: chromeRole,
    roleDescription: roleDescription,
    hasTargetUrl: Boolean(targetUrl)
  };
}

function hasClickAction(rawNode) {
  if (!rawNode || typeof rawNode !== "object") {
    return false;
  }
  let list = null;
  try {
    if (typeof rawNode.getActionList === "function") {
      list = rawNode.getActionList();
    } else if (Array.isArray(rawNode.actionList)) {
      list = rawNode.actionList;
    } else if (Array.isArray(rawNode.actions)) {
      list = rawNode.actions;
    }
  } catch (err) {
    return false;
  }
  if (!list) {
    return false;
  }

  function isClickEntry(entry) {
    if (entry === ACTION_CLICK_ID) {
      return true;
    }
    if (entry && typeof entry === "object") {
      try {
        if (typeof entry.getId === "function") {
          return Number(entry.getId()) === ACTION_CLICK_ID;
        }
        if (entry.id !== undefined) {
          return Number(entry.id) === ACTION_CLICK_ID;
        }
      } catch (err2) {
        return false;
      }
    }
    return false;
  }

  if (Array.isArray(list)) {
    for (let i = 0; i < list.length; i += 1) {
      if (isClickEntry(list[i])) {
        return true;
      }
    }
    return false;
  }

  if (typeof list.size === "function" && typeof list.get === "function") {
    try {
      const len = Number(list.size()) || 0;
      for (let j = 0; j < len; j += 1) {
        if (isClickEntry(list.get(j))) {
          return true;
        }
      }
    } catch (err3) {
      return false;
    }
  }
  return false;
}

function normalizeRawNode(rawNode, depth) {
  if (!rawNode || typeof rawNode !== "object") {
    return null;
  }

  const currentDepth = typeof depth === "number" ? depth : 0;
  if (currentDepth > MAX_TREE_DEPTH) {
    return null;
  }

  const rawText = readProp(rawNode, ["text", "getText"]);
  const rawDesc = readProp(rawNode, ["desc", "contentDescription", "getContentDescription"]);
  const rawHint = readProp(rawNode, ["hintText", "getHintText"]);
  const rawStateDesc = readProp(rawNode, ["stateDescription", "getStateDescription"]);
  const rawTooltip = readProp(rawNode, ["tooltipText", "getTooltipText"]);
  const rawPaneTitle = readProp(rawNode, ["paneTitle", "getPaneTitle"]);
  const rawError = readProp(rawNode, ["error", "getError"]);
  const rawId = readProp(rawNode, ["id", "resourceId", "getViewIdResourceName"]);
  const rawClassName = readProp(rawNode, ["className", "getClassName"]);
  const rawPackageName = readProp(rawNode, ["packageName", "getPackageName"]);
  const rawVisible = readProp(rawNode, ["visibleToUser", "isVisibleToUser"]);
  const rawEnabled = readProp(rawNode, ["enabled", "isEnabled"]);
  const extras = readNodeExtras(rawNode);

  const directClickable = Boolean(readProp(rawNode, ["clickable", "isClickable"]));
  const clickable = directClickable || hasClickAction(rawNode);

  const node = {
    text: rawText !== undefined && rawText !== null ? String(rawText) : "",
    desc: rawDesc !== undefined && rawDesc !== null ? String(rawDesc) : "",
    hintText: rawHint !== undefined && rawHint !== null ? String(rawHint) : "",
    stateDescription: rawStateDesc !== undefined && rawStateDesc !== null ? String(rawStateDesc) : "",
    tooltipText: rawTooltip !== undefined && rawTooltip !== null ? String(rawTooltip) : "",
    paneTitle: rawPaneTitle !== undefined && rawPaneTitle !== null ? String(rawPaneTitle) : "",
    error: rawError !== undefined && rawError !== null ? String(rawError) : "",
    chromeRole: extras.chromeRole,
    roleDescription: extras.roleDescription,
    hasTargetUrl: extras.hasTargetUrl,
    id: rawId !== undefined && rawId !== null ? String(rawId) : "",
    className: rawClassName !== undefined && rawClassName !== null ? String(rawClassName) : "",
    packageName: rawPackageName !== undefined && rawPackageName !== null ? String(rawPackageName) : "",
    clickable: clickable,
    longClickable: Boolean(readProp(rawNode, ["longClickable", "isLongClickable"])),
    editable: Boolean(readProp(rawNode, ["editable", "isEditable"])),
    scrollable: Boolean(readProp(rawNode, ["scrollable", "isScrollable"])),
    checkable: Boolean(readProp(rawNode, ["checkable", "isCheckable"])),
    checked: Boolean(readProp(rawNode, ["checked", "isChecked"])),
    selected: Boolean(readProp(rawNode, ["selected", "isSelected"])),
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
  const hasId = typeof node.id === "string" && node.id.trim().length > 0;
  const hasStateDesc =
    typeof node.stateDescription === "string" && node.stateDescription.trim().length > 0;
  const hasError = typeof node.error === "string" && node.error.trim().length > 0;
  return Boolean(
    hasNodeLabel(node) ||
      hasId ||
      hasStateDesc ||
      hasError ||
      node.clickable ||
      node.longClickable ||
      node.editable ||
      node.scrollable ||
      node.checkable ||
      hasInteractiveChromeRole(node.chromeRole)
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

    let extraSeg = "";
    if (n.hintText) {
      extraSeg += `|h:${n.hintText}`;
    }
    if (n.stateDescription) {
      extraSeg += `|sd:${n.stateDescription}`;
    }

    parts.push(
      `${n.id || ""}|${n.text || ""}|${n.desc || ""}|${n.className || ""}|${flags}|${b[0]},${b[1]},${b[2]},${b[3]}${extraSeg}`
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

function prioritizeWindowItems(rawRoots) {
  if (!Array.isArray(rawRoots) || rawRoots.length <= 1) {
    return rawRoots;
  }
  let hasMeta = false;
  const decorated = [];
  for (let i = 0; i < rawRoots.length; i += 1) {
    const item = rawRoots[i];
    const activeVal = readProp(item, ["isActive", "active"]);
    const layerVal = readProp(item, ["getLayer", "layer"]);
    const hasActive = activeVal !== undefined;
    const numLayer = layerVal !== undefined ? Number(layerVal) : NaN;
    const hasLayer = !isNaN(numLayer) && isFinite(numLayer);
    if (hasActive || hasLayer) {
      hasMeta = true;
    }
    decorated.push({
      item: item,
      index: i,
      active: Boolean(activeVal),
      layer: hasLayer ? numLayer : -1
    });
  }
  if (!hasMeta) {
    return rawRoots;
  }
  decorated.sort(function (a, b) {
    if (a.active !== b.active) {
      return a.active ? -1 : 1;
    }
    if (a.layer !== b.layer) {
      return b.layer - a.layer;
    }
    return a.index - b.index;
  });
  return decorated.map(function (d) {
    return d.item;
  });
}

function simplifyClassName(className) {
  if (!className) {
    return "";
  }
  const idx = className.lastIndexOf(".");
  return idx !== -1 ? className.slice(idx + 1) : className;
}

function compressTreeInternal(rootInput, options) {
  const opts = options || {};
  const selfPackage = opts.selfPackage ? String(opts.selfPackage).trim().toLowerCase() : "";
  const maskPii = opts.maskPii !== undefined ? Boolean(opts.maskPii) : true;
  const maxNodes =
    typeof opts.maxNodes === "number" && opts.maxNodes > 0 ? opts.maxNodes : DEFAULT_MAX_NODES;
  const includeInvisible = Boolean(opts.includeInvisible);
  const includeOffScreen = Boolean(opts.includeOffScreen);
  const explicitMetrics =
    opts.screenMetrics && opts.screenMetrics.width > 0 && opts.screenMetrics.height > 0
      ? { width: Number(opts.screenMetrics.width), height: Number(opts.screenMetrics.height) }
      : null;

  const rawRoots = prioritizeWindowItems(
    Array.isArray(rootInput) ? rootInput : rootInput ? [rootInput] : []
  );
  const nodes = [];
  const rawNodeMap = {};
  const compressedRoots = [];
  const containers = [];
  const webViewRawEntries = [];

  let nextIndex = 1;
  let hasLoadingIndicator = false;
  let primaryPackage = "";
  const stats = {
    totalRawNodes: 0,
    meaningfulNodes: 0,
    excludedWindows: 0,
    excludedSystemNodes: 0,
    truncated: false,
    webViewNodes: 0,
    skippedOffScreenNodes: 0,
    rescuedFromInvisibleParent: 0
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

  // Unwrap & normalize non-excluded roots first so we can infer fallback viewport area if needed
  const normalizedRoots = [];
  let inferredWidth = 0;
  let inferredHeight = 0;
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
    if (hasPositiveArea(normalizedRoot.bounds)) {
      if (normalizedRoot.bounds[2] > inferredWidth) {
        inferredWidth = normalizedRoot.bounds[2];
      }
      if (normalizedRoot.bounds[3] > inferredHeight) {
        inferredHeight = normalizedRoot.bounds[3];
      }
    }
    normalizedRoots.push(normalizedRoot);
  }

  const refWidth = explicitMetrics ? explicitMetrics.width : inferredWidth;
  const refHeight = explicitMetrics ? explicitMetrics.height : inferredHeight;

  function markTruncated(activeContainers) {
    stats.truncated = true;
    for (let i = 0; i < activeContainers.length; i += 1) {
      activeContainers[i].truncatedInside = true;
    }
  }

  function visit(normNode, ctx) {
    if (!normNode) {
      return [];
    }

    if (nodes.length >= maxNodes) {
      markTruncated(ctx.activeContainers);
      return [];
    }

    stats.totalRawNodes += 1;

    if (isExcludedPackage(normNode.packageName)) {
      stats.excludedSystemNodes += 1;
      return [];
    }

    const selfInvisible = !includeInvisible && normNode.visibleToUser === false;
    const selfOffScreen =
      !includeOffScreen && explicitMetrics ? isOffScreenNode(normNode.bounds, explicitMetrics) : false;

    const isWv = isWebViewClass(normNode.className);
    const isOpaque = !isWv && isOpaqueViewClass(normNode.className);
    const nodeInWebView =
      ctx.inWebView || isWv || Boolean(normNode.chromeRole) || Boolean(normNode.hasTargetUrl);

    let activeContainers = ctx.activeContainers;
    if ((isWv || isOpaque) && !selfInvisible && !selfOffScreen) {
      const containerEntry = {
        kind: isWv ? "webview" : "opaque",
        className: simplifyClassName(normNode.className),
        bounds: normNode.bounds.slice(),
        areaRatio: computeVisibleAreaRatio(normNode.bounds, refWidth, refHeight),
        rawChildCount: normNode.children.length,
        meaningfulDescendantCount: 0,
        labeledDescendantCount: 0,
        truncatedInside: false
      };
      containers.push(containerEntry);
      if (isWv) {
        webViewRawEntries.push({ entry: containerEntry, raw: normNode._raw });
      }
      activeContainers = ctx.activeContainers.concat([containerEntry]);
    }

    const childCtx = {
      inWebView: nodeInWebView,
      underInvisibleParent: ctx.underInvisibleParent || selfInvisible,
      activeContainers: activeContainers
    };

    if (selfInvisible || selfOffScreen) {
      if (selfOffScreen && !selfInvisible) {
        stats.skippedOffScreenNodes += 1;
      }
      // Still traverse children: some WebView/ViewPager parents report visibleToUser=false
      // or off-screen bounds while visible children live underneath.
      const rescuedChildren = [];
      for (let ic = 0; ic < normNode.children.length; ic += 1) {
        if (nodes.length >= maxNodes) {
          markTruncated(activeContainers);
          break;
        }
        const subRescued = visit(normNode.children[ic], childCtx);
        for (let im = 0; im < subRescued.length; im += 1) {
          rescuedChildren.push(subRescued[im]);
        }
      }
      return rescuedChildren;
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
        markTruncated(activeContainers);
        return [];
      }

      const idx = nextIndex;
      nextIndex += 1;
      stats.meaningfulNodes += 1;
      if (ctx.underInvisibleParent) {
        stats.rescuedFromInvisibleParent += 1;
      }

      const textVal = maskPii ? maskPiiText(normNode.text) : normNode.text;
      const descVal = maskPii ? maskPiiText(normNode.desc) : normNode.desc;
      const hintVal = maskPii ? maskPiiText(normNode.hintText) : normNode.hintText;
      const stateDescVal = maskPii ? maskPiiText(normNode.stateDescription) : normNode.stateDescription;
      const tooltipVal = maskPii ? maskPiiText(normNode.tooltipText) : normNode.tooltipText;
      const paneTitleVal = maskPii ? maskPiiText(normNode.paneTitle) : normNode.paneTitle;
      const errorVal = maskPii ? maskPiiText(normNode.error) : normNode.error;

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
      if (hintVal) {
        compact.hintText = hintVal;
      }
      if (stateDescVal) {
        compact.stateDescription = stateDescVal;
      }
      if (tooltipVal) {
        compact.tooltipText = tooltipVal;
      }
      if (paneTitleVal) {
        compact.paneTitle = paneTitleVal;
      }
      if (errorVal) {
        compact.error = errorVal;
      }
      if (normNode.chromeRole) {
        compact.chromeRole = normNode.chromeRole;
      }
      if (normNode.roleDescription) {
        compact.roleDescription = normNode.roleDescription;
      }
      if (normNode.id) {
        compact.id = normNode.id;
      }
      if (normNode.clickable) {
        compact.clickable = true;
      }
      if (normNode.longClickable) {
        compact.longClickable = true;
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
      if (normNode.selected) {
        compact.selected = true;
      }
      if (normNode.enabled === false) {
        compact.enabled = false;
      }
      if (nodeInWebView && !isWv) {
        compact.inWebView = true;
        stats.webViewNodes += 1;
      }

      // Attribute descendant counts only to enclosing ancestor containers (not self)
      const labeled = hasNodeLabel(compact);
      for (let ac = 0; ac < ctx.activeContainers.length; ac += 1) {
        ctx.activeContainers[ac].meaningfulDescendantCount += 1;
        if (labeled) {
          ctx.activeContainers[ac].labeledDescendantCount += 1;
        }
      }

      // Pre-order: register node before visiting children
      nodes.push(compact);
      rawNodeMap[idx] = normNode._raw;

      const childResults = [];
      for (let i = 0; i < normNode.children.length; i += 1) {
        if (nodes.length >= maxNodes) {
          markTruncated(activeContainers);
          break;
        }
        const sub = visit(normNode.children[i], childCtx);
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
        markTruncated(activeContainers);
        break;
      }
      const subGroup = visit(normNode.children[c], childCtx);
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

  for (let nr = 0; nr < normalizedRoots.length; nr += 1) {
    const resultNodes = visit(normalizedRoots[nr], {
      inWebView: false,
      underInvisibleParent: false,
      activeContainers: []
    });
    for (let k = 0; k < resultNodes.length; k += 1) {
      compressedRoots.push(resultNodes[k]);
    }
  }

  let webViewCount = 0;
  let emptyWebViewCount = 0;
  let opaqueViewCount = 0;
  let emptyOpaqueViewCount = 0;
  for (let ci = 0; ci < containers.length; ci += 1) {
    const c = containers[ci];
    if (c.kind === "webview") {
      webViewCount += 1;
      if (c.meaningfulDescendantCount === 0) {
        emptyWebViewCount += 1;
      }
    } else {
      opaqueViewCount += 1;
      if (c.meaningfulDescendantCount === 0) {
        emptyOpaqueViewCount += 1;
      }
    }
  }

  const emptyWebViewRawNodes = [];
  for (let wi = 0; wi < webViewRawEntries.length; wi += 1) {
    if (webViewRawEntries[wi].entry.meaningfulDescendantCount === 0 && webViewRawEntries[wi].raw) {
      emptyWebViewRawNodes.push(webViewRawEntries[wi].raw);
    }
  }

  const screenHash = computeStructureHash(nodes, { packageName: primaryPackage });

  return {
    result: {
      packageName: primaryPackage,
      screenHash: screenHash,
      hasLoadingIndicator: hasLoadingIndicator,
      tree: compressedRoots,
      nodes: nodes,
      rawNodeMap: rawNodeMap,
      stats: stats,
      diagnostics: {
        containers: containers,
        webViewCount: webViewCount,
        emptyWebViewCount: emptyWebViewCount,
        opaqueViewCount: opaqueViewCount,
        emptyOpaqueViewCount: emptyOpaqueViewCount,
        webViewNodeCount: stats.webViewNodes,
        webViewRefreshed: false
      }
    },
    emptyWebViewRawNodes: emptyWebViewRawNodes
  };
}

function compressTree(rootInput, options) {
  return compressTreeInternal(rootInput, options).result;
}

function collectRawRoots(adapter) {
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
  return rawRoots;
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

  let screenMetrics = opts.screenMetrics || null;
  if (!screenMetrics && typeof adapter.getScreenMetrics === "function") {
    try {
      const m = adapter.getScreenMetrics();
      if (m && m.width > 0 && m.height > 0) {
        screenMetrics = { width: Number(m.width), height: Number(m.height) };
      }
    } catch (err) {
      screenMetrics = null;
    }
  }

  const compressOpts = {
    selfPackage: selfPackage,
    maskPii: opts.maskPii !== undefined ? opts.maskPii : true,
    maxNodes: opts.maxNodes,
    includeInvisible: opts.includeInvisible,
    includeOffScreen: opts.includeOffScreen,
    screenMetrics: screenMetrics
  };

  let rawRoots = collectRawRoots(adapter);
  let internal = compressTreeInternal(rawRoots, compressOpts);
  let compressed = internal.result;

  if (compressed.nodes.length === 0 && typeof adapter.getRootNode === "function") {
    const fallbackRoot = adapter.getRootNode();
    if (fallbackRoot) {
      const fallbackInternal = compressTreeInternal([fallbackRoot], compressOpts);
      const fallbackCompressed = fallbackInternal.result;
      if (
        fallbackCompressed.nodes.length > 0 ||
        (!compressed.packageName && fallbackCompressed.packageName) ||
        (compressed.diagnostics.containers.length === 0 &&
          fallbackCompressed.diagnostics.containers.length > 0)
      ) {
        internal = fallbackInternal;
        compressed = fallbackCompressed;
      }
    }
  }

  // Lazy Chromium WebView initialization retry:
  // On first traversal, WebView may return 0 virtual children until probed/refreshed.
  if (
    opts.retryEmptyWebView !== false &&
    compressed.diagnostics &&
    compressed.diagnostics.emptyWebViewCount > 0
  ) {
    const emptyRawNodes = internal.emptyWebViewRawNodes || [];
    for (let i = 0; i < emptyRawNodes.length; i += 1) {
      try {
        if (emptyRawNodes[i] && typeof emptyRawNodes[i].refresh === "function") {
          emptyRawNodes[i].refresh();
        }
      } catch (refreshErr) {
        // Ignore refresh error on stale/unsupported node
      }
    }
    const retryDelayMs =
      typeof opts.emptyWebViewRetryDelayMs === "number" && opts.emptyWebViewRetryDelayMs >= 0
        ? opts.emptyWebViewRetryDelayMs
        : 150;
    if (retryDelayMs > 0 && typeof adapter.sleep === "function") {
      adapter.sleep(retryDelayMs);
    }
    const retryRoots = collectRawRoots(adapter);
    if (retryRoots.length > 0) {
      const retryInternal = compressTreeInternal(retryRoots, compressOpts);
      const retryCompressed = retryInternal.result;
      if (
        retryCompressed.diagnostics.webViewNodeCount > compressed.diagnostics.webViewNodeCount ||
        retryCompressed.nodes.length > compressed.nodes.length
      ) {
        compressed = retryCompressed;
        compressed.diagnostics.webViewRefreshed = true;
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
  MAX_TREE_DEPTH: MAX_TREE_DEPTH,
  WEBVIEW_CLASS_HINTS: WEBVIEW_CLASS_HINTS,
  OPAQUE_VIEW_HINTS: OPAQUE_VIEW_HINTS,
  maskPiiText: maskPiiText,
  isSystemUiPackage: isSystemUiPackage,
  isWebViewClass: isWebViewClass,
  isOpaqueViewClass: isOpaqueViewClass,
  hasNodeLabel: hasNodeLabel,
  isMeaningfulNode: isMeaningfulNode,
  isProgressIndicator: isProgressIndicator,
  computeStructureHash: computeStructureHash,
  normalizeRawNode: normalizeRawNode,
  compressTree: compressTree,
  dumpCurrentScreen: dumpCurrentScreen
};

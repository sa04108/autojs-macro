"use strict";

/**
 * Keyboard typer: produce GENUINE soft-keyboard key presses instead of injecting text.
 *
 * Why: ACTION_SET_TEXT / ACTION_PASTE call TextView.setText() directly, so the target app never
 * receives IME commitText / composing / key events. Some apps (WebView, Flutter, RN, banking)
 * only enable the next screen after real keyboard typing. This module taps the visible IME keys
 * through accessibility (no root), exactly like a user would.
 *
 * Pure parts (unit-testable): Hangul 2-beolsik decomposition, IME key layout parsing, toggle
 * candidate planning. The typing loop depends only on a small adapter surface:
 *   getInputMethodWindowRoots(), clickCoord(x, y), sleep(ms)
 */

const uiDumper = require("../perception/ui_dumper");

// --- Hangul (2-beolsik / 두벌식) decomposition ---
const HANGUL_BASE = 0xac00;
const HANGUL_LAST = 0xd7a3;
const CHOSEONG = ["ㄱ", "ㄲ", "ㄴ", "ㄷ", "ㄸ", "ㄹ", "ㅁ", "ㅂ", "ㅃ", "ㅅ", "ㅆ", "ㅇ", "ㅈ", "ㅉ", "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ"];
const JUNGSEONG = ["ㅏ", "ㅐ", "ㅑ", "ㅒ", "ㅓ", "ㅔ", "ㅕ", "ㅖ", "ㅗ", "ㅘ", "ㅙ", "ㅚ", "ㅛ", "ㅜ", "ㅝ", "ㅞ", "ㅟ", "ㅠ", "ㅡ", "ㅢ", "ㅣ"];
const JONGSEONG = ["", "ㄱ", "ㄲ", "ㄳ", "ㄴ", "ㄵ", "ㄶ", "ㄷ", "ㄹ", "ㄺ", "ㄻ", "ㄼ", "ㄽ", "ㄾ", "ㄿ", "ㅀ", "ㅁ", "ㅂ", "ㅄ", "ㅅ", "ㅆ", "ㅇ", "ㅈ", "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ"];

// Compound jamo that 2-beolsik keyboards type as two separate keys
const COMPOUND_JAMO = {
  "ㅘ": ["ㅗ", "ㅏ"],
  "ㅙ": ["ㅗ", "ㅐ"],
  "ㅚ": ["ㅗ", "ㅣ"],
  "ㅝ": ["ㅜ", "ㅓ"],
  "ㅞ": ["ㅜ", "ㅔ"],
  "ㅟ": ["ㅜ", "ㅣ"],
  "ㅢ": ["ㅡ", "ㅣ"],
  "ㄳ": ["ㄱ", "ㅅ"],
  "ㄵ": ["ㄴ", "ㅈ"],
  "ㄶ": ["ㄴ", "ㅎ"],
  "ㄺ": ["ㄹ", "ㄱ"],
  "ㄻ": ["ㄹ", "ㅁ"],
  "ㄼ": ["ㄹ", "ㅂ"],
  "ㄽ": ["ㄹ", "ㅅ"],
  "ㄾ": ["ㄹ", "ㅌ"],
  "ㄿ": ["ㄹ", "ㅍ"],
  "ㅀ": ["ㄹ", "ㅎ"],
  "ㅄ": ["ㅂ", "ㅅ"]
};

// Characters produced by Shift + base key (used when the keyboard does not relabel keys on shift)
const SHIFT_BASE = {
  "ㄲ": "ㄱ",
  "ㄸ": "ㄷ",
  "ㅃ": "ㅂ",
  "ㅆ": "ㅅ",
  "ㅉ": "ㅈ",
  "ㅒ": "ㅐ",
  "ㅖ": "ㅔ"
};

const SPECIAL_KEY_PATTERNS = {
  shift: /(shift|시프트|대문자|caps)/i,
  delete: /(delete|backspace|삭제|지우기|백스페이스)/i,
  space: /(^space$|spacebar|space bar|스페이스|공백|띄어쓰기|간격)/i,
  enter: /(enter|return|완료|확인|^done$|^go$|^next$|다음|이동|검색|search|send|전송|줄바꿈)/i,
  symbols: /(\?123|^123$|!#1|!\?#|symbol|기호|숫자|numbers)/i,
  moreSymbols: /(=\\<|=\/<|1\/2|2\/2|more symbols|추가 기호|기호 더보기)/i,
  letters: /(^abc$|^ABC$|가나다|letters|alphabet|문자 키보드|^한글$)/i,
  language: /(language|언어|한\/영|한영|switch input|입력 방법|globe|지구)/i
};

function isHangulSyllable(ch) {
  const code = ch.charCodeAt(0);
  return code >= HANGUL_BASE && code <= HANGUL_LAST;
}

function isHangulJamo(ch) {
  const code = ch.charCodeAt(0);
  return code >= 0x3131 && code <= 0x318e;
}

function pushJamo(out, jamo, source) {
  if (!jamo) {
    return;
  }
  const parts = COMPOUND_JAMO[jamo];
  if (parts) {
    for (let i = 0; i < parts.length; i += 1) {
      out.push({ char: parts[i], source: source });
    }
    return;
  }
  out.push({ char: jamo, source: source });
}

/**
 * Converts text into the ordered list of physical key characters to press.
 * Hangul syllables are decomposed into 2-beolsik keystrokes; the IME re-composes them.
 */
function decomposeToKeystrokes(text) {
  const str = String(text === undefined || text === null ? "" : text);
  const out = [];
  for (let i = 0; i < str.length; i += 1) {
    const ch = str.charAt(i);
    if (isHangulSyllable(ch)) {
      const offset = ch.charCodeAt(0) - HANGUL_BASE;
      const l = Math.floor(offset / (21 * 28));
      const v = Math.floor((offset % (21 * 28)) / 28);
      const t = offset % 28;
      pushJamo(out, CHOSEONG[l], ch);
      pushJamo(out, JUNGSEONG[v], ch);
      pushJamo(out, JONGSEONG[t], ch);
    } else if (isHangulJamo(ch)) {
      pushJamo(out, ch, ch);
    } else {
      out.push({ char: ch, source: ch });
    }
  }
  return out;
}

function classifyChar(ch) {
  if (ch === " ") {
    return "space";
  }
  if (ch === "\n") {
    return "enter";
  }
  if (/[a-z]/.test(ch)) {
    return "latin_lower";
  }
  if (/[A-Z]/.test(ch)) {
    return "latin_upper";
  }
  if (/[0-9]/.test(ch)) {
    return "digit";
  }
  if (isHangulJamo(ch)) {
    return SHIFT_BASE[ch] ? "hangul_shift" : "hangul";
  }
  return "symbol";
}

/**
 * Ordered toggle keys to try when a character is not on the current layout.
 * Shift is tried first for shifted chars; layout toggles follow; language switch is last resort.
 */
function planToggleCandidates(ch) {
  const kind = classifyChar(ch);
  if (kind === "latin_upper" || kind === "hangul_shift") {
    return ["shift", "letters", "language", "shift"];
  }
  if (kind === "latin_lower" || kind === "hangul") {
    return ["letters", "language", "shift"];
  }
  if (kind === "digit") {
    return ["symbols", "letters", "symbols"];
  }
  if (kind === "symbol") {
    return ["symbols", "moreSymbols", "shift", "letters", "symbols"];
  }
  return [];
}

function getBoundsCenter(bounds) {
  if (!Array.isArray(bounds) || bounds.length < 4) {
    return null;
  }
  return {
    x: Math.round((bounds[0] + bounds[2]) / 2),
    y: Math.round((bounds[1] + bounds[3]) / 2)
  };
}

function hasArea(bounds) {
  return Array.isArray(bounds) && bounds.length >= 4 && bounds[2] > bounds[0] && bounds[3] > bounds[1];
}

function collectKeyNodes(node, out) {
  if (!node) {
    return;
  }
  if (node.visibleToUser !== false && hasArea(node.bounds) && (node.text || node.desc)) {
    out.push(node);
  }
  const children = Array.isArray(node.children) ? node.children : [];
  for (let i = 0; i < children.length; i += 1) {
    collectKeyNodes(children[i], out);
  }
}

function boundsArea(bounds) {
  return (bounds[2] - bounds[0]) * (bounds[3] - bounds[1]);
}

/**
 * Parses normalized IME nodes into { chars: {ch: node}, specials: {name: node}, signature }.
 * Single-character labels (text or desc) are character keys; others match special key patterns.
 */
function buildKeyboardLayout(normalizedRoots) {
  const roots = Array.isArray(normalizedRoots) ? normalizedRoots : [];
  const nodes = [];
  for (let i = 0; i < roots.length; i += 1) {
    collectKeyNodes(roots[i], nodes);
  }

  const chars = {};
  const specials = {};
  const sigParts = [];

  for (let j = 0; j < nodes.length; j += 1) {
    const node = nodes[j];
    const text = String(node.text || "");
    const desc = String(node.desc || "").trim();
    const labels = [];
    if (text.length === 1) {
      labels.push(text);
    } else if (text.trim().length === 1) {
      labels.push(text.trim());
    }
    if (desc.length === 1 && labels.indexOf(desc) === -1) {
      labels.push(desc);
    }

    if (labels.length > 0) {
      for (let k = 0; k < labels.length; k += 1) {
        const ch = labels[k];
        // Prefer the smallest node (the key itself rather than a container row)
        if (!chars[ch] || boundsArea(node.bounds) < boundsArea(chars[ch].bounds)) {
          chars[ch] = node;
        }
      }
      sigParts.push(labels[0]);
      continue;
    }

    const combined = `${text.trim()} ${desc} ${node.id || ""}`.trim();
    if (!combined) {
      continue;
    }
    const names = Object.keys(SPECIAL_KEY_PATTERNS);
    for (let n = 0; n < names.length; n += 1) {
      const name = names[n];
      const candidates = [text.trim(), desc, String(node.id || "")];
      let matched = false;
      for (let c = 0; c < candidates.length; c += 1) {
        if (candidates[c] && SPECIAL_KEY_PATTERNS[name].test(candidates[c])) {
          matched = true;
          break;
        }
      }
      if (matched) {
        if (!specials[name] || boundsArea(node.bounds) < boundsArea(specials[name].bounds)) {
          specials[name] = node;
        }
        sigParts.push(`<${name}>`);
        break;
      }
    }
  }

  return {
    chars: chars,
    specials: specials,
    keyCount: nodes.length,
    signature: sigParts.join("")
  };
}

function findKeyForChar(layout, ch) {
  if (!layout) {
    return null;
  }
  if (ch === " ") {
    return layout.chars[" "] || layout.specials.space || null;
  }
  if (ch === "\n") {
    return layout.specials.enter || null;
  }
  return layout.chars[ch] || null;
}

function scanKeyboard(adapter) {
  if (!adapter || typeof adapter.getInputMethodWindowRoots !== "function") {
    return null;
  }
  let rawRoots = [];
  try {
    rawRoots = adapter.getInputMethodWindowRoots() || [];
  } catch (err) {
    rawRoots = [];
  }
  if (rawRoots.length === 0) {
    return null;
  }
  const normalized = [];
  for (let i = 0; i < rawRoots.length; i += 1) {
    const n = uiDumper.normalizeRawNode(rawRoots[i], 0);
    if (n) {
      normalized.push(n);
    }
  }
  const layout = buildKeyboardLayout(normalized);
  return layout.keyCount > 0 ? layout : null;
}

function checkToken(token) {
  if (token && typeof token.throwIfCancelled === "function") {
    token.throwIfCancelled();
  }
}

function sleepMs(adapter, ms) {
  if (ms > 0 && adapter && typeof adapter.sleep === "function") {
    adapter.sleep(ms);
  }
}

/**
 * Waits until the IME window exposes keys. Returns the layout or null on timeout.
 */
function waitForKeyboard(adapter, options) {
  const opts = options || {};
  const timeoutMs = typeof opts.timeoutMs === "number" && opts.timeoutMs >= 0 ? opts.timeoutMs : 2500;
  const intervalMs = typeof opts.intervalMs === "number" && opts.intervalMs > 0 ? opts.intervalMs : 150;
  const nowFn =
    adapter && typeof adapter.now === "function"
      ? function () {
          return adapter.now();
        }
      : function () {
          return Date.now();
        };
  const deadline = nowFn() + timeoutMs;
  for (;;) {
    checkToken(opts.token);
    const layout = scanKeyboard(adapter);
    if (layout) {
      return layout;
    }
    if (nowFn() >= deadline) {
      return null;
    }
    sleepMs(adapter, intervalMs);
  }
}

function tapKey(adapter, keyNode) {
  const center = getBoundsCenter(keyNode && keyNode.bounds);
  if (center && typeof adapter.clickCoord === "function") {
    if (adapter.clickCoord(center.x, center.y)) {
      return true;
    }
  }
  // Fallback: accessibility click on the virtual key node (still routed through the IME)
  const raw = keyNode && keyNode._raw;
  if (raw) {
    try {
      if (typeof raw.click === "function" && raw.click()) {
        return true;
      }
      if (typeof raw.performAction === "function" && raw.performAction(16)) {
        return true;
      }
    } catch (err) {
      return false;
    }
  }
  return false;
}

/**
 * Types one key character, switching keyboard layers when necessary.
 * Returns { ok, toggles, blindShift? , reason? }.
 */
function typeKeystroke(adapter, ch, options) {
  const opts = options || {};
  const keyDelayMs = typeof opts.keyDelayMs === "number" && opts.keyDelayMs >= 0 ? opts.keyDelayMs : 60;
  const toggleDelayMs =
    typeof opts.toggleDelayMs === "number" && opts.toggleDelayMs >= 0 ? opts.toggleDelayMs : 180;
  const maxToggles = typeof opts.maxToggles === "number" && opts.maxToggles >= 0 ? opts.maxToggles : 5;

  let layout = scanKeyboard(adapter);
  if (!layout) {
    return { ok: false, reason: "keyboard_not_visible", toggles: 0 };
  }

  let key = findKeyForChar(layout, ch);
  if (key) {
    const tapped = tapKey(adapter, key);
    sleepMs(adapter, keyDelayMs);
    return tapped ? { ok: true, toggles: 0 } : { ok: false, reason: "key_tap_failed", toggles: 0 };
  }

  const candidates = planToggleCandidates(ch);
  const seenSignatures = [layout.signature];
  let toggles = 0;

  for (let i = 0; i < candidates.length && toggles < maxToggles; i += 1) {
    checkToken(opts.token);
    const toggleName = candidates[i];
    const toggleKey = layout.specials[toggleName];
    if (!toggleKey) {
      continue;
    }
    if (!tapKey(adapter, toggleKey)) {
      continue;
    }
    toggles += 1;
    sleepMs(adapter, toggleDelayMs);

    const nextLayout = scanKeyboard(adapter);
    if (!nextLayout) {
      return { ok: false, reason: "keyboard_not_visible", toggles: toggles };
    }
    layout = nextLayout;

    key = findKeyForChar(layout, ch);
    if (key) {
      const tapped2 = tapKey(adapter, key);
      sleepMs(adapter, keyDelayMs);
      return tapped2
        ? { ok: true, toggles: toggles }
        : { ok: false, reason: "key_tap_failed", toggles: toggles };
    }

    // Some keyboards do not relabel keys on Shift: press the base key blindly once shifted.
    if (toggleName === "shift") {
      const baseCh = SHIFT_BASE[ch] || (ch.toLowerCase() !== ch ? ch.toLowerCase() : "");
      const baseKey = baseCh ? findKeyForChar(layout, baseCh) : null;
      if (baseKey) {
        const tapped3 = tapKey(adapter, baseKey);
        sleepMs(adapter, keyDelayMs);
        return tapped3
          ? { ok: true, toggles: toggles, blindShift: true }
          : { ok: false, reason: "key_tap_failed", toggles: toggles };
      }
    }

    if (seenSignatures.indexOf(layout.signature) === -1) {
      seenSignatures.push(layout.signature);
    }
  }

  return { ok: false, reason: `key_not_found:${ch}`, toggles: toggles };
}

/**
 * Types the whole text via soft keyboard key taps. The keyboard must already be visible
 * (or appear within waitTimeoutMs). Returns { ok, typedCount, totalCount, reason? }.
 */
function typeTextWithKeyboard(adapter, text, options) {
  if (!adapter) {
    throw new Error("typeTextWithKeyboard requires an adapter");
  }
  const opts = options || {};
  const keystrokes = decomposeToKeystrokes(text);

  const initialLayout = waitForKeyboard(adapter, {
    timeoutMs: opts.waitTimeoutMs,
    token: opts.token
  });
  if (!initialLayout) {
    return { ok: false, reason: "keyboard_not_visible", typedCount: 0, totalCount: keystrokes.length };
  }

  for (let i = 0; i < keystrokes.length; i += 1) {
    checkToken(opts.token);
    const res = typeKeystroke(adapter, keystrokes[i].char, opts);
    if (!res.ok) {
      return {
        ok: false,
        reason: res.reason,
        failedChar: keystrokes[i].char,
        typedCount: i,
        totalCount: keystrokes.length
      };
    }
  }
  return { ok: true, typedCount: keystrokes.length, totalCount: keystrokes.length };
}

module.exports = {
  SPECIAL_KEY_PATTERNS: SPECIAL_KEY_PATTERNS,
  SHIFT_BASE: SHIFT_BASE,
  decomposeToKeystrokes: decomposeToKeystrokes,
  classifyChar: classifyChar,
  planToggleCandidates: planToggleCandidates,
  buildKeyboardLayout: buildKeyboardLayout,
  findKeyForChar: findKeyForChar,
  scanKeyboard: scanKeyboard,
  waitForKeyboard: waitForKeyboard,
  typeKeystroke: typeKeystroke,
  typeTextWithKeyboard: typeTextWithKeyboard
};

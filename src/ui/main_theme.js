"use strict";

/**
 * Main Configuration UI Theme & Palette Helpers
 * - Pure JS module (Rhino / AutoJs6 & Node.js compatible)
 * - Provides high-contrast WCAG AA palettes for both Dark Mode and Light Mode
 * - Detects active night mode from Activity / AutoJs6 UI / Context configuration
 */

const DARK_PALETTE = {
  isDark: true,
  statusBarBg: "#0F141B",
  pageBg: "#0F141B",
  cardBg: "#1A2230",
  cardBorder: "#2D3A4F",
  utilityCardBg: "#162436",
  utilityCardBorder: "#2A3E59",
  inputBg: "#111824",
  inputBorder: "#3A4B63",
  popupBg: "#1E293B",
  divider: "#2D3A4F",
  title: "#F8FAFC",
  body: "#E2E8F0",
  muted: "#CBD5E1",
  subtle: "#94A3B8",
  accentText: "#60A5FA",
  primaryBtnBg: "#2563EB",
  primaryBtnText: "#FFFFFF",
  stopBtnBg: "#475569",
  stopBtnText: "#FFFFFF",
  secondaryBtnBg: "#263347",
  secondaryBtnBorder: "#3E506B",
  secondaryBtnText: "#F1F5F9",
  warnBg: "#33260B",
  warnBorder: "#785814",
  warnText: "#FDE68A",
  ok: "#4ADE80",
  err: "#F87171",
  warnStatus: "#FBBF24",
  switchThumbOn: "#60A5FA",
  switchTrackOn: "#1D4ED8",
  switchThumbOff: "#CBD5E1",
  switchTrackOff: "#334155"
};

const LIGHT_PALETTE = {
  isDark: false,
  statusBarBg: "#F3F4F6",
  pageBg: "#F3F4F6",
  cardBg: "#FFFFFF",
  cardBorder: "#E2E8F0",
  utilityCardBg: "#EEF2F7",
  utilityCardBorder: "#D5DFEB",
  inputBg: "#F8FAFC",
  inputBorder: "#CBD5E1",
  popupBg: "#FFFFFF",
  divider: "#D1D5DB",
  title: "#0F172A",
  body: "#1E293B",
  muted: "#334155",
  subtle: "#526075",
  accentText: "#2563EB",
  primaryBtnBg: "#2563EB",
  primaryBtnText: "#FFFFFF",
  stopBtnBg: "#6B7280",
  stopBtnText: "#FFFFFF",
  secondaryBtnBg: "#E2E8F0",
  secondaryBtnBorder: "#CBD5E1",
  secondaryBtnText: "#1E293B",
  warnBg: "#FEF3C7",
  warnBorder: "#F59E0B",
  warnText: "#92400E",
  ok: "#15803D",
  err: "#DC2626",
  warnStatus: "#B45309",
  switchThumbOn: "#2563EB",
  switchTrackOn: "#93C5FD",
  switchThumbOff: "#F8FAFC",
  switchTrackOff: "#CBD5E1"
};

function getUiPalette(isDark) {
  const src = isDark ? DARK_PALETTE : LIGHT_PALETTE;
  const copy = {};
  const keys = Object.keys(src);
  for (let i = 0; i < keys.length; i += 1) {
    copy[keys[i]] = src[keys[i]];
  }
  return copy;
}

function readUiModeNightFlag(holder, androidObj) {
  try {
    if (
      !holder ||
      typeof holder.getResources !== "function" ||
      !androidObj ||
      !androidObj.content ||
      !androidObj.content.res ||
      !androidObj.content.res.Configuration
    ) {
      return null;
    }
    const res = holder.getResources();
    if (!res || typeof res.getConfiguration !== "function") {
      return null;
    }
    const cfg = res.getConfiguration();
    if (!cfg || typeof cfg.uiMode !== "number") {
      return null;
    }
    const Configuration = androidObj.content.res.Configuration;
    const nightMask = Configuration.UI_MODE_NIGHT_MASK;
    const nightYes = Configuration.UI_MODE_NIGHT_YES;
    const nightNo = Configuration.UI_MODE_NIGHT_NO;
    const masked = cfg.uiMode & nightMask;
    if (masked === nightYes) {
      return true;
    }
    if (typeof nightNo === "number" && masked === nightNo) {
      return false;
    }
  } catch (err) {
    // Ignore configuration read error
  }
  return null;
}

function detectDarkTheme(env) {
  const opts = env || {};
  const uiObj = opts.ui;
  const activityObj = opts.activity;
  const contextObj = opts.context;
  const androidObj = opts.android;

  let uiNightEnabled = null;
  try {
    if (uiObj && typeof uiObj.isNightModeEnabled === "function") {
      uiNightEnabled = Boolean(uiObj.isNightModeEnabled());
    }
  } catch (err) {
    uiNightEnabled = null;
  }

  const activityNight = readUiModeNightFlag(activityObj, androidObj);
  if (activityNight === true) {
    return true;
  }
  if (uiNightEnabled === true) {
    return true;
  }
  if (activityNight === false) {
    return false;
  }

  const contextNight = readUiModeNightFlag(contextObj, androidObj);
  if (contextNight !== null) {
    return contextNight;
  }

  return uiNightEnabled === true;
}

function parseHexRgb(hex) {
  if (typeof hex !== "string") {
    return null;
  }
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length !== 6 && clean.length !== 8) {
    return null;
  }
  const rgbPart = clean.length === 8 ? clean.slice(2) : clean;
  const r = parseInt(rgbPart.slice(0, 2), 16);
  const g = parseInt(rgbPart.slice(2, 4), 16);
  const b = parseInt(rgbPart.slice(4, 6), 16);
  if (isNaN(r) || isNaN(g) || isNaN(b)) {
    return null;
  }
  return { r: r, g: g, b: b };
}

function relativeLuminance(rgb) {
  const channels = [rgb.r / 255, rgb.g / 255, rgb.b / 255];
  const lin = [];
  for (let i = 0; i < 3; i += 1) {
    const c = channels[i];
    lin.push(c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  }
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function computeContrastRatio(fgHex, bgHex) {
  const fg = parseHexRgb(fgHex);
  const bg = parseHexRgb(bgHex);
  if (!fg || !bg) {
    return 0;
  }
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = l1 > l2 ? l1 : l2;
  const darker = l1 > l2 ? l2 : l1;
  return (lighter + 0.05) / (darker + 0.05);
}

module.exports = {
  DARK_PALETTE: DARK_PALETTE,
  LIGHT_PALETTE: LIGHT_PALETTE,
  getUiPalette: getUiPalette,
  detectDarkTheme: detectDarkTheme,
  computeContrastRatio: computeContrastRatio
};

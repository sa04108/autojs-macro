"ui";
"use strict";

/**
 * autojs-macro Main Configuration UI (AutoJs6 UI Engine)
 * - Checks & guides Accessibility (+ Android 13+ Restricted Settings),
 *   Overlay, and Battery Optimization permissions.
 * - Stores Gemini API key strictly in autojs_macro_secrets storage.
 * - Launches/stops floating_service.js in an isolated background engine.
 * - Never executes blocking calls (sleep/waitFor/http/accessibility) on UI thread.
 */

const autojsAdapterModule = require("./src/adapters/autojs_adapter");
const settingsModule = require("./src/config/settings");
const floatingServiceModule = require("./src/ui/floating_service");
const mainThemeModule = require("./src/ui/main_theme");
const otaUpdaterModule = require("./src/updater/ota_updater");

const BROADCAST_EVENTS = floatingServiceModule.BROADCAST_EVENTS;
const UPDATE_CHANNEL_OPTIONS = settingsModule.DEFAULT_UPDATE_CHANNELS;
const UPDATE_CHANNEL_LABELS = [
  "production (정식 릴리즈)",
  "development (devel 최신)"
];
const SERVICE_START_FALLBACK_BG_COLOR = "#2196F3";
const SERVICE_STOP_BG_COLOR = "#6B7280";
const SERVICE_STOP_TEXT_COLOR = "#FFFFFF";

const adapter = autojsAdapterModule.createAutoJsAdapter();
const settingsStore = settingsModule.createSettingsStore(adapter);
const otaUpdater = otaUpdaterModule.createOtaUpdater({
  adapter: adapter,
  floatingService: floatingServiceModule
});

function openAndroidIntent(actionName, withPackageUri) {
  try {
    if (typeof android === "undefined" || typeof app === "undefined") {
      return false;
    }
    const Intent = android.content.Intent;
    const Uri = android.net.Uri;
    const intent = new Intent(actionName);
    if (withPackageUri) {
      intent.setData(Uri.parse("package:" + adapter.getSelfPackageName()));
    }
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    app.startActivity(intent);
    return true;
  } catch (err) {
    adapter.toast("설정 화면을 열 수 없습니다.");
    return false;
  }
}

function isDarkThemeActive() {
  try {
    // Prefer shared multi-source detector (Activity UI_MODE_NIGHT_MASK, AutoJs6 ui.isNightModeEnabled, Context)
    const detected = mainThemeModule.detectDarkTheme({
      ui: typeof ui !== "undefined" ? ui : null,
      activity: typeof activity !== "undefined" ? activity : null,
      context: typeof context !== "undefined" ? context : null,
      android: typeof android !== "undefined" ? android : null
    });
    if (typeof detected === "boolean") {
      return detected;
    }
  } catch (err) {
    // Fall back to direct Activity Configuration check
  }
  try {
    if (
      typeof activity !== "undefined" &&
      activity &&
      typeof activity.getResources === "function" &&
      typeof android !== "undefined" &&
      android.content &&
      android.content.res &&
      android.content.res.Configuration
    ) {
      const cfg = activity.getResources().getConfiguration();
      const nightMask = android.content.res.Configuration.UI_MODE_NIGHT_MASK;
      const nightYes = android.content.res.Configuration.UI_MODE_NIGHT_YES;
      return (cfg.uiMode & nightMask) === nightYes;
    }
  } catch (err) {
    // Ignore theme detection error
  }
  return false;
}

function getUiPalette(isDark) {
  return mainThemeModule.getUiPalette(isDark);
}

function parseColorInt(hex) {
  try {
    if (typeof android !== "undefined" && android.graphics && android.graphics.Color) {
      return android.graphics.Color.parseColor(hex);
    }
    if (typeof colors !== "undefined" && colors && typeof colors.parseColor === "function") {
      return colors.parseColor(hex);
    }
  } catch (err) {
    return null;
  }
  return null;
}

function setTextColorSafe(view, hex) {
  if (!view || typeof view.setTextColor !== "function" || !hex) {
    return;
  }
  try {
    const colorInt = parseColorInt(hex);
    if (colorInt !== null) {
      view.setTextColor(colorInt);
    }
  } catch (err) {
    // Ignore text color error
  }
}

function setHintTextColorSafe(view, hex) {
  if (!view || typeof view.setHintTextColor !== "function" || !hex) {
    return;
  }
  try {
    const colorInt = parseColorInt(hex);
    if (colorInt !== null) {
      view.setHintTextColor(colorInt);
    }
  } catch (err) {
    // Ignore hint color error
  }
}

function dpToPx(dp) {
  try {
    if (
      typeof activity !== "undefined" &&
      activity &&
      typeof activity.getResources === "function"
    ) {
      const dm = activity.getResources().getDisplayMetrics();
      if (dm && dm.density) {
        return Math.round(dp * dm.density);
      }
    }
  } catch (err) {
    // Fall back to 2x density
  }
  return Math.round(dp * 2);
}

function createRoundedDrawable(bgHex, cornerDp, strokeDp, strokeHex) {
  try {
    if (
      typeof android === "undefined" ||
      !android.graphics ||
      !android.graphics.drawable ||
      !android.graphics.drawable.GradientDrawable
    ) {
      return null;
    }
    const drawable = new android.graphics.drawable.GradientDrawable();
    const bgInt = parseColorInt(bgHex);
    if (bgInt !== null) {
      drawable.setColor(bgInt);
    }
    if (typeof cornerDp === "number" && cornerDp > 0) {
      drawable.setCornerRadius(dpToPx(cornerDp));
    }
    if (strokeDp && strokeHex) {
      const strokeInt = parseColorInt(strokeHex);
      if (strokeInt !== null) {
        drawable.setStroke(Math.max(1, dpToPx(strokeDp)), strokeInt);
      }
    }
    return drawable;
  } catch (err) {
    return null;
  }
}

function applyBackgroundDrawableSafe(view, bgHex, cornerDp, strokeDp, strokeHex) {
  if (!view || typeof view.setBackground !== "function") {
    return false;
  }
  try {
    const drawable = createRoundedDrawable(bgHex, cornerDp, strokeDp, strokeHex);
    if (drawable) {
      view.setBackground(drawable);
      return true;
    }
  } catch (err) {
    // Ignore drawable error
  }
  return false;
}

function setBackgroundTintSafe(view, hex) {
  if (!view || !hex) {
    return false;
  }
  try {
    const colorInt = parseColorInt(hex);
    if (
      colorInt !== null &&
      typeof android !== "undefined" &&
      android.content &&
      android.content.res &&
      android.content.res.ColorStateList &&
      typeof view.setBackgroundTintList === "function"
    ) {
      view.setBackgroundTintList(android.content.res.ColorStateList.valueOf(colorInt));
      return true;
    }
    if (typeof view.attr === "function") {
      view.attr("backgroundTint", hex);
      return true;
    }
  } catch (err) {
    // Ignore tint error
  }
  return false;
}

function applyStatusBarTheme(theme) {
  try {
    if (typeof ui !== "undefined" && ui && typeof ui.statusBarColor === "function") {
      ui.statusBarColor(theme.statusBarBg);
    }
  } catch (err) {
    // Ignore statusBarColor error
  }
  try {
    if (
      typeof activity !== "undefined" &&
      activity &&
      typeof activity.getWindow === "function" &&
      typeof android !== "undefined" &&
      android.os &&
      android.os.Build &&
      android.os.Build.VERSION &&
      android.os.Build.VERSION.SDK_INT >= 23 &&
      android.view &&
      android.view.View
    ) {
      const win = activity.getWindow();
      const decor = win ? win.getDecorView() : null;
      if (decor && typeof decor.getSystemUiVisibility === "function") {
        const LIGHT_FLAG = android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        const cur = decor.getSystemUiVisibility();
        const next = theme.isDark ? cur & ~LIGHT_FLAG : cur | LIGHT_FLAG;
        decor.setSystemUiVisibility(next);
      }
    }
  } catch (err) {
    // Ignore status bar icon contrast error
  }
}

function applyPrimaryButtonStyle(view, theme) {
  if (!view) {
    return;
  }
  setBackgroundTintSafe(view, theme.primaryBtnBg);
  setTextColorSafe(view, theme.primaryBtnText);
  try {
    if (typeof view.setAllCaps === "function") {
      view.setAllCaps(false);
    }
  } catch (err) {
    // Ignore setAllCaps error
  }
}

function applySecondaryButtonStyle(view, theme) {
  if (!view) {
    return;
  }
  setTextColorSafe(view, theme.secondaryBtnText);
  const applied = applyBackgroundDrawableSafe(
    view,
    theme.secondaryBtnBg,
    6,
    1,
    theme.secondaryBtnBorder
  );
  if (applied) {
    try {
      if (typeof view.setPadding === "function") {
        view.setPadding(dpToPx(12), dpToPx(8), dpToPx(12), dpToPx(8));
      }
      if (typeof view.setMinHeight === "function") {
        view.setMinHeight(dpToPx(40));
      }
    } catch (err) {
      // Ignore padding error
    }
  } else {
    setBackgroundTintSafe(view, theme.secondaryBtnBg);
  }
  try {
    if (typeof view.setAllCaps === "function") {
      view.setAllCaps(false);
    }
  } catch (err) {
    // Ignore setAllCaps error
  }
}

function applyInputStyle(view, theme) {
  if (!view) {
    return;
  }
  setTextColorSafe(view, theme.body);
  setHintTextColorSafe(view, theme.subtle);
  const applied = applyBackgroundDrawableSafe(view, theme.inputBg, 8, 1, theme.inputBorder);
  if (applied) {
    try {
      if (typeof view.setPadding === "function") {
        view.setPadding(dpToPx(12), dpToPx(10), dpToPx(12), dpToPx(10));
      }
    } catch (err) {
      // Ignore padding error
    }
  } else {
    setBackgroundTintSafe(view, theme.inputBorder);
  }
}

function createCheckedColorStateList(checkedHex, uncheckedHex) {
  try {
    if (
      typeof android === "undefined" ||
      !android.content ||
      !android.content.res ||
      !android.content.res.ColorStateList ||
      !android.R ||
      !android.R.attr ||
      typeof java === "undefined" ||
      !java.lang ||
      !java.lang.reflect ||
      !java.lang.reflect.Array ||
      !java.lang.Integer
    ) {
      return null;
    }
    const checkedInt = parseColorInt(checkedHex);
    const uncheckedInt = parseColorInt(uncheckedHex);
    if (checkedInt === null || uncheckedInt === null) {
      return null;
    }
    const IntType = java.lang.Integer.TYPE;
    const stateChecked = java.lang.reflect.Array.newInstance(IntType, 1);
    stateChecked[0] = android.R.attr.state_checked;
    const stateDefault = java.lang.reflect.Array.newInstance(IntType, 0);
    const states = java.lang.reflect.Array.newInstance(stateChecked.getClass(), 2);
    states[0] = stateChecked;
    states[1] = stateDefault;
    const colorArr = java.lang.reflect.Array.newInstance(IntType, 2);
    colorArr[0] = checkedInt;
    colorArr[1] = uncheckedInt;
    return new android.content.res.ColorStateList(states, colorArr);
  } catch (err) {
    return null;
  }
}

function applySwitchStyle(view, theme) {
  if (!view) {
    return;
  }
  setTextColorSafe(view, theme.body);
  try {
    const thumbList = createCheckedColorStateList(theme.switchThumbOn, theme.switchThumbOff);
    const trackList = createCheckedColorStateList(theme.switchTrackOn, theme.switchTrackOff);
    if (thumbList && typeof view.setThumbTintList === "function") {
      view.setThumbTintList(thumbList);
    }
    if (trackList && typeof view.setTrackTintList === "function") {
      view.setTrackTintList(trackList);
    }
  } catch (err) {
    // Ignore switch tint error on older skins
  }
}

function styleSpinnerSelectedView(spinner, theme) {
  try {
    if (spinner && typeof spinner.getSelectedView === "function") {
      const selectedView = spinner.getSelectedView();
      setTextColorSafe(selectedView, theme.body);
    }
  } catch (err) {
    // Ignore selected view color error
  }
}

function applySpinnerStyle(spinner, boxView, labels, theme) {
  if (boxView) {
    applyBackgroundDrawableSafe(boxView, theme.inputBg, 8, 1, theme.inputBorder);
  }
  if (!spinner) {
    return;
  }
  setBackgroundTintSafe(spinner, theme.subtle);
  try {
    if (typeof spinner.setPopupBackgroundDrawable === "function") {
      const popupBg = createRoundedDrawable(theme.popupBg, 8, 1, theme.cardBorder);
      if (popupBg) {
        spinner.setPopupBackgroundDrawable(popupBg);
      }
    }
  } catch (err) {
    // Ignore popup background error
  }
  try {
    if (
      typeof JavaAdapter !== "undefined" &&
      typeof activity !== "undefined" &&
      activity &&
      typeof android !== "undefined" &&
      android.widget &&
      android.widget.ArrayAdapter &&
      android.R &&
      android.R.layout &&
      typeof spinner.setAdapter === "function"
    ) {
      const themedAdapter = new JavaAdapter(
        android.widget.ArrayAdapter,
        {
          getView: function (position, convertView, parent) {
            const v = this.super$getView(position, convertView, parent);
            setTextColorSafe(v, theme.body);
            try {
              if (v && typeof v.setPadding === "function") {
                v.setPadding(dpToPx(12), dpToPx(10), dpToPx(32), dpToPx(10));
              }
            } catch (padErr) {
              // Ignore padding error
            }
            return v;
          },
          getDropDownView: function (position, convertView, parent) {
            const v = this.super$getDropDownView(position, convertView, parent);
            setTextColorSafe(v, theme.body);
            try {
              const popupInt = parseColorInt(theme.popupBg);
              if (v && popupInt !== null && typeof v.setBackgroundColor === "function") {
                v.setBackgroundColor(popupInt);
              }
              if (v && typeof v.setPadding === "function") {
                v.setPadding(dpToPx(14), dpToPx(12), dpToPx(14), dpToPx(12));
              }
            } catch (dropErr) {
              // Ignore dropdown styling error
            }
            return v;
          }
        },
        activity,
        android.R.layout.simple_spinner_item,
        labels
      );
      themedAdapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
      spinner.setAdapter(themedAdapter);
    }
  } catch (err) {
    // Fall back to default spinner adapter with selected-view text tinting
  }
  try {
    if (typeof spinner.post === "function") {
      spinner.post(function () {
        styleSpinnerSelectedView(spinner, theme);
      });
    }
    if (typeof spinner.on === "function") {
      spinner.on("item_selected", function () {
        styleSpinnerSelectedView(spinner, theme);
      });
    }
  } catch (err) {
    // Ignore spinner listener fallback error
  }
}

function setButtonEnabledVisual(view, enabled) {
  if (!view) {
    return;
  }
  const isEnabled = Boolean(enabled);
  try {
    if (typeof view.setEnabled === "function") {
      view.setEnabled(isEnabled);
    }
    if (typeof view.setAlpha === "function") {
      view.setAlpha(isEnabled ? 1.0 : 0.45);
    }
  } catch (err) {
    // Ignore enabled visual update error
  }
}

function resolveThemeAccentColorInt() {
  try {
    if (
      typeof activity !== "undefined" &&
      activity &&
      typeof activity.getTheme === "function" &&
      typeof android !== "undefined" &&
      android.util &&
      android.util.TypedValue
    ) {
      const themeObj = activity.getTheme();
      const tv = new android.util.TypedValue();
      const attrIds = [];
      if (typeof activity.getResources === "function") {
        const res = activity.getResources();
        const pkgName = typeof activity.getPackageName === "function" ? activity.getPackageName() : "";
        const appAccentId = res && pkgName ? res.getIdentifier("colorAccent", "attr", pkgName) : 0;
        if (appAccentId) {
          attrIds.push(appAccentId);
        }
      }
      if (android.R && android.R.attr) {
        if (android.R.attr.colorAccent) {
          attrIds.push(android.R.attr.colorAccent);
        }
        if (android.R.attr.colorPrimary) {
          attrIds.push(android.R.attr.colorPrimary);
        }
      }
      const TYPE_FIRST_COLOR_INT = android.util.TypedValue.TYPE_FIRST_COLOR_INT;
      const TYPE_LAST_COLOR_INT = android.util.TypedValue.TYPE_LAST_COLOR_INT;
      for (let i = 0; i < attrIds.length; i += 1) {
        if (themeObj.resolveAttribute(attrIds[i], tv, true)) {
          if (tv.resourceId) {
            if (typeof activity.getColor === "function") {
              return activity.getColor(tv.resourceId);
            }
            if (typeof activity.getResources === "function") {
              return activity.getResources().getColor(tv.resourceId);
            }
          }
          if (tv.type >= TYPE_FIRST_COLOR_INT && tv.type <= TYPE_LAST_COLOR_INT) {
            return tv.data;
          }
        }
      }
    }
  } catch (err) {
    // Fall back to default blue accent
  }
  return parseColorInt(SERVICE_START_FALLBACK_BG_COLOR);
}

function renderMainUi() {
  if (typeof ui === "undefined" || !ui || typeof ui.layout !== "function") {
    return;
  }

  const theme = getUiPalette(isDarkThemeActive());
  applyStatusBarTheme(theme);

  ui.layout(
    `<scroll bg="${theme.pageBg}">` +
      '  <vertical padding="16">' +
      `    <text text="autojs-macro" textSize="22sp" textStyle="bold" textColor="${theme.title}" marginBottom="4"/>` +
      `    <text text="Android UI 매크로 · 권한 · Decision-1 복구 설정" textSize="12sp" textColor="${theme.subtle}" marginBottom="12"/>` +
      "" +
      `    <card cardBackgroundColor="${theme.cardBg}" cardCornerRadius="10" cardElevation="2" marginBottom="12">` +
      '      <vertical id="cardHeroInner" padding="12">' +
      `        <button id="btnToggleService" w="*" text="매크로 실행" textColor="${theme.primaryBtnText}" style="Widget.AppCompat.Button.Colored" marginBottom="6"/>` +
      `        <text id="tvServiceStatus" text="상태: 확인 중..." textSize="12sp" textColor="${theme.muted}" marginBottom="4"/>` +
      `        <text text="실행 후 대상 앱에서 화면 가장자리의 [● 매크로] 탭을 눌러 사용하세요." textSize="11sp" textColor="${theme.subtle}"/>` +
      "      </vertical>" +
      "    </card>" +
      "" +
      `    <card cardBackgroundColor="${theme.cardBg}" cardCornerRadius="10" cardElevation="2" marginBottom="12">` +
      '      <vertical id="cardPermInner" padding="12">' +
      '        <horizontal gravity="center_vertical">' +
      `          <text id="tvPermSummary" text="1. 필수 권한 체크" w="0" layout_weight="1" textSize="15sp" textStyle="bold" textColor="${theme.title}" marginRight="8"/>` +
      `          <button id="btnTogglePermDetails" text="접기" textColor="${theme.accentText}" style="Widget.AppCompat.Button.Borderless"/>` +
      "        </horizontal>" +
      '        <vertical id="permDetailsBox" marginTop="6">' +
      '          <horizontal gravity="center_vertical" marginBottom="6">' +
      `            <text id="tvAccessStatus" text="접근성 서비스: 확인 중..." w="0" layout_weight="1" marginRight="8" textSize="13sp" textColor="${theme.body}"/>` +
      `            <button id="btnAccessSettings" text="설정 열기" textColor="${theme.primaryBtnText}" style="Widget.AppCompat.Button.Colored"/>` +
      "          </horizontal>" +
      `          <text id="tvAndroid13Notice" text="※ Android 13+ 안내: 접근성이 차단된 경우 [설정 &gt; 앱 &gt; AutoJs6 &gt; 우측 상단 ⋮ &gt; 제한된 설정 허용]을 먼저 활성화한 뒤 접근성을 켜세요." textSize="11sp" textColor="${theme.warnText}" bg="${theme.warnBg}" padding="8" marginBottom="8"/>` +
      '          <horizontal gravity="center_vertical" marginBottom="6">' +
      `            <text id="tvOverlayStatus" text="다른 앱 위에 표시: 확인 중..." w="0" layout_weight="1" marginRight="8" textSize="13sp" textColor="${theme.body}"/>` +
      `            <button id="btnOverlaySettings" text="권한 허용" textColor="${theme.primaryBtnText}" style="Widget.AppCompat.Button.Colored"/>` +
      "          </horizontal>" +
      '          <horizontal gravity="center_vertical" marginBottom="6">' +
      `            <text id="tvBatteryStatus" text="배터리 최적화 제외: 확인 중..." w="0" layout_weight="1" marginRight="8" textSize="13sp" textColor="${theme.body}"/>` +
      `            <button id="btnBatterySettings" text="제외 설정" textColor="${theme.secondaryBtnText}"/>` +
      "          </horizontal>" +
      `          <button id="btnRefreshPerm" w="*" text="권한 상태 새로고침" textColor="${theme.secondaryBtnText}" marginTop="4"/>` +
      "        </vertical>" +
      "      </vertical>" +
      "    </card>" +
      "" +
      `    <card cardBackgroundColor="${theme.cardBg}" cardCornerRadius="10" cardElevation="2" marginBottom="12">` +
      '      <vertical id="cardApiKeyInner" padding="12">' +
      `        <text text="2. Gemini API 키 (화면 변경 시 Decision-1 복구용)" textSize="16sp" textStyle="bold" textColor="${theme.title}" marginBottom="4"/>` +
      `        <text id="tvApiKeyStatus" text="저장 상태: 확인 중..." textSize="12sp" textColor="${theme.muted}" marginBottom="6"/>` +
      `        <input id="etApiKey" w="*" hint="Gemini API 키 입력 (선택: 미설정 시 순수 녹화 재생)" textColor="${theme.body}" textColorHint="${theme.subtle}" inputType="textPassword" singleLine="true"/>` +
      '        <horizontal marginTop="8">' +
      `          <button id="btnSaveApiKey" text="API 키 저장" textColor="${theme.primaryBtnText}" w="0" layout_weight="1" marginRight="6" style="Widget.AppCompat.Button.Colored"/>` +
      `          <button id="btnClearApiKey" text="키 삭제" textColor="${theme.secondaryBtnText}" w="0" layout_weight="1"/>` +
      "        </horizontal>" +
      "      </vertical>" +
      "    </card>" +
      "" +
      `    <card cardBackgroundColor="${theme.cardBg}" cardCornerRadius="10" cardElevation="2" marginBottom="12">` +
      '      <vertical id="cardConfigInner" padding="12">' +
      `        <text text="3. Decision-1 복구 및 안전 설정" textSize="16sp" textStyle="bold" textColor="${theme.title}" marginBottom="8"/>` +
      `        <text text="예외 복구 모델: gemini-decision-1 (분류 전용 · 화면 변경 시에만 개입)" textSize="12sp" textColor="${theme.muted}" marginBottom="8"/>` +
      `        <text text="최대 복구 시도 횟수 (기본 3, 1~10)" textSize="13sp" textColor="${theme.body}" marginBottom="4"/>` +
      `        <input id="etMaxHealAttempts" w="*" textColor="${theme.body}" textColorHint="${theme.subtle}" inputType="number" singleLine="true" marginBottom="10"/>` +
      `        <Switch id="swPiiMasking" w="*" text="PII 마스킹 활성화 (계좌·카드·전화·주민번호)" textColor="${theme.body}" marginBottom="6"/>` +
      `        <Switch id="swStopBeforePay" w="*" text="Stop-before-pay 안전 모드 (결제/송금 직전 정지)" textColor="${theme.body}" marginBottom="6"/>` +
      `        <Switch id="swSkipPermissions" w="*" text="Skip permissions (안전 모드 OFF 시 승인 없이 자동 진행)" textColor="${theme.body}" marginBottom="10"/>` +
      `        <button id="btnSaveConfig" w="*" text="설정 저장" textColor="${theme.primaryBtnText}" style="Widget.AppCompat.Button.Colored"/>` +
      "      </vertical>" +
      "    </card>" +
      "" +
      `    <frame w="*" h="1" bg="${theme.divider}" marginTop="8" marginBottom="12"/>` +
      `    <text text="앱 관리" textSize="12sp" textStyle="bold" textColor="${theme.subtle}" marginBottom="6"/>` +
      `    <card cardBackgroundColor="${theme.utilityCardBg}" cardCornerRadius="10" cardElevation="1" marginBottom="16">` +
      '      <vertical id="cardUpdateInner" padding="12">' +
      `        <text text="앱 업데이트 (GitHub Release)" textSize="16sp" textStyle="bold" textColor="${theme.title}" marginBottom="6"/>` +
      `        <text id="tvUpdateVersion" text="현재 버전: 확인 중..." textSize="12sp" textColor="${theme.muted}" marginBottom="6"/>` +
      `        <text text="업데이트 채널" textSize="13sp" textColor="${theme.body}" marginBottom="4"/>` +
      '        <frame id="spUpdateChannelBox" w="*" marginBottom="8">' +
      '          <spinner id="spUpdateChannel" w="*" entries="production (정식 릴리즈)|development (devel 최신)"/>' +
      "        </frame>" +
      `        <text id="tvUpdateStatus" text="상태: 대기 중" textSize="12sp" textColor="${theme.muted}" marginBottom="8"/>` +
      '        <horizontal>' +
      `          <button id="btnUpdateApp" text="업데이트 확인 및 적용" textColor="${theme.primaryBtnText}" w="0" layout_weight="3" marginRight="6" textSize="12sp" maxLines="1" style="Widget.AppCompat.Button.Colored"/>` +
      `          <button id="btnRollbackUpdate" text="이전 버전 롤백" textColor="${theme.secondaryBtnText}" w="0" layout_weight="2" textSize="12sp" maxLines="1"/>` +
      "        </horizontal>" +
      "      </vertical>" +
      "    </card>" +
      "  </vertical>" +
      "</scroll>"
  );

  // Apply explicit dark/light surface borders, button tints, input surfaces, switch tints, and spinner theming
  applyBackgroundDrawableSafe(ui.cardHeroInner, theme.cardBg, 10, 1, theme.cardBorder);
  applyBackgroundDrawableSafe(ui.cardPermInner, theme.cardBg, 10, 1, theme.cardBorder);
  applyBackgroundDrawableSafe(ui.cardApiKeyInner, theme.cardBg, 10, 1, theme.cardBorder);
  applyBackgroundDrawableSafe(ui.cardConfigInner, theme.cardBg, 10, 1, theme.cardBorder);
  applyBackgroundDrawableSafe(ui.cardUpdateInner, theme.utilityCardBg, 10, 1, theme.utilityCardBorder);
  applyBackgroundDrawableSafe(ui.tvAndroid13Notice, theme.warnBg, 8, 1, theme.warnBorder);

  applyPrimaryButtonStyle(ui.btnToggleService, theme);
  applyPrimaryButtonStyle(ui.btnAccessSettings, theme);
  applyPrimaryButtonStyle(ui.btnOverlaySettings, theme);
  applyPrimaryButtonStyle(ui.btnSaveApiKey, theme);
  applyPrimaryButtonStyle(ui.btnSaveConfig, theme);
  applyPrimaryButtonStyle(ui.btnUpdateApp, theme);

  applySecondaryButtonStyle(ui.btnBatterySettings, theme);
  applySecondaryButtonStyle(ui.btnRefreshPerm, theme);
  applySecondaryButtonStyle(ui.btnClearApiKey, theme);
  applySecondaryButtonStyle(ui.btnRollbackUpdate, theme);
  setTextColorSafe(ui.btnTogglePermDetails, theme.accentText);

  applyInputStyle(ui.etApiKey, theme);
  applyInputStyle(ui.etMaxHealAttempts, theme);
  applySwitchStyle(ui.swPiiMasking, theme);
  applySwitchStyle(ui.swStopBeforePay, theme);
  applySwitchStyle(ui.swSkipPermissions, theme);
  applySpinnerStyle(ui.spUpdateChannel, ui.spUpdateChannelBox, UPDATE_CHANNEL_LABELS, theme);

  let isServiceRunning = false;
  let hasCustomServiceBtnTint = false;
  let serviceStateCheckTimer = null;
  let defaultServiceBtnTint = null;
  let defaultServiceBtnTextColors = null;

  try {
    if (typeof ui.btnToggleService.getBackgroundTintList === "function") {
      defaultServiceBtnTint = ui.btnToggleService.getBackgroundTintList();
    }
    if (typeof ui.btnToggleService.getTextColors === "function") {
      defaultServiceBtnTextColors = ui.btnToggleService.getTextColors();
    }
  } catch (err) {
    // Ignore tint/color capture fallback
  }

  function updateServiceToggleButton(running) {
    isServiceRunning = Boolean(running);
    ui.btnToggleService.setText(isServiceRunning ? "매크로 종료" : "매크로 실행");
    if (ui.tvServiceStatus) {
      ui.tvServiceStatus.setText(isServiceRunning ? "상태: 실행 중" : "상태: 대기 중");
      setTextColorSafe(ui.tvServiceStatus, isServiceRunning ? theme.ok : theme.muted);
    }

    if (!isServiceRunning && !hasCustomServiceBtnTint) {
      return;
    }

    try {
      if (isServiceRunning) {
        hasCustomServiceBtnTint = true;
        const stopBgHex = theme.stopBtnBg || SERVICE_STOP_BG_COLOR;
        if (
          typeof android !== "undefined" &&
          android.content &&
          android.content.res &&
          android.content.res.ColorStateList &&
          typeof ui.btnToggleService.setBackgroundTintList === "function"
        ) {
          const stopBgInt = parseColorInt(stopBgHex);
          if (stopBgInt !== null) {
            ui.btnToggleService.setBackgroundTintList(
              android.content.res.ColorStateList.valueOf(stopBgInt)
            );
          }
        } else if (typeof ui.btnToggleService.attr === "function") {
          ui.btnToggleService.attr("backgroundTint", stopBgHex);
        }
        setTextColorSafe(ui.btnToggleService, theme.stopBtnText || SERVICE_STOP_TEXT_COLOR);
      } else {
        if (typeof ui.btnToggleService.setBackgroundTintList === "function") {
          if (defaultServiceBtnTint !== null) {
            ui.btnToggleService.setBackgroundTintList(defaultServiceBtnTint);
          } else if (
            typeof android !== "undefined" &&
            android.content &&
            android.content.res &&
            android.content.res.ColorStateList
          ) {
            const accentInt = parseColorInt(theme.primaryBtnBg) || resolveThemeAccentColorInt();
            if (accentInt !== null) {
              ui.btnToggleService.setBackgroundTintList(
                android.content.res.ColorStateList.valueOf(accentInt)
              );
            }
          }
        }
        if (
          defaultServiceBtnTextColors &&
          typeof ui.btnToggleService.setTextColor === "function"
        ) {
          ui.btnToggleService.setTextColor(defaultServiceBtnTextColors);
        } else {
          setTextColorSafe(ui.btnToggleService, theme.primaryBtnText || SERVICE_STOP_TEXT_COLOR);
        }
        hasCustomServiceBtnTint = false;
      }
    } catch (err) {
      // Keep button text updated even if tint customization fails on a device skin
    }
  }

  function clearServiceCheckTimer() {
    if (serviceStateCheckTimer !== null && typeof clearTimeout === "function") {
      clearTimeout(serviceStateCheckTimer);
      serviceStateCheckTimer = null;
    }
  }

  function refreshServiceState() {
    const running = floatingServiceModule.isFloatingServiceRunning(adapter);
    updateServiceToggleButton(running);
  }

  function scheduleServiceStateSync(delayMs) {
    clearServiceCheckTimer();
    if (typeof setTimeout !== "function") {
      return;
    }
    serviceStateCheckTimer = setTimeout(function () {
      serviceStateCheckTimer = null;
      adapter.runOnUi(function () {
        refreshServiceState();
      });
    }, delayMs || 500);
  }

  let permDetailsUserToggled = false;
  let permDetailsExpanded = true;
  let isLoadingConfigToUi = false;

  function applyPermDetailsVisibility() {
    if (ui.permDetailsBox && typeof android !== "undefined" && android.view && android.view.View) {
      try {
        ui.permDetailsBox.setVisibility(
          permDetailsExpanded ? android.view.View.VISIBLE : android.view.View.GONE
        );
      } catch (err) {
        // Ignore visibility error
      }
    }
    if (ui.btnTogglePermDetails && typeof ui.btnTogglePermDetails.setText === "function") {
      ui.btnTogglePermDetails.setText(permDetailsExpanded ? "접기 ▴" : "상세 ▾");
    }
  }

  function refreshPermissionStatus() {
    const hasAccess = adapter.hasAccessibility();
    const hasOverlay = adapter.hasOverlayPermission();
    const hasBattery = adapter.isIgnoringBatteryOptimizations();
    const allRequiredReady = Boolean(hasAccess && hasOverlay);

    ui.tvAccessStatus.setText("접근성 서비스: " + (hasAccess ? "활성화됨" : "미허용 (필수)"));
    ui.tvOverlayStatus.setText("다른 앱 위에 표시: " + (hasOverlay ? "허용됨" : "미허용 (필수)"));
    ui.tvBatteryStatus.setText("배터리 최적화 제외: " + (hasBattery ? "설정됨" : "권장 (미설정)"));

    setTextColorSafe(ui.tvAccessStatus, hasAccess ? theme.ok : theme.err);
    setTextColorSafe(ui.tvOverlayStatus, hasOverlay ? theme.ok : theme.err);
    setTextColorSafe(ui.tvBatteryStatus, hasBattery ? theme.ok : theme.warnStatus);

    if (ui.tvPermSummary) {
      ui.tvPermSummary.setText(
        allRequiredReady ? "✓ 필수 권한 모두 허용됨" : "1. 필수 권한 설정 필요"
      );
      setTextColorSafe(ui.tvPermSummary, allRequiredReady ? theme.ok : theme.err);
    }
    if (!permDetailsUserToggled) {
      permDetailsExpanded = !allRequiredReady;
    } else if (!allRequiredReady) {
      permDetailsExpanded = true;
    }
    applyPermDetailsVisibility();
  }

  try {
    if (ui.btnTogglePermDetails && typeof ui.btnTogglePermDetails.on === "function") {
      ui.btnTogglePermDetails.on("click", function () {
        permDetailsUserToggled = true;
        permDetailsExpanded = !permDetailsExpanded;
        applyPermDetailsVisibility();
      });
    }
  } catch (err) {
    // Ignore button listener error outside Android runtime
  }

  function refreshApiKeyStatus() {
    const saved = settingsStore.hasApiKey();
    ui.tvApiKeyStatus.setText(
      saved
        ? "저장 상태: 저장됨 (autojs_macro_secrets)"
        : "저장 상태: 미설정"
    );
    setTextColorSafe(ui.tvApiKeyStatus, saved ? theme.ok : theme.warnStatus);
  }

  function setSpinnerSelectionSafely(spinner, index) {
    if (!spinner || typeof spinner.setSelection !== "function") {
      return;
    }
    const safeIdx = index >= 0 ? index : 0;
    try {
      spinner.setSelection(safeIdx, false);
    } catch (err) {
      spinner.setSelection(safeIdx);
    }
    if (typeof spinner.post === "function") {
      try {
        spinner.post(function () {
          try {
            if (
              typeof spinner.getSelectedItemPosition === "function" &&
              Number(spinner.getSelectedItemPosition()) !== safeIdx
            ) {
              spinner.setSelection(safeIdx, false);
            }
            styleSpinnerSelectedView(spinner, theme);
          } catch (err2) {
            // Ignore post-layout spinner sync error
          }
        });
      } catch (err3) {
        // Ignore spinner.post error
      }
    }
  }

  function loadConfigToUi() {
    isLoadingConfigToUi = true;
    try {
      const cfg = settingsStore.getConfig();
      if (ui.etMaxHealAttempts) {
        ui.etMaxHealAttempts.setText(String(cfg.maxHealAttempts));
      }
      ui.swPiiMasking.setChecked(Boolean(cfg.piiMaskingEnabled));
      ui.swStopBeforePay.setChecked(Boolean(cfg.stopBeforePay));
      if (ui.swSkipPermissions) {
        ui.swSkipPermissions.setChecked(Boolean(cfg.skipPermissions));
      }
      syncSkipPermissionsUiState();

      const channelIdx = UPDATE_CHANNEL_OPTIONS.indexOf(String(cfg.updateChannel || "production"));
      setSpinnerSelectionSafely(ui.spUpdateChannel, channelIdx >= 0 ? channelIdx : 0);
    } finally {
      isLoadingConfigToUi = false;
    }
  }

  function syncSkipPermissionsUiState() {
    if (!ui.swSkipPermissions || !ui.swStopBeforePay) {
      return;
    }
    const safeModeOn = Boolean(ui.swStopBeforePay.isChecked());
    try {
      if (typeof ui.swSkipPermissions.setEnabled === "function") {
        ui.swSkipPermissions.setEnabled(!safeModeOn);
      }
      if (typeof ui.swSkipPermissions.setAlpha === "function") {
        ui.swSkipPermissions.setAlpha(safeModeOn ? 0.5 : 1.0);
      }
    } catch (err) {
      // Ignore view state update error outside Android runtime
    }
  }

  function handleAutoSaveSwitchToggle() {
    syncSkipPermissionsUiState();
    if (isLoadingConfigToUi) {
      return;
    }
    persistCurrentConfigFromUi();
    adapter.toast("설정이 자동 저장되었습니다.");
  }

  try {
    if (ui.swPiiMasking && typeof ui.swPiiMasking.on === "function") {
      ui.swPiiMasking.on("check", handleAutoSaveSwitchToggle);
    }
    if (ui.swStopBeforePay && typeof ui.swStopBeforePay.on === "function") {
      ui.swStopBeforePay.on("check", handleAutoSaveSwitchToggle);
    }
    if (ui.swSkipPermissions && typeof ui.swSkipPermissions.on === "function") {
      ui.swSkipPermissions.on("check", handleAutoSaveSwitchToggle);
    }
  } catch (err) {
    // Ignore switch listener error outside Android runtime
  }

  function persistCurrentConfigFromUi() {
    const rawHealText = ui.etMaxHealAttempts ? String(ui.etMaxHealAttempts.text() || "").trim() : "";
    const parsedHeal = parseInt(rawHealText, 10);
    const maxHealAttempts = rawHealText
      ? settingsModule.clampMaxHealAttempts(parsedHeal)
      : settingsModule.DEFAULT_CONFIG.maxHealAttempts;
    if (ui.etMaxHealAttempts) {
      ui.etMaxHealAttempts.setText(String(maxHealAttempts));
    }

    const channelIdx = Number(ui.spUpdateChannel.getSelectedItemPosition()) || 0;
    const selectedChannel = UPDATE_CHANNEL_OPTIONS[channelIdx] || UPDATE_CHANNEL_OPTIONS[0];

    const updated = settingsStore.updateConfig({
      maxHealAttempts: maxHealAttempts,
      updateChannel: selectedChannel,
      piiMaskingEnabled: Boolean(ui.swPiiMasking.isChecked()),
      stopBeforePay: Boolean(ui.swStopBeforePay.isChecked()),
      skipPermissions: ui.swSkipPermissions ? Boolean(ui.swSkipPermissions.isChecked()) : false
    });

    adapter.broadcastEmit(BROADCAST_EVENTS.RELOAD_CONFIG, { updatedAt: adapter.now() });
    return updated;
  }

  ui.btnRefreshPerm.on("click", function () {
    refreshPermissionStatus();
    adapter.toast("권한 상태를 갱신했습니다.");
  });

  ui.btnAccessSettings.on("click", function () {
    openAndroidIntent("android.settings.ACCESSIBILITY_SETTINGS", false);
  });

  ui.btnOverlaySettings.on("click", function () {
    if (typeof floaty !== "undefined" && floaty && typeof floaty.requestPermission === "function") {
      floaty.requestPermission();
      return;
    }
    openAndroidIntent("android.settings.action.MANAGE_OVERLAY_PERMISSION", true);
  });

  ui.btnBatterySettings.on("click", function () {
    openAndroidIntent("android.settings.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS", true);
  });

  ui.btnSaveApiKey.on("click", function () {
    const inputVal = String(ui.etApiKey.text() || "").trim();
    if (!inputVal) {
      adapter.toast("API 키를 입력해 주세요.");
      return;
    }
    settingsStore.setApiKey(inputVal);
    ui.etApiKey.setText("");
    refreshApiKeyStatus();
    adapter.toast("API 키를 보안 저장소에 저장했습니다.");
  });

  ui.btnClearApiKey.on("click", function () {
    settingsStore.clearApiKey();
    ui.etApiKey.setText("");
    refreshApiKeyStatus();
    adapter.toast("저장된 API 키를 삭제했습니다.");
  });

  ui.btnSaveConfig.on("click", function () {
    const saved = persistCurrentConfigFromUi();
    adapter.toast(`설정을 저장했습니다. (${saved.decisionModel} · 최대 복구 ${saved.maxHealAttempts}회)`);
  });

  ui.btnToggleService.on("click", function () {
    const currentlyRunning = floatingServiceModule.isFloatingServiceRunning(adapter);
    if (currentlyRunning || isServiceRunning) {
      if (currentlyRunning) {
        adapter.broadcastEmit(BROADCAST_EVENTS.STOP_SERVICE, { source: "main_ui" });
        adapter.toast("매크로 종료를 요청했습니다.");
        updateServiceToggleButton(false);
        scheduleServiceStateSync(500);
      } else {
        updateServiceToggleButton(false);
        adapter.toast("매크로가 이미 종료되어 있습니다.");
      }
      return;
    }

    if (!adapter.hasOverlayPermission()) {
      adapter.toast("먼저 '다른 앱 위에 표시' 권한을 허용해 주세요.");
      return;
    }

    const targetScript = floatingServiceModule.resolveServiceScriptPath(adapter);
    const execution = adapter.execScriptFile(targetScript);
    if (!execution) {
      adapter.toast("매크로를 시작할 수 없습니다.");
      refreshServiceState();
      return;
    }

    updateServiceToggleButton(true);
    adapter.toast("매크로를 시작합니다.");
    scheduleServiceStateSync(600);
  });

  let isUpdating = false;

  function getSelectedUpdateChannel() {
    const idx = Number(ui.spUpdateChannel.getSelectedItemPosition()) || 0;
    return UPDATE_CHANNEL_OPTIONS[idx] || UPDATE_CHANNEL_OPTIONS[0];
  }

  function refreshUpdateStatus() {
    const info = otaUpdater.getLocalBuildInfo();
    if (!info.valid) {
      ui.tvUpdateVersion.setText("현재 버전: 프로젝트 루트 확인 불가");
    } else {
      const chText = info.channel ? info.channel : "local";
      const commitPart = info.shortCommit ? ` · ${info.shortCommit}` : "";
      ui.tvUpdateVersion.setText(
        `현재 버전: ${info.version} (code ${info.versionCode} · ${chText}${commitPart})`
      );
    }
    const backupExists = otaUpdater.hasBackup();
    setButtonEnabledVisual(ui.btnRollbackUpdate, backupExists && !isUpdating);
  }

  function restartAfterUpdate(message) {
    adapter.toast(message);
    cleanupServiceListeners();
    adapter.execScriptFile("main.js");
    if (typeof ui !== "undefined" && ui && typeof ui.finish === "function") {
      ui.finish();
      return;
    }
    const myEng = adapter.myEngine();
    if (myEng && typeof myEng.forceStop === "function") {
      myEng.forceStop();
    }
  }

  ui.btnUpdateApp.on("click", function () {
    if (isUpdating) {
      adapter.toast("업데이트가 이미 진행 중입니다.");
      return;
    }

    const selectedChannel = getSelectedUpdateChannel();
    persistCurrentConfigFromUi();
    isUpdating = true;
    setButtonEnabledVisual(ui.btnUpdateApp, false);
    setButtonEnabledVisual(ui.btnRollbackUpdate, false);
    ui.tvUpdateStatus.setText(`상태: [${selectedChannel}] 업데이트 확인 중...`);

    adapter.startThread(function () {
      try {
        const res = otaUpdater.applyUpdate(selectedChannel, {
          onProgress: function (evt) {
            adapter.runOnUi(function () {
              ui.tvUpdateStatus.setText(`상태: ${evt.message}`);
            });
          }
        });

        adapter.runOnUi(function () {
          if (res.ok && res.updated) {
            ui.tvUpdateStatus.setText(`상태: ${res.toVersion} 업데이트 완료! 재시작 중...`);
            restartAfterUpdate(`업데이트 완료 (${res.toVersion}). 앱을 재시작합니다.`);
            return;
          }
          if (res.ok && !res.updated) {
            ui.tvUpdateStatus.setText(`상태: 이미 최신 버전입니다 (${selectedChannel}).`);
            adapter.toast("이미 최신 버전입니다.");
          } else {
            ui.tvUpdateStatus.setText(`상태: 업데이트 실패 - ${res.error || res.code}`);
            adapter.toast(`업데이트 실패: ${res.error || res.code}`);
          }
        });
      } catch (err) {
        adapter.runOnUi(function () {
          const msg = err && err.message ? err.message : String(err);
          ui.tvUpdateStatus.setText(`상태: 업데이트 오류 - ${msg}`);
          adapter.toast(`업데이트 오류: ${msg}`);
        });
      } finally {
        isUpdating = false;
        adapter.runOnUi(function () {
          setButtonEnabledVisual(ui.btnUpdateApp, true);
          refreshUpdateStatus();
        });
      }
    });
  });

  ui.btnRollbackUpdate.on("click", function () {
    if (isUpdating) {
      adapter.toast("업데이트 작업이 진행 중입니다.");
      return;
    }
    if (!otaUpdater.hasBackup()) {
      adapter.toast("복원할 이전 백업(.update_backup)이 없습니다.");
      return;
    }

    persistCurrentConfigFromUi();
    isUpdating = true;
    setButtonEnabledVisual(ui.btnUpdateApp, false);
    setButtonEnabledVisual(ui.btnRollbackUpdate, false);
    ui.tvUpdateStatus.setText("상태: 이전 백업 버전으로 롤백 중...");

    adapter.startThread(function () {
      try {
        const res = otaUpdater.rollbackUpdate({
          onProgress: function (evt) {
            adapter.runOnUi(function () {
              ui.tvUpdateStatus.setText(`상태: ${evt.message}`);
            });
          }
        });

        adapter.runOnUi(function () {
          if (res.ok) {
            ui.tvUpdateStatus.setText(`상태: 롤백 완료 (${res.version}). 재시작 중...`);
            restartAfterUpdate("이전 버전으로 롤백했습니다. 앱을 재시작합니다.");
            return;
          }
          ui.tvUpdateStatus.setText(`상태: 롤백 실패 - ${res.error || res.code}`);
          adapter.toast(`롤백 실패: ${res.error || res.code}`);
        });
      } catch (err) {
        adapter.runOnUi(function () {
          const msg = err && err.message ? err.message : String(err);
          ui.tvUpdateStatus.setText(`상태: 롤백 오류 - ${msg}`);
          adapter.toast(`롤백 오류: ${msg}`);
        });
      } finally {
        isUpdating = false;
        adapter.runOnUi(function () {
          setButtonEnabledVisual(ui.btnUpdateApp, true);
          refreshUpdateStatus();
        });
      }
    });
  });

  function onServiceStarted() {
    clearServiceCheckTimer();
    adapter.runOnUi(function () {
      updateServiceToggleButton(true);
    });
  }

  function onServiceStopped() {
    clearServiceCheckTimer();
    adapter.runOnUi(function () {
      updateServiceToggleButton(false);
    });
  }

  adapter.broadcastOn(BROADCAST_EVENTS.SERVICE_STARTED, onServiceStarted);
  adapter.broadcastOn(BROADCAST_EVENTS.SERVICE_STOPPED, onServiceStopped);

  let serviceListenersCleanedUp = false;

  function cleanupServiceListeners() {
    if (serviceListenersCleanedUp) {
      return;
    }
    serviceListenersCleanedUp = true;
    clearServiceCheckTimer();
    adapter.broadcastOff(BROADCAST_EVENTS.SERVICE_STARTED, onServiceStarted);
    adapter.broadcastOff(BROADCAST_EVENTS.SERVICE_STOPPED, onServiceStopped);
  }

  if (ui.emitter && typeof ui.emitter.on === "function") {
    ui.emitter.on("resume", function () {
      refreshPermissionStatus();
      refreshServiceState();
      refreshUpdateStatus();
    });
    ui.emitter.on("destroy", cleanupServiceListeners);
  }

  if (typeof events !== "undefined" && events && typeof events.on === "function") {
    events.on("exit", cleanupServiceListeners);
  }

  refreshPermissionStatus();
  refreshApiKeyStatus();
  loadConfigToUi();
  refreshServiceState();
  refreshUpdateStatus();
}

renderMainUi();

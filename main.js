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
const geminiClientModule = require("./src/ai/gemini_client");
const floatingServiceModule = require("./src/ui/floating_service");
const otaUpdaterModule = require("./src/updater/ota_updater");

const BROADCAST_EVENTS = floatingServiceModule.BROADCAST_EVENTS;
const DEFAULT_MODEL_OPTIONS = settingsModule.DEFAULT_MODEL_OPTIONS;
const THINKING_LEVEL_OPTIONS = settingsModule.DEFAULT_THINKING_LEVELS;
const UPDATE_CHANNEL_OPTIONS = settingsModule.DEFAULT_UPDATE_CHANNELS;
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
  if (isDark) {
    return {
      pageBg: "#121212",
      cardBg: "#1E1E1E",
      utilityCardBg: "#182230",
      divider: "#2E3744",
      title: "#F9FAFB",
      body: "#E5E7EB",
      muted: "#D1D5DB",
      subtle: "#9CA3AF",
      warnBg: "#3B2F0B",
      warnText: "#FDE68A",
      ok: "#4ADE80",
      err: "#F87171",
      warnStatus: "#FBBF24"
    };
  }
  return {
    pageBg: "#F3F4F6",
    cardBg: "#FFFFFF",
    utilityCardBg: "#EEF2F7",
    divider: "#D1D5DB",
    title: "#111827",
    body: "#1F2937",
    muted: "#4B5563",
    subtle: "#6B7280",
    warnBg: "#FEF3C7",
    warnText: "#92400E",
    ok: "#15803D",
    err: "#DC2626",
    warnStatus: "#B45309"
  };
}

function parseColorInt(hex) {
  if (typeof android !== "undefined" && android.graphics && android.graphics.Color) {
    return android.graphics.Color.parseColor(hex);
  }
  if (typeof colors !== "undefined" && colors && typeof colors.parseColor === "function") {
    return colors.parseColor(hex);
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

  ui.layout(
    `<scroll bg="${theme.pageBg}">` +
      '  <vertical padding="16">' +
      `    <text text="autojs-macro" textSize="22sp" textStyle="bold" textColor="${theme.title}" marginBottom="4"/>` +
      `    <text text="AI Android UI 매크로 에이전트 · 권한 · 모델 설정" textSize="12sp" textColor="${theme.subtle}" marginBottom="12"/>` +
      "" +
      `    <card cardBackgroundColor="${theme.cardBg}" cardCornerRadius="10" cardElevation="2" marginBottom="12">` +
      '      <vertical padding="12">' +
      '        <button id="btnToggleService" w="*" text="매크로 실행" style="Widget.AppCompat.Button.Colored" marginBottom="6"/>' +
      `        <text id="tvServiceStatus" text="상태: 확인 중..." textSize="12sp" textColor="${theme.muted}" marginBottom="4"/>` +
      `        <text text="실행 후 대상 앱에서 화면 가장자리의 [● AI] 탭을 눌러 사용하세요." textSize="11sp" textColor="${theme.subtle}"/>` +
      "      </vertical>" +
      "    </card>" +
      "" +
      `    <card cardBackgroundColor="${theme.cardBg}" cardCornerRadius="10" cardElevation="2" marginBottom="12">` +
      '      <vertical padding="12">' +
      `        <text text="1. 필수 권한 체크" textSize="16sp" textStyle="bold" textColor="${theme.title}" marginBottom="8"/>` +
      '        <horizontal gravity="center_vertical" marginBottom="6">' +
      `          <text id="tvAccessStatus" text="접근성 서비스: 확인 중..." w="0" layout_weight="1" marginRight="8" textSize="13sp" textColor="${theme.body}"/>` +
      '          <button id="btnAccessSettings" text="설정 열기" style="Widget.AppCompat.Button.Colored"/>' +
      "        </horizontal>" +
      `        <text text="※ Android 13+ 안내: 접근성이 차단된 경우 [설정 &gt; 앱 &gt; AutoJs6 &gt; 우측 상단 ⋮ &gt; 제한된 설정 허용]을 먼저 활성화한 뒤 접근성을 켜세요." textSize="11sp" textColor="${theme.warnText}" bg="${theme.warnBg}" padding="8" marginBottom="8"/>` +
      '        <horizontal gravity="center_vertical" marginBottom="6">' +
      `          <text id="tvOverlayStatus" text="다른 앱 위에 표시: 확인 중..." w="0" layout_weight="1" marginRight="8" textSize="13sp" textColor="${theme.body}"/>` +
      '          <button id="btnOverlaySettings" text="권한 허용" style="Widget.AppCompat.Button.Colored"/>' +
      "        </horizontal>" +
      '        <horizontal gravity="center_vertical" marginBottom="6">' +
      `          <text id="tvBatteryStatus" text="배터리 최적화 제외: 확인 중..." w="0" layout_weight="1" marginRight="8" textSize="13sp" textColor="${theme.body}"/>` +
      '          <button id="btnBatterySettings" text="제외 설정"/>' +
      "        </horizontal>" +
      '        <button id="btnRefreshPerm" w="*" text="권한 상태 새로고침" marginTop="4"/>' +
      "      </vertical>" +
      "    </card>" +
      "" +
      `    <card cardBackgroundColor="${theme.cardBg}" cardCornerRadius="10" cardElevation="2" marginBottom="12">` +
      '      <vertical padding="12">' +
      `        <text text="2. Gemini API 키 (로컬 보안 저장소)" textSize="16sp" textStyle="bold" textColor="${theme.title}" marginBottom="4"/>` +
      `        <text id="tvApiKeyStatus" text="저장 상태: 확인 중..." textSize="12sp" textColor="${theme.muted}" marginBottom="6"/>` +
      `        <input id="etApiKey" w="*" hint="Gemini API 키 입력" textColor="${theme.body}" textColorHint="${theme.subtle}" inputType="textPassword" singleLine="true"/>` +
      '        <horizontal marginTop="6">' +
      '          <button id="btnSaveApiKey" text="API 키 저장" w="0" layout_weight="1" marginRight="6" style="Widget.AppCompat.Button.Colored"/>' +
      '          <button id="btnClearApiKey" text="키 삭제" w="0" layout_weight="1"/>' +
      "        </horizontal>" +
      "      </vertical>" +
      "    </card>" +
      "" +
      `    <card cardBackgroundColor="${theme.cardBg}" cardCornerRadius="10" cardElevation="2" marginBottom="12">` +
      '      <vertical padding="12">' +
      `        <text text="3. AI 모델 및 안전 설정" textSize="16sp" textStyle="bold" textColor="${theme.title}" marginBottom="8"/>` +
      '        <horizontal gravity="center_vertical" marginBottom="4">' +
      `          <text text="기본 탐색 모델" w="0" layout_weight="1" marginRight="8" textSize="13sp" textColor="${theme.body}"/>` +
      '          <button id="btnFetchModels" text="최신 모델 불러오기" textSize="11sp"/>' +
      "        </horizontal>" +
      `        <text id="tvModelSource" text="모델 목록: 기본 프리셋 (Flash 추천)" textSize="11sp" textColor="${theme.muted}" marginBottom="4"/>` +
      '        <spinner id="spModel" w="*" entries="gemini-2.5-flash|gemini-2.5-flash-lite|gemini-3-flash-preview|gemini-2.5-pro" marginBottom="8"/>' +
      `        <text text="thinkingLevel (Gemini 3/4 전용)" textSize="13sp" textColor="${theme.body}" marginBottom="4"/>` +
      '        <spinner id="spThinkingLevel" w="*" entries="기본값(자동)|low|medium|high|xhigh" marginBottom="8"/>' +
      `        <text text="thinkingBudget (Gemini 2.5 전용, 0=최소 지연)" textSize="13sp" textColor="${theme.body}" marginBottom="4"/>` +
      `        <input id="etThinkingBudget" w="*" textColor="${theme.body}" inputType="number" singleLine="true" marginBottom="8"/>` +
      `        <text text="최대 실행 단계 수 (기본 25, 1~200)" textSize="13sp" textColor="${theme.body}" marginBottom="4"/>` +
      `        <input id="etMaxSteps" w="*" textColor="${theme.body}" inputType="number" singleLine="true" marginBottom="8"/>` +
      `        <Switch id="swUseDecisionRouter" w="*" text="하이브리드 모드 (Gemini Decision 1 우선 판단)" textColor="${theme.body}" marginBottom="6"/>` +
      `        <Switch id="swPiiMasking" w="*" text="PII 마스킹 활성화 (계좌·카드·전화·주민번호)" textColor="${theme.body}" marginBottom="6"/>` +
      `        <Switch id="swStopBeforePay" w="*" text="Stop-before-pay 안전 모드 (결제/송금 직전 정지)" textColor="${theme.body}" marginBottom="6"/>` +
      `        <Switch id="swSkipPermissions" w="*" text="Skip permissions (안전 모드 OFF 시 승인 없이 자동 진행)" textColor="${theme.body}" marginBottom="8"/>` +
      '        <button id="btnSaveConfig" w="*" text="설정 저장" style="Widget.AppCompat.Button.Colored"/>' +
      "      </vertical>" +
      "    </card>" +
      "" +
      `    <frame w="*" h="1" bg="${theme.divider}" marginTop="8" marginBottom="12"/>` +
      `    <text text="앱 관리" textSize="12sp" textStyle="bold" textColor="${theme.subtle}" marginBottom="6"/>` +
      `    <card cardBackgroundColor="${theme.utilityCardBg}" cardCornerRadius="10" cardElevation="1" marginBottom="16">` +
      '      <vertical padding="12">' +
      `        <text text="앱 업데이트 (GitHub Release)" textSize="16sp" textStyle="bold" textColor="${theme.title}" marginBottom="6"/>` +
      `        <text id="tvUpdateVersion" text="현재 버전: 확인 중..." textSize="12sp" textColor="${theme.muted}" marginBottom="6"/>` +
      `        <text text="업데이트 채널" textSize="13sp" textColor="${theme.body}" marginBottom="4"/>` +
      '        <spinner id="spUpdateChannel" w="*" entries="production (정식 릴리즈)|development (devel 최신)" marginBottom="6"/>' +
      `        <text id="tvUpdateStatus" text="상태: 대기 중" textSize="12sp" textColor="${theme.muted}" marginBottom="8"/>` +
      '        <horizontal>' +
      '          <button id="btnUpdateApp" text="업데이트 확인 및 적용" w="0" layout_weight="3" marginRight="6" textSize="12sp" maxLines="1" style="Widget.AppCompat.Button.Colored"/>' +
      '          <button id="btnRollbackUpdate" text="이전 버전 롤백" w="0" layout_weight="2" textSize="12sp" maxLines="1"/>' +
      "        </horizontal>" +
      "      </vertical>" +
      "    </card>" +
      "  </vertical>" +
      "</scroll>"
  );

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
        if (
          typeof android !== "undefined" &&
          android.content &&
          android.content.res &&
          android.content.res.ColorStateList &&
          typeof ui.btnToggleService.setBackgroundTintList === "function"
        ) {
          const stopBgInt = parseColorInt(SERVICE_STOP_BG_COLOR);
          if (stopBgInt !== null) {
            ui.btnToggleService.setBackgroundTintList(
              android.content.res.ColorStateList.valueOf(stopBgInt)
            );
          }
        } else if (typeof ui.btnToggleService.attr === "function") {
          ui.btnToggleService.attr("backgroundTint", SERVICE_STOP_BG_COLOR);
        }
        setTextColorSafe(ui.btnToggleService, SERVICE_STOP_TEXT_COLOR);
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
            const accentInt = resolveThemeAccentColorInt();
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
          setTextColorSafe(ui.btnToggleService, SERVICE_STOP_TEXT_COLOR);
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

  function refreshPermissionStatus() {
    const hasAccess = adapter.hasAccessibility();
    const hasOverlay = adapter.hasOverlayPermission();
    const hasBattery = adapter.isIgnoringBatteryOptimizations();

    ui.tvAccessStatus.setText("접근성 서비스: " + (hasAccess ? "활성화됨" : "미허용 (필수)"));
    ui.tvOverlayStatus.setText("다른 앱 위에 표시: " + (hasOverlay ? "허용됨" : "미허용 (필수)"));
    ui.tvBatteryStatus.setText("배터리 최적화 제외: " + (hasBattery ? "설정됨" : "권장 (미설정)"));

    setTextColorSafe(ui.tvAccessStatus, hasAccess ? theme.ok : theme.err);
    setTextColorSafe(ui.tvOverlayStatus, hasOverlay ? theme.ok : theme.err);
    setTextColorSafe(ui.tvBatteryStatus, hasBattery ? theme.ok : theme.warnStatus);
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

  let currentModelOptions = DEFAULT_MODEL_OPTIONS.slice();
  let isHydratingUi = false;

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
          } catch (err2) {
            // Ignore post-layout spinner sync error
          }
        });
      } catch (err3) {
        // Ignore spinner.post error
      }
    }
  }

  function renderModelSpinner(models, selectedModel, sourceLabel) {
    const list = Array.isArray(models) && models.length > 0 ? models.slice() : DEFAULT_MODEL_OPTIONS.slice();
    if (selectedModel && list.indexOf(selectedModel) === -1) {
      list.unshift(selectedModel);
    }
    currentModelOptions = list;

    isHydratingUi = true;
    try {
      if (typeof android !== "undefined" && android.widget && android.widget.ArrayAdapter) {
        const modelAdapter = new android.widget.ArrayAdapter(
          activity,
          android.R.layout.simple_spinner_item,
          currentModelOptions
        );
        modelAdapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        ui.spModel.setAdapter(modelAdapter);
      }

      const idx = currentModelOptions.indexOf(selectedModel);
      setSpinnerSelectionSafely(ui.spModel, idx >= 0 ? idx : 0);
      if (sourceLabel) {
        ui.tvModelSource.setText(sourceLabel);
      }
    } finally {
      isHydratingUi = false;
    }
  }

  function loadConfigToUi() {
    isHydratingUi = true;
    try {
      const cfg = settingsStore.getConfig();
      const models =
        Array.isArray(cfg.availableModels) && cfg.availableModels.length > 0
          ? cfg.availableModels
          : DEFAULT_MODEL_OPTIONS;
      const isPresetOnly =
        models.length === DEFAULT_MODEL_OPTIONS.length &&
        models.every(function (m, i) {
          return m === DEFAULT_MODEL_OPTIONS[i];
        });
      renderModelSpinner(
        models,
        cfg.model,
        isPresetOnly
          ? "모델 목록: 기본 프리셋 (2.5-flash / 2.5-flash-lite / 3-flash / 2.5-pro)"
          : `모델 목록: 저장된 최신 목록 (${models.length}개)`
      );

      const levelIdx = THINKING_LEVEL_OPTIONS.indexOf(String(cfg.thinkingLevel || ""));
      setSpinnerSelectionSafely(ui.spThinkingLevel, levelIdx >= 0 ? levelIdx : 0);
      ui.etThinkingBudget.setText(String(cfg.thinkingBudget));
      if (ui.etMaxSteps) {
        ui.etMaxSteps.setText(String(cfg.maxSteps));
      }
      if (ui.swUseDecisionRouter) {
        ui.swUseDecisionRouter.setChecked(cfg.useDecisionRouter !== false);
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
      isHydratingUi = false;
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

  try {
    if (ui.swStopBeforePay && typeof ui.swStopBeforePay.on === "function") {
      ui.swStopBeforePay.on("check", function () {
        syncSkipPermissionsUiState();
      });
    }
  } catch (err) {
    // Ignore switch listener error outside Android runtime
  }

  function persistCurrentConfigFromUi() {
    const selectedIdx = Number(ui.spModel.getSelectedItemPosition()) || 0;
    const selectedModel = currentModelOptions[selectedIdx] || DEFAULT_MODEL_OPTIONS[0];
    const levelIdx = Number(ui.spThinkingLevel.getSelectedItemPosition()) || 0;
    const selectedThinkingLevel = THINKING_LEVEL_OPTIONS[levelIdx] || "";
    const parsedBudget = parseInt(String(ui.etThinkingBudget.text() || "0"), 10);
    const budget = isNaN(parsedBudget) || parsedBudget < 0 ? 0 : parsedBudget;
    const rawMaxStepsText = ui.etMaxSteps ? String(ui.etMaxSteps.text() || "").trim() : "";
    const parsedMaxSteps = parseInt(rawMaxStepsText, 10);
    const maxSteps = rawMaxStepsText
      ? settingsModule.clampMaxSteps(parsedMaxSteps)
      : settingsModule.DEFAULT_CONFIG.maxSteps;
    if (ui.etMaxSteps) {
      ui.etMaxSteps.setText(String(maxSteps));
    }

    const channelIdx = Number(ui.spUpdateChannel.getSelectedItemPosition()) || 0;
    const selectedChannel = UPDATE_CHANNEL_OPTIONS[channelIdx] || UPDATE_CHANNEL_OPTIONS[0];

    const updated = settingsStore.updateConfig({
      model: selectedModel,
      availableModels: currentModelOptions.slice(),
      thinkingLevel: selectedThinkingLevel,
      thinkingBudget: budget,
      maxSteps: maxSteps,
      maxApiCalls: maxSteps,
      updateChannel: selectedChannel,
      useDecisionRouter: ui.swUseDecisionRouter ? Boolean(ui.swUseDecisionRouter.isChecked()) : true,
      piiMaskingEnabled: Boolean(ui.swPiiMasking.isChecked()),
      stopBeforePay: Boolean(ui.swStopBeforePay.isChecked()),
      skipPermissions: ui.swSkipPermissions ? Boolean(ui.swSkipPermissions.isChecked()) : false
    });

    adapter.broadcastEmit(BROADCAST_EVENTS.RELOAD_CONFIG, { updatedAt: adapter.now() });
    return updated;
  }

  try {
    if (
      ui.spModel &&
      typeof ui.spModel.setOnItemSelectedListener === "function" &&
      typeof android !== "undefined" &&
      android.widget &&
      android.widget.AdapterView
    ) {
      ui.spModel.setOnItemSelectedListener(
        new android.widget.AdapterView.OnItemSelectedListener({
          onItemSelected: function (parent, view, position) {
            if (isHydratingUi) {
              return;
            }
            const chosen = currentModelOptions[Number(position) || 0];
            if (chosen) {
              settingsStore.updateConfig({
                model: chosen,
                availableModels: currentModelOptions.slice()
              });
              adapter.broadcastEmit(BROADCAST_EVENTS.RELOAD_CONFIG, { updatedAt: adapter.now() });
            }
          },
          onNothingSelected: function () {}
        })
      );
    }
  } catch (err) {
    // Ignore spinner listener attachment error outside full Android widget runtime
  }

  let isFetchingModels = false;

  ui.btnFetchModels.on("click", function () {
    if (isFetchingModels) {
      return;
    }
    const currentSelected =
      currentModelOptions[Number(ui.spModel.getSelectedItemPosition()) || 0] ||
      settingsStore.getConfig().model ||
      DEFAULT_MODEL_OPTIONS[0];

    if (!settingsStore.hasApiKey()) {
      const savedCfg = settingsStore.getConfig();
      const preserved =
        Array.isArray(savedCfg.availableModels) && savedCfg.availableModels.length > 0
          ? savedCfg.availableModels
          : DEFAULT_MODEL_OPTIONS;
      renderModelSpinner(
        preserved,
        currentSelected,
        "모델 목록: 저장된 목록 유지 (API 키 저장 후 최신 목록 조회 가능)"
      );
      adapter.toast("API 키를 먼저 저장하면 최신 모델 목록을 불러올 수 있습니다.");
      return;
    }

    isFetchingModels = true;
    ui.tvModelSource.setText("모델 목록: Gemini API에서 최신 목록 조회 중...");

    adapter.startThread(function () {
      try {
        const client = geminiClientModule.createGeminiClient({
          adapter: adapter,
          getApiKey: function () {
            return settingsStore.getApiKey();
          },
          timeoutMs: 15000
        });
        const res = client.listModels({ fallbackOnError: true });
        const fetched = Array.isArray(res.models) && res.models.length > 0 ? res.models : [];

        if (res.ok && res.source === "api" && fetched.length > 0) {
          settingsStore.updateConfig({
            availableModels: fetched,
            model: currentSelected
          });
          adapter.runOnUi(function () {
            renderModelSpinner(
              fetched,
              currentSelected,
              `모델 목록: API 최신 목록 (${fetched.length}개)`
            );
            adapter.toast(`최신 Gemini 모델 ${fetched.length}개를 불러왔습니다.`);
          });
        } else {
          const fallbackList =
            currentModelOptions.length > 0 ? currentModelOptions.slice() : DEFAULT_MODEL_OPTIONS.slice();
          adapter.runOnUi(function () {
            renderModelSpinner(
              fallbackList,
              currentSelected,
              "모델 목록: 조회 실패 — 기존 목록 유지"
            );
            adapter.toast("최신 모델 조회 실패 — 기존 모델 설정을 유지합니다.");
          });
        }
      } catch (err) {
        const fallbackList =
          currentModelOptions.length > 0 ? currentModelOptions.slice() : DEFAULT_MODEL_OPTIONS.slice();
        adapter.runOnUi(function () {
          renderModelSpinner(
            fallbackList,
            currentSelected,
            "모델 목록: 조회 오류 — 기존 목록 유지"
          );
          adapter.toast("모델 조회 중 오류 발생 — 기존 모델 설정을 유지합니다.");
        });
      } finally {
        isFetchingModels = false;
      }
    });
  });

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
    adapter.toast(`설정을 저장했습니다. (${saved.model} · 최대 ${saved.maxSteps}단계)`);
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
    ui.btnRollbackUpdate.setEnabled(backupExists && !isUpdating);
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
    ui.btnUpdateApp.setEnabled(false);
    ui.btnRollbackUpdate.setEnabled(false);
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
          ui.btnUpdateApp.setEnabled(true);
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
    ui.btnUpdateApp.setEnabled(false);
    ui.btnRollbackUpdate.setEnabled(false);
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
          ui.btnUpdateApp.setEnabled(true);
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

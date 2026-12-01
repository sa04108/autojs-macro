"use strict";

/**
 * Gemini REST API Client (v1beta)
 * - Authenticates exclusively via x-goog-api-key HTTP header (never URL query).
 * - Supports Structured JSON output (responseMimeType + responseSchema).
 * - Supports thinkingConfig on Gemini 2.5 models.
 * - Explicit timeout (45s), exponential backoff retry on 429/5xx/transient errors.
 * - Integrates OkHttp Call.cancel() with CancellationToken for immediate stop.
 */

const GEMINI_API_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

const FALLBACK_MODELS = [
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-3-flash-preview",
  "gemini-2.5-pro"
];

const VALID_THINKING_LEVELS = ["low", "medium", "high", "xhigh"];
const DEFAULT_DECISION_MODEL = "gemini-decision-1";

function GeminiError(code, message, details) {
  const err = new Error(message || code);
  err.name = "GeminiError";
  err.code = code || "GEMINI_ERROR";
  if (details && typeof details === "object") {
    if (details.status !== undefined) {
      err.status = details.status;
    }
    if (details.retryable !== undefined) {
      err.retryable = Boolean(details.retryable);
    }
    err.details = details;
  }
  return err;
}

function normalizeModelId(model) {
  return String(model || "")
    .trim()
    .replace(/^models\//i, "");
}

function supportsThinkingConfig(model) {
  return /gemini-2\.5-/i.test(normalizeModelId(model));
}

function supportsThinkingLevel(model) {
  return /^gemini-[34](?:\.|-)/i.test(normalizeModelId(model));
}

function buildGenerateContentRequest(options) {
  const opts = options || {};
  const apiKey = String(opts.apiKey || "").trim();
  if (!apiKey) {
    throw GeminiError("MISSING_API_KEY", "Gemini API key is not configured", { retryable: false });
  }

  const model = normalizeModelId(opts.model || FALLBACK_MODELS[0]);
  const baseUrl = String(opts.baseUrl || GEMINI_API_BASE_URL).replace(/\/+$/, "");
  const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;

  const userParts = [];
  if (opts.userPrompt) {
    userParts.push({ text: String(opts.userPrompt) });
  }
  if (opts.imageBase64) {
    userParts.push({
      inlineData: {
        mimeType: opts.imageMimeType || "image/jpeg",
        data: String(opts.imageBase64)
      }
    });
  }

  const generationConfig = {
    responseMimeType: "application/json"
  };

  if (opts.responseSchema && typeof opts.responseSchema === "object") {
    generationConfig.responseSchema = opts.responseSchema;
  }
  if (typeof opts.temperature === "number") {
    generationConfig.temperature = opts.temperature;
  }
  const normalizedLevel = String(opts.thinkingLevel || "").trim().toLowerCase();
  if (supportsThinkingLevel(model) && VALID_THINKING_LEVELS.indexOf(normalizedLevel) !== -1) {
    generationConfig.thinkingConfig = {
      thinkingLevel: normalizedLevel
    };
  } else if (supportsThinkingConfig(model) && typeof opts.thinkingBudget === "number" && opts.thinkingBudget >= 0) {
    generationConfig.thinkingConfig = {
      thinkingBudget: Math.floor(opts.thinkingBudget)
    };
  }

  const body = {
    contents: [
      {
        role: "user",
        parts: userParts
      }
    ],
    generationConfig: generationConfig
  };

  if (opts.systemInstruction) {
    body.systemInstruction = {
      parts: [{ text: String(opts.systemInstruction) }]
    };
  }

  return {
    url: url,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey
    },
    body: body
  };
}

function buildListModelsRequest(options) {
  const opts = options || {};
  const apiKey = String(opts.apiKey || "").trim();
  if (!apiKey) {
    throw GeminiError("MISSING_API_KEY", "Gemini API key is not configured", { retryable: false });
  }

  const baseUrl = String(opts.baseUrl || GEMINI_API_BASE_URL).replace(/\/+$/, "");
  const queryParts = [];
  const pageSize = typeof opts.pageSize === "number" && opts.pageSize > 0 ? Math.floor(opts.pageSize) : 100;
  queryParts.push(`pageSize=${encodeURIComponent(String(pageSize))}`);
  if (opts.pageToken) {
    queryParts.push(`pageToken=${encodeURIComponent(String(opts.pageToken))}`);
  }

  return {
    url: `${baseUrl}/models?${queryParts.join("&")}`,
    method: "GET",
    headers: {
      "x-goog-api-key": apiKey
    },
    body: null
  };
}

function modelSortScore(modelId) {
  const id = String(modelId || "").toLowerCase();
  const fallbackIdx = FALLBACK_MODELS.indexOf(id);
  if (fallbackIdx !== -1) {
    return 10000 - fallbackIdx * 10;
  }
  const verMatch = id.match(/^gemini-(\d+)(?:\.(\d+))?/);
  if (!verMatch) {
    return 0;
  }
  const major = parseInt(verMatch[1], 10) || 0;
  const minor = parseInt(verMatch[2] || "0", 10) || 0;
  return major * 1000 + minor * 10;
}

function isSupportedChatModel(entry) {
  if (!entry || typeof entry !== "object") {
    return false;
  }
  const id = normalizeModelId(entry.name);
  if (!/^gemini-/i.test(id)) {
    return false;
  }
  if (/embedding|imagen|veo|tts|aqa|robotics|audio-only/i.test(id)) {
    return false;
  }
  const methods = entry.supportedGenerationMethods;
  if (Array.isArray(methods) && methods.indexOf("generateContent") === -1) {
    return false;
  }
  return true;
}

function parseListModelsResponse(rawResponse) {
  let payload = rawResponse;
  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload);
    } catch (err) {
      throw GeminiError("INVALID_HTTP_BODY", "Failed to parse Gemini models list response as JSON", {
        retryable: false
      });
    }
  }

  if (!payload || typeof payload !== "object") {
    throw GeminiError("EMPTY_RESPONSE", "Gemini models list payload is empty", { retryable: false });
  }

  const rawList = Array.isArray(payload.models) ? payload.models : [];
  const seen = {};
  const detailed = [];

  for (let i = 0; i < rawList.length; i += 1) {
    const entry = rawList[i];
    if (!isSupportedChatModel(entry)) {
      continue;
    }
    const id = normalizeModelId(entry.name);
    if (!id || seen[id]) {
      continue;
    }
    seen[id] = true;
    detailed.push({
      id: id,
      displayName: String(entry.displayName || id),
      description: String(entry.description || "")
    });
  }

  detailed.sort(function (a, b) {
    const diff = modelSortScore(b.id) - modelSortScore(a.id);
    if (diff !== 0) {
      return diff;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const ids = [];
  for (let j = 0; j < detailed.length; j += 1) {
    ids.push(detailed[j].id);
  }

  return {
    models: ids,
    detailedModels: detailed,
    nextPageToken: payload.nextPageToken ? String(payload.nextPageToken) : null
  };
}

function stripMarkdownFences(text) {
  const trimmed = String(text || "").trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch) {
    return fenceMatch[1].trim();
  }
  return trimmed;
}

function extractJsonFromGeminiResponse(rawResponse) {
  let payload = rawResponse;
  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload);
    } catch (err) {
      throw GeminiError("INVALID_HTTP_BODY", "Failed to parse Gemini HTTP response body as JSON", {
        retryable: false
      });
    }
  }

  if (!payload || typeof payload !== "object") {
    throw GeminiError("EMPTY_RESPONSE", "Gemini response payload is empty", { retryable: false });
  }

  const candidates = payload.candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw GeminiError("NO_CANDIDATES", "Gemini returned no candidates", { retryable: false });
  }

  const content = candidates[0] && candidates[0].content;
  const parts = content && Array.isArray(content.parts) ? content.parts : [];
  const textChunks = [];
  for (let i = 0; i < parts.length; i += 1) {
    if (parts[i] && typeof parts[i].text === "string") {
      textChunks.push(parts[i].text);
    }
  }

  const combined = stripMarkdownFences(textChunks.join("\n"));
  if (!combined) {
    throw GeminiError("EMPTY_TEXT_PART", "Gemini candidate contained no text", { retryable: false });
  }

  try {
    return JSON.parse(combined);
  } catch (parseErr) {
    throw GeminiError("INVALID_JSON_RESPONSE", "Gemini output text is not valid JSON", {
      retryable: false,
      rawTextPreview: combined.slice(0, 200)
    });
  }
}

function createOkHttpTransport() {
  const clientByTimeout = {};

  return function okHttpTransport(req, opts) {
    if (typeof Packages === "undefined" || !Packages.okhttp3) {
      throw GeminiError(
        "NO_HTTP_TRANSPORT",
        "OkHttp3 is unavailable outside AutoJs6 runtime; inject options.transport for testing",
        { retryable: false }
      );
    }

    const okhttp3 = Packages.okhttp3;
    const TimeUnit = java.util.concurrent.TimeUnit;
    const timeoutMs = opts.timeoutMs || 45000;

    let client = clientByTimeout[timeoutMs];
    if (!client) {
      client = new okhttp3.OkHttpClient.Builder()
        .connectTimeout(timeoutMs, TimeUnit.MILLISECONDS)
        .readTimeout(timeoutMs, TimeUnit.MILLISECONDS)
        .writeTimeout(timeoutMs, TimeUnit.MILLISECONDS)
        .build();
      clientByTimeout[timeoutMs] = client;
    }

    const method = String(req.method || "POST").toUpperCase();
    const builder = new okhttp3.Request.Builder().url(req.url);
    if (method === "GET") {
      builder.get();
    } else {
      const mediaType = okhttp3.MediaType.parse("application/json; charset=utf-8");
      const requestBody = okhttp3.RequestBody.create(mediaType, JSON.stringify(req.body || {}));
      builder.post(requestBody);
    }

    const headerKeys = Object.keys(req.headers || {});
    for (let i = 0; i < headerKeys.length; i += 1) {
      builder.addHeader(headerKeys[i], String(req.headers[headerKeys[i]]));
    }

    const call = client.newCall(builder.build());
    let unregister = null;
    if (opts.token && typeof opts.token.registerCancellable === "function") {
      unregister = opts.token.registerCancellable({
        cancel: function () {
          const doCancel = function () {
            try {
              call.cancel();
            } catch (cancelErr) {
              // Ignore OkHttp cancel errors
            }
          };
          if (
            typeof java !== "undefined" &&
            java &&
            java.lang &&
            java.lang.Thread &&
            java.lang.Runnable
          ) {
            try {
              const t = new java.lang.Thread(
                new java.lang.Runnable({
                  run: doCancel
                })
              );
              t.start();
              return;
            } catch (threadErr) {
              // Fallback below
            }
          }
          if (opts.adapter && typeof opts.adapter.startThread === "function") {
            try {
              opts.adapter.startThread(doCancel);
              return;
            } catch (adapterErr) {
              // Fallback below
            }
          }
          doCancel();
        }
      });
    }

    let response = null;
    try {
      response = call.execute();
      const status = Number(response.code());
      const bodyObj = response.body();
      const bodyText = bodyObj ? String(bodyObj.string()) : "";
      const retryAfter = response.header("Retry-After");
      return {
        status: status,
        body: bodyText,
        headers: retryAfter ? { "retry-after": String(retryAfter) } : {}
      };
    } finally {
      if (response && typeof response.close === "function") {
        try {
          response.close();
        } catch (closeErr) {
          // Ignore close error
        }
      }
      if (unregister) {
        unregister();
      }
    }
  };
}

function isRetryableStatus(status) {
  return status === 429 || (status >= 500 && status <= 599);
}

function isNonRetryableClientStatus(status) {
  return status === 400 || status === 401 || status === 403 || status === 404;
}

function sleepWithCancelCheck(adapter, ms, token) {
  if (token && typeof token.throwIfCancelled === "function") {
    token.throwIfCancelled();
  }
  if (!adapter || typeof adapter.sleep !== "function" || ms <= 0) {
    return;
  }
  try {
    adapter.sleep(ms);
  } catch (err) {
    if (token && typeof token.isCancelled === "function" && token.isCancelled()) {
      token.throwIfCancelled();
    }
    throw err;
  }
  if (token && typeof token.throwIfCancelled === "function") {
    token.throwIfCancelled();
  }
}

function buildDecisionRequest(options) {
  const opts = options || {};
  const apiKey = String(opts.apiKey || "").trim();
  if (!apiKey) {
    throw GeminiError("MISSING_API_KEY", "Gemini API key is not configured", { retryable: false });
  }
  if (!opts.questions || typeof opts.questions !== "object" || Object.keys(opts.questions).length === 0) {
    throw GeminiError("INVALID_DECISION_QUESTIONS", "Decisions API requires a non-empty questions map", {
      retryable: false
    });
  }

  const model = normalizeModelId(opts.model || DEFAULT_DECISION_MODEL);
  const baseUrl = String(opts.baseUrl || GEMINI_API_BASE_URL).replace(/\/+$/, "");
  const url = `${baseUrl}/decisions`;

  let inputPayload;
  if (Array.isArray(opts.input)) {
    inputPayload = opts.input.slice();
    if (opts.imageBase64) {
      inputPayload.push({
        type: "image",
        data: String(opts.imageBase64),
        mime_type: opts.imageMimeType || "image/jpeg",
        resolution: opts.imageResolution || "medium"
      });
    }
  } else if (opts.imageBase64) {
    inputPayload = [
      { type: "text", text: String(opts.input || "") },
      {
        type: "image",
        data: String(opts.imageBase64),
        mime_type: opts.imageMimeType || "image/jpeg",
        resolution: opts.imageResolution || "medium"
      }
    ];
  } else {
    inputPayload = String(opts.input || "");
  }

  const body = {
    model: model,
    input: inputPayload,
    questions: opts.questions
  };

  return {
    url: url,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey
    },
    body: body
  };
}

function parseDecisionResponse(rawBody) {
  let payload = rawBody;
  if (typeof rawBody === "string") {
    try {
      payload = JSON.parse(rawBody);
    } catch (err) {
      throw GeminiError("INVALID_JSON", `Failed to parse Gemini Decisions response body: ${err.message}`, {
        retryable: false
      });
    }
  }

  if (!payload || typeof payload !== "object") {
    throw GeminiError("EMPTY_RESPONSE", "Gemini Decisions API returned empty response", { retryable: true });
  }

  if (payload.error) {
    const errMsg = payload.error.message || JSON.stringify(payload.error);
    const errCode = payload.error.code || "DECISION_API_ERROR";
    throw GeminiError(String(errCode), `Gemini Decisions API error: ${errMsg}`, {
      retryable: false
    });
  }

  if (!payload.answers || typeof payload.answers !== "object") {
    throw GeminiError("MISSING_ANSWERS", "Gemini Decisions API response missing answers map", {
      retryable: true
    });
  }

  const usageRaw = payload.usage && typeof payload.usage === "object" ? payload.usage : {};
  const usage = {
    totalInputTokens: Number(usageRaw.total_input_tokens || usageRaw.input_tokens || 0),
    totalOutputTokens: Number(usageRaw.total_output_tokens || usageRaw.output_tokens || 0),
    totalTokens: Number(usageRaw.total_tokens || 0)
  };

  return {
    answers: payload.answers,
    usage: usage,
    raw: payload
  };
}

function createGeminiClient(options) {
  const opts = options || {};
  const adapter = opts.adapter || null;
  const defaultModel = opts.model || FALLBACK_MODELS[0];
  const defaultThinkingBudget = opts.thinkingBudget;
  const defaultThinkingLevel = opts.thinkingLevel || "";
  const timeoutMs = typeof opts.timeoutMs === "number" && opts.timeoutMs > 0 ? opts.timeoutMs : 45000;
  const maxRetries = typeof opts.maxRetries === "number" && opts.maxRetries >= 0 ? Math.floor(opts.maxRetries) : 3;
  const baseDelayMs = typeof opts.baseDelayMs === "number" && opts.baseDelayMs >= 0 ? opts.baseDelayMs : 1000;
  const transport = typeof opts.transport === "function" ? opts.transport : createOkHttpTransport();
  const baseUrl = opts.baseUrl || GEMINI_API_BASE_URL;

  function resolveApiKey(callOpts) {
    if (callOpts && callOpts.apiKey) {
      return callOpts.apiKey;
    }
    if (typeof opts.getApiKey === "function") {
      return opts.getApiKey();
    }
    return opts.apiKey || "";
  }

  function executeWithRetry(req, callOpts) {
    const cOpts = callOpts || {};
    const token = cOpts.token || cOpts.cancellationToken || null;
    const onStatus =
      typeof cOpts.onStatus === "function"
        ? cOpts.onStatus
        : typeof opts.onStatus === "function"
          ? opts.onStatus
          : null;
    const modelName = normalizeModelId(cOpts.model || defaultModel);
    const retries =
      typeof cOpts.maxRetries === "number" && cOpts.maxRetries >= 0
        ? Math.floor(cOpts.maxRetries)
        : maxRetries;
    const maxAttempts = retries + 1;
    const nowFn =
      adapter && typeof adapter.now === "function"
        ? adapter.now
        : function () {
            return Date.now();
          };

    function emitStatus(evt) {
      if (!onStatus) {
        return;
      }
      try {
        onStatus(evt);
      } catch (statusErr) {
        // Never allow status listener error to interrupt API request
      }
    }

    let lastError = null;

    for (let attempt = 0; attempt <= retries; attempt += 1) {
      if (token && typeof token.throwIfCancelled === "function") {
        token.throwIfCancelled();
      }

      const attemptStartedAt = nowFn();
      emitStatus({
        type: "request_start",
        model: modelName,
        attempt: attempt + 1,
        maxAttempts: maxAttempts,
        hasImage: Boolean(cOpts.imageBase64),
        timeoutMs: cOpts.timeoutMs || timeoutMs
      });

      try {
        const httpRes = transport(req, {
          timeoutMs: cOpts.timeoutMs || timeoutMs,
          token: token,
          attempt: attempt,
          adapter: adapter
        });

        if (token && typeof token.throwIfCancelled === "function") {
          token.throwIfCancelled();
        }

        const status = httpRes && typeof httpRes.status === "number" ? httpRes.status : 0;
        const durationMs = Math.max(0, nowFn() - attemptStartedAt);

        if (status >= 200 && status < 300) {
          emitStatus({
            type: "request_done",
            model: modelName,
            attempt: attempt + 1,
            maxAttempts: maxAttempts,
            status: status,
            durationMs: durationMs
          });
          return {
            status: status,
            body: httpRes.body,
            attempts: attempt + 1,
            durationMs: durationMs
          };
        }

        if (isNonRetryableClientStatus(status)) {
          emitStatus({
            type: "request_error",
            model: modelName,
            attempt: attempt + 1,
            maxAttempts: maxAttempts,
            status: status,
            code: `HTTP_${status}`,
            retryable: false,
            durationMs: durationMs
          });
          throw GeminiError(
            `HTTP_${status}`,
            `Gemini API request rejected with status ${status}`,
            { status: status, retryable: false }
          );
        }

        if (isRetryableStatus(status)) {
          lastError = GeminiError(
            `HTTP_${status}`,
            `Gemini API transient error with status ${status}`,
            { status: status, retryable: true }
          );
          if (attempt < retries) {
            const backoffMs = baseDelayMs * Math.pow(2, attempt);
            emitStatus({
              type: "request_retry",
              model: modelName,
              attempt: attempt + 1,
              maxAttempts: maxAttempts,
              status: status,
              code: `HTTP_${status}`,
              delayMs: backoffMs,
              durationMs: durationMs
            });
            sleepWithCancelCheck(adapter, backoffMs, token);
            continue;
          }
          emitStatus({
            type: "request_error",
            model: modelName,
            attempt: attempt + 1,
            maxAttempts: maxAttempts,
            status: status,
            code: `HTTP_${status}`,
            retryable: true,
            durationMs: durationMs
          });
          throw lastError;
        }

        emitStatus({
          type: "request_error",
          model: modelName,
          attempt: attempt + 1,
          maxAttempts: maxAttempts,
          status: status,
          code: `HTTP_${status}`,
          retryable: false,
          durationMs: durationMs
        });
        throw GeminiError(
          `HTTP_${status}`,
          `Gemini API unexpected status ${status}`,
          { status: status, retryable: false }
        );
      } catch (err) {
        if (err && err.isCancelledError) {
          throw err;
        }
        if (token && typeof token.isCancelled === "function" && token.isCancelled()) {
          token.throwIfCancelled();
        }
        if (err && err.name === "GeminiError" && err.retryable === false) {
          throw err;
        }

        const durationMs = Math.max(0, nowFn() - attemptStartedAt);
        lastError =
          err && err.name === "GeminiError"
            ? err
            : GeminiError("NETWORK_ERROR", (err && err.message) || "Transient network error", {
                retryable: true
              });

        if (attempt < retries) {
          const delayMs = baseDelayMs * Math.pow(2, attempt);
          emitStatus({
            type: "request_retry",
            model: modelName,
            attempt: attempt + 1,
            maxAttempts: maxAttempts,
            status: lastError.status || 0,
            code: lastError.code || "NETWORK_ERROR",
            message: lastError.message,
            delayMs: delayMs,
            durationMs: durationMs
          });
          sleepWithCancelCheck(adapter, delayMs, token);
          continue;
        }
        emitStatus({
          type: "request_error",
          model: modelName,
          attempt: attempt + 1,
          maxAttempts: maxAttempts,
          status: lastError.status || 0,
          code: lastError.code || "NETWORK_ERROR",
          message: lastError.message,
          retryable: true,
          durationMs: durationMs
        });
        throw lastError;
      }
    }

    throw lastError || GeminiError("RETRY_EXHAUSTED", "Gemini API retries exhausted");
  }

  function generateJson(callOpts) {
    const cOpts = callOpts || {};
    const token = cOpts.token || cOpts.cancellationToken || null;
    if (token && typeof token.throwIfCancelled === "function") {
      token.throwIfCancelled();
    }

    const req = buildGenerateContentRequest({
      apiKey: resolveApiKey(cOpts),
      model: cOpts.model || defaultModel,
      baseUrl: baseUrl,
      systemInstruction: cOpts.systemInstruction,
      userPrompt: cOpts.userPrompt,
      imageBase64: cOpts.imageBase64,
      imageMimeType: cOpts.imageMimeType,
      responseSchema: cOpts.responseSchema,
      temperature: cOpts.temperature,
      thinkingLevel:
        cOpts.thinkingLevel !== undefined ? cOpts.thinkingLevel : defaultThinkingLevel,
      thinkingBudget:
        cOpts.thinkingBudget !== undefined ? cOpts.thinkingBudget : defaultThinkingBudget
    });

    const httpRes = executeWithRetry(req, cOpts);
    const parsed = extractJsonFromGeminiResponse(httpRes.body);
    return {
      ok: true,
      data: parsed,
      status: httpRes.status,
      attempts: httpRes.attempts,
      durationMs: httpRes.durationMs
    };
  }

  function decide(callOpts) {
    const cOpts = callOpts || {};
    const token = cOpts.token || cOpts.cancellationToken || null;
    if (token && typeof token.throwIfCancelled === "function") {
      token.throwIfCancelled();
    }

    const req = buildDecisionRequest({
      apiKey: resolveApiKey(cOpts),
      model: cOpts.model || DEFAULT_DECISION_MODEL,
      baseUrl: baseUrl,
      input: cOpts.input,
      imageBase64: cOpts.imageBase64,
      imageMimeType: cOpts.imageMimeType,
      imageResolution: cOpts.imageResolution,
      questions: cOpts.questions
    });

    const httpRes = executeWithRetry(req, cOpts);
    const parsed = parseDecisionResponse(httpRes.body);
    return {
      ok: true,
      answers: parsed.answers,
      usage: parsed.usage,
      status: httpRes.status,
      attempts: httpRes.attempts,
      durationMs: httpRes.durationMs
    };
  }

  function listModels(callOpts) {
    const cOpts = callOpts || {};
    const token = cOpts.token || cOpts.cancellationToken || null;
    const maxPages =
      typeof cOpts.maxPages === "number" && cOpts.maxPages > 0 ? Math.floor(cOpts.maxPages) : 3;
    const fallbackOnError = cOpts.fallbackOnError !== false;

    try {
      if (token && typeof token.throwIfCancelled === "function") {
        token.throwIfCancelled();
      }

      const apiKey = resolveApiKey(cOpts);
      const seen = {};
      const allDetailed = [];
      let pageToken = null;

      for (let page = 0; page < maxPages; page += 1) {
        const req = buildListModelsRequest({
          apiKey: apiKey,
          baseUrl: baseUrl,
          pageSize: cOpts.pageSize || 100,
          pageToken: pageToken
        });
        const httpRes = executeWithRetry(req, {
          timeoutMs: cOpts.timeoutMs || Math.min(timeoutMs, 15000),
          maxRetries: cOpts.maxRetries !== undefined ? cOpts.maxRetries : 1,
          token: token
        });
        const parsed = parseListModelsResponse(httpRes.body);
        for (let i = 0; i < parsed.detailedModels.length; i += 1) {
          const item = parsed.detailedModels[i];
          if (!seen[item.id]) {
            seen[item.id] = true;
            allDetailed.push(item);
          }
        }
        if (!parsed.nextPageToken) {
          break;
        }
        pageToken = parsed.nextPageToken;
      }

      allDetailed.sort(function (a, b) {
        const diff = modelSortScore(b.id) - modelSortScore(a.id);
        if (diff !== 0) {
          return diff;
        }
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });

      const modelIds = [];
      for (let j = 0; j < allDetailed.length; j += 1) {
        modelIds.push(allDetailed[j].id);
      }

      if (modelIds.length === 0) {
        return {
          ok: false,
          source: "fallback",
          models: FALLBACK_MODELS.slice(),
          detailedModels: [],
          reason: "empty_model_list"
        };
      }

      return {
        ok: true,
        source: "api",
        models: modelIds,
        detailedModels: allDetailed
      };
    } catch (err) {
      if (err && err.isCancelledError) {
        throw err;
      }
      if (!fallbackOnError) {
        throw err;
      }
      return {
        ok: false,
        source: "fallback",
        models: FALLBACK_MODELS.slice(),
        detailedModels: [],
        reason: (err && err.code) || "LIST_MODELS_FAILED",
        error: (err && err.message) || String(err)
      };
    }
  }

  return {
    generateJson: generateJson,
    decide: decide,
    listModels: listModels
  };
}

module.exports = {
  GEMINI_API_BASE_URL: GEMINI_API_BASE_URL,
  FALLBACK_MODELS: FALLBACK_MODELS,
  VALID_THINKING_LEVELS: VALID_THINKING_LEVELS,
  DEFAULT_DECISION_MODEL: DEFAULT_DECISION_MODEL,
  GeminiError: GeminiError,
  normalizeModelId: normalizeModelId,
  supportsThinkingConfig: supportsThinkingConfig,
  supportsThinkingLevel: supportsThinkingLevel,
  buildGenerateContentRequest: buildGenerateContentRequest,
  buildDecisionRequest: buildDecisionRequest,
  parseDecisionResponse: parseDecisionResponse,
  buildListModelsRequest: buildListModelsRequest,
  parseListModelsResponse: parseListModelsResponse,
  extractJsonFromGeminiResponse: extractJsonFromGeminiResponse,
  createGeminiClient: createGeminiClient
};

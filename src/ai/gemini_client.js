"use strict";

/**
 * Gemini Decision 1 REST API Client (v1beta/decisions)
 * - Classification-only client (no generative token models).
 * - Authenticates exclusively via x-goog-api-key HTTP header (never URL query).
 * - Explicit timeout (45s), exponential backoff retry on 429/5xx/transient errors.
 * - Integrates OkHttp Call.cancel() with CancellationToken for immediate stop.
 */

const GEMINI_API_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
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
  const defaultModel = normalizeModelId(opts.model || DEFAULT_DECISION_MODEL) || DEFAULT_DECISION_MODEL;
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
            `Gemini Decisions API request rejected with status ${status}`,
            { status: status, retryable: false }
          );
        }

        if (isRetryableStatus(status)) {
          lastError = GeminiError(
            `HTTP_${status}`,
            `Gemini Decisions API transient error with status ${status}`,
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
          `Gemini Decisions API unexpected status ${status}`,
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

    throw lastError || GeminiError("RETRY_EXHAUSTED", "Gemini Decisions API retries exhausted");
  }

  function decide(callOpts) {
    const cOpts = callOpts || {};
    const token = cOpts.token || cOpts.cancellationToken || null;
    if (token && typeof token.throwIfCancelled === "function") {
      token.throwIfCancelled();
    }

    const req = buildDecisionRequest({
      apiKey: resolveApiKey(cOpts),
      model: cOpts.model || defaultModel,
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

  return {
    decide: decide
  };
}

module.exports = {
  GEMINI_API_BASE_URL: GEMINI_API_BASE_URL,
  DEFAULT_DECISION_MODEL: DEFAULT_DECISION_MODEL,
  GeminiError: GeminiError,
  normalizeModelId: normalizeModelId,
  buildDecisionRequest: buildDecisionRequest,
  parseDecisionResponse: parseDecisionResponse,
  createGeminiClient: createGeminiClient
};

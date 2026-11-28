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

function supportsThinkingConfig(model) {
  return /gemini-2\.5-/i.test(String(model || ""));
}

function buildGenerateContentRequest(options) {
  const opts = options || {};
  const apiKey = String(opts.apiKey || "").trim();
  if (!apiKey) {
    throw GeminiError("MISSING_API_KEY", "Gemini API key is not configured", { retryable: false });
  }

  const model = String(opts.model || "gemini-2.5-flash").trim();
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
  if (supportsThinkingConfig(model) && typeof opts.thinkingBudget === "number" && opts.thinkingBudget >= 0) {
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

    const mediaType = okhttp3.MediaType.parse("application/json; charset=utf-8");
    const requestBody = okhttp3.RequestBody.create(mediaType, JSON.stringify(req.body));

    const builder = new okhttp3.Request.Builder().url(req.url).post(requestBody);
    const headerKeys = Object.keys(req.headers || {});
    for (let i = 0; i < headerKeys.length; i += 1) {
      builder.addHeader(headerKeys[i], String(req.headers[headerKeys[i]]));
    }

    const call = client.newCall(builder.build());
    let unregister = null;
    if (opts.token && typeof opts.token.registerCancellable === "function") {
      unregister = opts.token.registerCancellable({
        cancel: function () {
          call.cancel();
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

function createGeminiClient(options) {
  const opts = options || {};
  const adapter = opts.adapter || null;
  const defaultModel = opts.model || "gemini-2.5-flash";
  const defaultThinkingBudget = opts.thinkingBudget;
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
      thinkingBudget:
        cOpts.thinkingBudget !== undefined ? cOpts.thinkingBudget : defaultThinkingBudget
    });

    let lastError = null;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (token && typeof token.throwIfCancelled === "function") {
        token.throwIfCancelled();
      }

      try {
        const httpRes = transport(req, {
          timeoutMs: cOpts.timeoutMs || timeoutMs,
          token: token,
          attempt: attempt
        });

        if (token && typeof token.throwIfCancelled === "function") {
          token.throwIfCancelled();
        }

        const status = httpRes && typeof httpRes.status === "number" ? httpRes.status : 0;

        if (status >= 200 && status < 300) {
          const parsed = extractJsonFromGeminiResponse(httpRes.body);
          return {
            ok: true,
            data: parsed,
            status: status,
            attempts: attempt + 1
          };
        }

        if (isNonRetryableClientStatus(status)) {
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
          if (attempt < maxRetries) {
            const backoffMs = baseDelayMs * Math.pow(2, attempt);
            sleepWithCancelCheck(adapter, backoffMs, token);
            continue;
          }
          throw lastError;
        }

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

        lastError =
          err && err.name === "GeminiError"
            ? err
            : GeminiError("NETWORK_ERROR", (err && err.message) || "Transient network error", {
                retryable: true
              });

        if (attempt < maxRetries) {
          const delayMs = baseDelayMs * Math.pow(2, attempt);
          sleepWithCancelCheck(adapter, delayMs, token);
          continue;
        }
        throw lastError;
      }
    }

    throw lastError || GeminiError("RETRY_EXHAUSTED", "Gemini API retries exhausted");
  }

  return {
    generateJson: generateJson
  };
}

module.exports = {
  GEMINI_API_BASE_URL: GEMINI_API_BASE_URL,
  GeminiError: GeminiError,
  supportsThinkingConfig: supportsThinkingConfig,
  buildGenerateContentRequest: buildGenerateContentRequest,
  extractJsonFromGeminiResponse: extractJsonFromGeminiResponse,
  createGeminiClient: createGeminiClient
};

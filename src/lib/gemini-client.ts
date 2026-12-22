// lib/gemini-client.ts
//
// Shared Gemini API client with retry logic.
//
// Extracted from the original `callGemini()` in
// lib/morning-brief-generation.ts so both the Morning Brief generator
// and the News Engine analysis path (`callGeminiForAnalysis` in
// lib/news-analysis.ts) share identical retry behavior: 3 attempts,
// 2s/4s backoff, retrying only on network errors or HTTP 429 / 5xx.
//
// The function returns the raw trimmed text string from the Gemini
// response, exactly as the original `callGemini` did. Callers that need
// structured parsing (e.g. News Engine JSON validation) do that
// themselves on top of the returned string.

const GEMINI_MODEL = 'gemini-3.6-flash';

const MAX_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [2000, 4000];

function buildGeminiUrl(apiKey: string): string {
  return `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${apiKey}`;
}

function isDailyQuotaExhausted(status: number | null, bodyText: string): boolean {
  if (status !== 429) {
    return false;
  }
  const lowered = bodyText.toLowerCase();
  return lowered.includes('resource_exhausted') || lowered.includes('perday');
}

// Strict per-day quota check for the exhaustion hook below. A bare
// RESOURCE_EXHAUSTED on a 429 can also mean the per-minute limit, which
// clears on its own and must never mark a key dead for the whole day.
// Only a per-day signal (for example quotaId GenerateRequestsPerDay)
// qualifies.
function isPerDayQuotaExhausted(status: number | null, bodyText: string): boolean {
  if (status !== 429) {
    return false;
  }
  return bodyText.toLowerCase().includes('perday');
}

export function isRetryableGeminiError(status: number | null): boolean {
  if (status === null) {
    return true;
  }
  if (status === 429) {
    return true;
  }
  if (status >= 500 && status <= 599) {
    return true;
  }
  return false;
}

// Fallback calls are serialized (not run concurrently) because concurrent
// requests to the Gemini fallback endpoint were observed to intermittently
// hang until timeout, while sequential calls consistently succeeded in
// under 2 seconds. See isolated test results from 2026-09-10.
let fallbackQueue: Promise<unknown> = Promise.resolve();

function queueFallbackCall<T>(fn: () => Promise<T>): Promise<T> {
  const result = fallbackQueue.then(fn, fn);
  fallbackQueue = result.catch(() => undefined);
  return result;
}

async function attemptFallback(
  fallbackUrl: string,
  requestBody: string,
  fallbackTimeoutMs: number,
  primaryFailureDescription: string,
  onRequestAttempt?: (key: 'primary' | 'fallback') => void | Promise<void>,
  onFinishReason?: (finishReason: string) => void | Promise<void>,
  onQuotaExhausted?: (key: 'primary' | 'fallback') => void | Promise<void>
): Promise<string> {
  return await queueFallbackCall(async () => {
    await onRequestAttempt?.('fallback');
    let fallbackRes: Response;
    try {
      fallbackRes = await fetch(fallbackUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: requestBody,
        signal: AbortSignal.timeout(fallbackTimeoutMs),
      });
    } catch (fallbackErr) {
      const fallbackMessage =
        fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
      const bothFailed = new Error(
        `Gemini call failed on both primary and fallback keys: ${primaryFailureDescription}; fallback network error: ${fallbackMessage}`
      );
      console.error(`[gemini-client] ${bothFailed.message}`);
      throw bothFailed;
    }
    if (!fallbackRes.ok) {
      const fallbackBody = await fallbackRes.text();
      // Strict per-day classification only, purely to notify the hook.
      // What is thrown below is unchanged.
      if (isPerDayQuotaExhausted(fallbackRes.status, fallbackBody)) {
        await onQuotaExhausted?.('fallback');
      }
      const bothFailed = new Error(
        `Gemini call failed on both primary and fallback keys: ${primaryFailureDescription}; fallback ${fallbackRes.status} ${fallbackBody}`
      );
      console.error(`[gemini-client] ${bothFailed.message}`);
      throw bothFailed;
    }
    const fallbackData = await fallbackRes.json();
    const fallbackFinishReason: unknown = fallbackData?.candidates?.[0]?.finishReason;
    if (typeof fallbackFinishReason === 'string') {
      await onFinishReason?.(fallbackFinishReason);
    }
    const fallbackText =
      fallbackData?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (typeof fallbackText !== 'string') {
      const fallbackShapeMessage = `Gemini fallback key response had unexpected shape: ${JSON.stringify(fallbackData)}`;
      console.error(`[gemini-client] ${fallbackShapeMessage}`);
      throw new Error(fallbackShapeMessage);
    }
    return fallbackText.trim();
  });
}

export async function callGeminiWithRetry(
  prompt: string,
  options?: {
    timeoutMs?: number;
    fallbackTimeoutMs?: number;
    maxAttempts?: number;
    retryDelaysMs?: number[];
    apiKey?: string;
    // Explicit null disables the fallback key entirely (no env lookup).
    // Undefined keeps the default: GEMINI_API_KEY_FALLBACK from env.
    fallbackApiKey?: string | null;
    // Called before every HTTP attempt with which key the attempt uses.
    // News Engine passes a budget-logging callback; Morning Brief omits it.
    onRequestAttempt?: (key: 'primary' | 'fallback') => void | Promise<void>;
    // Optional generation config for the request. Included in the request
    // body only when provided; when omitted the body is byte-identical to
    // a plain { contents } request (Morning Brief omits it).
    generationConfig?: {
      responseMimeType?: string;
      maxOutputTokens?: number;
      temperature?: number;
    };
    // Receives candidates[0].finishReason when the response includes one.
    // Same optional-hook pattern as onRequestAttempt.
    onFinishReason?: (finishReason: string) => void | Promise<void>;
    // Fired only when a 429 body specifically indicates the per-day quota
    // (case-insensitive "perday"), never on bare RESOURCE_EXHAUSTED or
    // per-minute 429s. News Engine persists this to the daily budget;
    // Morning Brief omits it. When omitted, behaviour is identical to
    // before this hook existed.
    onQuotaExhausted?: (key: 'primary' | 'fallback') => void | Promise<void>;
  }
): Promise<string> {
  const apiKey = options?.apiKey ?? process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not set');
  }
  const fallbackDisabled = options?.fallbackApiKey === null;
  const fallbackApiKey = fallbackDisabled
    ? null
    : (options?.fallbackApiKey ?? process.env.GEMINI_API_KEY_FALLBACK);

  const url = buildGeminiUrl(apiKey);
  const fallbackUrl = fallbackApiKey ? buildGeminiUrl(fallbackApiKey) : null;

  const maxAttempts = options?.maxAttempts ?? MAX_ATTEMPTS;
  const retryDelaysMs = options?.retryDelaysMs ?? RETRY_DELAYS_MS;

  const requestBody = JSON.stringify(
    options?.generationConfig !== undefined
      ? {
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: options.generationConfig,
        }
      : {
          contents: [{ parts: [{ text: prompt }] }],
        }
  );

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const isLastAttempt = attempt === maxAttempts;

    let res: Response;
    // Created after onRequestAttempt, just before fetch, and stays live
    // while the response body is read below.
    let attemptSignal: AbortSignal | undefined;
    try {
      await options?.onRequestAttempt?.('primary');
      attemptSignal =
        options?.timeoutMs !== undefined
          ? AbortSignal.timeout(options.timeoutMs)
          : undefined;
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: requestBody,
        ...(attemptSignal ? { signal: attemptSignal } : {}),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isRetryableGeminiError(null) && fallbackUrl) {
        console.warn(
          '[gemini-client] primary key timed out, falling back to secondary key'
        );
        const fallbackTimeoutMs = options?.fallbackTimeoutMs ?? 6000;
        const primaryFailureDescription = `primary network error: ${message}`;
        return await attemptFallback(
          fallbackUrl,
          requestBody,
          fallbackTimeoutMs,
          primaryFailureDescription,
          options?.onRequestAttempt,
          options?.onFinishReason,
          options?.onQuotaExhausted
        );
      }
      if (!isLastAttempt && isRetryableGeminiError(null)) {
        const delayMs = retryDelaysMs[attempt - 1];
        console.warn(
          `callGeminiWithRetry: attempt ${attempt} failed with network error: ${message}. Retrying in ${delayMs}ms...`
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      const finalError = err instanceof Error ? err : new Error(message);
      console.error(
        `[gemini-client] exhausted retries after ${maxAttempts} attempts: ${finalError.message}`
      );
      throw finalError;
    }

    if (!res.ok) {
      let body: string;
      try {
        body = await res.text();
      } catch (err) {
        // Scoped to explicit fallback opt-out so other callers keep the
        // exact previous behaviour (raw throw) on a mid-body timeout.
        if (!fallbackDisabled || !attemptSignal?.aborted) {
          throw err;
        }
        if (!isLastAttempt) {
          const delayMs = retryDelaysMs[attempt - 1] ?? 0;
          console.warn(
            `callGeminiWithRetry: attempt ${attempt} timed out while reading error response body. Retrying in ${delayMs}ms...`
          );
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          continue;
        }
        const finalError = err instanceof Error ? err : new Error(String(err));
        console.error(
          `[gemini-client] exhausted retries after ${maxAttempts} attempts: ${finalError.message}`
        );
        throw finalError;
      }
      // Persist real per-day exhaustion even when there is no fallback
      // key to switch to. Existing fallback and retry behaviour below is
      // unchanged; this hook only records the event.
      if (isPerDayQuotaExhausted(res.status, body)) {
        await options?.onQuotaExhausted?.('primary');
      }
      if (isDailyQuotaExhausted(res.status, body) && fallbackUrl) {
        console.warn(
          '[gemini-client] primary key quota exhausted, falling back to secondary key'
        );
        const fallbackTimeoutMs = options?.fallbackTimeoutMs ?? 6000;
        const primaryFailureDescription = `primary quota exhausted (${res.status} ${body})`;
        return await attemptFallback(
          fallbackUrl,
          requestBody,
          fallbackTimeoutMs,
          primaryFailureDescription,
          options?.onRequestAttempt,
          options?.onFinishReason,
          options?.onQuotaExhausted
        );
      }
      const error = new Error(`Gemini call failed: ${res.status} ${body}`);
      if (!isLastAttempt && isRetryableGeminiError(res.status)) {
        const delayMs = retryDelaysMs[attempt - 1];
        console.warn(
          `callGeminiWithRetry: attempt ${attempt} failed with status ${res.status}: ${body}. Retrying in ${delayMs}ms...`
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      console.error(
        `[gemini-client] exhausted retries after ${maxAttempts} attempts: ${error.message}`
      );
      throw error;
    }

    let data: Awaited<ReturnType<Response['json']>>;
    try {
      data = await res.json();
    } catch (err) {
      // Same scoped handling as the error-body read above.
      if (!fallbackDisabled || !attemptSignal?.aborted) {
        throw err;
      }
      if (!isLastAttempt) {
        const delayMs = retryDelaysMs[attempt - 1] ?? 0;
        console.warn(
          `callGeminiWithRetry: attempt ${attempt} timed out while reading response body. Retrying in ${delayMs}ms...`
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      const finalError = err instanceof Error ? err : new Error(String(err));
      console.error(
        `[gemini-client] exhausted retries after ${maxAttempts} attempts: ${finalError.message}`
      );
      throw finalError;
    }
    const finishReason: unknown = data?.candidates?.[0]?.finishReason;
    if (typeof finishReason === 'string') {
      await options?.onFinishReason?.(finishReason);
    }
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;

    if (typeof rawText !== 'string') {
      const errorMessage = `Gemini response had unexpected shape: ${JSON.stringify(data)}`;
      console.error(
        `[gemini-client] exhausted retries after ${maxAttempts} attempts: ${errorMessage}`
      );
      throw new Error(errorMessage);
    }

    return rawText.trim();
  }

  // Unreachable: the loop above always returns or throws.
  const exhaustedMessage = 'Gemini call failed: retries exhausted without a result';
  console.error(
    `[gemini-client] exhausted retries after ${maxAttempts} attempts: ${exhaustedMessage}`
  );
  throw new Error(exhaustedMessage);
}

// lib/cron-logger.ts
//
// Permanent cron run log writer for the cron_runs and cron_run_events
// tables (supabase_schema.sql section 5.8). One logger handle per run:
// startCronRun() inserts the 'running' row, event() buffers step rows in
// memory, and finish() updates the run row and flushes the buffer in a
// single batched insert.
//
// Hard rule: this module must never break the job it is logging. Every
// public method swallows its own errors, every database call is capped
// by a timeout (AbortSignal plus a Promise.race backstop), and all text
// is redacted and size-capped before it reaches the database. Callers
// may await start and finish safely; event() is synchronous and cannot
// throw.
//
// Uses the shared supabaseAdmin client (lib/supabase/admin.ts). If that
// client's env vars are missing, importing this module fails the same
// way every cron route already does through its own admin import. That
// is the one failure mode this file cannot swallow, by design: a route
// that cannot reach Supabase at all has bigger problems than its log.

import { randomUUID } from 'node:crypto';
import { supabaseAdmin } from './supabase/admin';

export type CronJobName =
  | 'morning-brief'
  | 'news-ingest'
  | 'news-analyze-backlog'
  | 'market-snapshot'
  | 'calendar-ingest';

export type CronRunSource =
  | 'vercel-cron'
  | 'github-actions'
  | 'cron-job.org'
  | 'manual'
  | 'unknown';

export type CronRunStatus =
  | 'success'
  | 'partial'
  | 'failed'
  | 'skipped'
  | 'running';

export type CronEventSection = 'data-source' | 'ai' | 'database' | 'decision';

export type CronEventStatus = 'ok' | 'info' | 'warn' | 'error' | 'skipped';

export interface CronEventOptions {
  message?: string;
  data?: unknown;
  durationMs?: number;
}

export interface StartCronRunOptions {
  job: CronJobName;
  source?: CronRunSource;
  // Per-job budgets, set by the calling route. Defaults suit a 60s route.
  startTimeoutMs?: number;
  finishTimeoutMs?: number;
  // Stored (sanitized) in cron_runs.summary alongside finish counts.
  metadata?: unknown;
}

export interface FinishCronRunOptions {
  summary?: unknown;
  errorSummary?: string;
}

export interface CronRunLogger {
  readonly runId: string;
  readonly persisted: boolean;
  event(
    section: CronEventSection,
    status: CronEventStatus,
    step: string,
    options?: CronEventOptions,
  ): void;
  finish(status: Exclude<CronRunStatus, 'running'>, options?: FinishCronRunOptions): Promise<void>;
}

const DEFAULT_START_TIMEOUT_MS = 800;
const DEFAULT_FINISH_TIMEOUT_MS = 1000;
const AUTO_FLUSH_AT = 50;
const MAX_MESSAGE_CHARS = 1000;
const MAX_DATA_CHARS = 4000;
const MAX_STRING_CHARS = 500;
const MAX_DEPTH = 4;
const MAX_ARRAY_ITEMS = 20;

const SECRET_ENV_KEYS = [
  'CRON_SECRET',
  'SUPABASE_SERVICE_ROLE_KEY',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
  'GEMINI_API_KEY',
  'GEMINI_API_KEY_FALLBACK',
  'GEMINI_API_KEY_MORNING_BRIEF',
  'FINNHUB_API_KEY',
  'FRED_API_KEY',
  'EIA_API_KEY',
  'MARKETAUX_API_KEY',
  'METALS_DEV_API_KEY',
  'METALS_DEV_API_KEY_FALLBACK',
] as const;

// Deliberately narrow: a key is sensitive only when a credential word is
// the whole key, a delimited segment of it, or a camelCase compound ending
// (apiKey, accessToken, clientSecret). This keeps innocent fields such as
// promptTokenCount, maxOutputTokens, totalTokens, and author intact while
// still redacting credential values.
const SENSITIVE_KEY_PATTERN =
  /(?:^|[_.-])(?:api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|id[_-]?token|token|secret|password|passwd|authorization|credentials?|private[_-]?key)(?:$|[_.-])/i;
const SENSITIVE_CAMEL_KEY_PATTERN =
  /(?:apiKey|ApiKey|accessToken|AccessToken|authToken|AuthToken|refreshToken|RefreshToken|idToken|IdToken|clientSecret|ClientSecret|apiSecret|ApiSecret|secretAccessKey|SecretAccessKey|accessKeyId|AccessKeyId|privateKey|PrivateKey|Secret|secret|Password|password)$/;

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key) || SENSITIVE_CAMEL_KEY_PATTERN.test(key);
}

function secretValues(): string[] {
  const values: string[] = [];
  for (const key of SECRET_ENV_KEYS) {
    const value = process.env[key];
    if (value && value.length >= 8) values.push(value);
  }
  return values;
}

function redactText(text: string): string {
  let out = text;
  for (const secret of secretValues()) {
    out = out.split(secret).join('[REDACTED]');
  }
  out = out.replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]');
  out = out.replace(
    /([?&](?:api[_-]?key|access[_-]?token|token|key)=)[^&\s"']*/gi,
    '$1[REDACTED]',
  );
  out = out.replace(
    /\b(api[_-]?key|access[_-]?token|token|secret|password|authorization)\b(\s*[:=]\s*)\S+/gi,
    '$1$2[REDACTED]',
  );
  return out;
}

export function capText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}...[truncated]`;
}

export function redactAndCapText(text: string, maxChars: number = MAX_MESSAGE_CHARS): string {
  try {
    return capText(redactText(text), maxChars);
  } catch {
    return '[unloggable text]';
  }
}

function sanitizeValue(value: unknown, depth: number): unknown {
  if (typeof value === 'string') {
    return capText(redactText(value), MAX_STRING_CHARS);
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
    return value;
  }
  if (depth >= MAX_DEPTH) return '[truncated]';
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY_ITEMS).map((item) => sanitizeValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      out[key] = isSensitiveKey(key)
        ? '[REDACTED]'
        : sanitizeValue(entry, depth + 1);
    }
    return out;
  }
  return capText(redactText(String(value)), MAX_STRING_CHARS);
}

// Redacts secrets anywhere in the value (keys and nested strings alike),
// then caps the serialized size. Exported for tests; routes normally go
// through event() and finish() only.
export function sanitizeLogData(data: unknown): unknown {
  try {
    const sanitized = sanitizeValue(data, 0);
    const serialized = JSON.stringify(sanitized) ?? 'null';
    if (serialized.length <= MAX_DATA_CHARS) return sanitized;
    return {
      _truncated: true,
      preview: capText(redactText(serialized), MAX_DATA_CHARS),
    };
  } catch {
    return { _unserializable: true };
  }
}

function asPlainObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

// Start metadata survives the finish update: when both summaries are
// plain objects the finish keys win per-key merges; otherwise an
// explicitly supplied finish summary replaces the start one.
function mergeSummaries(
  startSummary: unknown,
  finishSummary: unknown,
  finishInput: unknown,
): unknown {
  const startObj = asPlainObject(startSummary);
  const finishObj = asPlainObject(finishSummary);
  if (startObj && finishObj) {
    return sanitizeLogData({ ...startObj, ...finishObj });
  }
  if (finishInput !== undefined) return finishSummary;
  return startSummary;
}

function resolveEnvironment(): string {
  try {
    return (
      process.env.VERCEL_ENV ??
      (process.env.GITHUB_ACTIONS ? 'production' : process.env.NODE_ENV) ??
      'unknown'
    );
  } catch {
    return 'unknown';
  }
}

function resolveGitCommit(): string | null {
  try {
    return process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.GITHUB_SHA ?? null;
  } catch {
    return null;
  }
}

function resolveGitBranch(): string | null {
  try {
    return process.env.VERCEL_GIT_COMMIT_REF ?? process.env.GITHUB_REF_NAME ?? null;
  } catch {
    return null;
  }
}

// Runs an operation with an AbortSignal, raced against a hard timer so
// the caller is released at timeoutMs even if the underlying fetch
// ignores the signal.
async function raceTimeout<T>(
  operation: (signal: AbortSignal) => PromiseLike<T>,
  timeoutMs: number,
): Promise<T> {
  const signal = AbortSignal.timeout(timeoutMs);
  // Supabase query builders are thenables, not real Promises: assimilate
  // with Promise.resolve so .catch and Promise.race behave normally and
  // the query actually executes.
  const promise = Promise.resolve(operation(signal));
  // Sink: if the timer wins, the operation may reject later. It must
  // never surface as an unhandled rejection.
  promise.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`cron-logger timeout after ${timeoutMs}ms`)),
      timeoutMs,
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

interface BufferedEvent {
  run_id: string;
  section: string;
  status: string;
  step: string;
  message: string | null;
  duration_ms: number | null;
  data: unknown;
}

export async function startCronRun(options: StartCronRunOptions): Promise<CronRunLogger> {
  const runId = randomUUID();
  const startedAtMs = Date.now();
  const startTimeoutMs = options?.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;
  const finishTimeoutMs = options?.finishTimeoutMs ?? DEFAULT_FINISH_TIMEOUT_MS;

  let persisted = false;
  let finished = false;
  let buffer: BufferedEvent[] = [];
  // Every auto-flush in flight, so finish() can await them (inside its
  // own time budget) instead of abandoning buffered batches on return.
  const pendingFlushes = new Set<Promise<void>>();
  // Sanitized start metadata, merged into (not overwritten by) the
  // finish summary when the run row is updated.
  const startSummary = sanitizeLogData(options.metadata ?? {});

  const warn = (where: string, err: unknown) => {
    try {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[cron-logger] ${where} failed (run ${runId}): ${redactAndCapText(message, 300)}`);
    } catch {
      // Logging the logger must also never throw.
    }
  };

  const flush = (events: BufferedEvent[]): Promise<void> => {
    const tracked = (async (): Promise<void> => {
      if (events.length === 0) return;
      try {
        const result = await raceTimeout(
          (signal) => supabaseAdmin.from('cron_run_events').insert(events).abortSignal(signal),
          finishTimeoutMs,
        );
        if (result.error) warn('event flush', result.error.message);
      } catch (err) {
        warn('event flush', err);
      }
    })();
    pendingFlushes.add(tracked);
    tracked.then(
      () => pendingFlushes.delete(tracked),
      () => pendingFlushes.delete(tracked),
    );
    return tracked;
  };

  const logger: CronRunLogger = {
    runId,
    get persisted() {
      return persisted;
    },
    event(section, status, step, eventOptions) {
      try {
        if (finished) return;
        buffer.push({
          run_id: runId,
          section: String(section),
          status: String(status),
          step: capText(redactText(String(step)), 200),
          message: eventOptions?.message
            ? redactAndCapText(eventOptions.message)
            : null,
          duration_ms:
            typeof eventOptions?.durationMs === 'number' && Number.isFinite(eventOptions.durationMs)
              ? Math.round(eventOptions.durationMs)
              : null,
          data: sanitizeLogData(eventOptions?.data ?? {}),
        });
        if (buffer.length >= AUTO_FLUSH_AT) {
          const batch = buffer;
          buffer = [];
          void flush(batch);
        }
      } catch (err) {
        warn('event', err);
      }
    },
    async finish(status, finishOptions) {
      try {
        if (finished) return;
        finished = true;
        const remaining = buffer;
        buffer = [];
        const finishSummary = sanitizeLogData(finishOptions?.summary ?? {});
        const summary = mergeSummaries(startSummary, finishSummary, finishOptions?.summary);
        const update = raceTimeout(async (signal) => {
          return supabaseAdmin
            .from('cron_runs')
            .update({
              status,
              finished_at: new Date().toISOString(),
              duration_ms: Date.now() - startedAtMs,
              summary,
              error_summary: finishOptions?.errorSummary
                ? redactAndCapText(finishOptions.errorSummary)
                : null,
            })
            .eq('id', runId)
            .abortSignal(signal);
        }, finishTimeoutMs).then(
          (result) => {
            if (result.error) warn('finish update', result.error.message);
          },
          (err) => {
            warn('finish update', err);
          },
        );
        // Run-row update and event flush are independent (the FK only
        // needs the row inserted at start), so they run in parallel.
        // Auto-flushes still in flight are awaited too, all inside the
        // one finishTimeoutMs budget: if it expires, finish() returns
        // anyway and the stragglers settle in the background.
        const ownFlush = flush(remaining);
        const pending = [...pendingFlushes];
        await raceTimeout(
          async () => {
            await Promise.allSettled([update, ownFlush, ...pending]);
          },
          finishTimeoutMs,
        ).catch((err) => {
          warn('finish pending flushes', err);
        });
      } catch (err) {
        warn('finish', err);
      }
    },
  };

  try {
    const result = await raceTimeout(
      (signal) =>
        supabaseAdmin
          .from('cron_runs')
          .insert({
            id: runId,
            job: options.job,
            source: options.source ?? 'unknown',
            status: 'running',
            environment: resolveEnvironment(),
            git_commit: resolveGitCommit(),
            git_branch: resolveGitBranch(),
            started_at: new Date(startedAtMs).toISOString(),
            summary: startSummary,
          })
          .abortSignal(signal),
      startTimeoutMs,
    );
    if (result.error) {
      warn('start insert', result.error.message);
    } else {
      persisted = true;
    }
  } catch (err) {
    warn('start insert', err);
  }

  return logger;
}

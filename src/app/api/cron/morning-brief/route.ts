// app/api/cron/morning-brief/route.ts
//
// Cron-triggered endpoint for the Morning Brief module, run on a
// schedule via cron-job.org (see README / PROJECT_CONTEXT.md for the
// exact schedule).
//
// Calls generateMorningBrief(), which gathers the markets dashboard,
// recent macro news, and the upcoming calendar window, then asks
// Gemini to write the narrative and upserts the result into
// morning_briefs. Re-running is safe: rows are upserted on brief_date.
//
// NOTE on auth: uses the same constant-time comparison for the Bearer
// token as the news-ingest route. Do not weaken this check.

import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { generateMorningBrief } from '@/lib/morning-brief-generation';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { startCronRun } from '@/lib/cron-logger';

export const dynamic = 'force-dynamic';
export const maxDuration = 120; // seconds; generous headroom for the fetch
  // and generation of the daily brief

function isAuthorized(request: NextRequest): boolean {
  const authHeader = request.headers.get('authorization');
  const expected = process.env.CRON_SECRET;

  if (!expected) {
    // Fail closed: if the secret isn't configured, no request is valid.
    return false;
  }

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return false;
  }

  const provided = authHeader.slice('Bearer '.length);

  // Constant-time comparison to avoid a timing side-channel. Both buffers
  // must be equal length for timingSafeEqual, so pad/reject mismatched
  // lengths before comparing rather than letting it throw.
  const providedBuf = Buffer.from(provided);
  const expectedBuf = Buffer.from(expected);

  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }

  return timingSafeEqual(providedBuf, expectedBuf);
}

export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const todayUtc = new Date().toISOString().slice(0, 10);

  const userAgent = (request.headers.get('user-agent') ?? '').toLowerCase();
  const source = userAgent.includes('vercel-cron') ? 'vercel-cron' : 'manual';
  const logger = await startCronRun({
    job: 'morning-brief',
    source,
    startTimeoutMs: 1000,
    finishTimeoutMs: 2000,
    metadata: { briefDate: todayUtc },
  });
  logger.event('decision', 'ok', 'auth-passed', { data: { source } });

  // Skip if today's UTC brief already exists. If the lookup itself fails,
  // log it and fall through to generation as normal.
  const existingCheckStartedAt = Date.now();
  try {
    const { data: existingBrief, error: existingBriefError } = await supabaseAdmin
      .from('morning_briefs')
      .select('brief_date')
      .eq('brief_date', todayUtc)
      .maybeSingle();

    if (existingBriefError) {
      logger.event('database', 'warn', 'existing-brief-check', {
        message: existingBriefError.message,
        durationMs: Date.now() - existingCheckStartedAt,
        data: { briefDate: todayUtc, outcome: 'error-fallthrough' },
      });
      console.error(
        'morning-brief: existing-brief check failed, generating as normal:',
        existingBriefError.message
      );
    } else if (existingBrief) {
      logger.event('database', 'ok', 'existing-brief-check', {
        durationMs: Date.now() - existingCheckStartedAt,
        data: { briefDate: todayUtc, outcome: 'exists' },
      });
      console.log(`morning-brief: skipped, brief already exists for ${todayUtc}`);
      await logger.finish('skipped', {
        summary: { briefDate: todayUtc, reason: 'brief-already-exists' },
      });
      return NextResponse.json(
        {
          skipped: true,
          briefDate: todayUtc,
          reason: 'Morning brief already exists for today',
        },
        { status: 200 }
      );
    }
  } catch (err) {
    logger.event('database', 'warn', 'existing-brief-check', {
      message: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - existingCheckStartedAt,
      data: { briefDate: todayUtc, outcome: 'threw-fallthrough' },
    });
    console.error(
      'morning-brief: existing-brief check threw, generating as normal:',
      err
    );
  }

  const startedAt = Date.now();

  let briefResult: {
    success: boolean;
    briefDate: string;
    error?: string;
  };
  try {
    briefResult = await generateMorningBrief(logger);
  } catch (err) {
    console.error('morning-brief: generateMorningBrief failed:', err);
    await logger.finish('failed', {
      summary: { briefDate: todayUtc },
      errorSummary: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      {
        error: 'Brief generation failed',
        detail: err instanceof Error ? err.message : String(err),
      },
      { status: 500 }
    );
  }

  const durationMs = Date.now() - startedAt;

  await logger.finish(briefResult.success ? 'success' : 'failed', {
    summary: {
      briefDate: briefResult.briefDate,
      generationSuccess: briefResult.success,
    },
    errorSummary: briefResult.error,
  });

  return NextResponse.json(
    {
      ...briefResult,
      durationMs,
    },
    { status: briefResult.success ? 200 : 500 }
  );
}

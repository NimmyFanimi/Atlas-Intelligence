import { supabaseAdmin } from '@/lib/supabase/admin';
import { getMarketsDashboard } from '@/lib/data/markets';
import type { AssetWithSnapshot } from '@/lib/data/markets';
import { callGeminiWithRetry } from '@/lib/gemini-client';
import type { CronRunLogger } from '@/lib/cron-logger';

const GEMINI_MODEL = 'gemini-3.6-flash';
const NEWS_WINDOW_HOURS = 24;
const CALENDAR_LOOKAHEAD_DAYS = 3;
const TOP_MOVERS_COUNT = 3;
const MAX_NEWS_ARTICLES = 8;

interface MoverData {
  symbol: string;
  name: string;
  change_pct: number;
}

interface MoversData {
  gainers: MoverData[];
  losers: MoverData[];
}

interface NewsArticleBrief {
  title: string;
  description: string | null;
  published_at: string;
}

interface CalendarEventBrief {
  event_name: string;
  category: string;
  importance: string;
  release_date: string;
}

interface MorningBriefContext {
  movers: MoversData;
  news: NewsArticleBrief[];
  calendarEvents: CalendarEventBrief[];
}

// Period covered by each asset's stored change_pct, by symbol. Mirrors the
// ingestion routing in src/lib/cron/ingest-market-snapshots.ts: EIA assets use
// the most recent distinct EIA price as a weekly change, Metals.dev assets use
// the most recent distinct daily price, and Finnhub assets store the provider
// change against previous close. FRED assets store change_pct as null, so they
// are skipped in deriveMovers below and need no entry here.
const CHANGE_PCT_PERIOD_BY_SYMBOL: Record<string, string> = {
  WTI: 'week on week',
  BRENT: 'week on week',
  NATGAS: 'week on week',
  GOLD: 'day on day',
  COPPER: 'day on day',
  SPX: 'vs previous close',
  NDX: 'vs previous close',
  DJI: 'vs previous close',
  FTSE: 'vs previous close',
  STOXX50: 'vs previous close',
  EURUSD: 'vs previous close',
  GBPUSD: 'vs previous close',
  USDJPY: 'vs previous close',
  DXY: 'vs previous close',
};

function getChangePctPeriodLabel(symbol: string): string {
  return CHANGE_PCT_PERIOD_BY_SYMBOL[symbol] ?? 'period not specified';
}

function deriveMovers(assets: AssetWithSnapshot[]): MoversData {
  const movers: MoverData[] = [];
  for (const asset of assets) {
    const pct = asset.latest?.change_pct;
    if (pct === null || pct === undefined || isNaN(pct)) continue;
    movers.push({ symbol: asset.symbol, name: asset.name, change_pct: pct });
  }

  const sorted = [...movers].sort((a, b) => b.change_pct - a.change_pct);

  return {
    gainers: sorted.slice(0, TOP_MOVERS_COUNT),
    losers: sorted.slice(-TOP_MOVERS_COUNT).reverse(),
  };
}

async function fetchRecentMacroNews(): Promise<NewsArticleBrief[]> {
  const since = new Date(
    Date.now() - NEWS_WINDOW_HOURS * 60 * 60 * 1000
  ).toISOString();

  const { data, error } = await supabaseAdmin
    .from('news_articles')
    .select('title, description, published_at')
    .gte('published_at', since)
    .eq('is_macro', true)
    .order('published_at', { ascending: false })
    .limit(MAX_NEWS_ARTICLES);

  if (error) {
    throw new Error(`Failed to load macro news: ${error.message}`);
  }

  return (data || []) as NewsArticleBrief[];
}

async function fetchUpcomingCalendarEvents(
  briefDate: string,
  windowEndDate: string
): Promise<CalendarEventBrief[]> {
  const { data, error } = await supabaseAdmin
    .from('calendar_events')
    .select('event_name, category, importance, release_date')
    .gte('release_date', briefDate)
    .lte('release_date', windowEndDate)
    .order('release_date', { ascending: true });

  if (error) {
    throw new Error(`Failed to load calendar events: ${error.message}`);
  }

  return (data || []) as CalendarEventBrief[];
}

function buildMorningBriefPrompt(context: MorningBriefContext): string {
  const moversLines = [
    'Top gainers:',
    ...context.movers.gainers.map(
      (m) =>
        `- ${m.symbol} (${m.name}): ${m.change_pct.toFixed(2)}% (${getChangePctPeriodLabel(m.symbol)})`
    ),
    'Top losers:',
    ...context.movers.losers.map(
      (m) =>
        `- ${m.symbol} (${m.name}): ${m.change_pct.toFixed(2)}% (${getChangePctPeriodLabel(m.symbol)})`
    ),
  ].join('\n');

  const newsLines =
    context.news.length > 0
      ? 'Recent macro news (past 24 hours, most recent first):\n' +
        context.news
          .map(
            (a) =>
              `- ${a.published_at}: ${a.title}${a.description ? ` -- ${a.description}` : ''}`
          )
          .join('\n')
      : 'Recent macro news: none available.';

  const calendarLines =
    context.calendarEvents.length > 0
      ? 'Upcoming economic calendar events (next 3 days):\n' +
        context.calendarEvents
          .map(
            (e) =>
              `- ${e.release_date} | ${e.event_name} | category: ${e.category} | importance: ${e.importance}`
          )
          .join('\n')
      : 'Upcoming economic calendar events: none available.';

  return `Write a 200-300 word morning market briefing in a professional, desk-note tone for a Sales & Trading audience.

The briefing is an analytical desk note written FOR a reader, not a message performed at a trading desk. Write in a neutral, third-person register that describes what happened in the market and why it matters. Do not perform the role of a person addressing colleagues:

- Do not address a "team" or "desk" directly. No "Good morning team", no "reach out to the desk", no second-person audience framing such as "you'll note" or "for those watching the tape".
- Do not include any closing sign-off line that implies the reader should contact someone for more information (no "please reach out to the desk", no "feel free to ping us", no "reach out for details").
- Do not sign the note or add a signature line of any kind; attribution is appended by the publisher, not written by you.

For example, prefer "Risk sentiment is off to a cautious start this morning..." over "Good morning team, risk sentiment is...". Always produce the first style.

Output must be plain prose only and contain no markdown syntax of any kind: no bold (**text**), no italics, no bullet points, no numbered lists, no headers, and no asterisks used as list markers. Write flowing narrative paragraphs separated by blank lines only. Do not use subsection headings and do not include any bulleted "takeaways" or "summary" section.

Requirements:
- Reference the provided top movers naturally in the narrative.
- CRITICALLY: Every mover figure is labelled with the period it covers. Always state that period when referencing a figure that is labelled week on week. Never describe a week on week figure as today's move or this morning's move. Do not rank or compare week on week figures against day on day or vs previous close figures as if they cover the same period.
- Reference the provided recent macro news if relevant.
- CRITICALLY: only mention upcoming economic calendar events if the provided calendar event list is non-empty. If it is empty, do not reference "today's calendar" and do not invent any economic events; simply omit any calendar-related commentary entirely.
- Do not fabricate any data not provided in the context below.

Context:

${moversLines}

${newsLines}

${calendarLines}

Write the briefing now.`;
}

export async function generateMorningBrief(logger?: CronRunLogger): Promise<{
  success: boolean;
  briefDate: string;
  error?: string;
}> {
  const now = new Date();
  const briefDate = now.toISOString().slice(0, 10);
  const windowEndDate = new Date(
    now.getTime() + CALENDAR_LOOKAHEAD_DAYS * 24 * 60 * 60 * 1000
  )
    .toISOString()
    .slice(0, 10);

  try {
    const dashboardStartedAt = Date.now();
    const dashboard = await getMarketsDashboard();
    const movers = deriveMovers(dashboard.assets);
    logger?.event('data-source', 'ok', 'dashboard-movers', {
      durationMs: Date.now() - dashboardStartedAt,
      data: {
        assetCount: dashboard.assets.length,
        gainers: movers.gainers.map((m) => ({
          symbol: m.symbol,
          change_pct: m.change_pct,
        })),
        losers: movers.losers.map((m) => ({
          symbol: m.symbol,
          change_pct: m.change_pct,
        })),
      },
    });
    const news = await fetchRecentMacroNews();
    logger?.event('data-source', news.length > 0 ? 'ok' : 'warn', 'macro-news', {
      message: news.length === 0 ? 'No macro news in the past 24 hours' : undefined,
      data: {
        count: news.length,
        windowHours: NEWS_WINDOW_HOURS,
        maxArticles: MAX_NEWS_ARTICLES,
      },
    });
    const calendarEvents = await fetchUpcomingCalendarEvents(
      briefDate,
      windowEndDate
    );
    logger?.event(
      'data-source',
      calendarEvents.length > 0 ? 'ok' : 'warn',
      'upcoming-calendar',
      {
        message:
          calendarEvents.length === 0
            ? 'No calendar events in the next 3 days'
            : undefined,
        data: {
          count: calendarEvents.length,
          lookaheadDays: CALENDAR_LOOKAHEAD_DAYS,
          from: briefDate,
          to: windowEndDate,
        },
      },
    );

    const prompt = buildMorningBriefPrompt({ movers, news, calendarEvents });

    const morningBriefApiKey = process.env.GEMINI_API_KEY_MORNING_BRIEF;
    if (!morningBriefApiKey) {
      logger?.event('ai', 'error', 'gemini-key-missing', {
        message: 'GEMINI_API_KEY_MORNING_BRIEF is not set',
      });
      throw new Error('GEMINI_API_KEY_MORNING_BRIEF is not set');
    }

    const geminiStartedAt = Date.now();
    let finishReason: string | undefined;
    let generated: string;
    try {
      generated = await callGeminiWithRetry(prompt, {
        apiKey: morningBriefApiKey,
        timeoutMs: 22000,
        maxAttempts: 2,
        fallbackApiKey: null,
        onFinishReason: (reason) => {
          finishReason = reason;
        },
      });
      const geminiDurationMs = Date.now() - geminiStartedAt;
      console.log(
        `morning-brief-generation: Gemini step completed in ${geminiDurationMs}ms`
      );
      logger?.event('ai', 'ok', 'gemini-generate', {
        durationMs: geminiDurationMs,
        data: {
          model: GEMINI_MODEL,
          finishReason: finishReason ?? 'unknown',
          responseChars: generated.trim().length,
        },
      });
    } catch (err) {
      const geminiErrorMessage =
        err instanceof Error ? err.message : String(err);
      logger?.event('ai', 'error', 'gemini-generate', {
        message: geminiErrorMessage,
        durationMs: Date.now() - geminiStartedAt,
        data: {
          model: GEMINI_MODEL,
          finishReason: finishReason ?? 'unknown',
        },
      });
      console.error(
        `morning-brief-generation: Gemini step failed after ${Date.now() - geminiStartedAt}ms:`,
        geminiErrorMessage
      );
      throw err;
    }
    if (!generated.trim()) {
      logger?.event('ai', 'error', 'gemini-empty-response', {
        durationMs: Date.now() - geminiStartedAt,
        data: {
          model: GEMINI_MODEL,
          finishReason: finishReason ?? 'unknown',
        },
      });
      console.error(
        'morning-brief-generation: Gemini returned empty text, not saving brief'
      );
      return {
        success: false,
        briefDate,
        error: 'Gemini returned empty text',
      };
    }
    const content = `${generated}\n\n- Atlas`;

    const upsertStartedAt = Date.now();
    const { error: upsertError } = await supabaseAdmin
      .from('morning_briefs')
      .upsert(
        {
          brief_date: briefDate,
          content,
          movers_data: movers,
          ai_model_used: GEMINI_MODEL,
        },
        { onConflict: 'brief_date' }
      );

    if (upsertError) {
      logger?.event('database', 'error', 'morning-brief-upsert', {
        message: upsertError.message,
        durationMs: Date.now() - upsertStartedAt,
        data: { briefDate, model: GEMINI_MODEL, code: upsertError.code },
      });
      console.error(
        `morning-brief: failed to save morning brief: ${upsertError.message} (code: ${upsertError.code}, details: ${upsertError.details})`
      );
      return {
        success: false,
        briefDate,
        error: `Failed to save morning brief: ${upsertError.message}`,
      };
    }

    logger?.event('database', 'ok', 'morning-brief-upsert', {
      durationMs: Date.now() - upsertStartedAt,
      data: { briefDate, model: GEMINI_MODEL },
    });
    return { success: true, briefDate };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger?.event('decision', 'error', 'generation-failed', { message });
    console.error('morning-brief-generation: failed to generate brief:', message);
    return { success: false, briefDate, error: message };
  }
}

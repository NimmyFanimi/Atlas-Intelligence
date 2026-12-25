-- 1. Create assets table
CREATE TABLE IF NOT EXISTS assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  symbol text UNIQUE NOT NULL,       -- Clean internal symbol (e.g., SPX, EURUSD, WTI)
  name text NOT NULL,                -- Human readable name
  asset_class text NOT NULL,         -- 'index', 'fx', 'rate', 'commodity'
  finnhub_symbol text,               -- For Quotes / News
  fred_series_id text,               -- For US Treasury / FRED macro data
  eia_series_id text,                -- For EIA energy data
  created_at timestamptz DEFAULT now()
);

-- 2. Create market_snapshots table
CREATE TABLE IF NOT EXISTS market_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id uuid REFERENCES assets(id) ON DELETE CASCADE,
  timestamp timestamptz NOT NULL,
  price numeric NOT NULL,
  change_pct numeric,                -- 24h % change
  change_abs numeric,                -- 24h absolute change
  metadata jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now()
);

-- 3. Create composite index to optimize the "latest snapshot per asset" query
CREATE INDEX IF NOT EXISTS idx_market_snapshots_asset_time ON market_snapshots(asset_id, timestamp DESC);

-- 3.5 Create news_articles table
CREATE TABLE IF NOT EXISTS news_articles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  marketaux_uuid text UNIQUE NOT NULL,
  title text NOT NULL,
  description text,
  url text NOT NULL,
  source text,
  published_at timestamptz NOT NULL,
  sentiment_score numeric,
  matched_asset_ids uuid[] DEFAULT '{}'::uuid[],
  is_macro boolean DEFAULT false,
  ai_analysis jsonb,
  ai_model_used text,
  -- image_url added after initial table creation
  image_url text,
  created_at timestamptz DEFAULT now()
);

-- GIN index for asset lookups on matched_asset_ids
CREATE INDEX IF NOT EXISTS idx_news_articles_matched_asset_ids ON news_articles USING gin (matched_asset_ids);

-- Partial index for the phase-2 AI processing queue (rows where ai_analysis IS NULL)
CREATE INDEX IF NOT EXISTS idx_news_articles_ai_analysis_null ON news_articles(created_at) WHERE ai_analysis IS NULL;

-- 4. Enable Row Level Security (RLS)
ALTER TABLE assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE market_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE news_articles ENABLE ROW LEVEL SECURITY;

-- 5. Create read-only public RLS policies
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'assets' AND policyname = 'Allow public read access on assets'
  ) THEN
    CREATE POLICY "Allow public read access on assets" ON assets FOR SELECT USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'market_snapshots' AND policyname = 'Allow public read access on market_snapshots'
  ) THEN
    CREATE POLICY "Allow public read access on market_snapshots" ON market_snapshots FOR SELECT USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'news_articles' AND policyname = 'Allow public read access on news_articles'
  ) THEN
    CREATE POLICY "Allow public read access on news_articles" ON news_articles FOR SELECT USING (true);
  END IF;
END
$$;

-- 5.5 Create calendar_events table
CREATE TABLE IF NOT EXISTS calendar_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Identity / dedup
  fred_release_id text NOT NULL,
  series_id text,
  event_name text NOT NULL,
  country text NOT NULL,
  category text NOT NULL CHECK (category IN ('inflation','employment','rates','growth','manufacturing')),
  importance text NOT NULL DEFAULT 'medium' CHECK (importance IN ('high','medium','low')),

  -- Timing
  release_date date NOT NULL,
  release_time time,
  period_covered text,

  -- Values
  actual_value text,
  previous_value text,
  estimated_consensus text,
  estimate_rationale text,
  estimate_generated_at timestamptz,
  estimate_model_used text,

  -- Status
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','released','revised')),

  -- Provenance: 'fred' for FRED-sourced events (CPI/NFP/GDP/PCE),
  -- or the actual source domain for non-FRED events (e.g. 'the-calendar.net').
  -- NULL is treated as 'fred' for backward compatibility with pre-existing rows.
  data_source text,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX idx_calendar_events_dedup
  ON calendar_events(fred_release_id, release_date);

CREATE INDEX idx_calendar_events_release_date
  ON calendar_events(release_date);

CREATE INDEX idx_calendar_events_pending_estimate
  ON calendar_events(release_date)
  WHERE estimated_consensus IS NULL AND status = 'scheduled';

ALTER TABLE calendar_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Public read access" ON calendar_events
  FOR SELECT USING (true);

-- 5.6 Create morning_briefs table
CREATE TABLE IF NOT EXISTS morning_briefs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brief_date date NOT NULL UNIQUE,
  content text NOT NULL,
  movers_data jsonb NOT NULL,
  ai_model_used text NOT NULL,
  generated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_morning_briefs_brief_date
  ON morning_briefs(brief_date DESC);

ALTER TABLE morning_briefs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Allow public read access on morning_briefs" ON morning_briefs
  FOR SELECT USING (true);

-- 5.7 Create gemini_usage_log table (News Engine Gemini budget tracking)
-- One row per Pacific day (America/Los_Angeles, matching Google's daily
-- quota reset at midnight Pacific) per News Engine key ('primary' or
-- 'fallback').
-- Incremented on every Gemini HTTP attempt (success or failure, including
-- 503s, since failed attempts still consume requests against the
-- Google-side free-tier cap). Read by both the main news-ingest cron and
-- the hourly backlog cron through the shared helpers in lib/gemini-usage.ts
-- so both callers draw from the same daily budget. Morning Brief uses its
-- own separate key and never reads or writes this table.
-- No public RLS policy on purpose: only the service-role client (which
-- bypasses RLS) touches this table, it must never be readable from the
-- browser.
CREATE TABLE IF NOT EXISTS gemini_usage_log (
  usage_date date NOT NULL,
  key_identifier text NOT NULL CHECK (key_identifier IN ('primary', 'fallback')),
  request_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (usage_date, key_identifier)
);

ALTER TABLE gemini_usage_log ENABLE ROW LEVEL SECURITY;

-- 5.8 Create cron_runs and cron_run_events tables (permanent cron log)
-- One row per cron run in cron_runs, plus one row per step in
-- cron_run_events, grouped by section: 'data-source', 'ai', 'database',
-- 'decision'. Written only by the service-role client from cron routes,
-- so RLS is enabled with no policies on purpose (same pattern as
-- gemini_usage_log above): the browser must never read these tables.
-- Events cascade from their run so retention cleanup is a single delete
-- on cron_runs.
CREATE TABLE IF NOT EXISTS cron_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job text NOT NULL CHECK (job IN ('morning-brief','news-ingest','news-analyze-backlog','market-snapshot','calendar-ingest')),
  source text NOT NULL DEFAULT 'unknown' CHECK (source IN ('vercel-cron','github-actions','cron-job.org','manual','unknown')),
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('success','partial','failed','skipped','running')),
  environment text NOT NULL DEFAULT 'unknown',
  git_commit text,
  git_branch text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  duration_ms integer,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_summary text,
  CHECK (finished_at IS NULL OR finished_at >= started_at)
);

CREATE INDEX IF NOT EXISTS idx_cron_runs_job_started ON cron_runs (job, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_cron_runs_status_started ON cron_runs (status, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_cron_runs_cleanup ON cron_runs (status, finished_at);
CREATE INDEX IF NOT EXISTS idx_cron_runs_running ON cron_runs (started_at) WHERE status = 'running';

ALTER TABLE cron_runs ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS cron_run_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES cron_runs(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  section text NOT NULL CHECK (section IN ('data-source','ai','database','decision')),
  status text NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','info','warn','error','skipped')),
  step text NOT NULL,
  message text,
  duration_ms integer,
  data jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_cron_run_events_run ON cron_run_events (run_id, id);
CREATE INDEX IF NOT EXISTS idx_cron_run_events_section_time ON cron_run_events (section, created_at DESC);

ALTER TABLE cron_run_events ENABLE ROW LEVEL SECURITY;

-- 6. Pre-Seed Data for the 16-Asset Watchlist
INSERT INTO assets (symbol, name, asset_class, finnhub_symbol, fred_series_id, eia_series_id) VALUES
-- Indices (Using liquid US ETF Proxies for live quotes)
('SPX',     'S&P 500',       'index', 'SPY', NULL, NULL),
('NDX',     'Nasdaq 100',    'index', 'QQQ', NULL, NULL),
('DJI',     'Dow Jones',     'index', 'DIA', NULL, NULL),
('FTSE',    'FTSE 100',      'index', 'EWU', NULL, NULL),
('STOXX50', 'Euro Stoxx 50', 'index', 'FEZ', NULL, NULL),

-- FX (Using Currency ETF Proxies for live quotes)
('EURUSD',  'EUR/USD',       'fx',    'FXE', NULL, NULL),
('GBPUSD',  'GBP/USD',       'fx',    'FXB', NULL, NULL),
('USDJPY',  'USD/JPY',       'fx',    'FXY', NULL, NULL),
('DXY',     'US Dollar Idx', 'fx',    'UUP', NULL, NULL),

-- Rates (FRED, daily updates)
('US10Y',   'US 10Y Yield',  'rate',  NULL,  'DGS10', NULL),
('US2Y',    'US 2Y Yield',   'rate',  NULL,  'DGS2',  NULL),

-- Commodities (Finnhub ETFs for live, EIA for fundamentals)
('WTI',     'WTI Crude',     'commodity', 'USO',  NULL, 'PET.RWTC.D'),
('BRENT',   'Brent Crude',   'commodity', 'BNO',  NULL, 'PET.RBRTE.D'),
('GOLD',    'Gold',          'commodity', 'GLD',  NULL, NULL),
('NATGAS',  'Natural Gas',   'commodity', 'UNG',  NULL, 'NG.RNGWHHD.D'),
('COPPER',  'Copper',        'commodity', 'CPER', NULL, NULL)
ON CONFLICT (symbol) DO UPDATE SET
  name = EXCLUDED.name,
  asset_class = EXCLUDED.asset_class,
  finnhub_symbol = EXCLUDED.finnhub_symbol,
  fred_series_id = EXCLUDED.fred_series_id,
  eia_series_id = EXCLUDED.eia_series_id;

'use client';

// NewsFeed.tsx
//
// Top-level feed for the /news page. Matches the MarketsDashboard data-flow
// pattern: a server page fetches news + the asset symbol map and passes it in
// as a `data` prop; this client component handles view state, grouping, and
// the detail modal.
//
// Detail interaction: News Engine uses a centered MODAL OVERLAY (720px), with
// the grid behind it blurred and dimmed. This is intentionally different from
// Markets Dashboard's right-column side panel, a deliberate per-module
// interaction pattern. Closing happens via the panel's close button, a
// backdrop click, or the Escape key.

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import NewsCard, { NewsArticle, NewsAiAnalysis } from './NewsCard';
import NewsDetailPanel from './NewsDetailPanel';
import type { NewsFeedData } from '@/lib/news';
import { fetchArticleAnalysis, fetchRecentArticles } from '@/lib/data/newsAnalysis';
import NewsFilterBar from './NewsFilterBar';
import NewsSearchBar from './NewsSearchBar';
import { buildSearchText, matchesSearch } from './news-search';
import {
  CATEGORY_CONFIG,
  COMMODITY_SUBCATEGORIES,
  MIN_ARTICLES_TO_ENABLE,
  countByCategory,
  emptyStateMessage,
  matchesSelection,
  type CategoryId,
  type CommoditySubcategoryId,
} from './news-filters';

type ViewMode = 'unified' | 'split';

// Cards drawn at first, and added each time the reader nears the bottom.
const PAGE_SIZE = 30;

// Local view toggle (mirrors MarketsDashboard.ViewToggle look, separate region)
function FeedViewToggle({ viewMode, onViewChange }: {
  viewMode: ViewMode;
  onViewChange: (mode: ViewMode) => void;
}) {
  const base = 'px-4 py-1 transition-colors duration-150';
  const active = 'bg-[var(--color-accent)] text-[var(--color-background)]';
  const idle = 'text-[var(--color-secondary)] hover:text-[var(--color-primary)]';
  return (
    <div className="inline-flex items-center gap-1 p-1 bg-[var(--color-surface)] border border-[var(--color-border)] font-mono text-xs">
      <button type="button" onClick={() => onViewChange('unified')} className={`${base} ${viewMode === 'unified' ? active : idle}`}>
        Unified
      </button>
      <button type="button" onClick={() => onViewChange('split')} className={`${base} ${viewMode === 'split' ? active : idle}`}>
        Split
      </button>
    </div>
  );
}

// AI analysed toggle (same markup and styling pattern as FeedViewToggle)
function AiAnalysedToggle({ active, onChange }: {
  active: boolean;
  onChange: (next: boolean) => void;
}) {
  const base = 'px-4 py-1 transition-colors duration-150';
  const activeCls = 'bg-[var(--color-accent)] text-[var(--color-background)]';
  const idle = 'text-[var(--color-secondary)] hover:text-[var(--color-primary)]';
  return (
    <div className="inline-flex items-center gap-1 p-1 bg-[var(--color-surface)] border border-[var(--color-border)] font-mono text-xs">
      <button
        type="button"
        aria-pressed={active}
        title="Some recent articles may not be analysed yet."
        onClick={() => onChange(!active)}
        className={`${base} ${active ? activeCls : idle}`}
      >
        AI analysed
      </button>
    </div>
  );
}

// ── section header (matches MarketsDashboard's section header treatment) ──
function FeedSection({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section className="mb-8">
      <div className="font-mono text-xs uppercase tracking-widest text-[var(--color-secondary)]/70 flex items-center gap-2 mb-3">
        <span className="inline-block w-2 h-2 rounded-full bg-[var(--color-accent)]" />
        {label}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">{children}</div>
    </section>
  );
}

// ── prev/next modal navigation (mirrors MarketsDashboard's carousel chevron
//    pattern: rounded hairline button, accent chevron, visible on hover) ──
function ModalChevronIcon({ direction }: { direction: 'left' | 'right' }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {direction === 'left' ? <path d="m15 18-6-6 6-6" /> : <path d="m9 18 6-6-6-6" />}
    </svg>
  );
}

function ModalNavButton({ direction, onClick, disabled }: {
  direction: 'left' | 'right';
  onClick: () => void;
  disabled: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={direction === 'left' ? 'Previous article' : 'Next article'}
      onClick={onClick}
      disabled={disabled}
      className="w-10 h-10 rounded-full bg-[var(--color-surface)]/80 border border-[var(--color-border)] text-[var(--color-accent)] flex items-center justify-center transition-colors duration-150 cursor-pointer hover:border-[var(--color-accent)] focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-accent)] disabled:opacity-30 disabled:cursor-default disabled:hover:border-[var(--color-border)]"
    >
      <ModalChevronIcon direction={direction} />
    </button>
  );
}

// ── card grid (shared by unified + every split section) ──
// Memoized with a stable onSelect, so cards inside skip re-rendering when
// the feed re-renders for an unrelated reason (for example the modal).
const CardGrid = memo(function CardGrid({ articles, assetsById, assetClassById, onSelect }: {
  articles: NewsArticle[];
  assetsById: Record<string, string>;
  assetClassById: Record<string, string>;
  onSelect: (id: string, sectionId: string) => void;
}) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
      {articles.map((article) => (
        <NewsCard
          key={article.id}
          article={article}
          assetsById={assetsById}
          assetClassById={assetClassById}
          onSelect={onSelect}
          sectionId="__all"
        />
      ))}
    </div>
  );
});

interface NewsFeedProps {
  // null while the server page is still loading.
  data: NewsFeedData | null;
}

export default function NewsFeed({ data }: NewsFeedProps) {
  const [viewMode, setViewMode] = useState<ViewMode>('unified');
  const [aiAnalysedOnly, setAiAnalysedOnly] = useState(false);
  // Category filter chips. Empty selection means All (no filtering).
  const [selectedCategoryIds, setSelectedCategoryIds] = useState<CategoryId[]>([]);
  const [selectedSubCategoryIds, setSelectedSubCategoryIds] = useState<CommoditySubcategoryId[]>([]);
  // Only the debounced search text lives here. The typed text lives inside
  // NewsSearchBar, so a keystroke does not re-render this feed. Bumping
  // searchResetKey remounts the search bar (used by Clear filters) to empty
  // its box immediately.
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResetKey, setSearchResetKey] = useState(0);
  // How many cards to draw. Grows by PAGE_SIZE near the bottom, and resets
  // to PAGE_SIZE whenever the search, chips, AI toggle or view changes.
  // Filtering itself always runs over the full list (visibleArticles).
  const [renderLimit, setRenderLimit] = useState(PAGE_SIZE);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Records which visible list the currently-open article was clicked from so
  // prev/next navigate within that same ordered list: '__all' for the unified
  // grid, otherwise the id of the split-view section it belongs to.
  const [sourceSection, setSourceSection] = useState<string>('__all');

  // Articles inserted by the news cron after ISR generation, merged in once
  // on mount by the effect below. They become normal members of articles,
  // so modal, split view, nav, and fallbacks need no special casing.
  const [addedArticles, setAddedArticles] = useState<NewsArticle[]>([]);
  // Refreshed analysis for base rows that were pending at ISR time but have
  // since gained ai_analysis in the recent batch, keyed by article id.
  const [analysisUpdates, setAnalysisUpdates] = useState<
    Record<string, { ai_analysis: NewsAiAnalysis; ai_model_used: string | null }>
  >({});
  // Mount guard so the recent fetch runs at most once per page load, and
  // only after server data is available (data can be null while loading).
  const fetchedRecentRef = useRef(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const articles = useMemo(() => {
    const base = data?.articles ?? [];
    const withUpdates =
      Object.keys(analysisUpdates).length === 0
        ? base
        : base.map((a) => {
            const update = analysisUpdates[a.id];
            if (update && !a.ai_analysis && update.ai_analysis) {
              return { ...a, ...update };
            }
            return a;
          });
    if (addedArticles.length === 0) return withUpdates;
    const seen = new Set(withUpdates.map((a) => a.id));
    const fresh = addedArticles.filter((a) => !seen.has(a.id));
    if (fresh.length === 0) return withUpdates;
    return [...fresh, ...withUpdates].sort(
      (a, b) => new Date(b.published_at).getTime() - new Date(a.published_at).getTime()
    );
  }, [data?.articles, addedArticles, analysisUpdates]);
  const assetsById = useMemo(() => data?.assetsById ?? {}, [data?.assetsById]);
  const assetClassById = useMemo(() => data?.assetClassById ?? {}, [data?.assetClassById]);
  const canonicalSymbolById = useMemo(
    () => data?.canonicalSymbolById ?? {},
    [data?.canonicalSymbolById]
  );
  const filterLookups = useMemo(
    () => ({ assetClassById, canonicalSymbolById }),
    [assetClassById, canonicalSymbolById]
  );

  // Lower-case search text per article id, rebuilt only when the merged
  // articles list or either symbol map changes (including the mount-time
  // fetch merging new articles or analysis updates). Typing never rebuilds it.
  const searchTextById = useMemo(() => {
    const map = new Map<string, string>();
    for (const article of articles) {
      map.set(article.id, buildSearchText(article, assetsById, canonicalSymbolById));
    }
    return map;
  }, [articles, assetsById, canonicalSymbolById]);

  // One-shot list refresh on mount: fetch a small recent batch, prepend ids
  // not already in the cached list, and refresh ai_analysis on cached rows
  // that were pending but have since been analysed. No interval, no polling,
  // no refetch on focus, no subscription. A later refresh or remount picks
  // up ISR state normally.
  useEffect(() => {
    if (!data || fetchedRecentRef.current) return;
    fetchedRecentRef.current = true;
    let cancelled = false;
    const baseById = new Map((data.articles ?? []).map((a) => [a.id, a]));
    const knownIds = new Set(baseById.keys());
    fetchRecentArticles(10)
      .then((recent) => {
        if (cancelled || !recent) return;
        const genuinelyNew = recent.filter((a) => !knownIds.has(a.id));
        const gainedAnalysis: Record<string, { ai_analysis: NewsAiAnalysis; ai_model_used: string | null }> = {};
        for (const row of recent) {
          if (!knownIds.has(row.id) || !row.ai_analysis) continue;
          const cached = baseById.get(row.id);
          if (cached && !cached.ai_analysis) {
            gainedAnalysis[row.id] = {
              ai_analysis: row.ai_analysis,
              ai_model_used: row.ai_model_used,
            };
          }
        }
        if (Object.keys(gainedAnalysis).length > 0) {
          setAnalysisUpdates((prev) => ({ ...prev, ...gainedAnalysis }));
        }
        if (genuinelyNew.length === 0) return;
        setAddedArticles((prev) => {
          const seen = new Set([...knownIds, ...prev.map((a) => a.id)]);
          const toAdd = genuinelyNew.filter((a) => !seen.has(a.id));
          if (toAdd.length === 0) return prev;
          return [...prev, ...toAdd];
        });
      })
      .catch(() => {
        // fetchRecentArticles returns null on error, so this is only a safety net.
      });
    return () => {
      cancelled = true;
    };
  }, [data]);

  // Fresh ai_analysis values fetched client-side for articles that were still
  // pending in the ISR-cached list, keyed by article id so a refresh for one
  // article never affects any other.
  const [analysisOverrides, setAnalysisOverrides] = useState<
    Record<string, { ai_analysis: NewsAiAnalysis; ai_model_used: string | null }>
  >({});

  const cachedSelectedArticle = articles.find((a) => a.id === selectedId) ?? null;
  // Merge any client-side refresh into the local copy passed to the modal, so
  // NewsDetailPanel needs no prop or rendering changes.
  const selectedArticle =
    cachedSelectedArticle && selectedId && analysisOverrides[selectedId]
      ? { ...cachedSelectedArticle, ...analysisOverrides[selectedId] }
      : cachedSelectedArticle;

  const openArticle = useCallback((id: string, section: string) => {
    setSourceSection(section);
    setSelectedId(id);
  }, []);

  // Stable card select handler (cards receive the section id per card), so
  // memoized cards keep a stable onSelect prop across feed re-renders.
  const handleCardSelect = useCallback((id: string, section: string) => {
    openArticle(id, section);
  }, [openArticle]);

  const closeModal = useCallback(() => setSelectedId(null), []);

  // One-shot refetch when the modal opens, only for articles whose cached
  // ai_analysis is still null. If the row has since been analyzed, the fresh
  // value is merged above and the modal re-renders with it. No polling, no
  // refetch loop, no subscription. A still-null result or a fetch error simply
  // leaves the existing cached (pending) state in place.
  useEffect(() => {
    if (!selectedId) return;
    const cached = articles.find((a) => a.id === selectedId) ?? null;
    if (!cached || cached.ai_analysis) return;
    if (analysisOverrides[selectedId]) return;
    let cancelled = false;
    fetchArticleAnalysis(selectedId)
      .then((result) => {
        if (cancelled) return;
        if (result?.ai_analysis) {
          setAnalysisOverrides((prev) => ({
            ...prev,
            [selectedId]: {
              ai_analysis: result.ai_analysis as NewsAiAnalysis,
              ai_model_used: result.ai_model_used,
            },
          }));
        }
      })
      .catch((err) => {
        console.warn('[NewsFeed] article analysis refetch failed, using cached state:', err);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, articles, analysisOverrides]);

  // Close on Escape while the modal is open.
  useEffect(() => {
    if (!selectedArticle) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeModal();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedArticle, closeModal]);

  // Pressing / focuses the search input, except while typing in a form
  // field, holding ctrl, meta or alt, or while the detail modal is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (selectedId !== null) return;
      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) {
          return;
        }
      }
      e.preventDefault();
      searchInputRef.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selectedId]);

  // Hide the filter when there is nothing to filter: every loaded row
  // already has analysis, so the toggle would never change the list.
  const allAnalysed = useMemo(
    () => articles.length > 0 && articles.every((a) => a.ai_analysis !== null),
    [articles]
  );

  // Reset the filter if it becomes orphaned (everything gained analysis
  // while the filter was on and the control is now hidden).
  useEffect(() => {
    if (allAnalysed && aiAnalysedOnly) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- required reset of orphaned filter state when control hides
      setAiAnalysedOnly(false);
      setRenderLimit(PAGE_SIZE);
    }
  }, [allAnalysed, aiAnalysedOnly]);

  const hasSearch = searchQuery.trim().length > 0;

  // Chip counts come from the full merged articles list after the AI
  // analysed toggle and the search text, but never from the chip selection
  // itself. The muted and disabled decision instead uses the full loaded
  // list and ignores both the AI toggle and the search.
  const countBaseArticles = useMemo(() => {
    let list = articles;
    if (aiAnalysedOnly) {
      list = list.filter((a) => a.ai_analysis !== null);
    }
    if (hasSearch) {
      list = list.filter((a) =>
        matchesSearch(searchTextById.get(a.id) ?? '', searchQuery)
      );
    }
    return list;
  }, [articles, aiAnalysedOnly, hasSearch, searchQuery, searchTextById]);
  const categoryCounts = useMemo(
    () => countByCategory(countBaseArticles, filterLookups),
    [countBaseArticles, filterLookups]
  );
  const fullCategoryCounts = useMemo(
    () => countByCategory(articles, filterLookups),
    [articles, filterLookups]
  );
  const filterCategoryChips = CATEGORY_CONFIG.map((config) => ({
    id: config.id,
    label: config.label,
    count: categoryCounts.categories[config.id],
    disabled:
      config.id !== 'all' &&
      fullCategoryCounts.categories[config.id] < MIN_ARTICLES_TO_ENABLE,
  }));
  const filterSubcategoryChips = COMMODITY_SUBCATEGORIES.map((sub) => ({
    id: sub.id,
    label: sub.label,
    count: categoryCounts.commoditySubcategories[sub.id],
  }));
  // Chips-only flag, kept for logic that must stay chips-only.
  const hasActiveFilters =
    selectedCategoryIds.length > 0 || selectedSubCategoryIds.length > 0;
  // Chips or search. This is what the Clear filters controls key off.
  const hasActiveFiltersOrSearch = hasActiveFilters || hasSearch;
  const hasAnyActiveFilter = hasActiveFiltersOrSearch || aiAnalysedOnly;

  // If a selected category ever becomes disabled, drop it from the selection.
  useEffect(() => {
    const enabled = selectedCategoryIds.filter(
      (id) => id === 'all' || fullCategoryCounts.categories[id] >= MIN_ARTICLES_TO_ENABLE
    );
    if (enabled.length !== selectedCategoryIds.length) {
      /* eslint-disable react-hooks/set-state-in-effect -- required reset of orphaned filter state when a category becomes disabled */
      setSelectedCategoryIds(enabled);
      setRenderLimit(PAGE_SIZE);
      if (!enabled.includes('commodities')) {
        setSelectedSubCategoryIds([]);
      }
      /* eslint-enable react-hooks/set-state-in-effect */
    }
  }, [selectedCategoryIds, fullCategoryCounts]);

  // Receives only the debounced text from NewsSearchBar (or '' immediately
  // on clear). Resets the drawn card count, like every filter change.
  const handleSearchQueryChange = useCallback((value: string) => {
    setSearchQuery(value);
    setRenderLimit(PAGE_SIZE);
  }, []);

  const handleViewChange = useCallback((mode: ViewMode) => {
    setViewMode(mode);
    setRenderLimit(PAGE_SIZE);
  }, []);

  const handleAiAnalysedChange = useCallback((next: boolean) => {
    setAiAnalysedOnly(next);
    setRenderLimit(PAGE_SIZE);
  }, []);

  // Clear filters resets the chips, the sub-chips and the search. It must
  // not touch the AI analysed toggle, which has its own control. Bumping
  // searchResetKey remounts NewsSearchBar so its box empties immediately.
  const clearCategoryFilters = useCallback(() => {
    setSelectedCategoryIds([]);
    setSelectedSubCategoryIds([]);
    setSearchQuery('');
    setSearchResetKey((key) => key + 1);
    setRenderLimit(PAGE_SIZE);
  }, []);

  const toggleCategory = (id: CategoryId) => {
    if (id === 'all') {
      // All clears the chips and sub-chips only. Search keeps its own control.
      setSelectedCategoryIds([]);
      setSelectedSubCategoryIds([]);
      setRenderLimit(PAGE_SIZE);
      return;
    }
    if (fullCategoryCounts.categories[id] < MIN_ARTICLES_TO_ENABLE) return;
    setRenderLimit(PAGE_SIZE);
    if (selectedCategoryIds.includes(id)) {
      setSelectedCategoryIds(selectedCategoryIds.filter((c) => c !== id));
      if (id === 'commodities') {
        setSelectedSubCategoryIds([]);
      }
    } else {
      setSelectedCategoryIds([...selectedCategoryIds, id]);
    }
  };

  const toggleSubCategory = (id: CommoditySubcategoryId) => {
    setRenderLimit(PAGE_SIZE);
    if (selectedSubCategoryIds.includes(id)) {
      setSelectedSubCategoryIds(selectedSubCategoryIds.filter((s) => s !== id));
    } else {
      setSelectedSubCategoryIds([...selectedSubCategoryIds, id]);
    }
  };

  // Client-side content filter: the AI analysed filter first, then the chip
  // selection, then the search. Applied before grouping so unified and split
  // views, the header count, and the modal prev and next list follow one list.
  const visibleArticles = useMemo(() => {
    let list = articles;
    if (aiAnalysedOnly) {
      list = list.filter((a) => a.ai_analysis !== null);
    }
    if (hasActiveFilters) {
      list = list.filter((a) =>
        matchesSelection(a, selectedCategoryIds, selectedSubCategoryIds, filterLookups)
      );
    }
    if (hasSearch) {
      list = list.filter((a) =>
        matchesSearch(searchTextById.get(a.id) ?? '', searchQuery)
      );
    }
    return list;
  }, [
    articles,
    aiAnalysedOnly,
    hasActiveFilters,
    selectedCategoryIds,
    selectedSubCategoryIds,
    filterLookups,
    hasSearch,
    searchQuery,
    searchTextById,
  ]);

  // Split view grouping: market-wide (is_macro) plus a section per matched asset.
  // An article appears in multiple sections when it matches multiple assets,
  // since is_macro and matched_asset_ids are independent fields.
  const splitSections = useMemo(() => {
    const sections: { id: string; label: string; articles: NewsArticle[] }[] = [];

    const macroArticles = visibleArticles.filter((a) => a.is_macro);
    if (macroArticles.length > 0) {
      sections.push({ id: '__macro', label: 'Market-wide', articles: macroArticles });
    }

    const assetLookup = new Map<string, { label: string; articles: NewsArticle[] }>();
    for (const article of visibleArticles) {
      for (const assetId of article.matched_asset_ids) {
        if (!assetLookup.has(assetId)) {
          assetLookup.set(assetId, {
            label: assetsById[assetId] ?? assetId.slice(0, 4).toUpperCase(),
            articles: [],
          });
        }
        assetLookup.get(assetId)!.articles.push(article);
      }
    }
    for (const [assetId, group] of assetLookup) {
      sections.push({
        id: assetId,
        label: group.label,
        articles: group.articles,
      });
    }
    return sections;
  }, [visibleArticles, assetsById]);

  // Drawn cards only. Filtering, counts, the header and modal prev/next all
  // keep using the full visibleArticles and splitSections above.
  const renderedArticles = useMemo(
    () => visibleArticles.slice(0, renderLimit),
    [visibleArticles, renderLimit]
  );

  // Split view applies the same limit across the sections in their current
  // order: each section takes what is left of the budget, sections past the
  // budget are not drawn yet, and their look is unchanged once drawn.
  const renderedSplitSections = useMemo(() => {
    let remaining = renderLimit;
    const drawn: typeof splitSections = [];
    for (const section of splitSections) {
      if (remaining <= 0) break;
      const articles = section.articles.slice(0, remaining);
      drawn.push({ ...section, articles });
      remaining -= articles.length;
    }
    return drawn;
  }, [splitSections, renderLimit]);

  const totalSplitCards = useMemo(
    () => splitSections.reduce((sum, section) => sum + section.articles.length, 0),
    [splitSections]
  );

  const hasMore =
    viewMode === 'split' && splitSections.length > 0
      ? renderLimit < totalSplitCards
      : renderLimit < visibleArticles.length;

  const loadMore = useCallback(() => {
    setRenderLimit((limit) => limit + PAGE_SIZE);
  }, []);

  // Grow the drawn list as the reader nears the bottom. The sentinel sits
  // after the grid and holds the Load more button, which stays available
  // as a keyboard fallback. Paused while the modal is open.
  const sentinelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!hasMore || selectedId !== null) return;
    const node = sentinelRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          loadMore();
        }
      },
      { rootMargin: '0px 0px 600px 0px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, renderLimit, selectedId, loadMore]);

  // Ordered list the modal prev/next navigate through: the same list the
  // clicked card was shown in (the full unified grid, or the specific split
  // section the article belongs to). Duplicates across split sections are
  // avoided because each list is one section slice.
  const navList = useMemo(() => {
    if (viewMode === 'split' && sourceSection !== '__all') {
      return splitSections.find((s) => s.id === sourceSection)?.articles ?? visibleArticles;
    }
    return visibleArticles;
  }, [viewMode, sourceSection, splitSections, visibleArticles]);

  const currentIndex = navList.findIndex((a) => a.id === selectedId);
  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex >= 0 && currentIndex < navList.length - 1;
  const goPrev = useCallback(() => {
    if (hasPrev) setSelectedId(navList[currentIndex - 1].id);
  }, [hasPrev, navList, currentIndex]);
  const goNext = useCallback(() => {
    if (hasNext) setSelectedId(navList[currentIndex + 1].id);
  }, [hasNext, navList, currentIndex]);

  const emptyMessage = emptyStateMessage(
    selectedCategoryIds,
    selectedSubCategoryIds,
    aiAnalysedOnly,
    searchQuery
  );

  const body =
    visibleArticles.length === 0 ? (
      <div className="border border-[var(--color-border)] bg-[var(--color-surface)] p-8 text-center">
        <p className="text-sm text-[var(--color-primary)] mb-1">{emptyMessage}</p>
        <p className="text-xs text-[var(--color-secondary)]">
          {hasSearch
            ? 'Try a different search or remove a filter.'
            : aiAnalysedOnly && !hasActiveFilters
              ? 'None of the loaded articles have AI analysis. Turn off the AI analysed filter to see all articles.'
              : 'Try removing or changing a filter above to see more articles.'}
        </p>
        {hasActiveFiltersOrSearch && (
          <div className="mt-4">
            <button
              type="button"
              onClick={clearCategoryFilters}
              className="inline-flex items-center rounded-[3px] border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-1.5 text-xs text-[var(--color-secondary)] transition-opacity duration-[120ms] hover:opacity-70 focus-visible:[outline:2px_solid_var(--color-accent)] focus-visible:[outline-offset:2px]"
            >
              Clear filters
            </button>
          </div>
        )}
      </div>
    ) : viewMode === 'split' ? (
      splitSections.length > 0 ? (
        renderedSplitSections.map((section) => (
          <FeedSection key={section.id} label={section.label}>
            {section.articles.map((article) => (
              <NewsCard
                key={article.id}
                article={article}
                assetsById={assetsById}
                assetClassById={assetClassById}
                onSelect={handleCardSelect}
                sectionId={section.id}
              />
            ))}
          </FeedSection>
        ))
      ) : (
        <CardGrid articles={renderedArticles} assetsById={assetsById} assetClassById={assetClassById} onSelect={handleCardSelect} />
      )
    ) : (
      <CardGrid articles={renderedArticles} assetsById={assetsById} assetClassById={assetClassById} onSelect={handleCardSelect} />
    );

  const content = (
    <div className="min-w-0 flex-1">
      <div className="mb-3 flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-lg font-semibold text-[var(--color-primary)] mb-1">News Engine</h1>
          <p className="font-mono text-xs text-[var(--color-secondary)]">
            {hasAnyActiveFilter
              ? `Showing ${visibleArticles.length} of ${articles.length}`
              : `${visibleArticles.length} article${visibleArticles.length === 1 ? '' : 's'}`}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {!allAnalysed && <AiAnalysedToggle active={aiAnalysedOnly} onChange={handleAiAnalysedChange} />}
          <FeedViewToggle viewMode={viewMode} onViewChange={handleViewChange} />
        </div>
      </div>
      <div className="mb-[12px] min-w-0">
        <NewsSearchBar
          key={searchResetKey}
          onQueryChange={handleSearchQueryChange}
          inputRef={searchInputRef}
        />
      </div>
      <div className="mb-4 min-w-0">
        <NewsFilterBar
          categories={filterCategoryChips}
          selectedIds={selectedCategoryIds}
          onToggleCategory={toggleCategory}
          subCategories={filterSubcategoryChips}
          selectedSubIds={selectedSubCategoryIds}
          onToggleSubCategory={toggleSubCategory}
          hasActiveFilters={hasActiveFiltersOrSearch}
          onClear={clearCategoryFilters}
        />
      </div>
      <div className="space-y-1">{body}</div>
      {hasMore && visibleArticles.length > 0 && (
        <div ref={sentinelRef} className="mt-6 flex justify-center">
          <button
            type="button"
            onClick={loadMore}
            className="inline-flex items-center rounded-[3px] border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-1.5 text-xs text-[var(--color-secondary)] transition-opacity duration-[120ms] hover:opacity-70 focus-visible:[outline:2px_solid_var(--color-accent)] focus-visible:[outline-offset:2px]"
          >
            Load more
          </button>
        </div>
      )}
    </div>
  );

  return (
    <div className="relative p-4 flex-1 bg-[var(--color-background)] overflow-x-hidden scrollbar-none">
      {!data ? (
        // loading state
        <div className="flex items-center justify-center h-48 text-[var(--color-secondary)] font-mono text-xs">
          Loading news…
        </div>
      ) : articles.length === 0 ? (
        // empty state
        <div className="border border-[var(--color-border)] bg-[var(--color-surface)] p-8 text-center">
          <p className="text-sm text-[var(--color-primary)] mb-1">No news yet</p>
          <p className="text-xs text-[var(--color-secondary)]">
            Articles will appear here once the news ingestion pipeline has run.
          </p>
        </div>
      ) : (
        <>
          {/* page content, blurred and dimmed behind the modal (two layers:
              a blur filter on the content plus the dark scrim overlay below) */}
          <div
            className={selectedArticle
              ? 'pointer-events-none select-none blur-[6px] opacity-55'
              : ''}
          >
            {content}
          </div>

          {/* centered modal overlay (News Engine detail view) with dark scrim
              between the blurred page and the modal panel */}
          {selectedArticle && (
            <div
              className="fixed inset-0 z-50 overflow-y-auto scrollbar-none"
              style={{ backgroundColor: 'rgba(6,7,8,0.72)' }}
              onClick={closeModal}
              role="dialog"
              aria-modal="true"
              aria-label={selectedArticle.title}
            >
              <div className="min-h-full flex items-start justify-center gap-5 py-12 px-4">
                <div className="self-center" onClick={(e) => e.stopPropagation()}>
                  <ModalNavButton
                    direction="left"
                    disabled={!hasPrev}
                    onClick={goPrev}
                  />
                </div>
                <div className="w-full max-w-[720px]" onClick={(e) => e.stopPropagation()}>
                  <NewsDetailPanel
                    article={selectedArticle}
                    assetsById={assetsById}
                    assetClassById={assetClassById}
                    onClose={closeModal}
                  />
                </div>
                <div className="self-center" onClick={(e) => e.stopPropagation()}>
                  <ModalNavButton
                    direction="right"
                    disabled={!hasNext}
                    onClick={goNext}
                  />
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
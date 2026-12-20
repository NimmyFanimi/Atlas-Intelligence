// news-search.ts
//
// Pure search text building and matching for the News Engine feed.
// No React in this file.

import type { NewsArticle } from './NewsCard';

// Builds one lower-case string per article from the headline, the source,
// the card ticker labels (proxy symbols from assetsById), the canonical
// symbols (GOLD, WTI, BRENT etc. from canonicalSymbolById), and the AI
// analysis text fields. description and url are deliberately excluded.
// Guards against a null ai_analysis and missing or non-string fields.
export function buildSearchText(
  article: NewsArticle,
  assetsById: Record<string, string>,
  canonicalSymbolById: Record<string, string>
): string {
  const parts: string[] = [article.title ?? '', article.source ?? ''];
  for (const assetId of article.matched_asset_ids ?? []) {
    const proxy = assetsById[assetId];
    if (proxy) parts.push(proxy);
    const canonical = canonicalSymbolById[assetId];
    if (canonical) parts.push(canonical);
  }
  const analysis = article.ai_analysis;
  if (analysis) {
    for (const field of ['what_happened', 'why_it_matters', 'trade_read'] as const) {
      const value = analysis[field];
      if (typeof value === 'string') {
        parts.push(value);
      }
    }
  }
  return parts.join(' ').toLowerCase();
}

// Plain substring test with no regex, so characters like ( or + are safe.
// The query is trimmed and lower-cased; an empty query matches everything.
// searchText is expected to come from buildSearchText (already lower-case).
export function matchesSearch(searchText: string, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return searchText.includes(needle);
}

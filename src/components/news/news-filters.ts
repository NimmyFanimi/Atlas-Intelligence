// news-filters.ts
//
// Pure category filtering for the News Engine feed. No React in this file.
//
// Articles can belong to several categories at once (for example an article
// can be macro and also match a commodity asset), so category counts need
// not sum to the total number of articles.

import type { NewsArticle } from './NewsCard';

// Lookups keyed by asset id, built by the server page and passed down.
// assetClassById: asset id to asset class ('index' | 'fx' | 'rate' | 'commodity').
// canonicalSymbolById: asset id to the canonical internal symbol from
// assets.symbol (for example GOLD, WTI, BRENT). This is deliberately not
// assetsById, which prefers the finnhub_symbol proxy (for example GLD, USO, BNO).
export interface NewsFilterLookups {
  assetClassById: Record<string, string>;
  canonicalSymbolById: Record<string, string>;
}

// A category with fewer than this many articles in the full loaded feed is
// muted and cannot be selected (see MIN_ARTICLES_TO_ENABLE usage in NewsFeed).
export const MIN_ARTICLES_TO_ENABLE = 10;

export type CategoryId = 'all' | 'macro' | 'commodities' | 'indices' | 'fx' | 'rates';

export type CategoryRule =
  | { kind: 'all' }
  | { kind: 'macro' }
  | { kind: 'assetClass'; assetClass: string };

export interface CategoryConfig {
  id: CategoryId;
  label: string;
  rule: CategoryRule;
}

// Category order is the chip order. To rename or reorder chips, edit this list.
export const CATEGORY_CONFIG: CategoryConfig[] = [
  { id: 'all', label: 'All', rule: { kind: 'all' } },
  { id: 'macro', label: 'Macro', rule: { kind: 'macro' } },
  { id: 'commodities', label: 'Commodities', rule: { kind: 'assetClass', assetClass: 'commodity' } },
  { id: 'indices', label: 'Indices', rule: { kind: 'assetClass', assetClass: 'index' } },
  { id: 'fx', label: 'FX', rule: { kind: 'assetClass', assetClass: 'fx' } },
  { id: 'rates', label: 'Rates', rule: { kind: 'assetClass', assetClass: 'rate' } },
];

export type CommoditySubcategoryId = 'gold' | 'oil';

export interface CommoditySubcategoryConfig {
  id: CommoditySubcategoryId;
  label: string;
  // Canonical assets.symbol values to match on, never the finnhub proxy.
  symbols: string[];
}

// Natural Gas and Copper are left out here because they have too few articles.
export const COMMODITY_SUBCATEGORIES: CommoditySubcategoryConfig[] = [
  { id: 'gold', label: 'Gold', symbols: ['GOLD'] },
  { id: 'oil', label: 'Oil', symbols: ['WTI', 'BRENT'] },
];

function categoryConfigFor(categoryId: CategoryId): CategoryConfig | undefined {
  return CATEGORY_CONFIG.find((c) => c.id === categoryId);
}

export function categoryLabel(categoryId: CategoryId): string {
  return categoryConfigFor(categoryId)?.label ?? categoryId;
}

export function commoditySubcategoryLabel(subId: CommoditySubcategoryId): string {
  return COMMODITY_SUBCATEGORIES.find((s) => s.id === subId)?.label ?? subId;
}

function hasAssetClass(article: NewsArticle, assetClass: string, lookups: NewsFilterLookups): boolean {
  return (article.matched_asset_ids ?? []).some(
    (assetId) => lookups.assetClassById[assetId] === assetClass
  );
}

function hasCanonicalSymbol(
  article: NewsArticle,
  symbols: string[],
  lookups: NewsFilterLookups
): boolean {
  if (symbols.length === 0) return false;
  const wanted = new Set(symbols);
  return (article.matched_asset_ids ?? []).some((assetId) => {
    const symbol = lookups.canonicalSymbolById[assetId];
    return symbol !== undefined && wanted.has(symbol.toUpperCase());
  });
}

// Does one article belong to one category? subIds only narrows Commodities:
// with no subIds selected, any commodity article matches; with subIds
// selected, only articles with a matched canonical symbol in those
// subcategories match.
export function matchesCategory(
  article: NewsArticle,
  categoryId: CategoryId,
  subIds: CommoditySubcategoryId[],
  lookups: NewsFilterLookups
): boolean {
  const config = categoryConfigFor(categoryId);
  if (!config) return false;
  if (config.rule.kind === 'all') return true;
  if (config.rule.kind === 'macro') return article.is_macro === true;
  if (!hasAssetClass(article, config.rule.assetClass, lookups)) return false;
  if (categoryId === 'commodities' && subIds.length > 0) {
    const symbols = COMMODITY_SUBCATEGORIES.filter((s) => subIds.includes(s.id)).flatMap(
      (s) => s.symbols
    );
    return hasCanonicalSymbol(article, symbols, lookups);
  }
  return true;
}

// Selection semantics: no selection (or All) means no filtering. Multiple
// selected chips combine as OR. Example: Macro plus Commodities plus Gold
// shows articles that are macro OR (commodity AND Gold).
export function matchesSelection(
  article: NewsArticle,
  selectedIds: CategoryId[],
  selectedSubIds: CommoditySubcategoryId[],
  lookups: NewsFilterLookups
): boolean {
  if (selectedIds.length === 0 || selectedIds.includes('all')) return true;
  return selectedIds.some((id) => matchesCategory(article, id, selectedSubIds, lookups));
}

export interface CategoryCounts {
  categories: Record<CategoryId, number>;
  commoditySubcategories: Record<CommoditySubcategoryId, number>;
}

// Counts every category and every commodity subcategory in the given list.
// An article increments each category it belongs to, so counts need not sum
// to the total. The All count is simply the size of the given list.
export function countByCategory(
  articles: NewsArticle[],
  lookups: NewsFilterLookups
): CategoryCounts {
  const categories: Record<CategoryId, number> = {
    all: articles.length,
    macro: 0,
    commodities: 0,
    indices: 0,
    fx: 0,
    rates: 0,
  };
  const commoditySubcategories: Record<CommoditySubcategoryId, number> = {
    gold: 0,
    oil: 0,
  };
  for (const article of articles) {
    for (const config of CATEGORY_CONFIG) {
      if (config.id === 'all') continue;
      // Count with no subIds so Commodities is the full commodity count.
      if (matchesCategory(article, config.id, [], lookups)) {
        categories[config.id] += 1;
      }
    }
    for (const sub of COMMODITY_SUBCATEGORIES) {
      if (hasCanonicalSymbol(article, sub.symbols, lookups)) {
        commoditySubcategories[sub.id] += 1;
      }
    }
  }
  return { categories, commoditySubcategories };
}

// Builds the empty state message from what is active. searchQuery is the
// debounced search text, shown trimmed and as typed. The returned string
// is rendered as plain React text, so the query is escaped by React.
export function emptyStateMessage(
  selectedIds: CategoryId[],
  selectedSubIds: CommoditySubcategoryId[],
  aiAnalysedOnly: boolean,
  searchQuery?: string
): string {
  const query = searchQuery?.trim() ?? '';
  const activeIds = selectedIds.filter((id) => id !== 'all');
  const parts = activeIds.map((id) => {
    if (id === 'commodities' && selectedSubIds.length > 0) {
      const subLabels = selectedSubIds.map(commoditySubcategoryLabel).join(' or ');
      return `Commodities (${subLabels})`;
    }
    return categoryLabel(id);
  });
  let base: string;
  if (query && activeIds.length > 0) {
    base = `No articles match "${query}" in ${parts.join(' or ')}`;
  } else if (query) {
    base = `No articles match "${query}"`;
  } else if (activeIds.length > 0) {
    base = `No articles match ${parts.join(' or ')}`;
  } else if (aiAnalysedOnly) {
    return 'No analysed articles yet';
  } else {
    base = 'No articles match the current filters';
  }
  if (aiAnalysedOnly) {
    base += ' among AI analysed articles';
  }
  return base;
}

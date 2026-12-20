'use client';

// NewsFilterBar.tsx
//
// Category filter chips for the News Engine feed, with a Commodities
// sub-row that appears only while Commodities is selected. Flat styling
// only: hairline borders, teal used as border and text for the active
// state, no gradients, no shadows, no filled active background.

import type {
  CategoryId,
  CommoditySubcategoryId,
} from './news-filters';

export interface FilterCategoryChip {
  id: CategoryId;
  label: string;
  count: number;
  disabled: boolean;
}

export interface FilterSubcategoryChip {
  id: CommoditySubcategoryId;
  label: string;
  count: number;
}

interface NewsFilterBarProps {
  categories: FilterCategoryChip[];
  selectedIds: CategoryId[];
  onToggleCategory: (id: CategoryId) => void;
  subCategories: FilterSubcategoryChip[];
  selectedSubIds: CommoditySubcategoryId[];
  onToggleSubCategory: (id: CommoditySubcategoryId) => void;
  hasActiveFilters: boolean;
  onClear: () => void;
}

const rowClassName =
  'flex flex-nowrap items-center gap-2 overflow-x-auto min-w-0 p-1 -m-1 scrollbar-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden';

const chipBaseClassName =
  'shrink-0 inline-flex items-center gap-1.5 rounded-[3px] border px-2.5 py-1 text-xs transition-opacity duration-[120ms] hover:opacity-70 focus-visible:[outline:2px_solid_var(--color-accent)] focus-visible:[outline-offset:2px]';

const chipActiveClassName =
  'border-[var(--color-accent)] bg-[var(--color-surface)] text-[var(--color-accent)]';

const chipIdleClassName =
  'border-[var(--color-border)] text-[var(--color-secondary)]';

const chipDisabledClassName =
  'border-[var(--color-border)] text-[var(--color-secondary)] opacity-40 cursor-not-allowed hover:opacity-40';

function FilterChip({
  label,
  count,
  active,
  disabled,
  onClick,
}: {
  label: string;
  count: number;
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  const stateClassName = disabled
    ? chipDisabledClassName
    : active
      ? chipActiveClassName
      : chipIdleClassName;
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={`${chipBaseClassName} ${stateClassName}`}
    >
      <span className="font-sans">{label}</span>
      <span className="font-mono">{count}</span>
    </button>
  );
}

export default function NewsFilterBar({
  categories,
  selectedIds,
  onToggleCategory,
  subCategories,
  selectedSubIds,
  onToggleSubCategory,
  hasActiveFilters,
  onClear,
}: NewsFilterBarProps) {
  const showSubRow = selectedIds.includes('commodities');

  return (
    <div className="min-w-0">
      <div role="group" aria-label="Filter by category" className={rowClassName}>
        {categories.map((category) => {
          const active =
            category.id === 'all'
              ? selectedIds.length === 0
              : selectedIds.includes(category.id);
          return (
            <FilterChip
              key={category.id}
              label={category.label}
              count={category.count}
              active={active}
              disabled={category.disabled}
              onClick={() => onToggleCategory(category.id)}
            />
          );
        })}
        {hasActiveFilters && (
          <button
            type="button"
            onClick={onClear}
            className="shrink-0 text-xs text-[var(--color-secondary)] underline underline-offset-2 transition-opacity duration-[120ms] hover:opacity-70 focus-visible:[outline:2px_solid_var(--color-accent)] focus-visible:[outline-offset:2px]"
          >
            Clear filters
          </button>
        )}
      </div>
      {showSubRow && (
        <div
          role="group"
          aria-label="Filter commodities"
          className={`${rowClassName} mt-1`}
        >
          {subCategories.map((sub) => (
            <FilterChip
              key={sub.id}
              label={sub.label}
              count={sub.count}
              active={selectedSubIds.includes(sub.id)}
              onClick={() => onToggleSubCategory(sub.id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

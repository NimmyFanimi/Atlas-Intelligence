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
  'flex flex-nowrap items-center gap-[7px] overflow-x-auto min-w-0 p-1 -m-1 scrollbar-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden';

const chipBaseClassName =
  'shrink-0 inline-flex items-center gap-[9px] rounded-[3px] border px-[11px] py-[5px] transition-opacity duration-[120ms] focus-visible:[outline:2px_solid_var(--color-accent)] focus-visible:[outline-offset:2px]';

const chipActiveClassName =
  'border-[var(--color-accent)] bg-[var(--color-surface)] text-[var(--color-accent)] hover:opacity-70';

const chipIdleClassName =
  'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-secondary)] hover:opacity-70';

const chipDisabledClassName =
  'border-[var(--color-border)] bg-[var(--color-background)] text-[var(--color-muted)] cursor-not-allowed';

function FilterChip({
  label,
  count,
  active,
  disabled,
  size = 'default',
  onClick,
}: {
  label: string;
  count: number;
  active: boolean;
  disabled?: boolean;
  size?: 'default' | 'small';
  onClick: () => void;
}) {
  const stateClassName = disabled
    ? chipDisabledClassName
    : active
      ? chipActiveClassName
      : chipIdleClassName;
  const sizeClassName = size === 'small' ? 'min-h-[29px]' : 'min-h-[32px]';
  const labelClassName =
    size === 'small' ? 'font-sans text-[11px]' : 'font-sans text-[12px]';
  const countClassName =
    !disabled && active
      ? 'font-mono text-[10px] text-[var(--color-accent)]'
      : 'font-mono text-[10px] text-[var(--color-muted)]';
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={`${chipBaseClassName} ${sizeClassName} ${stateClassName}`}
    >
      <span className={labelClassName}>{label}</span>
      <span className={countClassName}>{count}</span>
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
      <div className="flex items-center gap-4 min-w-0">
        <div
          role="group"
          aria-label="Filter by category"
          className={`${rowClassName} flex-1`}
        >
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
        </div>
        {hasActiveFilters && (
          <button
            type="button"
            onClick={onClear}
            className="shrink-0 px-0 py-[5px] text-[11px] text-[var(--color-accent)] transition-opacity duration-[120ms] hover:opacity-70 focus-visible:[outline:2px_solid_var(--color-accent)] focus-visible:[outline-offset:2px]"
          >
            Clear filters
          </button>
        )}
      </div>
      {showSubRow && (
        <div className="mt-[12px] flex min-w-0 items-center gap-[12px] border-l border-[var(--color-border)] pl-[12px]">
          <span className="shrink-0 text-[11px] text-[var(--color-muted)]">
            Commodities
          </span>
          <div
            role="group"
            aria-label="Filter commodities"
            className={`${rowClassName} flex-1`}
          >
            {subCategories.map((sub) => (
              <FilterChip
                key={sub.id}
                label={sub.label}
                count={sub.count}
                active={selectedSubIds.includes(sub.id)}
                size="small"
                onClick={() => onToggleSubCategory(sub.id)}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

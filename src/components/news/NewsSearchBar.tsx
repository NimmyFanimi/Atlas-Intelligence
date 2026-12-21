'use client';

// NewsSearchBar.tsx
//
// Search input for the News Engine feed. Flat styling only: hairline
// border that turns teal on focus, no gradients, no shadows, no glow.
//
// The typed text lives in this component. NewsFeed only receives the
// debounced value (150ms after the last keystroke), so typing does not
// re-render the feed or its cards. Clearing with the x button or Escape
// empties the box and notifies NewsFeed immediately, with no debounce
// delay. NewsFeed resets this component by remounting it (key change)
// when Clear filters is used, which also cancels any pending debounce.

import { memo, useEffect, useRef, useState, type RefObject } from 'react';
import { Search, X } from 'lucide-react';

const INPUT_ID = 'news-search-input';
const PLACEHOLDER = 'Search headlines, tickers, sources and analysis';
const DEBOUNCE_MS = 150;

interface NewsSearchBarProps {
  // Called with the debounced search text, and immediately with '' on clear.
  onQueryChange: (value: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
}

function NewsSearchBar({ onQueryChange, inputRef }: NewsSearchBarProps) {
  const [value, setValue] = useState('');
  // Last value already sent to NewsFeed, so the effect below does not
  // re-send a value that an immediate clear already delivered.
  const lastSentRef = useRef('');

  useEffect(() => {
    if (value === lastSentRef.current) return;
    const timer = setTimeout(() => {
      lastSentRef.current = value;
      onQueryChange(value);
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [value, onQueryChange]);

  const handleClear = () => {
    setValue('');
    if (lastSentRef.current !== '') {
      lastSentRef.current = '';
      onQueryChange('');
    }
    inputRef.current?.focus();
  };

  return (
    <div className="flex h-[42px] items-center gap-2 rounded-[3px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 focus-within:border-[var(--color-accent)]">
      <Search
        size={16}
        aria-hidden="true"
        className="shrink-0 text-[var(--color-muted)]"
      />
      <label htmlFor={INPUT_ID} className="sr-only">
        {PLACEHOLDER}
      </label>
      <input
        ref={inputRef}
        id={INPUT_ID}
        type="text"
        value={value}
        placeholder={PLACEHOLDER}
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="search"
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            handleClear();
          }
        }}
        className="min-w-0 flex-1 bg-transparent text-[16px] text-[var(--color-primary)] outline-none placeholder:text-[var(--color-muted)] md:text-[14px]"
      />
      {value.length === 0 ? (
        <span
          aria-hidden="true"
          className="hidden shrink-0 items-center justify-center rounded-[2px] border border-[var(--color-border)] px-1.5 font-mono text-[10px] leading-[18px] text-[var(--color-muted)] md:inline-flex"
        >
          /
        </span>
      ) : (
        <button
          type="button"
          aria-label="Clear search"
          onClick={handleClear}
          className="inline-flex shrink-0 items-center justify-center text-[var(--color-muted)] transition-opacity duration-[120ms] hover:opacity-70 focus-visible:[outline:2px_solid_var(--color-accent)] focus-visible:[outline-offset:2px]"
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export default memo(NewsSearchBar);

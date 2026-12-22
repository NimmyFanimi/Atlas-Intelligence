'use client';

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

interface TocItem {
  id: string;
  label: string;
}

interface TocProps {
  items: TocItem[];
  containerId: string;
}

export default function Toc({ items, containerId }: TocProps) {
  const [activeIdx, setActiveIdx] = useState(0);
  const trackRef = useRef<HTMLDivElement>(null);
  const indicatorRef = useRef<HTMLDivElement>(null);
  const clickedRef = useRef<{ idx: number; target: number; arrived: boolean } | null>(null);
  const itemsRef = useRef<HTMLDivElement>(null);

  // Offset must clear the teal "Case study" / module pill above each heading:
  // pill ~21px (11px text + 3px*2 padding + line-height) + mb-3 (12px) + 16px buffer ≈ 49px, rounded to 56
  const SCROLL_OFFSET = 56;

  function scrollToSection(id: string, idx: number) {
    const el = document.getElementById(id);
    const container = document.getElementById(containerId);
    if (!el || !container) return;
    const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
    const target = Math.min(Math.max((el as HTMLElement).offsetTop - SCROLL_OFFSET, 0), maxScroll);
    const lock = { idx, target, arrived: false };
    clickedRef.current = lock;
    setActiveIdx(idx);
    container.scrollTo({ top: target, behavior: 'smooth' });
    window.setTimeout(() => {
      if (clickedRef.current === lock && !lock.arrived) {
        clickedRef.current = null;
      }
    }, 900);
  }

  useEffect(() => {
    const container = document.getElementById(containerId) as HTMLElement | null;
    if (!container) return;

    const sectionIds = items.map((i) => i.id);

    function updateIndicator() {
      const cont = document.getElementById(containerId) as HTMLElement | null;
      if (!cont) return;
      const containerRect = cont.getBoundingClientRect();
      // Must use getBoundingClientRect for both detection and positioning, not offsetTop
      const scrollTop = cont.scrollTop;

      // A clicked entry stays highlighted until the scroll settles at its
      // target, and releases once the user scrolls away from that target.
      let idx = -1;
      const lock = clickedRef.current;
      if (lock) {
        if (Math.abs(scrollTop - lock.target) <= 4) lock.arrived = true;
        if (!lock.arrived || Math.abs(scrollTop - lock.target) <= 8) {
          idx = lock.idx;
        } else {
          clickedRef.current = null;
        }
      }

      if (idx < 0) {
        const maxScroll = Math.max(0, cont.scrollHeight - cont.clientHeight);
        // Scroll position at which each section top reaches the 80px
        // trigger line. Sections that would only reach it after maximum
        // scroll never highlight under the threshold rule alone, so they
        // are spread evenly over the final stretch of scroll travel
        // instead, in order. Sections that do reach the line keep their
        // exact current activation points.
        const activations = sectionIds.map((id) => {
          const el = document.getElementById(id);
          if (!el) return Infinity;
          const top = el.getBoundingClientRect().top - containerRect.top + scrollTop;
          return top - 80;
        });
        const skipped = activations
          .map((activation, i) => (i > 0 && activation > maxScroll ? i : -1))
          .filter((i) => i >= 0);
        if (skipped.length > 0) {
          const reached = activations.filter((a) => a <= maxScroll);
          const lastReached = reached.length > 0 ? Math.max(...reached) : 0;
          const windowStart = Math.max(lastReached, maxScroll - 240);
          skipped.forEach((sectionIdx, position) => {
            activations[sectionIdx] =
              windowStart + (maxScroll - windowStart) * ((position + 1) / skipped.length);
          });
        }
        idx = 0;
        for (let i = 0; i < sectionIds.length; i++) {
          if (scrollTop >= activations[i]) idx = i;
        }
      }

      setActiveIdx(idx);
    }

    const onScroll = () => updateIndicator();
    container.addEventListener('scroll', onScroll, { passive: true });
    // initial
    const t = setTimeout(updateIndicator, 30);
    // hash-based deep-link: if URL contains #id, scroll container to that section on mount
    const hash = window.location.hash.replace(/^#/, '');
    if (hash && sectionIds.includes(hash)) {
      const hashEl = document.getElementById(hash);
      if (hashEl) setTimeout(() => container.scrollTo({ top: (hashEl as HTMLElement).offsetTop - SCROLL_OFFSET, behavior: 'smooth' }), 60);
    }
    // also observe resize
    window.addEventListener('resize', updateIndicator);

    return () => {
      container.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', updateIndicator);
      clearTimeout(t);
    };
  }, [containerId, items]);

  // Position the indicator from the same activeIdx state that drives the
  // text highlight, in a layout effect so both land in the same frame.
  // Item rects are measured against the track rect (siblings, not
  // parent/child, so offsetTop does not apply).
  useIsomorphicLayoutEffect(() => {
    const itemsContainer = itemsRef.current;
    const track = trackRef.current;
    const indicator = indicatorRef.current;
    if (!itemsContainer || !track || !indicator) return;
    const activeItem = itemsContainer.querySelectorAll<HTMLElement>('[data-toc-item]')[
      activeIdx
    ] as HTMLElement | undefined;
    if (!activeItem) return;
    const trackRect = track.getBoundingClientRect();
    const itemRect = activeItem.getBoundingClientRect();
    indicator.style.top = itemRect.top - trackRect.top + 'px';
    indicator.style.height = itemRect.height + 'px';
  }, [activeIdx]);

  return (
    <div className="hidden lg:flex w-[200px] flex-shrink-0 py-10 pr-5 border-l border-[var(--border)] flex-col">
      <div className="sticky top-10 flex pl-5">
        <div ref={trackRef} className="toc-track relative w-px bg-[var(--border)] mr-4 flex-shrink-0">
          <div
            ref={indicatorRef}
            id="toc-indicator"
            className="toc-indicator absolute left-0 w-[2px] bg-[var(--teal)] rounded-[2px]"
            style={{ top: 0, height: 0 } as React.CSSProperties}
          />
        </div>
        <div ref={itemsRef} id="toc-items" className="toc-items flex flex-col gap-[2px]">
          {items.map((item, i) => (
            <div
              key={item.id}
              data-toc-item
              data-target={item.id}
              onClick={() => scrollToSection(item.id, i)}
              className={`toc-item text-[13px] leading-[1.4] py-[5px] cursor-pointer transition-colors duration-150 outline-none focus:outline-none focus-visible:outline-none ring-0 ${i === activeIdx ? 'text-[var(--text-primary)] font-medium active' : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'}`}
            >
              {item.label}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

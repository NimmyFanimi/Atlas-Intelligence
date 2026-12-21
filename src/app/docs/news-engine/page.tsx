import Link from 'next/link';
import Toc from '@/components/docs/Toc';

const tocItems = [
  { id: 'sec-problem', label: 'The problem' },
  { id: 'sec-filters', label: 'Filtering by category' },
  { id: 'sec-search', label: 'Search' },
  { id: 'sec-counts', label: 'Honest counts' },
  { id: 'sec-tradeoff', label: 'The trade-off' },
];

export default function NewsEngineV2Page() {
  return (
    <>
      <div
        id="scroll-content-news-engine"
        className="flex-1 py-10 px-5 md:px-12 overflow-y-auto h-full"
        style={{ scrollbarWidth: 'thin', scrollbarColor: 'var(--border-strong) transparent' }}
      >
        <div className="breadcrumb text-[13px] text-[var(--text-muted)] mb-7">
          <Link href="/docs" className="hover:text-[var(--teal-light)] transition-colors">
            Atlas Docs
          </Link>{' '}
          / <span className="current text-[var(--text-secondary)]">News Engine V2</span>
        </div>
        <div className="page-title text-[30px] font-semibold tracking-[-0.02em] mb-[10px]">News Engine V2</div>
        <div className="page-sub text-[15px] text-[var(--text-secondary)] mb-11 max-w-[560px]">
          Finding the right story in a feed of hundreds, without leaving the page.
        </div>

        <section id="sec-problem" className="chunk mb-14 scroll-mt-6">
          <span className="meta-label inline-block font-mono text-[11px] text-[var(--teal-light)] bg-[var(--teal-dim)] px-2 py-[3px] rounded-[5px] mb-3">News Engine V2</span>
          <h2 className="text-[19px] font-semibold tracking-[-0.01em] mb-[14px]">The problem</h2>
          <p className="text-[var(--text-secondary)] max-w-[620px] mb-3 leading-7">
            Every article appeared in one long list. A reader interested only in gold, or in a particular central bank story, had to scroll until they found it.
          </p>
        </section>

        <section id="sec-filters" className="chunk mb-14 scroll-mt-6">
          <span className="meta-label inline-block font-mono text-[11px] text-[var(--teal-light)] bg-[var(--teal-dim)] px-2 py-[3px] rounded-[5px] mb-3">News Engine V2</span>
          <h2 className="text-[19px] font-semibold tracking-[-0.01em] mb-[14px]">Filtering by category</h2>
          <p className="text-[var(--text-secondary)] max-w-[620px] mb-3 leading-7">
            Chips split the feed into Macro, Commodities, Indices, FX and Rates. Macro comes from a keyword match; the others come from the assets each article is tagged to. One article can sit in several categories, so the counts do not add up to the total.
          </p>
          <p className="text-[var(--text-secondary)] max-w-[620px] mb-3 leading-7">
            Selecting two chips shows articles in either. Commodities opens a second row for Gold and Oil (WTI and Brent).
          </p>
        </section>

        <section id="sec-search" className="chunk mb-14 scroll-mt-6">
          <span className="meta-label inline-block font-mono text-[11px] text-[var(--teal-light)] bg-[var(--teal-dim)] px-2 py-[3px] rounded-[5px] mb-3">News Engine V2</span>
          <h2 className="text-[19px] font-semibold tracking-[-0.01em] mb-[14px]">Search</h2>
          <p className="text-[var(--text-secondary)] max-w-[620px] mb-3 leading-7">
            Search covers headlines, sources, tickers and the AI analysis. It works alongside the chips and the AI analysed filter. Press / to jump to the search box and Escape to clear it.
          </p>
          <p className="text-[var(--text-secondary)] max-w-[620px] mb-3 leading-7">
            It is a simple text match, so &quot;fed&quot; also finds &quot;federal&quot;.
          </p>
        </section>

        <section id="sec-counts" className="chunk mb-14 scroll-mt-6">
          <span className="meta-label inline-block font-mono text-[11px] text-[var(--teal-light)] bg-[var(--teal-dim)] px-2 py-[3px] rounded-[5px] mb-3">News Engine V2</span>
          <h2 className="text-[19px] font-semibold tracking-[-0.01em] mb-[14px]">Honest counts</h2>
          <p className="text-[var(--text-secondary)] max-w-[620px] mb-3 leading-7">
            Chip counts are calculated from the articles loaded, and update as you search. A category with fewer than 10 articles is greyed out, with its real count still shown.
          </p>
          <p className="text-[var(--text-secondary)] max-w-[620px] mb-3 leading-7">
            Rates is currently empty because the news query uses ETF stand-ins, and the two tracked yields have none. Very few articles are tagged to currencies. Atlas shows both gaps rather than hiding them.
          </p>
        </section>

        <section id="sec-tradeoff" className="chunk mb-14 scroll-mt-6">
          <span className="meta-label inline-block font-mono text-[11px] text-[var(--teal-light)] bg-[var(--teal-dim)] px-2 py-[3px] rounded-[5px] mb-3">News Engine V2</span>
          <h2 className="text-[19px] font-semibold tracking-[-0.01em] mb-[14px]">The trade-off</h2>
          <p className="text-[var(--text-secondary)] max-w-[620px] mb-3 leading-7">
            Filtering happens in the browser, using the full feed. This keeps results instant and counts accurate at the current size. As the archive grows, search will need to move to the server or the feed will need a retention limit.
          </p>
        </section>
      </div>
      <Toc items={tocItems} containerId="scroll-content-news-engine" />
    </>
  );
}

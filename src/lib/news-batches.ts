// Pure paging helper for reads that the server caps per request.
// The fetcher owns the transport (range, ordering, retry wrapper); this
// helper owns only offset advancement, de-duplication, and termination.

export interface BatchResult<T> {
  data: T[] | null;
  error: { message: string } | null;
}

export type BatchFetcher<T> = (from: number, to: number) => Promise<BatchResult<T>>;

export const NEWS_BATCH_SIZE = 1000;
export const NEWS_MAX_BATCHES = 20;

export async function fetchAllBatches<T extends { id: string }>(
  fetchBatch: BatchFetcher<T>,
  options?: { batchSize?: number; maxBatches?: number },
): Promise<BatchResult<T>> {
  const batchSize = options?.batchSize ?? NEWS_BATCH_SIZE;
  const maxBatches = options?.maxBatches ?? NEWS_MAX_BATCHES;

  const collected: T[] = [];
  const seenIds = new Set<string>();
  let offset = 0;

  for (let batch = 0; batch < maxBatches; batch++) {
    const { data, error } = await fetchBatch(offset, offset + batchSize - 1);

    // A failed batch fails the whole feed: return no partial data so the
    // caller handles the error exactly like a failed single query.
    // A fetcher that throws instead of returning an error propagates here.
    if (error) {
      return { data: null, error };
    }

    const rows = data ?? [];
    if (rows.length === 0) {
      return { data: collected, error: null };
    }

    for (const row of rows) {
      if (!seenIds.has(row.id)) {
        seenIds.add(row.id);
        collected.push(row);
      }
    }

    // Advance by rows actually returned, not by rows kept after
    // de-duplication and not by the requested batch size. A server cap
    // below the requested size then cannot skip rows.
    offset += rows.length;
  }

  console.warn(
    `[news] safety limit of ${maxBatches} batches reached after ${offset} rows fetched; ` +
      'the feed may be incomplete',
  );
  return { data: collected, error: null };
}

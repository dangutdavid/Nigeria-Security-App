import { useCallback, useRef, useState } from "react";

import { appendPage, type PageResult } from "@/utils/paging";

/**
 * A list read from the server page by page. reload() starts again from the
 * first page (pull to refresh, coming back to the screen); loadMore() adds the
 * next page when there is one. An answer that arrives after a newer reload is
 * dropped, so a slow page never lands in a list that has since restarted.
 */
export function usePagedList<T extends { id: string }>(fetchPage: (cursor?: string) => Promise<PageResult<T>>) {
  const [items, setItems] = useState<T[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreFailed, setLoadMoreFailed] = useState(false);
  const generation = useRef(0);
  const busy = useRef(false);

  const reload = useCallback(async () => {
    const run = ++generation.current;
    busy.current = false;
    setLoadingMore(false);
    setLoadMoreFailed(false);
    const page = await fetchPage();
    if (run !== generation.current) return;
    setItems(page.ok ? appendPage([], page.items) : []);
    setNextCursor(page.ok ? page.nextCursor : undefined);
  }, [fetchPage]);

  const loadMore = useCallback(async () => {
    if (!nextCursor || busy.current) return;
    const run = generation.current;
    busy.current = true;
    setLoadingMore(true);
    setLoadMoreFailed(false);
    const page = await fetchPage(nextCursor);
    if (run !== generation.current) return;
    busy.current = false;
    setLoadingMore(false);
    if (!page.ok) {
      setLoadMoreFailed(true);
      return;
    }
    setItems((current) => appendPage(current, page.items));
    setNextCursor(page.nextCursor);
  }, [fetchPage, nextCursor]);

  return { items, hasMore: !!nextCursor, loadingMore, loadMoreFailed, reload, loadMore };
}

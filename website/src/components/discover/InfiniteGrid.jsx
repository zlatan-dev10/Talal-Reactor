import { useEffect, useSyncExternalStore } from "react";
import { Button, Card, EmptyState } from "../ui.jsx";

function SkeletonCard() {
  return (
    <div className="overflow-hidden rounded-xl border border-white/[0.075] bg-ink-surface">
      <div className="aspect-video bg-white/[0.04] motion-safe:animate-pulse" />
      <div className="space-y-2 p-3.5">
        <div className="h-3.5 w-4/5 rounded bg-white/[0.05] motion-safe:animate-pulse" />
        <div className="h-3 w-2/5 rounded bg-white/[0.04] motion-safe:animate-pulse" />
      </div>
    </div>
  );
}

export default function InfiniteGrid({
  feed,
  active,
  renderItem,
  emptyTitle,
  emptyDescription,
  toolbar,
  hint
}) {
  const state = useSyncExternalStore(feed.subscribe, feed.getSnapshot, feed.getSnapshot);

  useEffect(() => {
    if (active && !state.started && !state.done) feed.loadMore();
  }, [active, feed, state.started, state.done]);

  useEffect(() => {
    if (!active || state.done || state.error || typeof IntersectionObserver === "undefined") return undefined;
    const sentinel = document.getElementById(`feed-sentinel-${emptyTitle.replace(/\W+/g, "-").toLowerCase()}`);
    if (!sentinel) return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting) && !feed.getSnapshot().loading && !feed.getSnapshot().loadingMore) {
        feed.loadMore();
      }
    }, { rootMargin: "600px" });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [active, emptyTitle, feed, state.done, state.error, state.loading, state.loadingMore]);

  const sentinelId = `feed-sentinel-${emptyTitle.replace(/\W+/g, "-").toLowerCase()}`;
  if (!state.items.length && state.error) {
    return (
      <EmptyState
        title="Could not load results"
        description={state.error.message || "Check your connection and try again."}
        action={<Button onClick={() => feed.loadMore()}>Retry</Button>}
      />
    );
  }

  return (
    <div className="space-y-4">
      {toolbar}
      {state.items.length ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {state.items.map(renderItem)}
        </div>
      ) : state.loading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" aria-label="Loading results">
          {Array.from({ length: 8 }, (_, index) => <SkeletonCard key={index} />)}
        </div>
      ) : state.done ? (
        <EmptyState title={emptyTitle} description={emptyDescription} />
      ) : null}
      {hint ? <p className="text-center text-xs text-slate-500">{hint}</p> : null}
      {state.error && state.items.length ? (
        <Card className="flex flex-col items-center gap-3 p-5 text-center">
          <p className="text-sm text-slate-300">{state.error.message || "Could not load more results."}</p>
          <Button size="sm" onClick={() => feed.loadMore()}>Retry</Button>
        </Card>
      ) : null}
      {state.loadingMore ? <p className="py-3 text-center text-sm text-slate-400" role="status">Loading more…</p> : null}
      {state.done && state.items.length ? <p className="py-3 text-center text-xs text-slate-500">You've reached the end</p> : null}
      <div id={sentinelId} className="h-1" aria-hidden="true" />
    </div>
  );
}

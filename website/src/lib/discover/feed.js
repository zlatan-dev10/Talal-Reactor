export function createFeed({
  seeds,
  fetchPage,
  accept = () => true,
  minPerLoad = 12,
  maxFetchesPerLoad = 3
}) {
  let seedList = Array.isArray(seeds) ? seeds.slice() : [];
  let nextSeedIndex = 0;
  let cursors = seedList.map(() => null);
  let exhausted = seedList.map(() => false);
  let controller = null;
  let pending = null;
  let generation = 0;
  let ids = new Set();
  let snapshot = {
    items: [],
    loading: false,
    loadingMore: false,
    done: seedList.length === 0,
    error: null,
    started: false
  };
  const listeners = new Set();

  function publish(patch) {
    snapshot = { ...snapshot, ...patch };
    listeners.forEach((listener) => listener());
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function getSnapshot() {
    return snapshot;
  }

  function reset(nextSeeds = seedList) {
    if (controller) controller.abort();
    generation++;
    pending = null;
    seedList = nextSeeds.slice();
    nextSeedIndex = 0;
    cursors = seedList.map(() => null);
    exhausted = seedList.map(() => false);
    ids = new Set();
    snapshot = {
      items: [],
      loading: false,
      loadingMore: false,
      done: seedList.length === 0,
      error: null,
      started: false
    };
    listeners.forEach((listener) => listener());
  }

  async function loadMore(externalSignal) {
    if (pending) return pending;
    if (snapshot.done) return snapshot;
    controller = new AbortController();
    const requestController = controller;
    const requestGeneration = generation;
    if (externalSignal) {
      if (externalSignal.aborted) requestController.abort();
      else externalSignal.addEventListener("abort", () => requestController.abort(), { once: true });
    }
    publish({
      loading: snapshot.items.length === 0,
      loadingMore: snapshot.items.length > 0,
      error: null,
      started: true
    });

    pending = (async () => {
      let fetches = 0;
      const additions = [];
      try {
        while (
          exhausted.some((isExhausted) => !isExhausted) &&
          fetches < maxFetchesPerLoad &&
          additions.length < minPerLoad &&
          !requestController.signal.aborted
        ) {
          let currentIndex = nextSeedIndex;
          for (let offset = 0; offset < seedList.length; offset++) {
            const candidate = (nextSeedIndex + offset) % seedList.length;
            if (!exhausted[candidate]) {
              currentIndex = candidate;
              break;
            }
          }
          const result = await fetchPage(seedList[currentIndex], cursors[currentIndex], requestController.signal);
          if (requestGeneration !== generation || requestController.signal.aborted) return snapshot;
          fetches++;
          nextSeedIndex = (currentIndex + 1) % seedList.length;
          const records = Array.isArray(result && result.items) ? result.items : [];
          for (const item of records) {
            if (!item || item.id == null || ids.has(String(item.id)) || !accept(item, seedList[currentIndex])) continue;
            ids.add(String(item.id));
            additions.push(item);
          }
          const nextCursor = result && result.nextCursor != null && result.nextCursor !== ""
            ? result.nextCursor
            : null;
          if (nextCursor === null) {
            exhausted[currentIndex] = true;
          } else {
            cursors[currentIndex] = nextCursor;
          }
        }
        if (requestGeneration !== generation || requestController.signal.aborted) return snapshot;
        const done = exhausted.every(Boolean);
        publish({
          items: snapshot.items.concat(additions),
          loading: false,
          loadingMore: false,
          done,
          error: null
        });
        return snapshot;
      } catch (error) {
        if (requestGeneration !== generation || requestController.signal.aborted || error.name === "AbortError") {
          return snapshot;
        }
        publish({ loading: false, loadingMore: false, error });
        return snapshot;
      } finally {
        if (requestGeneration === generation) {
          pending = null;
          controller = null;
        }
      }
    })();
    return pending;
  }

  return { subscribe, getSnapshot, loadMore, reset };
}

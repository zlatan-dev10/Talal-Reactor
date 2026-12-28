import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useApp } from "../store.jsx";
import { langName } from "../lib/languages.js";
import { Button, EmptyState, cx } from "../components/ui.jsx";
import InfiniteGrid from "../components/discover/InfiniteGrid.jsx";
import VideoCard from "../components/discover/VideoCard.jsx";
import BookCard from "../components/discover/BookCard.jsx";
import { createFeed } from "../lib/discover/feed.js";
import { fetchBookPage } from "../lib/discover/books.js";
import { acceptBook, acceptVideo } from "../lib/discover/filters.js";
import { seedsForTab } from "../lib/discover/seeds.js";
import { getYouTubeApiKey } from "../lib/discover/apiKey.js";
import { fetchYouTubePage, YOUTUBE_ORDERS } from "../lib/discover/youtube.js";

const TABS = ["podcasts", "books", "videos"];
const TAB_LABELS = { podcasts: "Podcasts", books: "Books", videos: "Videos" };
const validTab = (value) => TABS.includes(value) ? value : "podcasts";
const randomOrder = () => YOUTUBE_ORDERS[Math.floor(Math.random() * YOUTUBE_ORDERS.length)];

function YouTubePanel({ type, active, language }) {
  // Shuffled seeds plus a random search order make every page load show different videos.
  const feed = useMemo(() => {
    const order = randomOrder();
    return createFeed({
      seeds: seedsForTab(type, language),
      fetchPage: (seed, cursor, signal) => fetchYouTubePage({ seed, cursor, language, type, signal, order }),
      accept: (item) => acceptVideo(item, language, type)
    });
  }, [language, type]);
  const hasKey = !!getYouTubeApiKey();

  useEffect(() => () => feed.reset(), [feed]);

  if (!hasKey) {
    return (
      <EmptyState
        title="Add a YouTube API key"
        description="Podcasts and videos use YouTube Data API v3. Your key stays in this browser."
        action={<Button as={Link} to="/settings" variant="primary">Go to Settings</Button>}
      />
    );
  }
  return (
    <InfiniteGrid
      feed={feed}
      active={active}
      renderItem={(item) => <VideoCard key={item.id} item={item} />}
      emptyTitle={`No ${type} found`}
      emptyDescription="Try again later or choose another learning language."
      hint="Open a video in a new tab; the Talal Reactor extension adds dual subtitles on YouTube."
    />
  );
}

function BooksPanel({ active, language }) {
  // Books are always free to read, so every request is restricted to free ones.
  const feed = useMemo(() => createFeed({
    seeds: seedsForTab("books", language),
    fetchPage: (seed, cursor, signal) => fetchBookPage(seed, cursor, language, true, signal),
    accept: (item) => acceptBook(item, language)
  }), [language]);

  useEffect(() => () => feed.reset(), [feed]);

  // Re-entering the tab reshuffles: reset with a fresh random seed so a new
  // selection of books shows instead of the previously loaded list.
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) feed.reset(seedsForTab("books", language));
    wasActive.current = active;
  }, [active, feed, language]);

  return (
    <InfiniteGrid
      feed={feed}
      active={active}
      renderItem={(item) => <BookCard key={item.id} item={item} />}
      emptyTitle="No books found"
      emptyDescription="Try again later or choose another learning language."
    />
  );
}

function DiscoveryPanel({ id, active, loaded, language }) {
  return (
    <section
      id={`library-panel-${id}`}
      role="tabpanel"
      aria-labelledby={`library-tab-${id}`}
      hidden={!loaded || !active}
      tabIndex={0}
      className="min-h-64"
    >
      {loaded
        ? id === "books"
          ? <BooksPanel active={active} language={language} />
          : <YouTubePanel type={id} active={active} language={language} />
        : null}
    </section>
  );
}

export default function Library() {
  const { settings } = useApp();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = validTab(searchParams.get("tab"));
  const [loadedTabs, setLoadedTabs] = useState(() => new Set([activeTab]));
  const [focusedTab, setFocusedTab] = useState(activeTab);
  const scrollPositions = useRef({ podcasts: 0, books: 0, videos: 0 });
  const previousTab = useRef(activeTab);

  useEffect(() => {
    if (searchParams.get("tab") !== activeTab) {
      const nextParams = new URLSearchParams(searchParams);
      nextParams.set("tab", activeTab);
      setSearchParams(nextParams, { replace: true });
    }
    setLoadedTabs((current) => new Set([...current, activeTab]));
    setFocusedTab(activeTab);
  }, [activeTab, searchParams, setSearchParams]);

  useEffect(() => {
    if (previousTab.current === activeTab) return;
    requestAnimationFrame(() => window.scrollTo(0, scrollPositions.current[activeTab] || 0));
    previousTab.current = activeTab;
  }, [activeTab]);

  function activateTab(tab) {
    scrollPositions.current[activeTab] = window.scrollY;
    setLoadedTabs((current) => new Set([...current, tab]));
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set("tab", tab);
    setSearchParams(nextParams);
  }

  function onTabKeyDown(event) {
    const index = TABS.indexOf(focusedTab);
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % TABS.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = TABS.length - 1;
    else return;
    event.preventDefault();
    const tab = TABS[next];
    setFocusedTab(tab);
    document.getElementById(`library-tab-${tab}`)?.focus();
    activateTab(tab);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-[-0.025em] text-[#f3f4f6]">Library</h1>
          <p className="mt-1 text-sm text-[#8d94a0]">
            Podcasts, books and videos in {langName(settings.targetLang)}.
          </p>
        </div>
        <div
          role="tablist"
          aria-label="Library discovery"
          onKeyDown={onTabKeyDown}
          className="inline-flex rounded-lg border border-white/[0.08] bg-ink-surface p-1"
        >
          {TABS.map((tab) => (
            <button
              key={tab}
              id={`library-tab-${tab}`}
              type="button"
              role="tab"
              aria-selected={activeTab === tab}
              aria-controls={`library-panel-${tab}`}
              tabIndex={focusedTab === tab ? 0 : -1}
              onFocus={() => setFocusedTab(tab)}
              onClick={() => activateTab(tab)}
              className={cx(
                "rounded-md px-4 py-1.5 text-sm font-medium transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                activeTab === tab
                  ? "bg-white/[0.09] text-[#f3f4f6] shadow-sm"
                  : "text-[#8e95a2] hover:text-[#e1e4e8]"
              )}
            >
              {TAB_LABELS[tab]}
            </button>
          ))}
        </div>
      </div>
      {TABS.map((tab) => (
        <DiscoveryPanel
          key={tab}
          id={tab}
          active={activeTab === tab}
          loaded={loadedTabs.has(tab)}
          language={settings.targetLang}
        />
      ))}
    </div>
  );
}

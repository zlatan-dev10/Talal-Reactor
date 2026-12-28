import { fetchBookPage, readerHref } from "./src/lib/discover/books.js";
import { acceptBook } from "./src/lib/discover/filters.js";
import { seedsForTab } from "./src/lib/discover/seeds.js";
import { createFeed } from "./src/lib/discover/feed.js";

for (const language of ["de", "ja"]) {
  console.log(`\n===== ${language} =====`);
  const seeds = seedsForTab("books", language);
  console.log("seeds:", seeds.join(", "));
  const t0 = Date.now();
  const page = await fetchBookPage(seeds[0], null, language, true, undefined);
  const accepted = page.items.filter((item) => acceptBook(item, language));
  console.log(`page1: ${page.items.length} items in ${Date.now() - t0}ms, accepted=${accepted.length}, next=${JSON.stringify(page.nextCursor)}`);
  accepted.slice(0, 8).forEach((item) => {
    console.log("  -", item.title.slice(0, 46), "|", item.authors.join("/").slice(0, 24), "| acc=", item.ebookAccess, "| read:", readerHref(item) ? "in-site" : "external");
  });

  const feed = createFeed({
    seeds,
    fetchPage: (seed, cursor, signal) => fetchBookPage(seed, cursor, language, true, signal),
    accept: (item) => acceptBook(item, language)
  });
  const start = Date.now();
  await feed.loadMore();
  const snap = feed.getSnapshot();
  console.log(`feed loadMore: ${snap.items.length} items in ${Date.now() - start}ms error=${snap.error && snap.error.message} done=${snap.done}`);
  console.log("readable in-site:", snap.items.filter((i) => readerHref(i)).length + "/" + snap.items.length);
}

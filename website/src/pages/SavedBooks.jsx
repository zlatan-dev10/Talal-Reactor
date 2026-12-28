import { Link } from "react-router-dom";
import { useApp } from "../store.jsx";
import { Button, EmptyState } from "../components/ui.jsx";
import BookCard from "../components/discover/BookCard.jsx";

export default function SavedBooks() {
  const { state } = useApp();
  const books = state.savedBooks || [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-white">Saved Books</h1>
        <p className="mt-1 text-sm text-slate-400">
          {books.length} book{books.length === 1 ? "" : "s"} saved to read later. Stored locally in your browser.
        </p>
      </div>

      {books.length ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {books.map((item) => (
            <BookCard key={item.id || item.url} item={item} />
          ))}
        </div>
      ) : (
        <EmptyState
          title="No saved books yet"
          description="Hover a book in the Library and tap the bookmark to keep it here for later."
          action={<Button as={Link} to="/?tab=books" variant="primary">Browse books</Button>}
        />
      )}
    </div>
  );
}

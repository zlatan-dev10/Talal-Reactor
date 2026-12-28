import { Navigate, Route, Routes } from "react-router-dom";
import Layout from "./components/Layout.jsx";
import Library from "./pages/Library.jsx";
import Reader from "./pages/Reader.jsx";
import Practice from "./pages/Practice.jsx";
import Words from "./pages/Words.jsx";
import SavedBooks from "./pages/SavedBooks.jsx";
import Settings from "./pages/Settings.jsx";

export default function App() {
  return (
    <Layout>
      <Routes>
        <Route path="/" element={<Library />} />
        <Route path="/read" element={<Reader />} />
        <Route path="/practice" element={<Practice />} />
        <Route path="/words" element={<Words />} />
        <Route path="/saved-books" element={<SavedBooks />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  );
}

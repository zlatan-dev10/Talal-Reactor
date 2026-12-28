Write a clean, professional GitHub README.md in English for my project "Talal Reactor".

Tone & style rules:
- Write like a software engineer documenting a real project.
- Be factual, concise, and technical.
- Strictly NO marketing fluff, NO buzzwords, NO exaggerated AI-style phrasing (avoid words like "seamless", "revolutionary", "cutting-edge", "empower", "unlock", "game-changer").
- Use clear Markdown headings, short paragraphs, bullet lists, and a couple of tables.

Project facts (use only these facts, do not invent features):
- Name: Talal Reactor
- GitHub repo: https://github.com/zlatan-dev10/Talal-Reactor
- Type: Chrome Extension (Manifest V3) + React 18 companion dashboard bundled inside the extension via Vite.
- Architecture distinction: The React dashboard is NOT a separately hosted backend website; Vite builds it into `extension/site/`, running inside the Chrome extension origin.
- Local-first: No custom backend, no user accounts. Data stored in `chrome.storage.local`, `chrome.storage.session`, `localStorage`, `IndexedDB`, and File System Access API for optional auto-backups.
- Key features:
  1. Dual-language subtitle overlay on YouTube videos and supported anime pages.
  2. Subtitle format support: VTT, SRT, ASS.
  3. Interactive word lookup from subtitles/reading: online dictionary/translation APIs + bundled offline JSON dictionaries + fallback providers.
  4. Vocabulary saving, highlighting, study list, and practice activities.
  5. Companion React dashboard sections: Library (podcasts/books/videos), Words, Practice, Reader (public-domain books), Saved Books, Settings.
  6. Anime subtitle capture, deduplication, session storage, and sync offsets.
  7. Backup/restore (JSON export/import); YouTube API key inclusion in backup is optional.
  8. YouTube Data API v3 key is user-provided in settings and stored in localStorage (never hardcoded).
- Technical architecture:
  - `extension/manifest.json` (Manifest V3, background service worker, content scripts, pageBridge, popup, options)
  - `extension/background.js` (messaging, storage, dictionary requests, anime metadata/subtitles)
  - `extension/content.js` (video detection, subtitle overlay, navigation, vocab interactions)
  - `extension/pageBridge.js` (isolated-world bridge using `window.postMessage` for page-level subtitle access)
  - `extension/lib/` (`common.js`, `dictionary-core.js`, `backup.js`, `backup-core.js`, `language-sync.js`)
  - `website/` (React 18 + Vite source for dashboard; `vite.config.js` outputs to `../extension/site`)
- Testing: 73 automated tests passing (website & extension tests for dictionary, backup, language sync, subtitle utilities).
- Tech stack: JavaScript (ES6+), React 18, Chrome Extensions Manifest V3, Vite, HTML5, CSS3, Tailwind CSS, Node.js, Chrome Storage API, IndexedDB, Web Speech API.
- License: MIT.
- Screenshots section: include placeholders referencing:
  - `docs/screenshots/01-dual-subtitles.png`
  - `docs/screenshots/02-dictionary-lookup.png`
  - `docs/screenshots/03-words-vocabulary.png`
  - `docs/screenshots/04-dashboard-library.png`
- Installation:
  - No build step needed to load the extension if `extension/site/` is already bundled.
  - Steps: clone repo -> open `chrome://extensions` -> enable Developer mode -> Load unpacked -> select `extension/`.
  - Optional rebuild of companion dashboard: `cd website && npm install && npm run build` (outputs to `extension/site/`).
  - Run tests: `cd website && node --test tests/*.test.mjs` and extension tests.
- Security & Privacy notes: No hardcoded credentials, local data storage, optional host permissions for online dictionary/translation providers, anime subtitles stored in session storage.

Structure the README with:
1. Title + 1–2 sentence summary + badges (Manifest V3, React 18, Vite, License MIT)
2. Overview
3. Screenshots
4. Features (split into Browser Extension / Companion Dashboard)
5. Architecture & Storage (short explanation + table)
6. Project Structure (clean tree)
7. Installation & Local Build
8. Testing
9. Permissions & Privacy
10. License

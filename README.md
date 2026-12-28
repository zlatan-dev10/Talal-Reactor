[README.md](https://github.com/user-attachments/files/36940498/README.md)
# Talal Reactor

[![Chrome Extension Manifest V3](https://img.shields.io/badge/Chrome_Extension-Manifest_V3-4285F4?logo=googlechrome&logoColor=white)](https://developer.chrome.com/docs/extensions/develop/migrate/what-is-mv3)
[![React 18](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=20232A)](https://react.dev/)
[![Vite](https://img.shields.io/badge/Vite-build-646CFF?logo=vite&logoColor=white)](https://vite.dev/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

Talal Reactor is a Manifest V3 Chrome extension with a React 18 companion dashboard bundled into the extension. It provides dual-language subtitles, dictionary lookups and vocabulary tools for supported video and reading pages.

Repository: [github.com/zlatan-dev10/Talal-Reactor](https://github.com/zlatan-dev10/Talal-Reactor)

## Overview

Talal Reactor consists of two parts:

- **Chrome extension:** interacts with supported pages, detects video subtitles, displays translated subtitle lines and provides word lookup and vocabulary actions.
- **Companion dashboard:** a React 18 application for browsing learning material, managing vocabulary, practising words and reading public-domain books.

The dashboard is **not a separately hosted website or backend**. Vite builds the React application into `extension/site/`, where it runs from the Chrome extension origin (`chrome-extension://...`).

The project is local-first. It does not require a custom backend or user accounts. Application data is stored using browser storage APIs. Some features can make requests to external dictionary, translation, anime metadata, subtitle and YouTube services.

## Screenshots

### Dual-language subtitles

![Dual-language subtitle overlay](docs/screenshots/01-dual-subtitles.png)

### Dictionary lookup

![Dictionary lookup panel](docs/screenshots/02-dictionary-lookup.png)

### Vocabulary

![Vocabulary words view](docs/screenshots/03-words-vocabulary.png)

### Companion dashboard library

![Companion dashboard library](docs/screenshots/04-dashboard-library.png)

## Features

### Browser Extension

- Displays target-language and native-language subtitles together on YouTube videos and supported anime pages.
- Processes subtitle tracks in VTT, SRT and ASS formats.
- Provides interactive word lookup from subtitles and supported reading content.
- Combines online dictionary and translation APIs with bundled offline JSON dictionaries and fallback providers.
- Saves vocabulary and supports saved-word highlighting, a study list and practice activities.
- Captures anime subtitle tracks, deduplicates captured tracks, stores subtitle session data and supports synchronization offsets.
- Provides JSON backup and restore. Including the user's YouTube API key in a backup is optional.

### Companion Dashboard

The React dashboard contains the following sections:

| Section | Purpose |
|---|---|
| Library | Browse podcasts, books and videos. |
| Words | View and manage saved vocabulary. |
| Practice | Complete vocabulary practice activities. |
| Reader | Read public-domain books. |
| Saved Books | Access saved books. |
| Settings | Configure application preferences and related options. |

## Architecture & Storage

### Extension and dashboard components

| Path | Responsibility |
|---|---|
| `extension/manifest.json` | Declares the Manifest V3 extension, service worker, content scripts, page bridge, popup and options page. |
| `extension/background.js` | Handles extension messaging, storage operations, dictionary requests, and anime metadata and subtitle operations. |
| `extension/content.js` | Handles video detection, subtitle overlay behavior, subtitle navigation and vocabulary interactions. |
| `extension/pageBridge.js` | Bridges page-level subtitle access to the isolated content-script context using `window.postMessage`. |
| `extension/lib/common.js` | Shared extension utilities. |
| `extension/lib/dictionary-core.js` | Shared dictionary lookup logic. |
| `extension/lib/backup.js` | Extension-side backup operations. |
| `extension/lib/backup-core.js` | Shared backup and restore logic. |
| `extension/lib/language-sync.js` | Shared language synchronization logic. |
| `website/` | React 18 dashboard source and Vite configuration. |
| `extension/site/` | Generated dashboard build served from the extension origin. |

The page bridge communicates page-level information through `window.postMessage`. Extension components communicate through Chrome runtime messaging and browser storage synchronization. The Vite build writes the dashboard to `../extension/site/` relative to `website/`.

### Storage

| API | Use |
|---|---|
| `chrome.storage.local` | Stores persistent extension data. |
| `chrome.storage.session` | Stores temporary session data, including captured anime subtitles. |
| `localStorage` | Stores dashboard data and the user-provided YouTube Data API v3 key. |
| `IndexedDB` | Used for browser-side application and backup-related data. |
| File System Access API | Supports optional automatic backups to a user-selected file. |

No custom backend database or account service is required.

## Project Structure

```text
talal-reactor/
├── extension/
│   ├── manifest.json
│   ├── background.js
│   ├── content.js
│   ├── pageBridge.js
│   ├── popup/
│   ├── options/
│   ├── lib/
│   │   ├── common.js
│   │   ├── dictionary-core.js
│   │   ├── backup.js
│   │   ├── backup-core.js
│   │   └── language-sync.js
│   └── site/                 # Vite-built React dashboard
│
├── website/                  # React 18 dashboard source
│   └── vite.config.js
│
├── docs/
│   └── screenshots/
│       ├── 01-dual-subtitles.png
│       ├── 02-dictionary-lookup.png
│       ├── 03-words-vocabulary.png
│       └── 04-dashboard-library.png
│
├── README.md
└── LICENSE
```

## Installation & Local Build

### Load the extension

A build step is not required to load the extension when the repository already contains the bundled `extension/site/` directory.

1. Clone the repository:

   ```bash
   git clone https://github.com/zlatan-dev10/Talal-Reactor.git
   cd Talal-Reactor
   ```

2. Open `chrome://extensions` in Chrome.
3. Enable **Developer mode**.
4. Select **Load unpacked**.
5. Choose the repository's `extension/` directory.

### Rebuild the companion dashboard

To rebuild the React dashboard, run:

```bash
cd website
npm install
npm run build
```

Vite writes the production output to `extension/site/`. After the build completes, reload the unpacked extension in Chrome.

## Testing

The project has 73 automated tests covering dictionary behavior, backup and restore, language synchronization and subtitle utilities across the website and extension test suites.

Run the website tests with:

```bash
cd website
node --test tests/*.test.mjs
```

Run the extension tests with the Node.js test runner from the extension directory:

```bash
cd extension
node --test test/anime-sync.test.js test/translate.test.js
```

## Permissions & Privacy

Talal Reactor uses Chrome extension permissions to interact with supported pages, communicate between extension components and store local application data. Optional host permissions are used for online dictionary and translation providers when those services are selected or needed.

Privacy and data handling notes:

- The project does not include hardcoded API credentials.
- The YouTube Data API v3 key is supplied by the user in settings and stored in `localStorage`.
- Including that key in a JSON backup is optional. Treat exported backups as private when they contain the key.
- Captured anime subtitle data is stored in `chrome.storage.session`.
- Learning data is stored in browser storage; the project does not require a custom backend or user account.
- Online dictionary, translation and content-provider features send requests to their respective external services. Local storage does not mean every feature operates offline.

Review the permissions declared in `extension/manifest.json` before installing or modifying the extension.

## License

This project is licensed under the [MIT License](LICENSE).

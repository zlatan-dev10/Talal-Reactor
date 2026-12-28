[README (1).md](https://github.com/user-attachments/files/36940832/README.1.md)
# Talal Reactor

[![Chrome Extension](https://img.shields.io/badge/Chrome_Extension-Manifest_V3-4285F4?logo=googlechrome&logoColor=white)](https://developer.chrome.com/docs/extensions/develop/migrate/what-is-mv3)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=20232A)](https://react.dev/)
[![Vite](https://img.shields.io/badge/Vite-5-646CFF?logo=vite&logoColor=white)](https://vite.dev/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

Talal Reactor is a local-first language-learning Chrome extension built with Manifest V3, accompanied by a React 18 dashboard bundled into the extension. It provides dual-language subtitles, dictionary lookup and vocabulary tools for supported video and reading content.

**Repository:** [github.com/zlatan-dev10/Talal-Reactor](https://github.com/zlatan-dev10/Talal-Reactor)

## Overview

Talal Reactor has two connected parts:

- **Browser extension:** adds subtitle, dictionary and vocabulary features to supported pages. It includes a Manifest V3 service worker, content scripts, a page bridge, a toolbar popup and an options page.
- **Companion dashboard:** a React 18 interface for browsing learning resources, managing saved vocabulary, practising words and reading public-domain books.

The dashboard is **not a separately hosted website or backend**. Its source code is in `website/`. Vite builds it into `extension/site/`, and it runs from the Chrome extension origin (`chrome-extension://<extension-id>/site/index.html`).

The project is local-first: it does not require a custom backend or user accounts. Browser storage is used for application data. Some features still make requests to external dictionary, translation, YouTube, anime metadata and subtitle services, depending on the selected feature and provider.

## Screenshots

The image paths below match the filenames in `docs/screenshots/` in this repository.

### Dual-language subtitles

![Talal Reactor displaying target-language and native-language subtitles over a video](docs/screenshots/Screenshot%201.png)

### Extension popup

![Talal Reactor extension popup with language settings and subtitle controls](docs/screenshots/Screenshot%202.png)

### Companion dashboard — Library

![Talal Reactor Library showing podcast, book and video content](docs/screenshots/Screenshot%203.png)

### Vocabulary — Words

![Talal Reactor vocabulary words view](docs/screenshots/Screenshot%204.png)

### Dictionary lookup

![Talal Reactor dictionary lookup panel](docs/screenshots/Screenshot%205.png)

### Additional interface view

![Additional Talal Reactor interface screenshot](docs/screenshots/Screenshot%206.png)

## Features

### Browser extension

- Displays target-language and native-language subtitle lines together on YouTube videos and supported anime pages.
- Processes subtitle tracks in **VTT, SRT and ASS** formats.
- Provides interactive word lookup from subtitles and supported reading content.
- Combines online dictionary and translation APIs with bundled offline JSON dictionaries and fallback providers.
- Saves words and phrases, highlights saved vocabulary and maintains a study list for practice activities.
- Captures anime subtitle tracks, removes duplicate captures, stores captured subtitle data for the current browser session and supports subtitle synchronization offsets.
- Provides subtitle navigation and vocabulary interactions from supported pages.
- Supports JSON backup and restore. Including the user-provided YouTube API key in a backup is optional.

### Companion dashboard

The React dashboard contains these sections:

| Section | Purpose |
| --- | --- |
| **Library** | Browse podcasts, books and videos. |
| **Words** | Browse and manage vocabulary. |
| **Practice** | Work through vocabulary practice activities. |
| **Reader** | Read public-domain books. |
| **Saved Books** | Access saved books. |
| **Settings** | Configure language, dictionary and application preferences. |

The dashboard also provides vocabulary and dictionary interfaces, local data management, and backup-related settings.

## Architecture & Storage

### Main components

| Path | Responsibility |
| --- | --- |
| `extension/manifest.json` | Declares the Manifest V3 extension, permissions, service worker, content scripts, page bridge, popup and options page. |
| `extension/background.js` | Handles extension messaging, storage operations, dictionary requests, and anime metadata and subtitle operations. |
| `extension/content.js` | Handles page and video interaction, subtitle overlay behavior, subtitle navigation and vocabulary actions. |
| `extension/pageBridge.js` | Runs in the page context where needed to access page-level subtitle information; communicates with the content-script context using `window.postMessage`. |
| `extension/popup/` | Contains the toolbar popup interface and its behavior. |
| `extension/options/` | Contains the extension options interface and settings logic. |
| `extension/lib/` | Contains shared utilities for storage, dictionary lookup, backup and language synchronization. |
| `website/` | Contains the React 18 dashboard source and Vite configuration. |
| `extension/site/` | Contains the generated dashboard build served from the extension origin. |

### Communication

The page bridge uses `window.postMessage` to pass page-level subtitle information to the content-script context. Extension components communicate through Chrome runtime messaging. The dashboard and extension also use browser storage and synchronization logic to share application data.

### Browser storage

| API | Purpose |
| --- | --- |
| `chrome.storage.local` | Persistent extension data and settings. |
| `chrome.storage.session` | Temporary session data, including captured anime subtitles. |
| `localStorage` | Dashboard data and the user-provided YouTube Data API v3 key. |
| `IndexedDB` | Browser-side storage used by application and backup-related functionality. |
| File System Access API | Optional automatic backups to a file selected by the user. |

There is no custom backend database or account service. Local storage does not mean that every feature is offline: online dictionary, translation, YouTube and subtitle-provider features require network access to their respective services.

## Project Structure

```text
Talal-Reactor/
├── extension/
│   ├── manifest.json
│   ├── background.js
│   ├── content.js
│   ├── content.css
│   ├── pageBridge.js
│   ├── popup/
│   ├── options/
│   ├── lib/
│   │   ├── common.js
│   │   ├── dictionary-core.js
│   │   ├── backup.js
│   │   ├── backup-core.js
│   │   └── language-sync.js
│   ├── data/                 # Bundled offline dictionary data
│   ├── test/                 # Extension tests and subtitle test files
│   └── site/                 # Vite-built React dashboard
│
├── website/
│   ├── src/
│   │   ├── components/
│   │   ├── lib/
│   │   └── pages/
│   ├── public/               # Static data and assets used by the dashboard
│   ├── tests/                # Dashboard tests
│   ├── package.json
│   └── vite.config.js
│
├── docs/
│   └── screenshots/
│       ├── Screenshot 1.png
│       ├── Screenshot 2.png
│       ├── Screenshot 3.png
│       ├── Screenshot 4.png
│       ├── Screenshot 5.png
│       └── Screenshot 6.png
│
├── scripts/
├── LICENSE
└── README.md
```

## Installation & Local Build

### Load the extension in Chrome

A build step is not required when the repository already includes the bundled `extension/site/` directory.

1. Clone the repository:

   ```bash
   git clone https://github.com/zlatan-dev10/Talal-Reactor.git
   cd Talal-Reactor
   ```

2. Open `chrome://extensions` in Chrome.
3. Enable **Developer mode**.
4. Click **Load unpacked**.
5. Select the repository's `extension/` directory.

Chrome loads the extension and its bundled dashboard. Use the extension popup to open the companion dashboard.

### Rebuild the companion dashboard

Node.js and npm are only needed when developing or rebuilding the React dashboard.

```bash
cd website
npm install
npm run build
```

Vite writes the production build to `extension/site/`. After the build finishes, return to `chrome://extensions` and reload the unpacked extension.

### Run the dashboard development server

For local frontend development:

```bash
cd website
npm install
npm run dev
```

Vite starts the development server on `http://127.0.0.1:5173` using the project's configuration. The development server is not required when using the bundled extension dashboard.

## Testing

The project has **73 automated tests** covering dictionary behavior, backup and restore, language synchronization, subtitle utilities and related website and extension logic.

Run the website tests:

```bash
cd website
node --test tests/*.test.mjs
```

Run the extension tests:

```bash
cd extension
node --test test/anime-sync.test.js test/translate.test.js
```

## Permissions & Privacy

The extension declares the following Chrome permissions in `extension/manifest.json`:

| Permission | Purpose |
| --- | --- |
| `storage` | Read and write extension storage. |
| `contextMenus` | Add Talal Reactor actions to the browser context menu. |
| `activeTab` | Access the active tab for extension interactions when invoked. |

The manifest also declares host access for the sites and services used by book content, anime metadata and subtitle retrieval. Optional host permissions cover online dictionary and translation providers, local development endpoints, and custom HTTPS dictionary endpoints. Chrome can request optional host access when a feature or provider needs it. Review `extension/manifest.json` for the exact host patterns.

### Data handling

- Talal Reactor does not require an account or a project-owned backend.
- Learning data and settings are stored in browser storage on the user's device.
- Captured anime subtitle data is stored in `chrome.storage.session` and is temporary session data.
- The YouTube Data API v3 key is supplied by the user in Settings and stored in `localStorage`; it is not hardcoded in the source code.
- Including the YouTube API key in a JSON backup is optional. Treat any backup that contains the key as sensitive and do not commit it to the repository.
- Dictionary, translation, YouTube discovery, anime metadata and subtitle features may send requests to their configured external providers. The data sent depends on the feature and provider being used.
- Bundled dictionaries provide local lookup data, but online providers and content discovery require an internet connection.

## License

Talal Reactor is distributed under the [MIT License](LICENSE).

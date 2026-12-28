<<<<<<< HEAD
# Talal Reactor

A local-first language-learning toolkit modelled on Language Reactor.

**No login. No account. No subscription. Study data stays local.**

The extension stores its study data in `chrome.storage.local`; the companion
website stores its data in `localStorage`. Use JSON export/import to move study
data between them. The extension's online dictionary is on by default and
automatically switches across Wiktionary, Free Dictionary API, FreeDictionaryAPI,
Datamuse (English), Jisho (Japanese), bundled offline dictionaries (core,
extended glossary, and reverse lookup), and MyMemory / Lingva for direct
translation into your selected native language when needed. Choose Offline in
Options to keep look-ups on device across all bundled offline layers. On YouTube,
the extension reads the active video's caption tracks directly from YouTube to
load the full transcript.

---

## What's in this folder

```
Talal Reactor/
├─ extension/            Chrome extension (Manifest V3, no build step)
│  ├─ manifest.json
│  ├─ background.js      Service worker
│  ├─ content.js         Dual subtitles, dictionary card, shortcuts
│  ├─ content.css
│  ├─ pageBridge.js      Page-world YouTube caption bridge
│  ├─ lib/common.js      Shared code: settings, segmentation, subs, dict, speech
│  ├─ data/              Offline dictionaries (all 11 languages + dict.extra.json)
│  ├─ popup/             Toolbar popup
│  ├─ options/           Options page
│  ├─ icons/
│  ├─ site/              Companion website bundled into the extension (built output)
│  └─ test/              Local HTML5 test harness + sample subtitles
└─ website/              React companion site source (Vite + Tailwind; builds into extension/site)
   ├─ src/               Pages, components, lib
   ├─ public/data/       Copies of the offline dictionaries
   └─ public/samples/    Copies of the sample subtitles
```

> The original (minified) extension lives in a separate folder and was **not**
> modified. This folder contains the new, readable deliverables.

---

## Scope note (important)

Per the project requirement, this extension is **scoped to YouTube only**.

- `manifest.json` injects the content script only in the top-level
  `https://www.youtube.com/*` page, including direct embed URLs. Other sites
  and third-party embedded-player frames are not supported.
- Online dictionary providers have separate host permissions; they are used
  only when online lookup is selected.

If you want to try the other hosting paths locally, see "Testing on a local
video" below.

---

## Part 1 - The extension

### Install dependencies

None. The extension is plain JavaScript with no build step.

To package it for distribution, run `bash scripts/pack.sh` from the project
root. The script requires `zip` and writes
`dist/talal-reactor-extension.zip`.

### Load it in Chrome

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top-right).
3. Click **Load unpacked**.
4. Select the `extension` folder:
   `...\Talal Reactor\extension`
5. The "Talal Reactor" icon appears in the toolbar. Pin it if you like.

No sign-in is required. An optional website pairing token can be generated in
Options, but direct website pairing remains inactive until the companion site
has a relay content script.

### Use it on YouTube

1. Open any YouTube video with an available caption track. Talal Reactor
   enables YouTube's captions and loads the full transcript automatically;
   you should not need to toggle `CC` to make the extension start. Turning
   YouTube captions off also hides Talal Reactor's subtitles and
   transcript panel; turning them back on restores the extension UI. The
   transcript panel and player controls appear only on a video page, not on
   the YouTube home feed. When a caption track in your native language is not
   available, Talal Reactor requests YouTube's own auto-translated caption
   track for the language you selected.
2. The overlay appears over the player with two subtitle lines: the **target**
   language (top) and your **native** language (bottom, blurrable).
3. Hover or click a word to pause playback and open the dictionary card (word / lemma,
   translation in your chosen native language, part of speech, example,
   **Speak** button, **Save** button). Lookups automatically switch across
   Wiktionary, Free Dictionary API, FreeDictionaryAPI, Datamuse (English),
   Jisho (Japanese), bundled offline dictionaries, and MyMemory / Lingva for
   native-language translation when needed.
   **Right-click** a word to mark it directly (no popup).
4. Use the playback bar for study controls and the keyboard shortcuts below.
5. Click the **☰** button (or the panel button) to open the side panel with three
   tabs:
   - **Subtitles** – the full line list; click a line to seek, click ★ to save it.
   - **Saved** – your saved words/phrases. **Left-click = hear the audio**,
     **right-click = jump to that moment** (or open the source video).
   - **Dictionary** – searches the full online and bundled offline fallback
     chain automatically.

### Language Reactor–style behaviours

- **Peek:** press-and-hold **A / S / D** to jump to a line and stay paused while
  you hold the key; release to resume playback.
- **Copy:** **Ctrl / ⌘ + C** copies the current sentence.
- **Right-click to save:** right-click any word in the subtitles to toggle it in
  your vocabulary without opening the dictionary.
- **Mark vs. open:** left-click a word opens the dictionary; right-click marks it.

### Default keyboard shortcuts

| Key | Action                 |
|-----|------------------------|
| A / ← | Previous line        |
| S   | Replay current line    |
| D / → | Next line            |
| Q   | Toggle auto-pause      |
| W / Space | Play / pause     |
| E   | Reveal / blur next line |
| R   | Save current sentence  |
| J   | Seek back              |
| L   | Seek forward           |
| Z   | Loop current line      |

Shortcuts are editable on the Options page.

### Toolbar popup

Quick toggles for target/native subtitles, language pair, saved/due counters,
a short recent list, and buttons to open the website or the options page.

### Options page

Language pair, subtitle display (font sizes, blur), playback (auto-pause,
speed), dictionary provider and endpoint, enabled sites,
editable shortcuts, and **data export/import** (JSON, CSV, Anki TSV) plus
"erase all data".

---

## Part 2 - The companion website

### Bundled into the extension (no install)

The companion website ships **inside the extension**. End users need no Node.js,
no local server, and no terminal: click **Open companion website** in the popup
(or the right-click menu) and Chrome opens the built site from
`chrome-extension://<id>/site/index.html`. The bundled site connects to the
extension automatically and syncs in both directions.

Dictionaries, word lists, and sample files are bundled too, so everything stays
local and works offline.

### Building the bundle (developers only)

Rebuild the bundled site whenever you change `website/`. Node.js is only needed
for this build step; if `node`/`npm` are not on your PATH, prefix the PATH with
your portable install first (PowerShell):

```powershell
$env:Path = "E:\nodejs\node-v26.14.0-win-x64;" + $env:Path
node -v      # should print a version
npm -v
```

Then install and build:

```powershell
cd "c:\Users\zlata\Downloads\Language-Reactor-Chrome-Web-Store\Talal Reactor\website"
npm install
npm run build
```

The output is written to `extension/site/`. Reload the unpacked extension (see
Part 1) to pick up the new build.

### Running the site standalone (optional dev server)

For live-reload development you can still run the Vite dev server:

```powershell
npm run dev       # serves http://localhost:5173
npm run preview   # serves the built extension/site (default http://localhost:4173)
```

Open the printed URL. When the site runs from `localhost`, pairing with the
extension is manual (see settings). The bundled build is the default path.

### Pages

- **Library** – discover podcasts and videos from YouTube and books from Open
  Library. Podcasts and videos require your own YouTube Data API v3 key, stored
  only in this browser; Books do not need a key. Configure it under
  **Settings → Library sources**. Restrict the key to YouTube Data API v3.
  Because the website is now bundled inside the extension, HTTP-referrer
  restrictions do not apply — leave application restrictions as None. The
  dev-server referrers `http://127.0.0.1:5173/*` and `http://localhost:5173/*`
  are only needed if you run `npm run dev`. YouTube search costs 100 quota units and
  `videos.list` costs 1; normalized discovery results are cached locally for
  12 hours to conserve quota. API quota defaults to 10,000 units/day.
  Existing saved lesson data remains in local storage and backups for
  compatibility, though the Library no longer displays lesson-player content.
- **Vocabulary** – search, filter, edit, delete saved items; import/export
  JSON, CSV, and Anki TSV.
- **Practice** – PhrasePump-style review of your saved vocabulary, with a
  **Save a word or phrase** box so you can save while you practice (free).
- **Words** – browse the most common words in your target language, sort by
  frequency or alphabetically, and save or study words. Saved/study colours
  update live when the extension syncs new vocabulary.
- **Settings** – the same settings as the extension options page.

There is **no login screen anywhere** in the site.

### Free, local-first features

Everything here is unlocked — there is no "Pro" tier.

- **Save Words & Phrases** – saving works throughout subtitles and
  Practice. Saved words are highlighted throughout and export to JSON / CSV /
  Anki TSV.

- **Lexa Dictionary explanation** – generated locally from the dictionary
  result; the extension translates it into your selected native language when
  online lookup is enabled.

### Words page

The Words page shows the top 5,000 frequency-ranked words for supported
languages. Lists are derived from FrequencyWords / OpenSubtitles 2018 and
licensed CC BY-SA 4.0; see `website/public/data/LICENSE-words.txt`. To regenerate
the lists after installing no additional dependencies, run `npm run build:words`
from `website/`.

---

## Part 3 - Test end-to-end locally (no login)

### A. Website

1. Click **Open companion website** in the extension popup (or right-click the
   toolbar icon → **Open Talal Reactor companion website**). The bundled site
   loads with no server running. Optionally open it in **Settings** from the
   options page.
2. Books work without a key; add a YouTube Data API v3 key under
   **Settings → Library sources** to enable Podcasts and Videos.
3. Switch between the Library tabs and scroll to load more discoveries.
4. Go to **Vocabulary** to view saved words. Export as JSON if you want to move
   data to the extension.
5. Reload the page or switch routes – app data persists in `localStorage`; the
   YouTube API key is stored separately in this browser only.

Website discovery tests run with `npm test`; run `npm run build` to rebuild the
bundle into `extension/site/`.

### B. Extension on YouTube

1. Load the unpacked `extension` folder (see above).
2. Open a YouTube video with an available caption track.
3. Confirm the dual-subtitle overlay, click-to-define, and saving words work.
4. Open **Options** and use **Export JSON** to create a backup, then import it
   on the website's Vocabulary page. To move website data into the extension,
   export it from the website and import it in **Options**.
5. Settings and saved items are stored separately by Chrome and the website;
   exchange them with JSON export/import when needed. The optional pairing
   token UI is not active because the website relay is not implemented.

### C. Testing on a local video (optional)

The shipped `manifest.json` matches YouTube only. To exercise the extension
against the bundled local test harness:

1. Open `extension/test/harness.html` in Chrome (it has a virtual player and
   sample VTT/SRT tracks).
2. Temporarily add `http://localhost:*/*` (and `file:///*`) to
   `content_scripts[].matches` and `host_permissions` in `manifest.json`.
3. Reload the extension in `chrome://extensions`, then reload the harness page.
4. Remember to remove those extra matches when you're done if you want the
   strict YouTube-only build back.

---

## Optional local translation

Dictionary providers can talk to configured services. In the extension, online lookup is on by default and asks Chrome for
the dictionary-source permissions. When a word is missing in one source, it
automatically switches across Wiktionary, Free Dictionary API (English),
FreeDictionaryAPI, Datamuse (English), Jisho (Japanese), multiple bundled offline
dictionaries (core, extended glossary, and reverse lookup), and MyMemory / Lingva
for native-language translation. Provider availability and language coverage vary,
so a source may still return no result. Choose **Offline** in settings to keep
dictionary lookups local. On YouTube, Talal Reactor uses YouTube's own caption
tracks and auto-translation first; if YouTube rate-limits auto-translation
(HTTP 429) or fails to return a native track while online access is enabled, it
automatically falls back to MyMemory, Lingva, or Google Translate to translate
subtitle lines.

- **LibreTranslate** (translation): default endpoint
  `http://localhost:5000/translate`.

Endpoints, timeouts, and providers are configurable on the Settings / Options
pages.

---

## Data & privacy

- Extension: `chrome.storage.local` under the key `tlr_state`.
- Website: `localStorage` under the key `tlr_state`.
- Use JSON export/import to move state between the two stores. A pairing token
  can be generated in Options, but the website relay is not currently enabled.
- Both hold a single JSON object: profile, settings, `savedItems`, history,
  stats, and (website only) `lessons`.
- The extension fetches captions only from the active YouTube video's own
  caption track URLs. Saved study data remains local. If enabled, dictionary
  lookups may send the selected word to Wiktionary, Free Dictionary API, and
  MyMemory for native-language translation; configured chat providers are
  managed by the companion website. No analytics or accounts.

## Provenance

The project owner should confirm that no code in these deliverables is derived
from Language Reactor without an appropriate license. This note does not make
that determination.
=======
# Talal-Reactor
A Manifest V3 Chrome extension with a React dashboard for subtitles, dictionary lookups and language learning.
>>>>>>> 6eefc5ad29bf9e1a9d232c94980fddadb828053b

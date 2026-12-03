# Shelved

A Chrome extension (Manifest V3) that saves the research paper you're looking at to your Notion reading list in one click or one shortcut.

On a paper page (PubMed, PMC, Nature, Wiley, Cell/ScienceDirect, bioRxiv, Science, PLOS, …) press **⌘⇧S** / **Ctrl+Shift+S** or click the icon. Shelved:

1. Finds the paper's DOI. It tries meta tags, then site-specific page elements, then the URL, then scored page text.
2. Looks up the title, journal, year and abstract on CrossRef. It falls back to the page's own tags and to PubMed for the abstract.
3. Checks that the paper isn't already on your list.
4. Creates the Notion entry with your reason and categories.
5. Writes a one-line summary with Gemini in the background. If that fails, the entry is still saved and you can **Retry summary** later.

If you're offline, the save is queued and sent automatically when you're back online. The icon badge shows how many saves are waiting.

## What it writes to Notion

Shelved only creates new pages. It never changes your database schema and never touches other properties.

| Notion property | Type | Filled with |
|---|---|---|
| `Paper Name` | title | Paper title |
| `DOI` | text or URL | `https://doi.org/…`, the same format as your existing rows |
| `Category` | multi-select | Categories you pick; typed-in new ones are created as options |
| `One line summary` | text | Gemini summary (blank if it failed; see Retry summary) |
| `Why do I want to read this?` | text | Your reason |

The page body gets a short line with the journal, year and source URL.

Left alone: `Status` (new pages get your default, "Not started"), `Added to Zotero?`, and every hidden property: Type, Topics, Abstract, Methods, and the rest.

Property names can be changed under **Settings → Notion property names**. If one is missing, Shelved tells you and puts that field in the page body instead.

## Setup

### 1. Create a Notion integration
1. Go to **https://www.notion.so/profile/integrations** → **New integration**.
2. Name it "Shelved", pick your workspace, and set the type to **Internal**.
3. Under **Capabilities**, keep **Read content**, **Update content** and **Insert content** ticked.
4. Copy the **Internal Integration Secret**. It starts with `ntn_`.

### 2. Connect the integration to your tracker page
1. Open the **Research paper tracker** page in Notion.
2. Click **•••** (top right of the page) → **Connections** → find **Shelved** → **Confirm**.

This gives Shelved access to the page and the tables on it, including **To be read**. Shelved only ever adds rows to To be read.

### 3. Copy the page link
On the **Research paper tracker** page, use **Share → Copy link** (or copy the address bar). Paste it into Shelved's settings as **Notion page or database link**.

Shelved looks through that page for the table named in **Table name on that page**, which defaults to `To be read`, and saves new papers there. The **Archive** table is ignored. If you'd rather point at the table directly, its own link or 32-character ID works too: in Notion, click the **To be read** title → **⤢ Open as full page**, then copy that link.

### 4. Get a Gemini API key (free)
1. Go to **https://aistudio.google.com/apikey** and sign in with a Google account.
2. Click **Create API key** and copy it.
3. The default model is `gemini-3.5-flash-lite`, the fast, low-cost Flash-Lite model on the free tier. You can change the model name in Settings at any time. Current model IDs are listed at https://ai.google.dev/gemini-api/docs/models.

Free-tier limits are per Google Cloud project. If you hit them, the paper is still saved and the summary stays blank until you click **Retry summary**.

### 5. Load the extension
1. Open **chrome://extensions**.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose this `shelved` folder.
4. Pin Shelved from the puzzle-piece menu so the badge is visible.
5. The Settings page opens on first install; it is also under the ⚙ in the popup. Paste the Notion token, the Research paper tracker page link and the Gemini key, then click:
   - **Test Notion connection**. It should say *Connected to "To be read"* and list your six categories.
   - **Test Gemini**. It should show a one-line summary of a sample paper.

### 6. Set the keyboard shortcut
The default is **⌘⇧S** on Mac and **Ctrl+Shift+S** elsewhere. To change it, or if Chrome didn't assign it because of a conflict, open **chrome://extensions/shortcuts**, find **Shelved → Activate the extension**, and set a key.

## Using it

- **Enter** saves; **Shift+Enter** adds a new line in the text boxes.
- **Categories:** Tab to a chip and press Space to toggle it. To add a new category, type it in "+ Add new category" and press Enter. It is selected and becomes a real option in Notion when you save. Pressing Enter in that box when it's empty saves.
- **DOI:** you can edit it. Pasting a different DOI or a doi.org link re-runs the lookup and the duplicate check.
- **No DOI found:** you can still save. The entry gets the page title and URL.
- **"Already shelved":** the popup links to the existing entry and offers **Save anyway**.
- **Retry summary:** shown in the popup footer and on the Settings page, for entries saved without a summary.
- **Offline queue:** the Settings page shows what's waiting. Shelved retries every minute and whenever you open the popup.

## Troubleshooting

| Message | Fix |
|---|---|
| *Notion rejected the integration token* | Re-copy the secret from notion.so/profile/integrations. |
| *Notion can't find this database or page* | Check the link (step 3) and that the integration is connected to the page (step 2). |
| *That page has N table(s) … but none named "To be read"* | The table was renamed. Update **Table name on that page** in Settings. |
| *The integration lacks permission* | Enable Read, Update and Insert content on the integration. |
| *Notion rejected the data … property names* | A property was renamed. Update the names in Settings → Notion property names. |
| *Gemini API key is invalid* | Create a new key at aistudio.google.com/apikey. |
| *Gemini model "…" not found* | The model was renamed or retired. Pick a current one from the models page. |
| *Gemini rate limit reached* | Free-tier limit. Your paper is saved; use Retry summary later. |
| Shortcut does nothing | Set it at chrome://extensions/shortcuts. Shelved can't read chrome:// pages or the Web Store, but it still saves the title and URL there. |

## Privacy and permissions

- `activeTab` + `scripting`: the DOI extractor is injected only into the tab you're on, and only when you open Shelved. There's no always-on content script and no access to other sites.
- `storage`: holds your settings, the offline queue and the summary retry list, all in `chrome.storage.local` on this computer.
- `alarms`: retries queued saves once a minute while any are waiting.
- Host access is limited to `api.notion.com`, `api.crossref.org`, `eutils.ncbi.nlm.nih.gov` (PubMed) and `generativelanguage.googleapis.com` (Gemini).
- All API calls run in the background service worker. The Gemini key goes in the `x-goog-api-key` header, never in a URL.

## Project layout

```
manifest.json
background.js        service worker: message router, save flow, queue processing
lib/doi.js           DOI regex, cleanup, normalisation (shared)
lib/errors.js        typed errors + fetch with timeout
lib/settings.js      chrome.storage.local settings, Notion ID parsing
lib/notion.js        Notion API (Notion-Version 2026-12-01, data sources)
lib/metadata.js      CrossRef + PubMed lookups
lib/gemini.js        Gemini generateContent summaries
lib/queue.js         offline queue, badge, pending-summary list
content/extractor.js DOI + metadata extraction, injected on demand
popup/               popup UI
options/             settings page
icons/               16/48/128 px icons
test/harness.html    extractor test page (see below)
```

## Testing the DOI extractor

```bash
cd shelved && ./test/fetch-fixtures.sh && python3 -m http.server 8765
```

`fetch-fixtures.sh` downloads the saved publisher pages. They aren't committed to git because the HTML is the publishers'.

Then open http://localhost:8765/test/harness.html. It runs the real `lib/doi.js` and `content/extractor.js` against saved Nature, PMC and PLOS pages and several synthetic pages, plus unit tests for DOI cleanup.

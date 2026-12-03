// Shelved background service worker: all Notion, CrossRef, PubMed and Gemini calls happen here.
importScripts(
  'lib/errors.js',
  'lib/doi.js',
  'lib/settings.js',
  'lib/notion.js',
  'lib/metadata.js',
  'lib/gemini.js',
  'lib/queue.js'
);

const { serialize } = self.ShelvedNet;
const Notion = self.ShelvedNotion;
const Queue = self.ShelvedQueue;
const Settings = self.ShelvedSettings;

const SCHEMA_TTL_MS = 10 * 60 * 1000;
const SUMMARY_GAP_MS = 4500; // spacing between Gemini calls when retrying in bulk (free-tier RPM)

// ---------- schema (cached briefly so the popup opens fast) ----------

async function getSchema(settings, { fresh = false } = {}) {
  const key = JSON.stringify([settings.databaseId, settings.databaseName, settings.props]);
  const { schemaCache } = await chrome.storage.local.get(['schemaCache']);
  if (!fresh && schemaCache && schemaCache.key === key && Date.now() - schemaCache.at < SCHEMA_TTL_MS) {
    return schemaCache.schema;
  }
  const schema = await Notion.getSchema(settings);
  if (!schema.map.title) throw new self.ShelvedError('validation', 'The Notion database has no title property.');
  await chrome.storage.local.set({ schemaCache: { key, at: Date.now(), schema } });
  return schema;
}

// ---------- summaries ----------

function broadcast(msg) {
  chrome.runtime.sendMessage(msg).catch(() => { /* popup closed: nobody listening */ });
}

async function summarizeEntry(entry, settings, schema) {
  try {
    let abstract = entry.abstract;
    let title = entry.title;
    if (!abstract && entry.doi) {
      const meta = await self.ShelvedMetadata.lookup(entry.doi, { title }, settings.crossrefMailto);
      abstract = meta.abstract;
      title = title || meta.title;
    }
    const summary = await self.ShelvedGemini.summarize({
      key: settings.geminiKey, model: settings.geminiModel, title, abstract
    });
    await Notion.setSummary(settings, schema, entry.pageId, summary);
    await Queue.removePendingSummary(entry.pageId);
    broadcast({ type: 'summaryDone', pageId: entry.pageId, summary });
    return { ok: true, summary };
  } catch (e) {
    const err = serialize(e);
    await Queue.notePendingSummaryError(entry.pageId, err.message);
    broadcast({ type: 'summaryFailed', pageId: entry.pageId, error: err });
    return { ok: false, error: err };
  }
}

async function retrySummaries() {
  const settings = await Settings.load();
  const schema = await getSchema(settings);
  const list = await Queue.get('pendingSummaries');
  let done = 0;
  let lastError = null;
  for (let i = 0; i < list.length; i++) {
    if (i > 0) await new Promise(r => setTimeout(r, SUMMARY_GAP_MS));
    const r = await summarizeEntry(list[i], settings, schema);
    if (r.ok) { done++; continue; }
    lastError = r.error;
    // Stop early on errors that won't fix themselves within this run.
    if (['rate_limited', 'auth', 'config', 'not_found', 'network'].includes(r.error.kind)) break;
  }
  const remaining = (await Queue.get('pendingSummaries')).length;
  return { done, remaining, error: lastError };
}

// ---------- save ----------

/**
 * paper: { doi, title, journal, year, abstract, url, why, categories[] }
 * Returns { status: 'saved'|'duplicate'|'queued'|'error', ... }
 */
async function savePaper(paper, { force = false, fromQueue = false } = {}) {
  const settings = await Settings.load();
  paper = { ...paper, doi: self.ShelvedDOI.clean(paper.doi || '') };
  try {
    const schema = await getSchema(settings);
    if (!force && paper.doi) {
      const dup = await Notion.findByDoi(settings, schema, paper.doi);
      if (dup) return { status: 'duplicate', url: dup.url, id: dup.id };
    }
    const page = await Notion.createPage(settings, schema, paper);

    // Record first, so a killed service worker still leaves a "Retry summary" entry.
    const entry = { pageId: page.id, pageUrl: page.url, title: paper.title, abstract: paper.abstract || '', doi: paper.doi };
    await Queue.addPendingSummary(entry);
    if (settings.geminiKey) {
      summarizeEntry(entry, settings, schema); // not awaited: the popup shows "Shelved ✓" right away
    } else {
      await Queue.notePendingSummaryError(page.id, 'No Gemini API key set.');
    }
    return { status: 'saved', url: page.url, id: page.id, summarizing: !!settings.geminiKey };
  } catch (e) {
    if (e.transient && !fromQueue) {
      const count = await Queue.enqueue(paper, e.message);
      return { status: 'queued', queueCount: count, error: serialize(e) };
    }
    return { status: 'error', error: serialize(e) };
  }
}

let processing = false;
async function processQueue() {
  if (processing) return;
  processing = true;
  try {
    const items = await Queue.get('queue');
    for (const it of items) {
      const r = await savePaper(it.paper, { fromQueue: true });
      if (r.status === 'saved' || r.status === 'duplicate') {
        await Queue.remove(it.id);
      } else {
        await Queue.touch(it.id, r.error && r.error.message);
        if (r.error && (r.error.kind === 'network' || r.error.kind === 'server')) break; // still offline
      }
    }
  } finally {
    processing = false;
    await Queue.updateBadge();
  }
}

// ---------- wiring ----------

chrome.alarms.onAlarm.addListener(a => { if (a.name === Queue.ALARM) processQueue(); });
chrome.runtime.onStartup.addListener(() => { Queue.updateBadge(); processQueue(); });
chrome.runtime.onInstalled.addListener(details => {
  Queue.updateBadge();
  if (details.reason === 'install') chrome.runtime.openOptionsPage();
});

const handlers = {
  async getSchema(msg) {
    const settings = await Settings.load();
    return getSchema(settings, { fresh: !!msg.fresh });
  },
  async lookup(msg) {
    const settings = await Settings.load();
    const doi = self.ShelvedDOI.clean(msg.doi || '');
    return self.ShelvedMetadata.lookup(doi, msg.page || {}, settings.crossrefMailto);
  },
  async checkDuplicate(msg) {
    const settings = await Settings.load();
    const doi = self.ShelvedDOI.clean(msg.doi || '');
    if (!doi) return null;
    const schema = await getSchema(settings);
    return Notion.findByDoi(settings, schema, doi);
  },
  async save(msg) {
    return savePaper(msg.paper, { force: !!msg.force });
  },
  async retrySummaries() {
    return retrySummaries();
  },
  async status() {
    processQueue(); // opportunistic: popup opened, maybe we're online again
    return {
      queue: await Queue.get('queue'),
      pendingSummaries: await Queue.get('pendingSummaries')
    };
  },
  async processQueue() {
    await processQueue();
    return { queue: await Queue.get('queue') };
  },
  async removeQueued(msg) {
    await Queue.remove(msg.id);
    return { queue: await Queue.get('queue') };
  },
  async dismissSummary(msg) {
    await Queue.removePendingSummary(msg.pageId);
    return { pendingSummaries: await Queue.get('pendingSummaries') };
  },
  async settingsChanged() {
    await Notion.clearCache();
    return true;
  },
  async testGemini() {
    const settings = await Settings.load();
    const summary = await self.ShelvedGemini.summarize({
      key: settings.geminiKey,
      model: settings.geminiModel,
      title: 'Programmable deletion, replacement, integration and inversion of large DNA sequences with twin prime editing',
      abstract: 'Twin prime editing uses a pair of pegRNAs to replace a DNA sequence between two sites; combined with recombinases it integrates gene-sized DNA at targeted loci in human cells.'
    });
    return { summary };
  }
};

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const h = msg && handlers[msg.type];
  if (!h) return false;
  h(msg).then(
    data => sendResponse({ ok: true, data }),
    err => sendResponse({ ok: false, error: serialize(err) })
  );
  return true; // async response
});

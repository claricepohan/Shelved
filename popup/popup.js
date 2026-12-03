'use strict';

const $ = id => document.getElementById(id);
const D = self.ShelvedDOI;

const state = {
  page: { doi: '', title: '', url: '', journal: '', year: '', abstract: '', pmid: '' },
  meta: null,
  schema: null,
  selected: new Set(),
  extraCats: [],          // categories typed into "+ Add new"
  titleEdited: false,
  lookedUpDoi: null,
  force: false,
  saving: false,
  savedPageId: null,
  configured: false
};

// ---------- messaging ----------

function send(type, extra = {}) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type, ...extra }, resp => {
      if (chrome.runtime.lastError) return reject({ kind: 'unknown', message: chrome.runtime.lastError.message });
      if (!resp) return reject({ kind: 'unknown', message: 'No response from Shelved background.' });
      resp.ok ? resolve(resp.data) : reject(resp.error);
    });
  });
}

// ---------- small DOM helpers ----------

function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'onclick') n.addEventListener('click', v);
    else if (k === 'class') n.className = v;
    else n.setAttribute(k, v);
  }
  for (const k of kids) if (k != null) n.append(k);
  return n;
}

function banner(kind, ...content) {
  const b = $('banner');
  b.className = `banner ${kind}`;
  b.replaceChildren(...content);
  b.hidden = false;
}
function clearBanner() { $('banner').hidden = true; }

function setStatus(t) { $('status').textContent = t || ''; }

function openOptionsLink(text = 'Open settings') {
  return el('button', { type: 'button', class: 'link-btn', onclick: () => chrome.runtime.openOptionsPage() }, text);
}

function errorMessage(err) {
  return (err && err.message) || 'Something went wrong.';
}

function showError(err) {
  const needsSettings = ['auth', 'config', 'not_shared', 'validation', 'not_found'].includes(err && err.kind);
  banner('error', errorMessage(err), needsSettings ? ' ' : null, needsSettings ? openOptionsLink() : null);
}

// ---------- page extraction ----------

async function extractFromTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const fallback = { doi: '', doiSource: '', title: (tab && tab.title) || '', url: (tab && tab.url) || '' };
  if (!tab || !/^https?:/.test(tab.url || '')) return { ...fallback, unreadable: true };
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['lib/doi.js', 'content/extractor.js']
    });
    const r = results && results[results.length - 1] && results[results.length - 1].result;
    return r ? { ...fallback, ...r } : { ...fallback, unreadable: true };
  } catch (_) {
    return { ...fallback, unreadable: true };
  }
}

// ---------- categories ----------

function renderCats() {
  const box = $('cats');
  const names = [];
  const seen = new Set();
  for (const c of (state.schema ? state.schema.categories : [])) {
    if (!seen.has(c.name.toLowerCase())) { names.push({ name: c.name, isNew: false }); seen.add(c.name.toLowerCase()); }
  }
  for (const n of state.extraCats) {
    if (!seen.has(n.toLowerCase())) { names.push({ name: n, isNew: true }); seen.add(n.toLowerCase()); }
  }
  if (!names.length) {
    box.replaceChildren(el('span', { class: 'muted small' }, state.schema ? 'No categories yet — add one below.' : 'Loading categories…'));
    return;
  }
  box.replaceChildren(...names.map(({ name, isNew }) => {
    const b = el('button', {
      type: 'button',
      class: 'chip' + (isNew ? ' new' : ''),
      'aria-pressed': String(state.selected.has(name))
    }, name);
    b.addEventListener('click', () => {
      state.selected.has(name) ? state.selected.delete(name) : state.selected.add(name);
      b.setAttribute('aria-pressed', String(state.selected.has(name)));
    });
    return b;
  }));
}

function addNewCategory() {
  const input = $('newCat');
  const name = input.value.replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
  if (!name) return false;
  const existing = (state.schema ? state.schema.categories.map(c => c.name) : []).concat(state.extraCats)
    .find(n => n.toLowerCase() === name.toLowerCase());
  const finalName = existing || name;
  if (!existing) state.extraCats.push(name);
  state.selected.add(finalName);
  input.value = '';
  renderCats();
  return true;
}

async function loadSchema(fresh) {
  try {
    state.schema = await send('getSchema', { fresh });
    $('dbName').textContent = `→ ${state.schema.title}`;
    renderCats();
    if (state.schema.problems.length && fresh) {
      // Non-fatal mapping notes (e.g. a property missing): show once, quietly.
      setStatus(state.schema.problems[0]);
    }
    return true;
  } catch (err) {
    showError(err);
    $('cats').replaceChildren(el('span', { class: 'muted small' }, "Couldn't load categories."));
    return false;
  }
}

// ---------- metadata + duplicate ----------

async function lookupDoi(doi) {
  if (doi === state.lookedUpDoi) return;
  state.lookedUpDoi = doi;
  if (!doi) return;
  setStatus('Looking up metadata…');
  const [meta, dup] = await Promise.allSettled([
    send('lookup', { doi, page: state.page }),
    state.configured ? send('checkDuplicate', { doi }) : Promise.resolve(null)
  ]);
  if (doi !== state.lookedUpDoi) return; // user changed the DOI meanwhile
  setStatus('');
  if (meta.status === 'fulfilled') {
    state.meta = meta.value;
    if (!state.titleEdited && meta.value.title) $('title').value = meta.value.title;
    renderBib();
  }
  if (dup.status === 'fulfilled' && dup.value) {
    showDuplicate(dup.value.url);
  } else if (dup.status === 'rejected' && dup.reason && dup.reason.kind !== 'network') {
    showError(dup.reason);
  }
}

function renderBib() {
  const m = state.meta || state.page;
  $('bib').textContent = [m.journal, m.year].filter(Boolean).join(' · ');
}

function showDuplicate(url) {
  banner('warn',
    'Already shelved. ',
    el('a', { href: url, target: '_blank', rel: 'noopener' }, 'Open in Notion ↗'),
    ' · ',
    el('button', { type: 'button', class: 'link-btn', onclick: () => { state.force = true; clearBanner(); save(); } }, 'Save anyway')
  );
}

// ---------- save ----------

async function save() {
  if (state.saving || !state.configured) return;
  const doi = D.clean($('doi').value);
  const title = $('title').value.trim();
  if (!title && !state.page.url) { banner('error', 'Add a title before saving.'); return; }
  if ($('newCat').value.trim()) addNewCategory();

  const m = state.meta || {};
  const paper = {
    doi,
    title: title || state.page.url,
    journal: m.journal || state.page.journal || '',
    year: m.year || state.page.year || '',
    abstract: m.abstract || state.page.abstract || '',
    url: state.page.url,
    why: $('why').value.trim(),
    categories: [...state.selected]
  };

  state.saving = true;
  $('saveBtn').disabled = true;
  setStatus(state.force ? 'Saving…' : 'Checking for duplicates…');
  clearBanner();
  try {
    const r = await send('save', { paper, force: state.force });
    state.force = false;
    if (r.status === 'saved') {
      state.savedPageId = r.id;
      showDone(r.url, r.summarizing ? 'Writing a one-line summary…' : 'No Gemini key set — summary left blank.');
    } else if (r.status === 'duplicate') {
      setStatus('');
      showDuplicate(r.url);
    } else if (r.status === 'queued') {
      showQueued(r.queueCount);
    } else {
      setStatus('');
      showError(r.error);
    }
  } catch (err) {
    setStatus('');
    showError(err);
  } finally {
    state.saving = false;
    $('saveBtn').disabled = !state.configured;
  }
}

function showDone(url, line) {
  $('form').hidden = true;
  $('done').hidden = false;
  $('doneLink').href = url;
  $('doneLink').hidden = false;
  $('summaryLine').textContent = line;
  $('doneLink').focus();
}

function showQueued(count) {
  $('form').hidden = true;
  $('done').hidden = false;
  $('done').querySelector('.check').textContent = 'Queued — offline';
  $('doneLink').hidden = true;
  $('summaryLine').textContent =
    `No connection to Notion. Saved locally (${count} waiting) and will be sent automatically when you're back online.`;
  refreshFooter();
}

// ---------- footer: queue + summaries ----------

async function refreshFooter() {
  try {
    const s = await send('status');
    const bits = [];
    if (s.queue.length) bits.push(`${s.queue.length} waiting to sync`);
    if (s.pendingSummaries.length) bits.push(`${s.pendingSummaries.length} without summary`);
    // Don't count the summary currently being written for the page we just saved.
    const others = s.pendingSummaries.filter(p => p.pageId !== state.savedPageId);
    $('footer').hidden = !bits.length;
    $('footerText').textContent = bits.join(' · ');
    $('retrySummaries').hidden = !others.length;
  } catch (_) { /* footer is optional */ }
}

async function retrySummaries() {
  const btn = $('retrySummaries');
  btn.disabled = true;
  $('footerText').textContent = 'Retrying summaries…';
  try {
    const r = await send('retrySummaries');
    $('footerText').textContent = `${r.done} summarised` + (r.remaining ? `, ${r.remaining} left` : '') +
      (r.error ? ` — ${r.error.message}` : '');
    btn.hidden = !r.remaining;
  } catch (err) {
    $('footerText').textContent = errorMessage(err);
  } finally {
    btn.disabled = false;
  }
}

chrome.runtime.onMessage.addListener(msg => {
  if (!msg || msg.pageId !== state.savedPageId) return;
  if (msg.type === 'summaryDone') {
    $('summaryLine').textContent = msg.summary;
    refreshFooter();
  } else if (msg.type === 'summaryFailed') {
    $('summaryLine').textContent = `Saved without a summary (${msg.error.message}). Use "Retry summary" later.`;
    refreshFooter();
  }
});

// ---------- keyboard ----------

document.addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.isComposing) return;
  if (!$('done').hidden) return;
  if (e.target === $('newCat') && !(e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    if (!addNewCategory()) save(); // Enter on an empty "add" box saves
    return;
  }
  if (e.target.classList && e.target.classList.contains('chip') && !(e.metaKey || e.ctrlKey)) return; // Enter toggles chip
  if (e.shiftKey) return; // Shift+Enter = newline in text areas
  e.preventDefault();
  save();
});

// ---------- init ----------

async function init() {
  $('openOptions').addEventListener('click', () => chrome.runtime.openOptionsPage());
  $('retrySummaries').addEventListener('click', retrySummaries);
  $('form').addEventListener('submit', e => { e.preventDefault(); save(); });
  $('title').addEventListener('input', () => { state.titleEdited = true; });

  let t;
  $('doi').addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(() => {
      const d = D.clean($('doi').value);
      $('doiSource').textContent = d ? '' : ($('doi').value.trim() ? '(not a valid DOI)' : '');
      if (d) { clearBanner(); lookupDoi(d); }
    }, 500);
  });

  const { settings } = await chrome.storage.local.get(['settings']);
  state.configured = !!(settings && settings.notionToken && settings.databaseId);

  // Show cached categories instantly, refresh below.
  const { schemaCache } = await chrome.storage.local.get(['schemaCache']);
  if (schemaCache && schemaCache.schema) {
    state.schema = schemaCache.schema;
    $('dbName').textContent = `→ ${state.schema.title}`;
    renderCats();
  }

  const page = await extractFromTab();
  state.page = page;
  $('doi').value = page.doi || '';
  $('doiSource').textContent = page.doi ? `(from ${page.doiSource})` : '';
  $('title').value = page.title || '';
  renderBib();
  $('why').focus();

  if (!state.configured) {
    banner('info', 'Welcome! Add your Notion token and database ID to start shelving. ', openOptionsLink('Open settings'));
    $('saveBtn').disabled = true;
    return;
  }
  $('saveBtn').disabled = false;
  if (page.unreadable) setStatus("Can't read this page — saving title and URL only.");
  else if (!page.doi) setStatus('No DOI found — will save with title and URL.');

  loadSchema(true);
  lookupDoi(D.clean(page.doi || ''));
  refreshFooter();
}

init();

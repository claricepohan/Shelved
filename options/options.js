'use strict';

const $ = id => document.getElementById(id);
const S = self.ShelvedSettings;
const PROP_FIELDS = ['title', 'doi', 'category', 'summary', 'why'];

function send(type, extra = {}) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type, ...extra }, resp => {
      if (chrome.runtime.lastError) return reject({ message: chrome.runtime.lastError.message });
      if (!resp) return reject({ message: 'No response from Shelved background.' });
      resp.ok ? resolve(resp.data) : reject(resp.error);
    });
  });
}

function result(id, text, kind) {
  const n = $(id);
  n.textContent = text;
  n.className = 'result' + (kind ? ' ' + kind : '');
}

async function fill() {
  const s = await S.load();
  $('notionToken').value = s.notionToken;
  $('databaseId').value = s.databaseId;
  $('databaseName').value = s.databaseName;
  $('geminiKey').value = s.geminiKey;
  $('geminiModel').value = s.geminiModel;
  $('crossrefMailto').value = s.crossrefMailto;
  for (const f of PROP_FIELDS) $(`prop-${f}`).value = s.props[f];
}

function readForm() {
  const props = {};
  for (const f of PROP_FIELDS) props[f] = $(`prop-${f}`).value.trim() || S.DEFAULT_PROPS[f];
  return {
    notionToken: $('notionToken').value.trim(),
    databaseId: $('databaseId').value.trim(),
    databaseName: $('databaseName').value.trim() || S.DEFAULTS.databaseName,
    geminiKey: $('geminiKey').value.trim(),
    geminiModel: $('geminiModel').value.trim() || S.DEFAULTS.geminiModel,
    crossrefMailto: $('crossrefMailto').value.trim(),
    props
  };
}

async function saveSettings() {
  const next = readForm();
  if (next.databaseId && !S.parseNotionId(next.databaseId)) {
    result('saveResult', "That doesn't look like a Notion database ID or link.", 'err');
    return false;
  }
  await S.save(next);
  await send('settingsChanged');
  result('saveResult', 'Saved ✓', 'ok');
  setTimeout(() => result('saveResult', ''), 2500);
  return true;
}

async function testNotion() {
  if (!(await saveSettings())) return;
  result('notionResult', 'Connecting…');
  $('notionProblems').replaceChildren();
  try {
    const schema = await send('getSchema', { fresh: true });
    const cats = schema.categories.map(c => c.name).join(', ') || 'none yet';
    result('notionResult', `Connected to “${schema.title}” ✓ Categories: ${cats}`, 'ok');
    $('notionProblems').replaceChildren(...schema.problems.map(p => {
      const li = document.createElement('li');
      li.textContent = p;
      return li;
    }));
  } catch (err) {
    result('notionResult', err.message, 'err');
  }
}

async function testGemini() {
  if (!(await saveSettings())) return;
  result('geminiResult', 'Asking Gemini…');
  try {
    const r = await send('testGemini');
    result('geminiResult', `✓ “${r.summary}”`, 'ok');
  } catch (err) {
    result('geminiResult', err.message, 'err');
  }
}

function itemRow(main, sub, onRemove, link) {
  const li = document.createElement('li');
  const span = document.createElement('span');
  if (link) {
    const a = document.createElement('a');
    a.href = link; a.target = '_blank'; a.rel = 'noopener'; a.textContent = main;
    span.append(a);
  } else {
    span.textContent = main;
  }
  if (sub) { const s = document.createElement('small'); s.textContent = sub; span.append(s); }
  const x = document.createElement('button');
  x.className = 'x'; x.type = 'button'; x.title = 'Remove from this list'; x.textContent = '✕';
  x.addEventListener('click', onRemove);
  li.append(span, x);
  return li;
}

async function renderLists() {
  const s = await send('status');
  $('pendingList').replaceChildren(...s.pendingSummaries.map(p =>
    itemRow(p.title || p.doi || p.pageUrl, p.lastError || '', async () => {
      await send('dismissSummary', { pageId: p.pageId }); renderLists();
    }, p.pageUrl)));
  if (!s.pendingSummaries.length) $('pendingList').innerHTML = '<li class="muted">None 🎉</li>';
  $('retrySummaries').disabled = !s.pendingSummaries.length;

  $('queueList').replaceChildren(...s.queue.map(q =>
    itemRow(q.paper.title || q.paper.doi || q.paper.url,
      `Queued ${new Date(q.queuedAt).toLocaleString()} · ${q.attempts} retries${q.lastError ? ' · ' + q.lastError : ''}`,
      async () => { await send('removeQueued', { id: q.id }); renderLists(); })));
  if (!s.queue.length) $('queueList').innerHTML = '<li class="muted">Nothing waiting</li>';
  $('processQueue').disabled = !s.queue.length;
}

async function init() {
  await fill();
  $('form').addEventListener('submit', e => { e.preventDefault(); saveSettings(); });
  $('testNotion').addEventListener('click', testNotion);
  $('testGemini').addEventListener('click', testGemini);
  for (const b of document.querySelectorAll('[data-toggle]')) {
    b.addEventListener('click', () => {
      const input = $(b.dataset.toggle);
      input.type = input.type === 'password' ? 'text' : 'password';
      b.textContent = input.type === 'password' ? 'Show' : 'Hide';
    });
  }
  $('retrySummaries').addEventListener('click', async () => {
    result('retryResult', 'Retrying (spaced out to respect Gemini free-tier limits)…');
    try {
      const r = await send('retrySummaries');
      result('retryResult', `${r.done} summarised${r.remaining ? `, ${r.remaining} left` : ''}${r.error ? ' — ' + r.error.message : ''}`,
        r.error ? 'err' : 'ok');
    } catch (err) { result('retryResult', err.message, 'err'); }
    renderLists();
  });
  $('processQueue').addEventListener('click', async () => {
    result('queueResult', 'Retrying…');
    try {
      const r = await send('processQueue');
      result('queueResult', r.queue.length ? `${r.queue.length} still waiting` : 'All synced ✓', r.queue.length ? 'err' : 'ok');
    } catch (err) { result('queueResult', err.message, 'err'); }
    renderLists();
  });
  chrome.commands.getAll(cmds => {
    const c = cmds.find(x => x.name === '_execute_action');
    $('shortcut').textContent = (c && c.shortcut) || 'not set';
  });
  renderLists();
}

init();

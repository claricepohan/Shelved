// Offline save queue + list of entries saved without a summary. Both live in chrome.storage.local.
(function (root) {
  'use strict';

  const ALARM = 'shelved-retry-queue';

  async function get(key) {
    return (await chrome.storage.local.get([key]))[key] || [];
  }
  async function set(key, list) {
    await chrome.storage.local.set({ [key]: list });
  }

  async function updateBadge() {
    const n = (await get('queue')).length;
    await chrome.action.setBadgeBackgroundColor({ color: '#B45309' });
    await chrome.action.setBadgeText({ text: n ? String(n) : '' });
    await chrome.action.setTitle({ title: n ? `Shelved: ${n} save${n > 1 ? 's' : ''} waiting for connection` : 'Shelve this paper' });
    if (n) {
      const existing = await chrome.alarms.get(ALARM);
      if (!existing) await chrome.alarms.create(ALARM, { periodInMinutes: 1 });
    } else {
      await chrome.alarms.clear(ALARM);
    }
  }

  async function enqueue(paper, error) {
    const q = await get('queue');
    const key = paper.doi || paper.url;
    // Don't queue the same paper twice.
    if (!q.some(it => (it.paper.doi || it.paper.url) === key)) {
      q.push({ id: crypto.randomUUID(), paper, queuedAt: Date.now(), attempts: 0, lastError: error || '' });
      await set('queue', q);
    }
    await updateBadge();
    return q.length;
  }

  async function remove(id) {
    await set('queue', (await get('queue')).filter(it => it.id !== id));
    await updateBadge();
  }

  async function touch(id, error) {
    const q = await get('queue');
    const it = q.find(x => x.id === id);
    if (it) { it.attempts++; it.lastError = error || ''; await set('queue', q); }
  }

  // ---- entries saved without a summary ----
  async function addPendingSummary(entry) {
    const list = await get('pendingSummaries');
    if (!list.some(e => e.pageId === entry.pageId)) {
      list.push({ ...entry, addedAt: Date.now() });
      await set('pendingSummaries', list);
    }
  }
  async function removePendingSummary(pageId) {
    await set('pendingSummaries', (await get('pendingSummaries')).filter(e => e.pageId !== pageId));
  }
  async function notePendingSummaryError(pageId, error) {
    const list = await get('pendingSummaries');
    const e = list.find(x => x.pageId === pageId);
    if (e) { e.lastError = error; await set('pendingSummaries', list); }
  }

  root.ShelvedQueue = {
    ALARM, get, enqueue, remove, touch, updateBadge,
    addPendingSummary, removePendingSummary, notePendingSummaryError
  };
})(typeof self !== 'undefined' ? self : globalThis);

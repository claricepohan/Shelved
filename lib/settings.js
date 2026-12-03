// Settings stored in chrome.storage.local (never hardcoded).
(function (root) {
  'use strict';

  const DEFAULT_PROPS = {
    title: 'Paper Name',
    doi: 'DOI',
    category: 'Category',
    summary: 'One line summary',
    why: 'Why do I want to read this?'
  };

  const DEFAULTS = {
    notionToken: '',
    databaseId: '',
    databaseName: 'To be read', // used when databaseId is the link of the page containing the table
    geminiKey: '',
    geminiModel: 'gemini-3.5-flash-lite',
    crossrefMailto: '',
    props: DEFAULT_PROPS
  };

  async function load() {
    const s = await chrome.storage.local.get(['settings']);
    const saved = s.settings || {};
    return {
      ...DEFAULTS,
      ...saved,
      props: { ...DEFAULT_PROPS, ...(saved.props || {}) }
    };
  }

  async function save(partial) {
    const cur = await load();
    const next = { ...cur, ...partial, props: { ...cur.props, ...(partial.props || {}) } };
    await chrome.storage.local.set({ settings: next });
    return next;
  }

  /**
   * Accept a raw 32-hex ID, a dashed UUID, or a full Notion URL and return a dashed UUID.
   * For URLs, the database ID is the last 32-hex run in the path (the ?v= part is a view ID).
   */
  function parseNotionId(input) {
    if (!input) return '';
    let s = String(input).trim();
    s = s.split('?')[0].split('#')[0];
    const runs = s.replace(/-/g, '').match(/[0-9a-f]{32}/gi);
    if (!runs) return '';
    const hex = runs[runs.length - 1].toLowerCase();
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  root.ShelvedSettings = { DEFAULTS, DEFAULT_PROPS, load, save, parseNotionId };
})(typeof self !== 'undefined' ? self : globalThis);

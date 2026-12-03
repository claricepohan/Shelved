// Notion REST client (official API). Runs in the background service worker only.
// API model (Notion-Version 2026-12-01): a database contains one or more data sources;
// the schema lives on the data source, pages are created under a data source, and
// queries go to /v1/data_sources/{id}/query.
(function (root) {
  'use strict';

  const API = 'https://api.notion.com/v1';
  const NOTION_VERSION = '2026-12-01';
  const MAX_TEXT = 2000; // Notion limit per rich_text content item

  const { fetchWithTimeout } = root.ShelvedNet;
  const ShelvedError = root.ShelvedError;

  function friendlyError(status, body) {
    const code = body && body.code;
    const msg = (body && body.message) || '';
    if (status === 401 || code === 'unauthorized') {
      return new ShelvedError('auth', 'Notion rejected the integration token. Check it in Shelved options.');
    }
    if (status === 404 || code === 'object_not_found') {
      return new ShelvedError('not_shared',
        "Notion can't find this database or page. Check the link, and connect your integration to the " +
        '“Research paper tracker” page in Notion (••• → Connections → add your integration).');
    }
    if (status === 403 || code === 'restricted_resource') {
      return new ShelvedError('auth',
        'The integration lacks permission. In notion.so/profile/integrations, give it Read, Update and Insert content capabilities.');
    }
    if (status === 400 || code === 'validation_error') {
      return new ShelvedError('validation', `Notion rejected the data: ${msg} Check the property names in Shelved options.`);
    }
    if (status === 429 || code === 'rate_limited') {
      return new ShelvedError('rate_limited', 'Notion rate limit hit. Try again in a moment.');
    }
    if (status >= 500) {
      return new ShelvedError('server', `Notion is having trouble (${status}). Will retry.`);
    }
    return new ShelvedError('unknown', `Notion error ${status}: ${msg}`);
  }

  async function call(token, path, { method = 'GET', body, query } = {}) {
    if (!token) throw new ShelvedError('config', 'Add your Notion integration token in Shelved options.');
    let url = API + path;
    if (query) url += '?' + query;
    for (let attempt = 0; ; attempt++) {
      const res = await fetchWithTimeout(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          'Notion-Version': NOTION_VERSION,
          'Content-Type': 'application/json'
        },
        body: body ? JSON.stringify(body) : undefined
      });
      let data = null;
      try { data = await res.json(); } catch (_) { /* empty body */ }
      if (res.ok) return data;
      // Back off on 429 / 529 per Notion's guidance (Retry-After is in seconds).
      if ((res.status === 429 || res.status === 529) && attempt < 2) {
        const ra = Number(res.headers.get('Retry-After')) || 1 + attempt;
        await new Promise(r => setTimeout(r, Math.min(ra, 10) * 1000 + Math.random() * 300));
        continue;
      }
      const err = friendlyError(res.status, data);
      err.status = res.status;
      err.rawMessage = (data && data.message) || '';
      throw err;
    }
  }

  /**
   * Resolve the configured database ID to its data source.
   * Accepts either a database ID (normal case) or a data source ID.
   */
  async function resolveDataSource(settings) {
    const dbId = root.ShelvedSettings.parseNotionId(settings.databaseId);
    if (!dbId) throw new ShelvedError('config', 'Add your Notion database ID in Shelved options.');

    const cache = (await chrome.storage.local.get(['dsCache'])).dsCache;
    if (cache && cache.databaseId === dbId && cache.dataSourceId) return cache;

    let result;
    try {
      const db = await call(settings.notionToken, `/databases/${dbId}`);
      const sources = db.data_sources || [];
      if (!sources.length) throw new ShelvedError('config', 'This Notion database has no data source.');
      result = {
        databaseId: dbId,
        dataSourceId: sources[0].id,
        title: plainTitle(db.title) || sources[0].name || 'Untitled',
        multipleSources: sources.length > 1
      };
    } catch (e) {
      // Notion answers a page ID with 400 "… is a page, not a database".
      const isPage = e.status === 400 && /is a page/i.test(e.rawMessage || '');
      if (e.kind !== 'not_shared' && !isPage) throw e;
      const pageError = isPage ? e : null;
      try {
        if (isPage) throw e;
        // Maybe the user pasted a data source ID instead…
        const ds = await call(settings.notionToken, `/data_sources/${dbId}`);
        result = { databaseId: dbId, dataSourceId: ds.id, title: plainTitle(ds.title) || 'Untitled' };
      } catch (_) {
        // …or the link of the page that contains the table (e.g. "Research paper tracker").
        result = await findDatabaseOnPage(settings, dbId, pageError
          ? new ShelvedError('not_shared', "Shelved couldn't read the tables on that page. Connect your integration to the " +
              '“Research paper tracker” page (••• → Connections), then test again.')
          : e);
      }
    }
    await chrome.storage.local.set({ dsCache: result });
    return result;
  }

  /**
   * Look through a page's blocks for an inline/child database whose title matches
   * settings.databaseName (default "To be read"). The block ID of a child_database is the database ID.
   */
  async function findDatabaseOnPage(settings, pageId, originalError) {
    const wanted = (settings.databaseName || 'To be read').trim().toLowerCase();
    const found = [];
    const CONTAINERS = ['column_list', 'column', 'toggle', 'synced_block', 'callout'];
    async function scan(blockId, depth) {
      let cursor;
      do {
        const qs = 'page_size=100' + (cursor ? `&start_cursor=${encodeURIComponent(cursor)}` : '');
        const res = await call(settings.notionToken, `/blocks/${blockId}/children`, { query: qs });
        for (const b of res.results || []) {
          if (b.type === 'child_database') {
            found.push({ id: b.id, title: (b.child_database && b.child_database.title) || '' });
          } else if (depth < 2 && b.has_children && CONTAINERS.includes(b.type)) {
            await scan(b.id, depth + 1); // tables tucked inside columns/toggles
          }
        }
        cursor = res.has_more ? res.next_cursor : null;
      } while (cursor);
    }
    try {
      await scan(pageId, 0);
    } catch (_) {
      throw originalError; // not a page we can read either
    }
    if (!found.length) throw originalError;
    const match = found.find(d => d.title.trim().toLowerCase() === wanted);
    if (!match) {
      throw new ShelvedError('config',
        `That page has ${found.length} table(s) (${found.map(d => `“${d.title}”`).join(', ')}) but none named ` +
        `“${settings.databaseName || 'To be read'}”. Set the database name in Shelved options.`);
    }
    const db = await call(settings.notionToken, `/databases/${match.id}`);
    const sources = db.data_sources || [];
    if (!sources.length) throw new ShelvedError('config', `“${match.title}” has no data source.`);
    return {
      databaseId: pageId,          // what the user configured (cache key)
      resolvedDatabaseId: match.id,
      dataSourceId: sources[0].id,
      title: plainTitle(db.title) || match.title,
      viaPage: true
    };
  }

  function plainTitle(rt) {
    return Array.isArray(rt) ? rt.map(t => t.plain_text || (t.text && t.text.content) || '').join('') : '';
  }

  /** Find a property by exact name, then case-insensitive, then (for 'why') prefix. */
  function findProp(properties, name, prefixFallback) {
    if (!name) return null;
    if (properties[name]) return properties[name];
    const lower = name.toLowerCase().trim();
    const all = Object.values(properties);
    let p = all.find(x => x.name.toLowerCase().trim() === lower);
    if (!p && prefixFallback) p = all.find(x => x.name.toLowerCase().startsWith(prefixFallback));
    return p || null;
  }

  /**
   * Fetch the data source schema and map Shelved's fields onto it.
   * Returns { title, categories, map, problems } where map[field] = {name, type} or null.
   */
  async function getSchema(settings) {
    const dsInfo = await resolveDataSource(settings);
    const ds = await call(settings.notionToken, `/data_sources/${dsInfo.dataSourceId}`);
    const props = ds.properties || {};
    const want = settings.props;
    const problems = [];
    const map = {};

    const title = findProp(props, want.title) || Object.values(props).find(p => p.type === 'title');
    map.title = title ? { name: title.name, type: 'title' } : null;
    if (title && title.name !== want.title) problems.push(`Title property "${want.title}" not found; using "${title.name}".`);

    const check = (field, types, label, prefix) => {
      const p = findProp(props, want[field], prefix);
      if (!p) { map[field] = null; return; }
      if (!types.includes(p.type)) {
        problems.push(`"${p.name}" is a ${p.type} property; ${label} needs ${types.join(' or ')}. It will be skipped.`);
        map[field] = null;
        return;
      }
      map[field] = { name: p.name, type: p.type };
    };
    check('doi', ['rich_text', 'url'], 'DOI');
    check('category', ['multi_select'], 'Category');
    check('summary', ['rich_text'], 'Summary');
    check('why', ['rich_text'], 'Why', 'why');

    if (!map.doi) problems.push(`No DOI property "${want.doi}"; duplicate check is off and the DOI goes in the page body.`);
    if (!map.category) problems.push(`No multi-select property "${want.category}"; categories won't be saved.`);
    if (!map.summary) problems.push(`No text property "${want.summary}"; summaries go in the page body.`);
    if (!map.why) problems.push(`No text property "${want.why}"; your reason goes in the page body.`);

    const categories = map.category
      ? ((props[map.category.name].multi_select || {}).options || []).map(o => ({ name: o.name, color: o.color }))
      : [];

    return { title: dsInfo.title, dataSourceId: dsInfo.dataSourceId, categories, map, problems };
  }

  /** Look for an existing page with this DOI. Returns {id, url} or null. */
  async function findByDoi(settings, schema, doi) {
    if (!doi || !schema.map.doi) return null;
    const p = schema.map.doi;
    // "contains" matches both "https://doi.org/10.x/y" and a bare "10.x/y".
    const filter = { property: p.name, [p.type]: { contains: doi } };
    const res = await call(settings.notionToken, `/data_sources/${schema.dataSourceId}/query`, {
      method: 'POST',
      body: { filter, page_size: 5 }
    });
    const hit = (res.results || []).find(r => !r.in_trash);
    return hit ? { id: hit.id, url: hit.url } : null;
  }

  function rt(text, link) {
    const out = [];
    let s = String(text || '');
    if (!s) return out;
    while (s.length) {
      const chunk = s.slice(0, MAX_TEXT);
      s = s.slice(MAX_TEXT);
      out.push({ type: 'text', text: link ? { content: chunk, link: { url: link } } : { content: chunk } });
    }
    return out.slice(0, 100);
  }

  function paragraph(parts) {
    return { object: 'block', type: 'paragraph', paragraph: { rich_text: parts } };
  }

  /** Create the reading-list entry. `paper` fields come from the popup. */
  async function createPage(settings, schema, paper) {
    const m = schema.map;
    const properties = {};
    const doiUrl = root.ShelvedDOI.toUrl(paper.doi);

    properties[m.title.name] = { title: rt(paper.title || paper.url || 'Untitled paper') };
    if (m.doi && paper.doi) {
      properties[m.doi.name] = m.doi.type === 'url' ? { url: doiUrl } : { rich_text: rt(doiUrl, doiUrl) };
    }
    if (m.category && paper.categories && paper.categories.length) {
      properties[m.category.name] = {
        multi_select: paper.categories.map(n => ({ name: n.replace(/,/g, ' ').trim() })).filter(o => o.name)
      };
    }
    if (m.why && paper.why) properties[m.why.name] = { rich_text: rt(paper.why) };
    if (m.summary && paper.summary) properties[m.summary.name] = { rich_text: rt(paper.summary) };

    // Page body: bibliographic line, source link, plus any fields with no matching property.
    const children = [];
    const bib = [paper.journal, paper.year].filter(Boolean).join(' · ');
    if (bib) children.push(paragraph(rt(bib)));
    if (paper.url) children.push(paragraph([...rt('Source: '), ...rt(paper.url, paper.url)]));
    if (!m.doi && paper.doi) children.push(paragraph([...rt('DOI: '), ...rt(doiUrl, doiUrl)]));
    if (!m.why && paper.why) {
      children.push({ object: 'block', type: 'heading_3', heading_3: { rich_text: rt('Why I want to read this') } });
      children.push(paragraph(rt(paper.why)));
    }
    if (!m.summary && paper.summary) children.push(paragraph([...rt('Summary: '), ...rt(paper.summary)]));

    const page = await call(settings.notionToken, '/pages', {
      method: 'POST',
      body: {
        parent: { type: 'data_source_id', data_source_id: schema.dataSourceId },
        properties,
        children
      }
    });
    return { id: page.id, url: page.url };
  }

  /** Fill in the summary on an existing page (property, or appended to the body). */
  async function setSummary(settings, schema, pageId, summary) {
    if (schema.map.summary) {
      await call(settings.notionToken, `/pages/${pageId}`, {
        method: 'PATCH',
        body: { properties: { [schema.map.summary.name]: { rich_text: rt(summary) } } }
      });
    } else {
      await call(settings.notionToken, `/blocks/${pageId}/children`, {
        method: 'PATCH',
        body: { children: [paragraph([...rt('Summary: '), ...rt(summary)])] }
      });
    }
  }

  async function clearCache() {
    await chrome.storage.local.remove(['dsCache', 'schemaCache']);
  }

  root.ShelvedNotion = {
    NOTION_VERSION, resolveDataSource, getSchema, findByDoi, createPage, setSummary, clearCache
  };
})(typeof self !== 'undefined' ? self : globalThis);

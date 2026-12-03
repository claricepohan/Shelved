// Paper metadata: CrossRef first, then page meta tags, then PubMed for the abstract.
// Service workers have no DOMParser, so markup is stripped with regexes.
(function (root) {
  'use strict';

  const { fetchWithTimeout } = root.ShelvedNet;

  const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

  function decodeEntities(s) {
    return s
      .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
      .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
      .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] || m);
  }

  function stripMarkup(s) {
    if (!s) return '';
    return decodeEntities(String(s).replace(/<[^>]+>/g, ' '))
      .replace(/\s+/g, ' ')
      .replace(/^\s*(abstract|summary)\s*[:.]?\s*/i, '')
      .trim();
  }

  function yearFrom(msg) {
    for (const k of ['published', 'published-print', 'published-online', 'issued', 'posted', 'created']) {
      const y = msg[k] && msg[k]['date-parts'] && msg[k]['date-parts'][0] && msg[k]['date-parts'][0][0];
      if (y) return String(y);
    }
    return '';
  }

  /** CrossRef /works/{doi}. Returns null when CrossRef doesn't know the DOI. */
  async function crossref(doi, mailto) {
    let url = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
    if (mailto) url += `?mailto=${encodeURIComponent(mailto)}`;
    const res = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } }, 10000);
    if (!res.ok) return null; // 404 = not a CrossRef DOI (e.g. DataCite); treat as "no data"
    const msg = (await res.json()).message || {};
    let journal = (msg['container-title'] || [])[0] || (msg['short-container-title'] || [])[0] || '';
    if (!journal && msg.type === 'posted-content') {
      journal = ((msg.institution || [])[0] || {}).name || 'Preprint';
    }
    return {
      title: stripMarkup((msg.title || [])[0] || ''),
      journal: stripMarkup(journal),
      year: yearFrom(msg),
      abstract: stripMarkup(msg.abstract || '')
    };
  }

  const EUTILS = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';

  async function pubmedIdForDoi(doi) {
    const url = `${EUTILS}/esearch.fcgi?db=pubmed&retmode=json&tool=shelved&term=${encodeURIComponent(doi + '[doi]')}`;
    const res = await fetchWithTimeout(url, {}, 10000);
    if (!res.ok) return '';
    const data = await res.json();
    return ((data.esearchresult || {}).idlist || [])[0] || '';
  }

  /** PubMed abstract via E-utilities efetch (XML). */
  async function pubmedAbstract({ pmid, doi }) {
    let id = pmid;
    if (!id && doi) id = await pubmedIdForDoi(doi);
    if (!id) return '';
    const url = `${EUTILS}/efetch.fcgi?db=pubmed&retmode=xml&rettype=abstract&tool=shelved&id=${encodeURIComponent(id)}`;
    const res = await fetchWithTimeout(url, {}, 10000);
    if (!res.ok) return '';
    const xml = await res.text();
    const parts = [];
    const re = /<AbstractText([^>]*)>([\s\S]*?)<\/AbstractText>/g;
    let m;
    while ((m = re.exec(xml)) !== null) {
      const label = (m[1].match(/Label="([^"]+)"/) || [])[1];
      const text = stripMarkup(m[2]);
      if (text) parts.push(label ? `${label}: ${text}` : text);
    }
    return parts.join(' ');
  }

  /**
   * Merge everything we know. `page` is what the content extractor found.
   * Never throws for lookup failures: metadata is best-effort.
   */
  async function lookup(doi, page, mailto) {
    page = page || {};
    const out = {
      title: page.title || '',
      journal: page.journal || '',
      year: page.year || '',
      abstract: page.abstract || '',
      sources: []
    };
    if (doi) {
      try {
        const cr = await crossref(doi, mailto);
        if (cr) {
          out.sources.push('crossref');
          if (cr.title) out.title = cr.title;
          if (cr.journal) out.journal = cr.journal;
          if (cr.year) out.year = cr.year;
          if (cr.abstract) out.abstract = cr.abstract;
        }
      } catch (_) { /* offline or CrossRef down: keep page metadata */ }
    }
    // Page abstracts shorter than ~200 chars are usually truncated og:descriptions.
    if ((!out.abstract || out.abstract.length < 200) && (page.pmid || doi)) {
      try {
        const pm = await pubmedAbstract({ pmid: page.pmid, doi });
        if (pm) { out.abstract = pm; out.sources.push('pubmed'); }
      } catch (_) { /* best effort */ }
    }
    return out;
  }

  root.ShelvedMetadata = { lookup, crossref, pubmedAbstract, stripMarkup };
})(typeof self !== 'undefined' ? self : globalThis);

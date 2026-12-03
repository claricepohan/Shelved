// Injected on demand (activeTab + scripting) right after lib/doi.js.
// The value of the final expression is returned to the popup by chrome.scripting.executeScript.
(() => {
  'use strict';
  const D = self.ShelvedDOI;
  const host = location.hostname.replace(/^www\./, '');

  const q = sel => { try { return document.querySelector(sel); } catch (_) { return null; } };
  const qa = sel => { try { return Array.from(document.querySelectorAll(sel)); } catch (_) { return []; } };
  const text = el => (el ? (el.textContent || '').replace(/\s+/g, ' ').trim() : '');

  // <meta name|property="..."> lookup, case-insensitive on the attribute value.
  function metaAll(names) {
    const out = [];
    for (const n of names) {
      for (const el of qa(`meta[name="${n}" i], meta[property="${n}" i]`)) {
        const c = (el.getAttribute('content') || '').trim();
        if (c) out.push(c);
      }
    }
    return out;
  }
  const meta = names => metaAll(names)[0] || '';

  function firstDoi(values) {
    for (const v of values) {
      const d = D.clean(v);
      if (d) return d;
    }
    return '';
  }

  // ---- 1. meta tags ----
  function fromMeta() {
    const doi = firstDoi(metaAll([
      'citation_doi', 'bepress_citation_doi', 'prism.doi', 'dc.identifier.doi',
      'dc.identifier', 'DC.Identifier', 'dcterms.identifier', 'eprints.id_number'
    ]));
    if (doi) return doi;
    // og:url / canonical occasionally carry the DOI (e.g. Wiley, Science)
    const og = firstDoi([meta(['og:url']), (q('link[rel="canonical"]') || {}).href || ''].filter(v => /doi/i.test(v)));
    if (og) return og;
    // JSON-LD scholarly metadata
    for (const s of qa('script[type="application/ld+json"]')) {
      const m = (s.textContent || '').match(/"(?:doi|@id|identifier|sameAs|url)"\s*:\s*"([^"]*10\.\d{4,9}\/[^"]+)"/i);
      if (m) { const d = D.clean(m[1]); if (d) return d; }
    }
    return '';
  }

  // ---- 2. site-specific selectors ----
  const SITE_SELECTORS = [
    { test: /(^|\.)pubmed\.ncbi\.nlm\.nih\.gov$/, sel: ['.identifiers a.id-link[data-ga-action="DOI"]', 'span.citation-doi', '.identifier.doi a'] },
    { test: /(^|\.)(pmc\.ncbi\.nlm\.nih\.gov|ncbi\.nlm\.nih\.gov)$/, sel: ['section.pmc-layout__citation a[href*="doi.org/10."]', '.pmc-header a[href*="doi.org/10."]', 'span.doi a', '.doi a', 'a.usa-link[href*="doi.org/10."]'] },
    { test: /(^|\.)nature\.com$/, sel: ['[data-track-action="view doi"]', '.c-bibliographic-information__value a[href*="doi.org"]', 'a[data-track-label="doi"]'] },
    { test: /(^|\.)onlinelibrary\.wiley\.com$|(^|\.)wiley\.com$/, sel: ['a.epub-doi', '.epub-doi', '.doi-access-wrapper a[href*="doi.org"]'] },
    { test: /(^|\.)sciencedirect\.com$/, sel: ['a.anchor.doi', 'a.doi', '#article-identifier-links a[href*="doi.org"]', '.doi a'] },
    { test: /(^|\.)cell\.com$/, sel: ['.article-header__doi__value a', 'a[href*="doi.org/10.1016"]'] },
    { test: /(^|\.)(biorxiv|medrxiv)\.org$/, sel: ['.highwire-cite-metadata-doi', 'span.highwire-cite-metadata-doi a', '.pane-highwire-doi a'] },
    { test: /(^|\.)science\.org$/, sel: ['.core-container a[href*="doi.org/10.1126"]', '.doi a'] },
    { test: /(^|\.)plos\.org$/, sel: ['#artDoi a', 'li#artDoi'] }
  ];

  function fromSite() {
    for (const site of SITE_SELECTORS) {
      if (!site.test.test(host)) continue;
      for (const sel of site.sel) {
        for (const el of qa(sel)) {
          const d = D.clean(el.getAttribute('href') || '') || D.clean(text(el));
          if (d) return d;
        }
      }
    }
    // Generic hooks many publishers use (e.g. Springer Nature's hidden purchase form), skipping reference lists.
    for (const el of qa('input[name="doi" i], [data-doi]')) {
      if (el.closest('[id*="ref" i], [class*="reference" i], [class*="citation-list" i]')) continue;
      const d = D.clean(el.getAttribute('data-doi') || el.value || '');
      if (d) return d;
    }
    return '';
  }

  // ---- 3. DOI in the URL ----
  function fromUrl() {
    let path = location.pathname;
    try { path = decodeURIComponent(path); } catch (_) { /* keep raw */ }
    const params = new URLSearchParams(location.search);
    for (const k of ['doi', 'DOI', 'id']) {
      const d = D.clean(params.get(k) || '');
      if (d) return d;
    }
    // /doi/10.x, /doi/full/10.x, /doi/abs/10.x, /content/10.1101/..., /article/10.x
    const m = path.match(/(10\.\d{4,9}\/.+)$/);
    return m ? D.clean(m[1]) : '';
  }

  // ---- 4. regex over visible text, scored ----
  function fromText() {
    const body = (document.body && document.body.innerText || '').slice(0, 400000);
    if (!body) return '';
    const found = D.findAll(body);
    if (!found.length) return '';
    const refHead = body.search(/\n\s*(references|bibliography|literature cited|works cited|cited by)\s*\n/i);
    const scores = new Map();
    for (const f of found) {
      const d = D.clean(f.raw);
      if (!d) continue;
      const before = body.slice(Math.max(0, f.index - 25), f.index);
      let s = 1;
      if (/doi(\.org\/|\s*[:=]?\s*)$/i.test(before)) s += 4;          // labelled "doi:" / doi.org link
      s += 3 * (1 - f.index / body.length);                            // earlier = more likely the paper itself
      if (refHead > -1 && f.index > refHead) s -= 6;                   // inside the reference list
      scores.set(d, (scores.get(d) || 0) + s);                         // repeated mentions add up
    }
    let best = '', bestScore = -Infinity;
    for (const [d, s] of scores) if (s > bestScore) { best = d; bestScore = s; }
    return bestScore > 0 ? best : '';
  }

  // ---- other metadata the background can fall back on ----
  function pageTitle() {
    return meta(['citation_title', 'dc.title', 'DC.Title', 'prism.title', 'og:title', 'twitter:title'])
      || text(q('h1')) || document.title;
  }
  function pageYear() {
    const v = meta(['citation_publication_date', 'citation_date', 'citation_online_date', 'prism.publicationDate',
      'dc.date', 'DC.Date', 'article:published_time']);
    const m = v.match(/(19|20)\d{2}/);
    return m ? m[0] : '';
  }
  function pageAbstract() {
    const m = meta(['citation_abstract', 'dc.description', 'DC.Description', 'description', 'og:description']);
    const el = q('#eng-abstract, .abstract-content, section.abstract, div.abstract, #abstract, #Abs1-content, .article-section__abstract, [id^="abs"] .section-paragraph, section[aria-labelledby="abstract"]');
    const fromDom = text(el);
    const best = fromDom.length > m.length ? fromDom : m;
    return best.replace(/^\s*abstract\s*[:.]?\s*/i, '').slice(0, 4000);
  }
  function pmid() {
    const m = meta(['citation_pmid']);
    if (m) return m.replace(/\D/g, '');
    const pm = location.href.match(/pubmed\.ncbi\.nlm\.nih\.gov\/(\d+)/);
    if (pm) return pm[1];
    const link = q('a[href*="pubmed.ncbi.nlm.nih.gov/"]');
    const lm = link && link.href.match(/pubmed\.ncbi\.nlm\.nih\.gov\/(\d+)/);
    return lm ? lm[1] : '';
  }

  const steps = [['meta tags', fromMeta], ['page element', fromSite], ['URL', fromUrl], ['page text', fromText]];
  let doi = '', doiSource = '';
  for (const [label, fn] of steps) {
    try { doi = fn(); } catch (_) { doi = ''; }
    if (doi) { doiSource = label; break; }
  }

  return {
    doi,
    doiSource,
    title: pageTitle().replace(/\s+/g, ' ').trim(),
    journal: meta(['citation_journal_title', 'prism.publicationName', 'dc.source', 'citation_publisher', 'og:site_name']),
    year: pageYear(),
    abstract: pageAbstract(),
    pmid: pmid(),
    url: location.href
  };
})();

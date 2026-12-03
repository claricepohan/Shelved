// DOI helpers shared by the content extractor, popup and background worker.
// Classic script: attaches `ShelvedDOI` to the global object.
(function (root) {
  'use strict';

  // Character class from the Shelved spec. Global flag: use with matchAll / exec loops.
  const DOI_PATTERN = '10\\.\\d{4,9}/[-._;()/:A-Za-z0-9]+';

  function newRegex() {
    return new RegExp(DOI_PATTERN, 'g');
  }

  function safeDecode(s) {
    try { return decodeURIComponent(s); } catch (_) { return s; }
  }

  // Remove unbalanced trailing ')' and trailing punctuation picked up from prose.
  function trimTail(doi) {
    let d = doi;
    let changed = true;
    while (changed && d.length) {
      changed = false;
      if (/[.,;:]$/.test(d)) { d = d.slice(0, -1); changed = true; continue; }
      if (d.endsWith(')')) {
        const opens = (d.match(/\(/g) || []).length;
        const closes = (d.match(/\)/g) || []).length;
        if (closes > opens) { d = d.slice(0, -1); changed = true; }
      }
    }
    return d;
  }

  // Strip URL suffixes that publishers append after the DOI in links.
  function stripUrlSuffixes(doi) {
    let d = doi;
    // bioRxiv / medRxiv: 10.1101/2024.01.01.123456v2.full -> 10.1101/2024.01.01.123456
    if (/^10\.1101\//.test(d)) {
      d = d.replace(/(\.(full|abstract|article-info|article-metrics|supplementary-material)(\.pdf)?)$/i, '');
      d = d.replace(/v\d+$/i, '');
    }
    d = d.replace(/\/(full|abstract|pdf|epdf|epub|summary|meta|references|figures|full-text|fulltext)$/i, '');
    d = d.replace(/\.pdf$/i, '');
    return d;
  }

  /**
   * Normalise any DOI-ish string (bare DOI, doi:..., https://doi.org/..., encoded)
   * into canonical lowercase form, or return '' if no DOI is present.
   */
  function clean(raw) {
    if (!raw || typeof raw !== 'string') return '';
    let s = safeDecode(raw.trim());
    const m = s.match(new RegExp(DOI_PATTERN));
    if (!m) return '';
    let d = trimTail(m[0]);
    d = stripUrlSuffixes(d);
    d = trimTail(d);
    return isValid(d) ? d.toLowerCase() : '';
  }

  function isValid(doi) {
    return typeof doi === 'string' && /^10\.\d{4,9}\/\S+$/.test(doi) && doi.length < 300;
  }

  function toUrl(doi) {
    return doi ? 'https://doi.org/' + doi : '';
  }

  /** All raw DOI matches in a string, with their index. */
  function findAll(text) {
    const out = [];
    if (!text) return out;
    const re = newRegex();
    let m;
    while ((m = re.exec(text)) !== null) {
      out.push({ raw: m[0], index: m.index });
    }
    return out;
  }

  root.ShelvedDOI = { DOI_PATTERN, clean, isValid, toUrl, findAll, trimTail };
})(typeof self !== 'undefined' ? self : globalThis);

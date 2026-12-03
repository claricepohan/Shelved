// One-line summaries with the Gemini API (generateContent, key in x-goog-api-key header).
(function (root) {
  'use strict';

  const { fetchWithTimeout } = root.ShelvedNet;
  const ShelvedError = root.ShelvedError;
  const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
  const MAX_ABSTRACT = 1500; // keep requests small for free-tier limits

  const SYSTEM_PROMPT = [
    "You write one-line summaries of research papers for a researcher's reading list.",
    'Reply with exactly one plain-language sentence of at most 20 words saying what the paper found or did,',
    'understandable at a glance by a scientist outside the subfield.',
    'Start directly with the finding or action (e.g. "Engineers a…", "Shows that…", "Maps…").',
    'Never begin with "This paper", "This study", "The authors", "Researchers" or "We".',
    'No preamble, no quotes, no markdown, no trailing commentary.'
  ].join(' ');

  function buildBody(title, abstract, withThinking) {
    const abs = (abstract || '').slice(0, MAX_ABSTRACT);
    const body = {
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{
        role: 'user',
        parts: [{ text: `Title: ${title || '(unknown)'}\n\nAbstract: ${abs || '(not available; infer from the title only)'}` }]
      }],
      generationConfig: { maxOutputTokens: 256, temperature: 0.2 }
    };
    // Gemini 3+ models: keep thinking near-off for speed and token budget.
    if (withThinking) body.generationConfig.thinkingConfig = { thinkingLevel: 'MINIMAL' };
    return body;
  }

  function parseRetryDelay(err) {
    const info = ((err && err.details) || []).find(d => String(d['@type'] || '').includes('RetryInfo'));
    const s = info && info.retryDelay ? parseFloat(info.retryDelay) : NaN;
    return Number.isFinite(s) ? Math.ceil(s) : undefined;
  }

  function friendlyError(status, data, model) {
    const err = (data && data.error) || {};
    const msg = err.message || '';
    const reason = ((err.details || []).find(d => d.reason) || {}).reason || '';
    if (status === 429 || err.status === 'RESOURCE_EXHAUSTED') {
      const retryAfter = parseRetryDelay(err);
      return new ShelvedError('rate_limited',
        'Gemini rate limit reached (free tier).' + (retryAfter ? ` Try again in ~${retryAfter}s.` : ' Try again later.'),
        { retryAfter });
    }
    if (reason === 'API_KEY_INVALID' || /api key not valid|api_key_invalid/i.test(msg)) {
      return new ShelvedError('auth', 'Gemini API key is invalid. Check it in Shelved options.');
    }
    if (status === 403 || err.status === 'PERMISSION_DENIED') {
      return new ShelvedError('auth', `Gemini refused the request (permission denied): ${msg}`);
    }
    if (status === 404 || err.status === 'NOT_FOUND') {
      return new ShelvedError('not_found', `Gemini model "${model}" not found. Change the model name in Shelved options.`);
    }
    if (status >= 500) return new ShelvedError('server', `Gemini is having trouble (${status}).`);
    return new ShelvedError('validation', `Gemini error ${status}: ${msg}`);
  }

  function cleanSummary(text) {
    let s = String(text || '').replace(/\s+/g, ' ').trim();
    s = s.replace(/^["'“”*\s]+|["'“”*\s]+$/g, '');
    s = s.replace(/^(this (paper|study|work|article)|the authors|researchers)\s+/i, '');
    if (s) s = s[0].toUpperCase() + s.slice(1);
    return s;
  }

  async function request(key, model, body) {
    const res = await fetchWithTimeout(`${BASE}/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body)
    }, 30000);
    let data = null;
    try { data = await res.json(); } catch (_) { /* ignore */ }
    return { res, data };
  }

  /** Returns the summary string, or throws ShelvedError. */
  async function summarize({ key, model, title, abstract }) {
    if (!key) throw new ShelvedError('config', 'Add your Gemini API key in Shelved options.');
    model = (model || '').trim() || 'gemini-3.5-flash-lite';

    let { res, data } = await request(key, model, buildBody(title, abstract, true));
    // Older or newer models may reject thinkingLevel MINIMAL: retry once without it.
    if (res.status === 400 && /thinking/i.test(JSON.stringify(data || {}))) {
      ({ res, data } = await request(key, model, buildBody(title, abstract, false)));
    }
    if (!res.ok) throw friendlyError(res.status, data, model);

    const cand = (data.candidates || [])[0];
    const parts = (cand && cand.content && cand.content.parts) || [];
    const text = parts.filter(p => !p.thought && p.text).map(p => p.text).join(' ');
    const summary = cleanSummary(text);
    if (!summary) {
      const why = (data.promptFeedback && data.promptFeedback.blockReason) || (cand && cand.finishReason) || 'empty response';
      throw new ShelvedError('unknown', `Gemini returned no summary (${why}).`);
    }
    return summary;
  }

  root.ShelvedGemini = { summarize, cleanSummary, SYSTEM_PROMPT };
})(typeof self !== 'undefined' ? self : globalThis);

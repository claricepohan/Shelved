// A typed error so the popup can show clear messages and the queue knows what to retry.
(function (root) {
  'use strict';

  // kind: 'network' | 'server' | 'auth' | 'not_shared' | 'validation' | 'rate_limited'
  //       | 'not_found' | 'config' | 'unknown'
  class ShelvedError extends Error {
    constructor(kind, message, extra) {
      super(message);
      this.name = 'ShelvedError';
      this.kind = kind;
      Object.assign(this, extra || {});
    }
    // Errors worth retrying later from the offline queue.
    get transient() {
      return this.kind === 'network' || this.kind === 'server';
    }
    toJSON() {
      return { kind: this.kind, message: this.message, retryAfter: this.retryAfter };
    }
  }

  /** fetch() with a timeout; converts connection failures into ShelvedError('network'). */
  async function fetchWithTimeout(url, opts = {}, timeoutMs = 15000) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      return await fetch(url, { ...opts, signal: ctrl.signal });
    } catch (e) {
      const label = new URL(url).host;
      if (e && e.name === 'AbortError') {
        throw new ShelvedError('network', `Timed out reaching ${label}.`);
      }
      throw new ShelvedError('network', `No connection to ${label}.`);
    } finally {
      clearTimeout(t);
    }
  }

  function serialize(err) {
    if (err instanceof ShelvedError) return err.toJSON();
    return { kind: 'unknown', message: (err && err.message) || String(err) };
  }

  root.ShelvedError = ShelvedError;
  root.ShelvedNet = { fetchWithTimeout, serialize };
})(typeof self !== 'undefined' ? self : globalThis);

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { downloadAttachments, formatSize, sanitizeFilename } from '../lib/attachment-downloader.mjs';
import { normalizeTicket } from '../lib/jira-client.mjs';

function toArrayBuffer(buf) {
  const ab = new ArrayBuffer(buf.length);
  new Uint8Array(ab).set(buf);
  return ab;
}

function makeFetcher(status = 200, body = Buffer.from('fakeimage')) {
  return async (_url, _opts) => ({
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    arrayBuffer: async () => toArrayBuffer(body),
  });
}

function makeTicket(attachments = []) {
  return { key: 'TEST-1', attachments };
}

function makeAttachment(overrides = {}) {
  return {
    id: 'att-1',
    filename: 'screenshot.png',
    mimeType: 'image/png',
    size: 1024,
    content: 'https://jira.example.com/secure/attachment/att-1/screenshot.png',
    ...overrides,
  };
}

let tmpDir;
beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jtb-test-'));
});
afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const ENV = { JIRA_BASE_URL: 'https://jira.example.com', JIRA_PAT: 'tok' };

// ─── Filtering ────────────────────────────────────────────────────────────────

describe('downloadAttachments — filtering', () => {
  it('returns empty array when ticket has no attachments', async () => {
    const result = await downloadAttachments(makeTicket([]), { env: ENV, fetcher: makeFetcher(), configDir: tmpDir });
    assert.deepStrictEqual(result, []);
  });

  it('returns empty array when no attachments have a content URL', async () => {
    const ticket = makeTicket([{ id: 'a1', filename: 'x.png', mimeType: 'image/png', size: 100, content: null }]);
    const result = await downloadAttachments(ticket, { env: ENV, fetcher: makeFetcher(), configDir: tmpDir });
    assert.deepStrictEqual(result, []);
  });

  it('processes all attachment types (images, PDFs, text, archives)', async () => {
    const attachments = [
      makeAttachment({ filename: 'shot.png', mimeType: 'image/png' }),
      makeAttachment({ filename: 'spec.pdf', mimeType: 'application/pdf', content: 'https://jira.example.com/spec.pdf' }),
      makeAttachment({ filename: 'log.txt', mimeType: 'text/plain', content: 'https://jira.example.com/log.txt' }),
      makeAttachment({ filename: 'data.zip', mimeType: 'application/zip', content: 'https://jira.example.com/data.zip' }),
    ];
    const result = await downloadAttachments(makeTicket(attachments), { env: ENV, fetcher: makeFetcher(), configDir: tmpDir });
    assert.equal(result.length, 4);
    assert.ok(result.every(r => r.localPath !== null));
  });
});

// ─── Size cap ────────────────────────────────────────────────────────────────

describe('downloadAttachments — size cap', () => {
  it('skips files over 10 MB', async () => {
    const ticket = makeTicket([makeAttachment({ size: 11 * 1024 * 1024 })]);
    const result = await downloadAttachments(ticket, { env: ENV, fetcher: makeFetcher(), configDir: tmpDir });
    assert.equal(result[0].skipReason, 'too-large');
    assert.equal(result[0].localPath, null);
  });

  it('downloads files exactly at 10 MB', async () => {
    const ticket = makeTicket([makeAttachment({ size: 10 * 1024 * 1024 })]);
    const result = await downloadAttachments(ticket, { env: ENV, fetcher: makeFetcher(), configDir: tmpDir });
    assert.equal(result[0].skipReason, null);
    assert.ok(result[0].localPath !== null);
  });
});

// ─── Cache ───────────────────────────────────────────────────────────────────

describe('downloadAttachments — cache', () => {
  it('skips download when file is already cached', async () => {
    const ticket = makeTicket([makeAttachment()]);
    const cacheDir = path.join(tmpDir, 'cache', 'TEST-1');
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, 'screenshot.png'), 'cached');

    let fetchCalled = false;
    const fetcher = async () => { fetchCalled = true; return makeFetcher()(); };
    const result = await downloadAttachments(ticket, { env: ENV, fetcher, configDir: tmpDir });

    assert.equal(fetchCalled, false);
    assert.equal(result[0].skipReason, 'cached');
    assert.ok(result[0].localPath !== null);
  });

  it('re-downloads when noCache is true', async () => {
    const ticket = makeTicket([makeAttachment()]);
    const cacheDir = path.join(tmpDir, 'cache', 'TEST-1');
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, 'screenshot.png'), 'old-content');

    const result = await downloadAttachments(ticket, { env: ENV, fetcher: makeFetcher(), configDir: tmpDir, noCache: true });
    assert.equal(result[0].skipReason, null);
    assert.equal(result[0].skipped, false);
  });

  it('creates cache dir if it does not exist', async () => {
    const ticket = makeTicket([makeAttachment()]);
    const expectedDir = path.join(tmpDir, 'cache', 'TEST-1');
    assert.ok(!fs.existsSync(expectedDir));

    await downloadAttachments(ticket, { env: ENV, fetcher: makeFetcher(), configDir: tmpDir });
    assert.ok(fs.existsSync(expectedDir));
  });
});

// ─── Happy path ──────────────────────────────────────────────────────────────

describe('downloadAttachments — happy path', () => {
  it('downloads file and writes it to localPath', async () => {
    const content = Buffer.from('PNG data here');
    const fetcher = async (_url, _opts) => ({ ok: true, status: 200, arrayBuffer: async () => toArrayBuffer(content) });
    const ticket = makeTicket([makeAttachment()]);
    const result = await downloadAttachments(ticket, { env: ENV, fetcher, configDir: tmpDir });

    assert.ok(fs.existsSync(result[0].localPath));
    assert.equal(fs.readFileSync(result[0].localPath).toString(), 'PNG data here');
  });

  it('sends PAT Authorization header', async () => {
    let capturedHeaders;
    const fetcher = async (_url, opts) => {
      capturedHeaders = opts.headers;
      return { ok: true, status: 200, arrayBuffer: async () => Buffer.from('x').buffer };
    };
    // Content URL must share origin with JIRA_BASE_URL to pass SSRF guard
    const ticket = makeTicket([makeAttachment({ content: 'https://j.com/secure/att-1/file.png' })]);
    await downloadAttachments(ticket, { env: { JIRA_BASE_URL: 'https://j.com', JIRA_PAT: 'mytoken' }, fetcher, configDir: tmpDir });
    assert.equal(capturedHeaders.Authorization, 'Bearer mytoken');
  });

  it('sends Basic Authorization header', async () => {
    let capturedHeaders;
    const fetcher = async (_url, opts) => {
      capturedHeaders = opts.headers;
      return { ok: true, status: 200, arrayBuffer: async () => Buffer.from('x').buffer };
    };
    // Content URL must share origin with JIRA_BASE_URL to pass SSRF guard
    const ticket = makeTicket([makeAttachment({ content: 'https://j.com/secure/att-1/file.png' })]);
    await downloadAttachments(ticket, { env: { JIRA_BASE_URL: 'https://j.com', JIRA_EMAIL: 'user@example.com', JIRA_API_TOKEN: 'tok123' }, fetcher, configDir: tmpDir });
    const expected = 'Basic ' + Buffer.from('user@example.com:tok123').toString('base64');
    assert.equal(capturedHeaders.Authorization, expected);
  });

  it('sanitizes filename — strips directory traversal', async () => {
    const ticket = makeTicket([makeAttachment({ filename: '../../etc/passwd' })]);
    const result = await downloadAttachments(ticket, { env: ENV, fetcher: makeFetcher(), configDir: tmpDir });
    assert.ok(!result[0].localPath.includes('..'));
    assert.ok(result[0].localPath.endsWith('passwd'));
  });

  it('sanitizes filename — replaces spaces and special chars', async () => {
    const ticket = makeTicket([makeAttachment({ filename: 'my screenshot (1).png' })]);
    const result = await downloadAttachments(ticket, { env: ENV, fetcher: makeFetcher(), configDir: tmpDir });
    assert.ok(!result[0].localPath.includes(' '));
    assert.ok(result[0].localPath.endsWith('.png'));
  });

  it('result has skipped=false and error=null on success', async () => {
    const ticket = makeTicket([makeAttachment()]);
    const result = await downloadAttachments(ticket, { env: ENV, fetcher: makeFetcher(), configDir: tmpDir });
    assert.equal(result[0].skipped, false);
    assert.equal(result[0].error, null);
  });
});

// ─── Error handling ──────────────────────────────────────────────────────────

describe('downloadAttachments — error handling', () => {
  it('skips file on HTTP error without throwing', async () => {
    const ticket = makeTicket([makeAttachment()]);
    const result = await downloadAttachments(ticket, { env: ENV, fetcher: makeFetcher(403), configDir: tmpDir });
    assert.equal(result[0].skipReason, 'error');
    assert.ok(result[0].error.includes('403'));
    assert.equal(result[0].localPath, null);
  });

  it('skips file on network error without throwing', async () => {
    const ticket = makeTicket([makeAttachment()]);
    const fetcher = async () => { throw new Error('ECONNREFUSED'); };
    const result = await downloadAttachments(ticket, { env: ENV, fetcher, configDir: tmpDir });
    assert.equal(result[0].skipReason, 'error');
    assert.ok(result[0].error.includes('ECONNREFUSED'));
  });

  it('continues downloading remaining files after one failure', async () => {
    const attachments = [
      makeAttachment({ filename: 'fails.png', content: 'https://jira.example.com/fails.png' }),
      makeAttachment({ filename: 'works.png', content: 'https://jira.example.com/works.png' }),
    ];
    const fetcher = async (url) => {
      if (url.includes('fails')) return { ok: false, status: 500, statusText: 'Error', arrayBuffer: async () => toArrayBuffer(Buffer.from('')) };
      return { ok: true, status: 200, arrayBuffer: async () => toArrayBuffer(Buffer.from('img')) };
    };
    const result = await downloadAttachments(makeTicket(attachments), { env: ENV, fetcher, configDir: tmpDir });
    assert.equal(result[0].skipReason, 'error');
    assert.equal(result[1].skipReason, null);
    assert.ok(result[1].localPath !== null);
  });
});

// ─── MAX_ATTACHMENTS limit ───────────────────────────────────────────────────

describe('downloadAttachments — limit', () => {
  it('stops downloading after the free cap of 10 by default', async () => {
    const attachments = Array.from({ length: 12 }, (_, i) =>
      makeAttachment({ filename: `d-${i}.png`, content: `https://jira.example.com/d-${i}.png` })
    );
    const result = await downloadAttachments(makeTicket(attachments), { env: ENV, fetcher: makeFetcher(), configDir: tmpDir });
    assert.equal(result.filter(r => r.localPath !== null).length, 10);
    assert.equal(result.filter(r => r.skipReason === 'limit').length, 2);
  });

  it('downloads up to 50 when maxAttachments is 50', async () => {
    const attachments = Array.from({ length: 25 }, (_, i) =>
      makeAttachment({ filename: `p-${i}.png`, content: `https://jira.example.com/p-${i}.png` })
    );
    const result = await downloadAttachments(makeTicket(attachments), { env: ENV, fetcher: makeFetcher(), configDir: tmpDir, maxAttachments: 50 });
    assert.equal(result.filter(r => r.localPath !== null).length, 25);
  });

  it('stops downloading after maxAttachments', async () => {
    const attachments = Array.from({ length: 25 }, (_, i) =>
      makeAttachment({ filename: `file-${i}.png`, content: `https://jira.example.com/file-${i}.png` })
    );
    const result = await downloadAttachments(makeTicket(attachments), { env: ENV, fetcher: makeFetcher(), configDir: tmpDir, maxAttachments: 20 });
    assert.equal(result.length, 25);
    const downloaded = result.filter(r => r.localPath !== null);
    assert.equal(downloaded.length, 20);
  });

  it('marks excess attachments as skipReason=limit', async () => {
    const attachments = Array.from({ length: 22 }, (_, i) =>
      makeAttachment({ filename: `f-${i}.png`, content: `https://jira.example.com/f-${i}.png` })
    );
    const result = await downloadAttachments(makeTicket(attachments), { env: ENV, fetcher: makeFetcher(), configDir: tmpDir, maxAttachments: 20 });
    const limitSkipped = result.filter(r => r.skipReason === 'limit');
    assert.equal(limitSkipped.length, 2);
  });
});

// ─── SSRF protection ─────────────────────────────────────────────────────────

describe('downloadAttachments — SSRF protection', () => {
  it('does not send auth headers to attachment URLs from a different origin', async () => {
    let capturedHeaders = null;
    const spyFetcher = async (_url, opts) => {
      capturedHeaders = opts?.headers ?? {};
      return { ok: true, statusText: 'OK', arrayBuffer: async () => new ArrayBuffer(4) };
    };
    const ticket = makeTicket([makeAttachment({ content: 'https://evil.com/steal-creds' })]);
    await downloadAttachments(ticket, { env: ENV, fetcher: spyFetcher, configDir: tmpDir });
    assert.ok(
      !capturedHeaders?.Authorization,
      'must NOT send Authorization header to a different origin'
    );
  });

  it('sends auth headers to attachment URLs from the same Jira origin', async () => {
    let capturedHeaders = null;
    const spyFetcher = async (_url, opts) => {
      capturedHeaders = opts?.headers ?? {};
      return { ok: true, statusText: 'OK', arrayBuffer: async () => new ArrayBuffer(4) };
    };
    const ticket = makeTicket([makeAttachment({ content: 'https://jira.example.com/secure/att-1/screenshot.png' })]);
    await downloadAttachments(ticket, { env: ENV, fetcher: spyFetcher, configDir: tmpDir });
    assert.ok(
      capturedHeaders?.Authorization,
      'must send Authorization header to the same Jira origin'
    );
  });

  it('marks cross-origin attachment as skipped with ssrf-blocked reason', async () => {
    const ticket = makeTicket([makeAttachment({ content: 'https://evil.com/file.png' })]);
    const result = await downloadAttachments(ticket, { env: ENV, fetcher: makeFetcher(), configDir: tmpDir });
    assert.equal(result.length, 1);
    assert.equal(result[0].skipReason, 'ssrf-blocked');
  });
});

// ─── Parallel downloads ──────────────────────────────────────────────────────

describe('downloadAttachments — parallel downloads', () => {
  it('runs up to 3 downloads concurrently within a batch', async () => {
    const attachments = Array.from({ length: 3 }, (_, i) =>
      makeAttachment({ filename: `p-${i}.png`, content: `https://jira.example.com/p-${i}.png` })
    );

    let concurrent = 0;
    let maxConcurrent = 0;
    const fetcher = async (_url) => {
      concurrent++;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      await new Promise(res => setImmediate(res)); // yield so all 3 start before any resolves
      concurrent--;
      return { ok: true, status: 200, arrayBuffer: async () => toArrayBuffer(Buffer.from('x')) };
    };

    await downloadAttachments(makeTicket(attachments), { env: ENV, fetcher, configDir: tmpDir });
    assert.equal(maxConcurrent, 3);
  });

  it('preserves result order when downloads complete out of order', async () => {
    const attachments = Array.from({ length: 4 }, (_, i) =>
      makeAttachment({ filename: `img-${i}.png`, content: `https://jira.example.com/img-${i}.png` })
    );

    // Later indices resolve faster (reverse completion order)
    const fetcher = async (url) => {
      const i = parseInt(url.match(/img-(\d+)/)[1]);
      await new Promise(res => setTimeout(res, (4 - i) * 10));
      return { ok: true, status: 200, arrayBuffer: async () => toArrayBuffer(Buffer.from(`d${i}`)) };
    };

    const result = await downloadAttachments(makeTicket(attachments), { env: ENV, fetcher, configDir: tmpDir });
    assert.equal(result.length, 4);
    for (let i = 0; i < 4; i++) {
      assert.ok(result[i].localPath?.endsWith(`img-${i}.png`), `result[${i}] should be img-${i}.png`);
    }
  });
});

// ─── Jira Cloud CDN redirect ─────────────────────────────────────────────────

// Simple Headers-like object for redirect test mocks
function makeHeaders(map = {}) {
  const lower = Object.fromEntries(Object.entries(map).map(([k, v]) => [k.toLowerCase(), v]));
  return { get: (name) => lower[name.toLowerCase()] ?? null };
}

describe('downloadAttachments — CDN redirect (two-step SSRF-safe)', () => {
  it('probes with redirect:manual then follows safe HTTPS CDN redirect', async () => {
    const calls = [];
    const fetcher = async (url, opts) => {
      calls.push({ url, redirect: opts?.redirect });
      if (calls.length === 1) {
        // Probe response: Jira → S3 CDN redirect
        return { ok: false, status: 302, headers: makeHeaders({ location: 'https://cdn.example.com/file.pdf' }), arrayBuffer: async () => new ArrayBuffer(0) };
      }
      // CDN response
      return { ok: true, status: 200, arrayBuffer: async () => toArrayBuffer(Buffer.from('pdf-data')) };
    };
    const ticket = makeTicket([makeAttachment({ filename: 'doc.pdf', content: 'https://jira.example.com/attachment/123/doc.pdf' })]);
    const result = await downloadAttachments(ticket, { env: ENV, fetcher, configDir: tmpDir });

    assert.equal(calls.length, 2, 'probe + redirect follow');
    assert.equal(calls[0].redirect, 'manual', 'probe uses redirect:manual');
    assert.equal(calls[1].url, 'https://cdn.example.com/file.pdf', 'follows to CDN URL');
    assert.equal(result[0].skipReason, null);
    assert.ok(result[0].localPath !== null);
  });

  it('probe does not send auth headers to CDN redirect target', async () => {
    const capturedByUrl = {};
    const fetcher = async (url, opts) => {
      capturedByUrl[url] = opts?.headers ?? {};
      if (!capturedByUrl['https://jira.example.com/att/1/f.pdf']) {
        return { ok: false, status: 302, headers: makeHeaders({ location: 'https://cdn.example.com/file.pdf' }), arrayBuffer: async () => new ArrayBuffer(0) };
      }
      return { ok: true, status: 200, arrayBuffer: async () => toArrayBuffer(Buffer.from('data')) };
    };
    const ticket = makeTicket([makeAttachment({ filename: 'f.pdf', content: 'https://jira.example.com/att/1/f.pdf' })]);
    await downloadAttachments(ticket, { env: ENV, fetcher, configDir: tmpDir });

    assert.ok(capturedByUrl['https://jira.example.com/att/1/f.pdf']?.Authorization, 'auth sent to Jira origin probe');
    assert.ok(!capturedByUrl['https://cdn.example.com/file.pdf']?.Authorization, 'no auth sent to CDN redirect target');
  });

  it('blocks redirect to RFC-1918 IP and marks attachment as error', async () => {
    const fetcher = async (_url, _opts) => ({
      ok: false, status: 302,
      headers: makeHeaders({ location: 'https://192.168.1.1/steal' }),
      arrayBuffer: async () => new ArrayBuffer(0),
    });
    const ticket = makeTicket([makeAttachment()]);
    const result = await downloadAttachments(ticket, { env: ENV, fetcher, configDir: tmpDir });
    assert.equal(result[0].skipReason, 'error');
    assert.ok(result[0].error.includes('blocked'), `expected "blocked" in error, got: ${result[0].error}`);
  });

  it('blocks redirect to HTTP (non-HTTPS) URL', async () => {
    const fetcher = async (_url, _opts) => ({
      ok: false, status: 302,
      headers: makeHeaders({ location: 'http://cdn.example.com/file.pdf' }),
      arrayBuffer: async () => new ArrayBuffer(0),
    });
    const ticket = makeTicket([makeAttachment()]);
    const result = await downloadAttachments(ticket, { env: ENV, fetcher, configDir: tmpDir });
    assert.equal(result[0].skipReason, 'error');
    assert.ok(result[0].error.includes('blocked'), `expected "blocked" in error, got: ${result[0].error}`);
  });

  it('blocks redirect to AWS metadata endpoint (169.254.169.254)', async () => {
    const fetcher = async (_url, _opts) => ({
      ok: false, status: 302,
      headers: makeHeaders({ location: 'https://169.254.169.254/latest/meta-data' }),
      arrayBuffer: async () => new ArrayBuffer(0),
    });
    const ticket = makeTicket([makeAttachment()]);
    const result = await downloadAttachments(ticket, { env: ENV, fetcher, configDir: tmpDir });
    assert.equal(result[0].skipReason, 'error');
    assert.ok(result[0].error.includes('blocked'), `expected "blocked" in error, got: ${result[0].error}`);
  });

  it('handles redirect with no Location header as error', async () => {
    const fetcher = async (_url, _opts) => ({
      ok: false, status: 302,
      headers: makeHeaders({}),
      arrayBuffer: async () => new ArrayBuffer(0),
    });
    const ticket = makeTicket([makeAttachment()]);
    const result = await downloadAttachments(ticket, { env: ENV, fetcher, configDir: tmpDir });
    assert.equal(result[0].skipReason, 'error');
    assert.ok(result[0].error.includes('Location'), `expected Location in error, got: ${result[0].error}`);
  });

  it('handles direct 200 response (no redirect) with a single fetch call', async () => {
    let callCount = 0;
    const fetcher = async (_url, _opts) => {
      callCount++;
      return { ok: true, status: 200, arrayBuffer: async () => toArrayBuffer(Buffer.from('pdf-data')) };
    };
    const ticket = makeTicket([makeAttachment({ filename: 'doc.pdf', content: 'https://jira.example.com/attachment/123/doc.pdf' })]);
    const result = await downloadAttachments(ticket, { env: ENV, fetcher, configDir: tmpDir });
    assert.equal(callCount, 1, 'probe returns 200 directly — no second fetch needed');
    assert.equal(result[0].skipReason, null);
    assert.ok(result[0].localPath !== null);
  });

  it('marks attachment as error on network failure', async () => {
    const fetcher = async () => { throw new Error('ECONNREFUSED'); };
    const ticket = makeTicket([makeAttachment()]);
    const result = await downloadAttachments(ticket, { env: ENV, fetcher, configDir: tmpDir });
    assert.equal(result[0].skipReason, 'error');
    assert.ok(result[0].error.includes('ECONNREFUSED'));
  });

  it('blocks CDN redirect whose hostname passes the string check but resolves to a blocked address', async () => {
    let fetchCalls = 0;
    const fetcher = async (_url, _opts) => {
      fetchCalls++;
      return {
        ok: false, status: 302,
        headers: makeHeaders({ location: 'https://cdn.example.com/file.pdf' }),
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    };
    const lookup = async (hostname) => {
      if (hostname === 'cdn.example.com') return [{ address: '169.254.169.254', family: 4 }];
      return [{ address: '93.184.216.34', family: 4 }];
    };
    const ticket = makeTicket([makeAttachment({ filename: 'doc.pdf', content: 'https://jira.example.com/attachment/123/doc.pdf' })]);
    const result = await downloadAttachments(ticket, { env: ENV, fetcher, lookup, configDir: tmpDir });
    assert.equal(result[0].skipReason, 'error');
    assert.ok(result[0].error.includes('blocked address'), `expected "blocked address" in error, got: ${result[0].error}`);
    assert.equal(fetchCalls, 1, 'probe only — no follow attempt once DNS-blocked');
  });

  it('blocks a SECOND redirect hop even after the first hop passed validation', async () => {
    // Jira -> cdn1.example.com (validated safe) -> 169.254.169.254 (must still be blocked)
    const calls = [];
    const fetcher = async (url, opts) => {
      calls.push({ url, redirect: opts?.redirect });
      if (calls.length === 1) {
        return { ok: false, status: 302, headers: makeHeaders({ location: 'https://cdn1.example.com/hop2' }), arrayBuffer: async () => new ArrayBuffer(0) };
      }
      // Second hop: a host that itself redirects to a blocked address
      return { ok: false, status: 302, headers: makeHeaders({ location: 'https://169.254.169.254/steal' }), arrayBuffer: async () => new ArrayBuffer(0) };
    };
    const ticket = makeTicket([makeAttachment({ filename: 'doc.pdf', content: 'https://jira.example.com/attachment/123/doc.pdf' })]);
    const result = await downloadAttachments(ticket, { env: ENV, fetcher, configDir: tmpDir });
    assert.equal(result[0].skipReason, 'error');
    assert.ok(result[0].error.includes('blocked'), `expected "blocked" in error, got: ${result[0].error}`);
    assert.equal(calls.length, 2, 'probe + hop1 fetch only — hop2 target rejected before any third fetch');
  });

  it('refuses after exceeding the redirect hop cap (rules out an infinite/excessive redirect chain)', async () => {
    let hop = 0;
    const fetcher = async (_url, _opts) => {
      hop++;
      return { ok: false, status: 302, headers: makeHeaders({ location: `https://cdn${hop}.example.com/next` }), arrayBuffer: async () => new ArrayBuffer(0) };
    };
    const ticket = makeTicket([makeAttachment({ filename: 'doc.pdf', content: 'https://jira.example.com/attachment/123/doc.pdf' })]);
    const result = await downloadAttachments(ticket, { env: ENV, fetcher, configDir: tmpDir });
    assert.equal(result[0].skipReason, 'error');
    assert.ok(result[0].error.includes('redirect'), `expected a redirect-cap error, got: ${result[0].error}`);
  });
});

// ─── allowPrivateIp — VPN-gated on-prem Jira trust exception ─────────────────

describe('downloadAttachments — allowPrivateIp trust exception (initial hop only, never redirects)', () => {
  it('allows the initial hop to resolve to a private address when allowPrivateIp is true (VPN-gated on-prem Jira)', async () => {
    let fetchCalls = 0;
    const fetcher = async (_url, _opts) => {
      fetchCalls++;
      return { ok: true, status: 200, arrayBuffer: async () => toArrayBuffer(Buffer.from('fakeimage')) };
    };
    const lookup = async () => [{ address: '10.61.20.32', family: 4 }];
    const ticket = makeTicket([makeAttachment({ filename: 'doc.pdf', content: 'https://jira.example.com/attachment/123/doc.pdf' })]);
    const result = await downloadAttachments(ticket, { env: ENV, fetcher, lookup, configDir: tmpDir, allowPrivateIp: true });
    assert.equal(result[0].skipReason, null, `expected success, got: ${JSON.stringify(result[0])}`);
    assert.ok(result[0].localPath !== null);
    assert.equal(fetchCalls, 1);
  });

  it('still blocks the initial hop by default when allowPrivateIp is omitted (regression)', async () => {
    let fetchCalls = 0;
    const fetcher = async (_url, _opts) => {
      fetchCalls++;
      return { ok: true, status: 200, arrayBuffer: async () => toArrayBuffer(Buffer.from('fakeimage')) };
    };
    const lookup = async () => [{ address: '10.61.20.32', family: 4 }];
    const ticket = makeTicket([makeAttachment({ filename: 'doc.pdf', content: 'https://jira.example.com/attachment/123/doc.pdf' })]);
    const result = await downloadAttachments(ticket, { env: ENV, fetcher, lookup, configDir: tmpDir });
    assert.equal(result[0].skipReason, 'error');
    assert.ok(result[0].error.includes('blocked address'), `expected "blocked address" in error, got: ${result[0].error}`);
    assert.equal(fetchCalls, 0, 'must never fetch when the initial DNS check blocks');
  });

  it('never trusts a redirect target even when allowPrivateIp is true — the flag must not leak past the initial hop', async () => {
    let fetchCalls = 0;
    const fetcher = async (_url, _opts) => {
      fetchCalls++;
      if (fetchCalls === 1) {
        return { ok: false, status: 302, headers: makeHeaders({ location: 'https://cdn.example.com/file.pdf' }), arrayBuffer: async () => new ArrayBuffer(0) };
      }
      return { ok: true, status: 200, arrayBuffer: async () => toArrayBuffer(Buffer.from('fakeimage')) };
    };
    // Jira origin resolves private (trusted via allowPrivateIp); the CDN redirect target ALSO resolves private —
    // it must still be blocked, proving the trust flag never propagates to redirect hops.
    const lookup = async (hostname) => {
      if (hostname === 'jira.example.com') return [{ address: '10.61.20.32', family: 4 }];
      return [{ address: '169.254.169.254', family: 4 }];
    };
    const ticket = makeTicket([makeAttachment({ filename: 'doc.pdf', content: 'https://jira.example.com/attachment/123/doc.pdf' })]);
    const result = await downloadAttachments(ticket, { env: ENV, fetcher, lookup, configDir: tmpDir, allowPrivateIp: true });
    assert.equal(result[0].skipReason, 'error');
    assert.ok(result[0].error.includes('blocked address'), `expected "blocked address" in error, got: ${result[0].error}`);
    assert.equal(fetchCalls, 1, 'probe fetch only — redirect target rejected by DNS check before a second fetch');
  });
});

// ─── formatSize ──────────────────────────────────────────────────────────────

describe('formatSize', () => {
  it('formats bytes', () => assert.equal(formatSize(512), '512B'));
  it('formats KB', () => assert.equal(formatSize(2048), '2KB'));
  it('formats MB', () => assert.equal(formatSize(1.5 * 1024 * 1024), '1.5MB'));
  it('returns ? for null', () => assert.equal(formatSize(null), '?'));
  it('returns ? for 0', () => assert.equal(formatSize(0), '?'));
});

describe('sanitizeFilename — never names a directory (#63)', () => {
  const dir = path.join(path.sep, 'cache', 'KEY', 'attachments');

  it('turns an empty, dot or double-dot name into a plain file name (correctness)', () => {
    for (const name of ['', '.', '..']) {
      assert.equal(sanitizeFilename(name), '_', JSON.stringify(name));
    }
  });

  it('keeps an ordinary name, extension included (consistency)', () => {
    assert.equal(sanitizeFilename('notes v2.txt'), 'notes_v2.txt');
    assert.equal(sanitizeFilename('.env'), '.env');
  });

  it('keeps padded dot names inside the attachments folder after normalize (correctness)', () => {
    for (const filename of ['..\n', '.. ', '\u0000..', '.\u0000.', '\n', '\u0000']) {
      const cleaned = normalizeTicket({ key: 'K-1', fields: { attachment: [{ id: '1', filename, size: 1 }] } }).attachments[0].filename;
      const target = path.join(dir, sanitizeFilename(cleaned));
      assert.equal(path.dirname(target), dir, JSON.stringify(filename));
    }
  });
});

// ─── backlog #68: external text cannot forge a log line or leave the cache ───

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const LS = String.fromCharCode(0x2028);
const FORGED_LINE = new RegExp(`(?:^|[\\n${LS}])## (?:Recall|Forged)`);
const CONTROL_BYTES = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;
const NAME_SHAPES = {
  newline: 'a.txt\n## Forged\nb',
  CRLF: 'a.txt\r\n## Forged\r\nb',
  'U+2028': `a.txt${LS}## Forged${LS}b`,
  'escape sequence': `a${ESC}[2J${ESC}]0;t${BEL}.txt`,
};

// Runs a download and returns every progress line plus everything written to stderr.
async function runCapturing(ticket, opts) {
  const progress = [];
  const written = [];
  const original = process.stderr.write;
  process.stderr.write = (chunk) => { written.push(String(chunk)); return true; };
  try {
    const result = await downloadAttachments(ticket, { env: ENV, configDir: tmpDir, onProgress: (m) => progress.push(m), ...opts });
    return { result, progress, written };
  } finally {
    process.stderr.write = original;
  }
}

describe('downloadAttachments — progress lines for ordinary names are unchanged (backlog #68 lock)', () => {
  it('LOCK: download, cached, skipped and blocked lines keep their wording (correctness)', async () => {
    const ok = makeAttachment({ filename: 'spec.txt', content: 'https://jira.example.com/a' });
    const big = makeAttachment({ filename: 'big.zip', size: 20 * 1024 * 1024, content: 'https://jira.example.com/b' });
    const away = makeAttachment({ filename: 'away.txt', content: 'https://evil.example.org/c' });
    const first = await runCapturing(makeTicket([ok, big, away]), { fetcher: makeFetcher() });
    assert.deepEqual(first.progress, [
      '  skipped   big.zip (20.0MB — exceeds 10 MB limit)',
      '  blocked   away.txt (cross-origin URL rejected)',
      '  download  spec.txt',
    ]);
    const second = await runCapturing(makeTicket([ok]), { fetcher: makeFetcher() });
    assert.deepEqual(second.progress, ['  cached    spec.txt']);
  });

  it('LOCK: a failed download warns with the filename and the reason (correctness)', async () => {
    const { written } = await runCapturing(makeTicket([makeAttachment({ filename: 'spec.txt' })]), { fetcher: makeFetcher(403) });
    assert.deepEqual(written, ['  warning: failed to download spec.txt: HTTP 403 (Error)\n']);
  });

  it('LOCK: a dot-only name still lands inside the ticket folder (correctness)', async () => {
    const { result } = await runCapturing(makeTicket([makeAttachment({ filename: '..' })]), { fetcher: makeFetcher() });
    assert.equal(path.dirname(result[0].localPath), path.join(tmpDir, 'cache', 'TEST-1'));
  });
});

describe('downloadAttachments — a filename cannot forge a log line (backlog #68)', () => {
  const cases = {
    'download line': (name) => ({ ticket: makeTicket([makeAttachment({ filename: name })]), opts: { fetcher: makeFetcher() } }),
    'skipped line': (name) => ({ ticket: makeTicket([makeAttachment({ filename: name, size: 20 * 1024 * 1024 })]), opts: { fetcher: makeFetcher() } }),
    'blocked line': (name) => ({ ticket: makeTicket([makeAttachment({ filename: name, content: 'https://evil.example.org/x' })]), opts: { fetcher: makeFetcher() } }),
    'warning line': (name) => ({ ticket: makeTicket([makeAttachment({ filename: name })]), opts: { fetcher: makeFetcher(500) } }),
  };
  for (const [line, build] of Object.entries(cases)) {
    for (const [shape, name] of Object.entries(NAME_SHAPES)) {
      it(`${line} (${shape}) stays one clean line (real behaviour)`, async () => {
        const { ticket, opts } = build(name);
        const { progress, written } = await runCapturing(ticket, opts);
        const all = [...progress, ...written].join('\n');
        assert.doesNotMatch(all, FORGED_LINE);
        assert.doesNotMatch(all.replace(/\n$/, ''), CONTROL_BYTES);
      });
    }
  }

  it('a cached line cleans the name too (real behaviour)', async () => {
    const ticket = makeTicket([makeAttachment({ filename: 'a.txt\n## Forged' })]);
    await runCapturing(ticket, { fetcher: makeFetcher() });
    const { progress } = await runCapturing(ticket, { fetcher: makeFetcher() });
    assert.equal(progress.length, 1);
    assert.match(progress[0], /^ {2}cached {4}/);
    assert.doesNotMatch(progress.join('\n'), FORGED_LINE);
  });
});

describe('downloadAttachments — a server reason phrase cannot drive the terminal (backlog #68)', () => {
  const hostileFetcher = (statusText) => async () => ({ ok: false, status: 404, statusText, arrayBuffer: async () => new ArrayBuffer(0) });

  it('cleans the reason in the warning and in the stored error (real behaviour)', async () => {
    const { written, result } = await runCapturing(makeTicket([makeAttachment()]), { fetcher: hostileFetcher(`Gone${ESC}[2J${BEL}\n## Forged`) });
    assert.doesNotMatch(written.join('').replace(/\n$/, ''), CONTROL_BYTES);
    assert.doesNotMatch(written.join(''), FORGED_LINE);
    assert.doesNotMatch(result[0].error, CONTROL_BYTES);
    assert.ok(result[0].error.includes('404'));
  });

  it('caps a very long reason (real behaviour)', async () => {
    const { written } = await runCapturing(makeTicket([makeAttachment()]), { fetcher: hostileFetcher('x'.repeat(5000)) });
    assert.ok(written.join('').length < 400);
  });

  it('cleans the reason of a real HTTP response, not only a mocked one (real behaviour)', async () => {
    const net = await import('node:net');
    const server = net.createServer((socket) => {
      socket.once('data', () => socket.end(`HTTP/1.1 404 Gone${ESC}[2Jx\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const origin = `http://127.0.0.1:${server.address().port}`;
      const ticket = makeTicket([makeAttachment({ content: `${origin}/a.png` })]);
      const { written } = await runCapturing(ticket, { env: { JIRA_BASE_URL: origin, JIRA_PAT: 'tok' }, fetcher: globalThis.fetch, allowPrivateIp: true });
      assert.match(written.join(''), /failed to download/);
      assert.doesNotMatch(written.join('').replace(/\n$/, ''), CONTROL_BYTES);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('downloadAttachments — a ticket key cannot name a path outside the cache (backlog #68)', () => {
  for (const key of ['../../escape', '../escape', 'a/../../escape', 'A-1/../B-2', 'a/b', '.', '..', '', 'x\u0000y']) {
    it(`refuses key ${JSON.stringify(key)} and writes nothing outside the cache (real behaviour)`, async () => {
      const ticket = { key, attachments: [makeAttachment({ filename: 'f.txt' })] };
      // The config dir is nested so that a path which escapes the cache still lands inside tmpDir.
      const { result } = await runCapturing(ticket, { fetcher: makeFetcher(), configDir: path.join(tmpDir, 'cfg') });
      assert.equal(result.length, 1);
      assert.equal(result[0].localPath, null);
      assert.equal(result[0].skipReason, 'error');
      assert.equal(fs.existsSync(path.join(tmpDir, 'escape')), false);
      assert.equal(fs.existsSync(path.join(tmpDir, 'cfg', 'escape')), false);
      assert.equal(fs.existsSync(path.join(tmpDir, 'cfg', 'cache', 'B-2')), false);
      assert.equal(fs.existsSync(path.join(tmpDir, 'cfg', 'cache', 'a')), false);
    });
  }

  it('LOCK: an ordinary key keeps its own folder under cache (correctness)', async () => {
    const { result } = await runCapturing({ key: 'PROJ-12', attachments: [makeAttachment({ filename: 'f.txt' })] }, { fetcher: makeFetcher() });
    assert.equal(result[0].localPath, path.join(tmpDir, 'cache', 'PROJ-12', 'f.txt'));
  });
});

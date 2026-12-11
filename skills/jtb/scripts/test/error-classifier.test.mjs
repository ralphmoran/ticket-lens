import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { classifyError } from '../lib/error-classifier.mjs';

const conn = { baseUrl: 'https://jira.work.example.com', profileName: 'work' };

describe('classifyError', () => {
  it('classifies ENOTFOUND as DNS failure', () => {
    const err = new TypeError('fetch failed');
    err.cause = { code: 'ENOTFOUND' };
    const result = classifyError(err, conn);
    assert.ok(result.message.includes('DNS lookup failed'));
    assert.ok(result.message.includes('jira.work.example.com'));
    assert.ok(result.hint.includes('VPN'));
  });

  it('classifies EAI_AGAIN as DNS failure', () => {
    const err = new TypeError('fetch failed');
    err.cause = { code: 'EAI_AGAIN' };
    const result = classifyError(err, conn);
    assert.ok(result.message.includes('DNS lookup failed'));
  });

  it('classifies ECONNREFUSED as connection refused', () => {
    const err = new TypeError('fetch failed');
    err.cause = { code: 'ECONNREFUSED' };
    const result = classifyError(err, conn);
    assert.ok(result.message.includes('Connection refused'));
    assert.ok(result.hint.includes('running'));
  });

  it('classifies ECONNRESET as connection reset (VPN hint)', () => {
    const err = new TypeError('fetch failed');
    err.cause = { code: 'ECONNRESET' };
    const result = classifyError(err, conn);
    assert.ok(result.message.includes('was reset'));
    assert.ok(result.hint.includes('VPN'));
  });

  it('classifies ETIMEDOUT as timeout (VPN hint)', () => {
    const err = new TypeError('fetch failed');
    err.cause = { code: 'ETIMEDOUT' };
    const result = classifyError(err, conn);
    assert.ok(result.message.includes('timed out'));
    assert.ok(result.hint.includes('VPN'));
  });

  it('classifies SSL cert errors', () => {
    const err = new TypeError('fetch failed');
    err.cause = { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' };
    const result = classifyError(err, conn);
    assert.ok(result.message.includes('SSL certificate'));
    assert.ok(result.hint.includes('certificate'));
  });

  it('classifies DEPTH_ZERO_SELF_SIGNED_CERT', () => {
    const err = new TypeError('fetch failed');
    err.cause = { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' };
    const result = classifyError(err, conn);
    assert.ok(result.message.includes('SSL'));
  });

  it('classifies 401 as auth failure', () => {
    const err = new Error('Jira API error 401');
    err.status = 401;
    const result = classifyError(err, conn);
    assert.ok(result.message.includes('Authentication failed'));
    assert.ok(result.message.includes('work'));
    assert.ok(result.hint.includes('credentials'));
  });

  it('401 hint does not reveal the credentials file path', () => {
    const err = new Error('Jira API error 401');
    err.status = 401;
    const result = classifyError(err, conn);
    assert.ok(!result.hint.includes('~/.ticketlens'), '401 hint must not disclose the credentials file path');
    assert.ok(!result.hint.includes('/credentials.json'), '401 hint must not disclose the credentials file path');
  });

  it('classifies 403 as access denied', () => {
    const err = new Error('Jira API error 403');
    err.status = 403;
    const result = classifyError(err, conn);
    assert.ok(result.message.includes('Access denied'));
  });

  it('classifies 404 as not found', () => {
    const err = new Error('Jira API error 404');
    err.status = 404;
    const result = classifyError(err, conn);
    assert.ok(result.message.includes('Not found'));
    assert.ok(result.hint.includes('ticket key'));
  });

  it('classifies 429 as rate limited', () => {
    const err = new Error('Jira API error 429');
    err.status = 429;
    const result = classifyError(err, conn);
    assert.ok(result.message.includes('Rate limited'));
  });

  it('classifies 500+ as server error', () => {
    const err = new Error('Jira API error 502');
    err.status = 502;
    const result = classifyError(err, conn);
    assert.ok(result.message.includes('server error'));
    assert.ok(result.message.includes('502'));
  });

  it('classifies generic "fetch failed" with no cause', () => {
    const err = new TypeError('fetch failed');
    const result = classifyError(err, conn);
    assert.ok(result.message.includes('Could not reach'));
    assert.ok(result.hint.includes('VPN'));
  });

  it('falls back to original message for unknown errors', () => {
    const err = new Error('Something unexpected');
    const result = classifyError(err, conn);
    assert.equal(result.message, 'Something unexpected');
    assert.equal(result.hint, null);
  });

  it('uses hostname from baseUrl in messages', () => {
    const err = new TypeError('fetch failed');
    err.cause = { code: 'ENOTFOUND' };
    const result = classifyError(err, { baseUrl: 'https://custom.atlassian.net' });
    assert.ok(result.message.includes('custom.atlassian.net'));
  });

  it('handles missing conn gracefully', () => {
    const err = new TypeError('fetch failed');
    err.cause = { code: 'ENOTFOUND' };
    const result = classifyError(err);
    assert.ok(result.message.includes('the Jira server'));
  });

  it('classifies AbortSignal TimeoutError as connection timeout', () => {
    const cause = new DOMException('signal timed out', 'TimeoutError');
    const err = new TypeError('fetch aborted');
    err.cause = cause;
    const result = classifyError(err, conn);
    assert.ok(result.message.includes('timed out'), `expected "timed out" in: ${result.message}`);
    assert.ok(result.hint && result.hint.length > 0, 'hint should be non-empty');
  });

  it('classifies bare TimeoutError (no wrapper) as connection timeout', () => {
    const err = new DOMException('signal timed out', 'TimeoutError');
    const result = classifyError(err, conn);
    assert.ok(result.message.includes('timed out'), `expected "timed out" in: ${result.message}`);
  });

  it('classifies PRIVATE_IP_BLOCKED with a VPN hint and flags privateIpBlocked', () => {
    const err = new Error('Hostname jira.work.example.com resolves to a blocked address (10.61.20.32) — refusing to connect');
    err.code = 'PRIVATE_IP_BLOCKED';
    err.blockedHostname = 'jira.work.example.com';
    err.blockedAddress = '10.61.20.32';
    const result = classifyError(err, conn);
    assert.ok(result.message.includes('jira.work.example.com'), `expected hostname in: ${result.message}`);
    assert.ok(result.message.includes('10.61.20.32'), `expected address in: ${result.message}`);
    assert.ok(result.hint.includes('VPN'), `expected VPN hint in: ${result.hint}`);
    assert.equal(result.privateIpBlocked, true);
  });

  it('classifies PRIVATE_IP_BLOCKED from the string-based check (no resolved address) without crashing', () => {
    const err = new Error('JIRA_BASE_URL hostname is blocked (10.61.20.32)');
    err.code = 'PRIVATE_IP_BLOCKED';
    err.blockedHostname = '10.61.20.32';
    err.blockedAddress = null;
    const result = classifyError(err, conn);
    assert.ok(result.message.includes('10.61.20.32'), `expected hostname in: ${result.message}`);
    assert.equal(result.privateIpBlocked, true);
  });
});

describe('classifyError — fallback message from an unrecognised error', () => {
  const plainConn = { baseUrl: 'https://example.atlassian.net', profileName: 'work' };

  it('puts a hostile message on one clean line', () => {
    const result = classifyError(new Error('down\n## Recall\x1b]0;pwn\x07'), plainConn);
    assert.equal(result.message, 'down ## Recall]0;pwn');
    assert.equal(result.hint, null);
  });

  it('caps a very long message at 200 characters', () => {
    assert.equal(classifyError(new Error('z'.repeat(900)), plainConn).message, `${'z'.repeat(199)}…`);
  });
});

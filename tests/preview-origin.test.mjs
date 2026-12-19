import assert from 'node:assert/strict';
import test from 'node:test';
import { configuredOrigin, isAllowedOrigin, withSecurityHeaders } from '../worker/security.ts';

const internalUrl = new URL('http://127.0.0.1:3000/api/rooms');
const publicUrl = configuredOrigin('https://studio.example/');

test('the configured HTTPS preview works behind an HTTP reverse proxy', () => {
  const request = new Request(internalUrl, { headers: { Origin: publicUrl.origin } });
  assert.equal(isAllowedOrigin(publicUrl.origin, internalUrl, publicUrl), true);
  const { headers } = withSecurityHeaders(new Response(), request, publicUrl);
  assert.equal(headers.get('Access-Control-Allow-Origin'), publicUrl.origin);
  assert.match(headers.get('Content-Security-Policy'), /\bwss:\/\/studio\.example(?=[ ;])/);
});

test('a different browser origin is rejected', () => {
  const origin = 'https://other.example';
  assert.equal(isAllowedOrigin(origin, internalUrl, publicUrl), false);
  const request = new Request(internalUrl, { headers: { Origin: origin } });
  const { headers } = withSecurityHeaders(new Response(), request, publicUrl);
  assert.equal(headers.has('Access-Control-Allow-Origin'), false);
});

test('local and deployed same-origin clients work with no preview configured', () => {
  assert.equal(isAllowedOrigin(internalUrl.origin, internalUrl), true);
  const production = new URL('https://jangamavaani.theskeletondoctorai.workers.dev');
  assert.equal(isAllowedOrigin(production.origin, production), true);
  assert.equal(isAllowedOrigin(publicUrl.origin, internalUrl), false);
});

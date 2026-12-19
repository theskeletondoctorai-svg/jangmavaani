#!/usr/bin/env node
/**
 * Zero-dependency Web Crypto VAPID P-256 keypair generator for Cloudflare Workers Web Push.
 * Usage: node scripts/generate-vapid.mjs
 */
function b64url(bytes) {
  return Buffer.from(bytes)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

const keyPair = await crypto.subtle.generateKey(
  { name: 'ECDSA', namedCurve: 'P-256' },
  true,
  ['sign', 'verify']
);

const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey));
const privJwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);
const pubB64 = b64url(rawPub);
const privJson = JSON.stringify(privJwk);

console.log('\nGenerated P-256 VAPID keypair for Jangamavaani Free Web Push.\n');
console.log('Run these 3 commands once to enable live lock-screen push notifications:\n');
console.log(`printf '%s' '${pubB64}' | npx wrangler secret put VAPID_PUBLIC_KEY`);
console.log(`printf '%s' '${privJson}' | npx wrangler secret put VAPID_PRIVATE_JWK`);
console.log(`printf '%s' 'mailto:studio@jangamavaani.local' | npx wrangler secret put VAPID_SUBJECT`);
console.log('\n(Keep VAPID_PRIVATE_JWK secret — never commit it to git.)\n');

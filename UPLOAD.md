# Jangamavaani v5 release

Extract the archive and open a terminal in the folder containing this file. The production frontend is in `dist/`. The bundled ES module Worker is `compiled/index.js`. The prebuilt configuration connects both to the room, rate limiter, user hub, D1 and Workers AI bindings.

## Deploy the compiled release

Use Node.js 24 and the Cloudflare account that owns the existing Worker and the `jangamavaani-db` database. Run these commands in order.

```sh
npx --yes wrangler@4.170.0 login
npx --yes wrangler@4.170.0 d1 migrations apply DB --remote --config wrangler.prebuilt.jsonc
npx --yes wrangler@4.170.0 deploy --config wrangler.prebuilt.jsonc
```

Wrangler uses the D1 migration ledger to apply outstanding migrations. The configured D1 ID is `b22f624e-dd3c-4b8b-a9d6-936c660fa00c`. The deployment target is `jangamavaani.theskeletondoctorai.workers.dev`. Uploading only the static assets serves the interface without its room or account services.

## Run the prebuilt release locally

```sh
npx --yes wrangler@4.170.0 d1 migrations apply DB --local --config wrangler.prebuilt.jsonc
npx --yes wrangler@4.170.0 dev --local --port 8799 --config wrangler.prebuilt.jsonc
```

Open `http://localhost:8799`. Local mode exercises the deterministic examiner fallback. Live model inference uses the account's Workers AI binding. Voice availability depends on the browser's installed voices and speech-recognition support. WebRTC connectivity across restrictive networks depends on the configured ICE servers.

## Rebuild from source

```sh
npm ci
npm run build
node --test tests/*.test.mjs
npx wrangler deploy --dry-run --outdir compiled
```

To check a locally running Worker with anonymous clients, run `node tests/local-room-smoke.mjs`. This creates a temporary room, tests chess spectators and board/timer snapshots, and verifies the room limit.


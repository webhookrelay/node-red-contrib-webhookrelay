# node-red-contrib-webhookrelay — agent & developer guide

A Node-RED node that receives webhooks (and replies to them) through
[Webhook Relay](https://webhookrelay.com) over an **outbound WebSocket** —
Node-RED needs no public IP, tunnel or agent and is never exposed to the
internet.

## Layout

| Path | Purpose |
| --- | --- |
| `webhookrelay.js` | Node runtime: registers the `webhookrelay` node type, auto-configures buckets on deploy, opens the socket, handles responses sent into the node's input |
| `webhookrelay.html` | Editor UI (config dialog, help text, node registration) |
| `lib/api.js` | Webhook Relay REST helpers: auth resolution, ensure bucket/input/output (find-or-create, never delete), respond via `PUT /v1/logs/<id>` |
| `lib/socket.js` | Minimal WebSocket client (`ws`): auth → subscribe handshake, keepalive pings, reconnect with backoff, output-name scoping |
| `test/` | `node:test` unit tests for the pure helpers — `npm test` |
| `docker/docker-compose.yml` | Local Node-RED with the node mounted for end-to-end testing |
| `.github/workflows/` | CI (`ci.yml`) and npm release via OIDC trusted publishing (`npm-publish.yml`) |

Key behaviors to preserve when changing code:

- **Back-compat**: flows deployed before 1.0.0 have no `autoConfigure`
  property — runtime treats `undefined` as *off* and keeps the exact legacy
  behavior (subscribe to buckets as-is, no filtering, no provisioning). The
  output message shape (`topic` = bucket name, `payload` = full webhook frame
  with raw string `body`) must not change.
- **Non-destructive provisioning**: everything in `lib/api.js` is
  find-or-create; nothing is ever deleted, and updates carry over fields the
  node does not manage (bucket auth, input functions/domains, output config).
- **Wire quirk**: socket events carry the misspelled `meta.bucked_id`; a
  corrected `meta.bucket_id` alias is added on delivery and both are accepted
  when responding.

## Local development with Docker

Prerequisites: Docker + Docker Compose, Node.js ≥ 18, a Webhook Relay account
and an API key or token key/secret from <https://my.webhookrelay.com/tokens>.

1. **Install dependencies** (the container mounts this repo, so `ws` must be
   present in `node_modules`):

   ```bash
   npm install
   ```

2. **Start Node-RED** (mounts the repo read-only into
   `/data/node_modules/node-red-contrib-webhookrelay`; Node-RED auto-discovers
   any package in its userDir `node_modules` with a `node-red` section):

   ```bash
   cd docker
   docker compose up -d
   ```

   Open <http://localhost:1880>.

3. **Add the node**: drag **webhook relay** (input category) into a flow,
   open it, paste your credentials (API key `sk-…` goes into the *secret*
   field with *key* left empty; a classic token fills both), keep the default
   bucket `node-red` and auto-configure enabled, wire its output to a
   **debug** node and **Deploy**.

4. **Get the public URL**: on deploy the node provisions the bucket, an input
   named `node-red` and an internal output, then logs the endpoint:

   ```bash
   docker compose logs -f | grep "send webhooks to"
   # ... bucket "node-red": send webhooks to https://<generated>.hooks.webhookrelay.com
   ```

   The same URL is on <https://my.webhookrelay.com/buckets>. The node status
   turns green (“connected”) once subscribed.

5. **Send a test webhook** and watch it appear in the debug sidebar:

   ```bash
   curl -X POST https://<generated>.hooks.webhookrelay.com \
     -H 'content-type: application/json' -d '{"msg":"hello Node-RED"}'
   ```

6. **Test responses** (optional): set the node's *Response* to *From flow*,
   wire a function node from the output back into the node's input returning
   `{ meta: msg.payload.meta, status: 200, body: "...", headers: {...} }`,
   redeploy, and the curl above returns that response. There is a ready-made
   flow in `examples/receive-and-respond.json` (Import → Examples).

After changing node code: `docker compose restart` (Node-RED only reads node
files at startup). Editor-only changes to `webhookrelay.html` also need a
browser refresh.

Reset everything (flows, credentials, the throwaway admin setup):

```bash
cd docker
docker compose down -v
```

## Tests

```bash
npm test        # node:test unit tests for lib/ (no network access needed)
```

CI (`.github/workflows/ci.yml`) runs the tests on Node 18/20/22 plus
`npm pack --dry-run` on every push/PR.

## Releasing

1. Bump `version` in `package.json` (keep it matching the tag), commit.
2. Tag and create a GitHub release, e.g. `v1.0.1` — publishing the release
   triggers `.github/workflows/npm-publish.yml`.
3. The workflow pins the package version to the tag and publishes to npm via
   **OIDC trusted publishing** (environment `npm-publish`, no NPM_TOKEN, with
   provenance). It can also be run manually via *workflow dispatch*.

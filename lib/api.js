/**
 * Minimal Webhook Relay REST API helpers used by the Node-RED node to
 * auto-configure buckets and to send responses back to webhook callers.
 * Uses the runtime's global fetch (Node.js >= 18).
 */

'use strict';

const DEFAULT_BASE_URL = 'https://my.webhookrelay.com';

/**
 * Name used for the input and the internal output the node provisions on a
 * bucket. The output is what the WebSocket subscription scopes to.
 */
const RESOURCE_NAME = 'node-red';

/**
 * The constant "key" the WebSocket server expects when authenticating with a
 * single account API key (a classic access token uses a real key/secret pair).
 */
const API_KEY_SOCKET_KEY = 'whr';

/**
 * Resolve node credentials into an auth descriptor. Supports both a classic
 * access token (key + secret) and a single account API key ("sk-…") pasted
 * into either field. Returns null when nothing usable is configured.
 */
function resolveAuth(credentials) {
    const key = (credentials.key || '').trim();
    const secret = (credentials.secret || '').trim();
    if (key && secret) return { type: 'token', key, secret };
    if (!key && secret) return { type: 'apikey', key: API_KEY_SOCKET_KEY, secret };
    if (key.startsWith('sk-') && !secret) return { type: 'apikey', key: API_KEY_SOCKET_KEY, secret: key };
    return null;
}

/** Authorization header for REST requests: Bearer for API keys, Basic for token pairs. */
function authHeader(auth) {
    if (auth.type === 'apikey') return `Bearer ${auth.secret}`;
    return 'Basic ' + Buffer.from(`${auth.key}:${auth.secret}`).toString('base64');
}

async function apiRequest(cfg, method, path, body) {
    const res = await fetch(cfg.baseUrl + path, {
        method,
        headers: {
            Authorization: authHeader(cfg.auth),
            'Content-Type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) {
        throw new Error(`Webhook Relay API ${method} ${path} failed (${res.status}): ${text.slice(0, 300)}`);
    }
    if (!text) return null;
    try {
        return JSON.parse(text);
    } catch (err) {
        return text;
    }
}

/**
 * The public URL a provider sends webhooks to for a given input. The server
 * assigns each input a domain (e.g. `<slug>.hooks.webhookrelay.com`, or one
 * the user reserved) in `custom_domain`; without one the always-valid API path
 * form `<baseUrl>/v1/webhooks/<id>` applies.
 */
function inputEndpointUrl(baseUrl, input) {
    if (input.custom_domain) {
        return `https://${input.custom_domain}${input.path_prefix || ''}`;
    }
    return `${baseUrl.replace(/\/+$/, '')}/v1/webhooks/${input.id}`;
}

/**
 * Find a bucket by account-unique name (or ID), or create it with streaming
 * enabled. Streaming MUST be on for events to arrive over the WebSocket — a
 * bucket created in the dashboard may have it off, which silently breaks
 * delivery. A bucket PUT is a full replace, so enabling streaming on an
 * existing bucket carries its other fields (auth, description) over.
 */
async function ensureBucket(cfg, name) {
    const buckets = (await apiRequest(cfg, 'GET', '/v1/buckets')) || [];
    const existing = buckets.find((b) => b.name === name || b.id === name);
    if (!existing) {
        return apiRequest(cfg, 'POST', '/v1/buckets', { name, stream: true });
    }
    if (existing.stream === false) {
        await apiRequest(cfg, 'PUT', `/v1/buckets/${existing.id}`, {
            name: existing.name,
            description: existing.description || '',
            auth: existing.auth,
            ephemeral: !!existing.ephemeral,
            stream: true,
        });
        existing.stream = true;
    }
    return existing;
}

/**
 * Find-or-create the HTTP input named `node-red` in a bucket and keep its
 * sender-facing response in sync. Reuses the existing input so its public URL
 * stays stable across redeploys; an update carries over fields the node does
 * not manage (function, custom domain, …) because input PUT is a full replace.
 */
async function ensureInput(cfg, bucket, response) {
    const desired = {
        name: RESOURCE_NAME,
        status_code: response.statusCode,
        body: response.body || '',
        // "anyOutput" makes the input wait for the first response produced by
        // any output — which is how responses sent back through the node's
        // input port reach the caller.
        response_from_output: response.dynamic ? 'anyOutput' : '',
    };
    const existing = (bucket.inputs || []).find((i) => i.name === RESOURCE_NAME);
    if (!existing) {
        return apiRequest(cfg, 'POST', `/v1/buckets/${bucket.id}/inputs`, desired);
    }
    await apiRequest(cfg, 'PUT', `/v1/buckets/${bucket.id}/inputs/${existing.id}`, {
        description: existing.description,
        function_id: existing.function_id,
        headers: existing.headers,
        custom_domain: existing.custom_domain,
        path_prefix: existing.path_prefix,
        strip_path_prefix: existing.strip_path_prefix,
        ...desired,
    });
    return existing;
}

/**
 * Find-or-create the internal output named `node-red` in a bucket. The bucket
 * streams one event per output, so subscribing scoped to our own output keeps
 * the node isolated from any other outputs the user has. A `http://localhost`
 * destination is forced to `internal` by the server, so nothing is ever
 * HTTP-forwarded to it. An existing output is returned untouched so any
 * per-output config the user set (throttling, durability) is preserved.
 */
async function ensureOutput(cfg, bucket) {
    const existing = (bucket.outputs || []).find((o) => o.name === RESOURCE_NAME);
    if (existing) return existing;
    return apiRequest(cfg, 'POST', `/v1/buckets/${bucket.id}/outputs`, {
        name: RESOURCE_NAME,
        destination: 'http://localhost',
        internal: true,
    });
}

/**
 * Ensure bucket + input + internal output exist for `name` and return
 * `{ bucket, input, url }` where `url` is the public endpoint to give the
 * webhook provider. Idempotent and non-destructive: everything is
 * find-or-create and nothing is ever deleted.
 */
async function configureBucket(cfg, name, response) {
    const bucket = await ensureBucket(cfg, name);
    const detail = await apiRequest(cfg, 'GET', `/v1/buckets/${bucket.id}`);
    let input = await ensureInput(cfg, detail, response);
    await ensureOutput(cfg, detail);
    if (!input.custom_domain) {
        // a freshly created input gets its domain assigned server-side —
        // re-read the bucket to pick it up
        const refreshed = await apiRequest(cfg, 'GET', `/v1/buckets/${bucket.id}`);
        input = (refreshed.inputs || []).find((i) => i.id === input.id) || input;
    }
    return { bucket, input, url: inputEndpointUrl(cfg.baseUrl, input) };
}

/**
 * Build the `PUT /v1/logs/<id>` payload for responding to a webhook. The
 * response message carries `meta` (from the original webhook payload — needed
 * for the message ID), `status`, `body` and `headers`, either at the top level
 * of the msg or nested under `msg.payload`.
 */
function buildResponsePayload(msg) {
    const src = msg.meta && msg.meta.id ? msg : msg.payload && msg.payload.meta ? msg.payload : null;
    if (!src || !src.meta.id) {
        throw new Error(
            "cannot respond: message has no 'meta.id' — pass back the 'meta' object from the original webhook payload"
        );
    }
    let body = src.body === undefined || src.body === null ? '' : src.body;
    if (typeof body !== 'string') body = JSON.stringify(body);
    const headers = {};
    for (const [name, value] of Object.entries(src.headers || {})) {
        headers[name] = Array.isArray(value) ? value.map(String) : [String(value)];
    }
    return {
        id: src.meta.id,
        // the wire field on socket events is the misspelled `bucked_id`
        bucket_id: src.meta.bucket_id || src.meta.bucked_id,
        response_body: Buffer.from(body).toString('base64'),
        status_code: Number(src.status) || 200,
        response_headers: headers,
    };
}

/** Send a response for a received webhook back to the caller. */
async function respond(cfg, msg) {
    const payload = buildResponsePayload(msg);
    await apiRequest(cfg, 'PUT', `/v1/logs/${payload.id}`, payload);
    return payload;
}

module.exports = {
    DEFAULT_BASE_URL,
    RESOURCE_NAME,
    resolveAuth,
    authHeader,
    apiRequest,
    inputEndpointUrl,
    ensureBucket,
    ensureInput,
    ensureOutput,
    configureBucket,
    buildResponsePayload,
    respond,
};

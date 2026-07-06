/**
 * Minimal Webhook Relay WebSocket client.
 *
 * Handles the authenticate -> subscribe handshake, replies to the server's
 * pings, sends its own keepalive pings, and reconnects on drop until closed.
 * A fatal `unauthorized` status stops reconnection.
 *
 * Keepalive: the server pings every ~21s and we pong, but we ALSO send a
 * client-side `{action:"ping"}` every 15s. The server ignores it, but it keeps
 * the connection warm through intermediary proxies/load balancers that would
 * otherwise idle it out. Reconnect is immediate on the first drop (the server
 * tears the whole subscription down on any single write error, so fast
 * recovery matters), then backs off if the server stays unreachable.
 */

'use strict';

const WebSocket = require('ws');

/** Client keepalive ping interval (ms). Server pings every ~21s independently. */
const PING_INTERVAL_MS = 15000;
/** Cap on the reconnect backoff (ms) when the server stays unreachable. */
const MAX_RECONNECT_DELAY_MS = 15000;

/** Derive the `wss://…/v1/socket` URL from the REST base URL. */
function socketUrlFromBase(baseUrl) {
    return baseUrl.replace(/\/+$/, '').replace(/^http/, 'ws') + '/v1/socket';
}

function toError(value) {
    if (value instanceof Error) return value;
    return new Error(typeof value === 'string' ? value : 'WebSocket error');
}

/**
 * A live WebSocket subscription to one or more Webhook Relay buckets.
 *
 * Options:
 *   baseUrl     REST base URL, e.g. https://my.webhookrelay.com — the socket
 *               URL is derived from it.
 *   auth        { key, secret }
 *   buckets     bucket IDs or account-unique names to subscribe to
 *   outputNames when set (array), only deliver events whose `meta.output_name`
 *               is in the list. A bucket with N outputs streams one event PER
 *               output, so this scopes delivery to "just our own" output
 *               (plus '' for buckets without any outputs). Leave unset to
 *               receive every event.
 *   onWebhook   (event) => void — full parsed webhook frame
 *   onStatus    (status, message) => void — 'authenticated' | 'subscribed' |
 *               'unauthorized' | 'disconnected'
 *   onError     (err) => void
 *
 * Call start() to connect and close() to disconnect permanently.
 */
class WebhookRelaySocket {
    constructor(opts) {
        this.opts = opts;
        this.ws = null;
        this.closed = false;
        this.reconnectTimer = null;
        this.pingTimer = null;
        this.reconnectAttempts = 0;
    }

    start() {
        this._connect();
    }

    close() {
        this.closed = true;
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        this._teardown(1000, 'client closed');
    }

    _connect() {
        if (this.closed) return;

        let ws;
        try {
            ws = new WebSocket(socketUrlFromBase(this.opts.baseUrl));
        } catch (err) {
            this._emitError(err);
            return; // cannot construct a socket — a config problem, don't retry
        }
        this.ws = ws;

        ws.on('open', () => {
            this._send({ action: 'auth', key: this.opts.auth.key, secret: this.opts.auth.secret });
        });
        ws.on('message', (data) => this._handle(data));
        ws.on('error', (err) => this._emitError(err));
        ws.on('close', () => {
            this._stopPing();
            this.ws = null;
            if (!this.closed) {
                this._emitStatus('disconnected');
                this._scheduleReconnect();
            }
        });
    }

    _handle(data) {
        let msg;
        try {
            msg = JSON.parse(typeof data === 'string' ? data : data.toString());
        } catch (err) {
            return; // ignore non-JSON frames
        }

        if (msg.type === 'webhook') {
            const meta = msg.meta || {};
            msg.meta = meta;
            // A bucket streams one event per internal output; scope to just ours.
            if (this.opts.outputNames && !this.opts.outputNames.includes(meta.output_name || '')) {
                return;
            }
            // The wire field is the misspelled `bucked_id`; expose a corrected alias.
            if (meta.bucket_id === undefined && meta.bucked_id !== undefined) {
                meta.bucket_id = meta.bucked_id;
            }
            this.opts.onWebhook(msg);
            return;
        }

        if (msg.type === 'status') {
            switch (msg.status) {
                case 'authenticated':
                    // Healthy connection re-established — reset backoff and (re)start
                    // our keepalive. Client pings are only valid once authenticated.
                    this.reconnectAttempts = 0;
                    this._send({ action: 'subscribe', buckets: this.opts.buckets });
                    this._startPing();
                    this._emitStatus('authenticated', msg.message);
                    break;
                case 'subscribed':
                    this._emitStatus('subscribed', msg.message);
                    break;
                case 'ping':
                    this._send({ action: 'pong' });
                    break;
                case 'unauthorized':
                    this.closed = true; // fatal — bad credentials won't fix on reconnect
                    this._emitStatus('unauthorized', msg.message);
                    this._teardown(4001, 'unauthorized');
                    break;
                default:
                    break;
            }
        }
    }

    _scheduleReconnect() {
        if (this.closed || this.reconnectTimer) return;
        const attempt = this.reconnectAttempts++;
        // Reconnect immediately on the first drop after a healthy connection; if
        // reconnects keep failing (server unreachable), back off exponentially up
        // to a cap. The counter is reset to 0 the moment we re-authenticate.
        const delay = attempt === 0 ? 0 : Math.min(1000 * 2 ** (attempt - 1), MAX_RECONNECT_DELAY_MS);
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this._connect();
        }, delay);
    }

    _startPing() {
        this._stopPing();
        this.pingTimer = setInterval(() => {
            this._send({ action: 'ping' });
        }, PING_INTERVAL_MS);
    }

    _stopPing() {
        if (this.pingTimer) {
            clearInterval(this.pingTimer);
            this.pingTimer = null;
        }
    }

    _send(payload) {
        try {
            if (this.ws && this.ws.readyState === WebSocket.OPEN) {
                this.ws.send(JSON.stringify(payload));
            }
        } catch (err) {
            this._emitError(err);
        }
    }

    _emitStatus(status, message) {
        if (this.opts.onStatus) this.opts.onStatus(status, message);
    }

    _emitError(err) {
        if (this.opts.onError) this.opts.onError(toError(err));
    }

    _teardown(code, reason) {
        this._stopPing();
        const ws = this.ws;
        this.ws = null;
        if (!ws) return;
        ws.removeAllListeners();
        // without listeners a late error would crash the process
        ws.on('error', () => {});
        try {
            ws.close(code, reason);
        } catch (err) {
            // ignore
        }
    }
}

module.exports = { WebhookRelaySocket, socketUrlFromBase };

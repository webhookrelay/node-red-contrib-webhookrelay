/**
 * Webhook Relay node for Node-RED.
 *
 * Receives webhooks over an outbound WebSocket — Node-RED needs no public IP,
 * tunnel or agent and is never exposed to the internet. With auto-configuration
 * enabled the node provisions everything it needs in Webhook Relay on deploy:
 * the bucket (with streaming on), a public input endpoint (with the configured
 * response) and an internal output the subscription is scoped to. Everything
 * is find-or-create and nothing is ever deleted.
 *
 * Nodes deployed before auto-configuration existed (< 1.0.0) have no
 * `autoConfigure` property and keep their exact legacy behaviour: subscribe to
 * the configured buckets as-is, no filtering, no provisioning.
 */

module.exports = function (RED) {
    'use strict';

    const api = require('./lib/api');
    const { WebhookRelaySocket } = require('./lib/socket');

    function WebhookRelayNode(n) {
        RED.nodes.createNode(this, n);
        const node = this;

        const autoConfigure = n.autoConfigure === undefined ? false : !!n.autoConfigure;
        const bucketNames = (n.buckets || '')
            .split(',')
            .map((name) => name.trim())
            .filter(Boolean);
        if (autoConfigure && bucketNames.length === 0) bucketNames.push(api.RESOURCE_NAME);

        const cfg = {
            baseUrl: (n.apiUrl || api.DEFAULT_BASE_URL).trim().replace(/\/+$/, ''),
            auth: api.resolveAuth(node.credentials || {}),
        };
        if (!cfg.auth) {
            node.status({ fill: 'red', shape: 'ring', text: 'missing credentials' });
            node.error(
                'No Webhook Relay credentials set. Add a token key & secret (or an API key) from https://my.webhookrelay.com/tokens'
            );
            return;
        }

        let socket = null;
        let closed = false;
        node.status({ fill: 'grey', shape: 'ring', text: 'connecting' });

        async function start() {
            let buckets = bucketNames;
            let outputNames;

            if (autoConfigure) {
                const response = {
                    statusCode: parseInt(n.responseCode, 10) || 200,
                    body: n.responseBody || '',
                    dynamic: n.responseMode === 'dynamic',
                };
                try {
                    const configured = [];
                    for (const name of bucketNames) {
                        configured.push(await api.configureBucket(cfg, name, response));
                    }
                    // subscribe by ID, scoped to our own output ('' covers buckets
                    // that stream without any outputs)
                    buckets = configured.map((c) => c.bucket.id);
                    outputNames = ['', api.RESOURCE_NAME];
                    for (const c of configured) {
                        node.log(`bucket "${c.bucket.name}": send webhooks to ${c.url}`);
                    }
                } catch (err) {
                    node.warn(
                        `Webhook Relay auto-configuration failed: ${err.message} — subscribing to bucket(s) without configuring them`
                    );
                }
            }

            if (closed) return;
            socket = new WebhookRelaySocket({
                baseUrl: cfg.baseUrl,
                auth: cfg.auth,
                buckets,
                outputNames,
                onWebhook(event) {
                    node.send({ topic: event.meta.bucket_name, payload: event });
                },
                onStatus(status, message) {
                    switch (status) {
                        case 'subscribed':
                            node.status({ fill: 'green', shape: 'dot', text: 'connected' });
                            break;
                        case 'disconnected':
                            node.status({ fill: 'yellow', shape: 'ring', text: 'reconnecting' });
                            break;
                        case 'unauthorized':
                            node.status({ fill: 'red', shape: 'ring', text: 'unauthorized' });
                            node.error(`Webhook Relay authentication failed: ${message || 'unauthorized'}`);
                            break;
                        default:
                            break;
                    }
                },
                onError(err) {
                    node.warn(`websocket error: ${err.message}`);
                },
            });
            socket.start();
        }

        start().catch((err) => {
            node.status({ fill: 'red', shape: 'ring', text: 'error' });
            node.error(`failed to start: ${err.message}`);
        });

        // Messages sent into the node are responses to previously received
        // webhooks: { meta, status, body, headers } (top-level or in payload).
        node.on('input', function (msg, send, done) {
            api.respond(cfg, msg)
                .then((payload) => {
                    node.log(`responded to webhook '${payload.id}' with status ${payload.status_code}`);
                    if (done) done();
                })
                .catch((err) => {
                    if (done) done(err);
                    else node.error(err, msg);
                });
        });

        node.on('close', function (done) {
            closed = true;
            if (socket) socket.close();
            done();
        });
    }

    RED.nodes.registerType('webhookrelay', WebhookRelayNode, {
        credentials: {
            key: { type: 'password' },
            secret: { type: 'password' },
        },
    });
};

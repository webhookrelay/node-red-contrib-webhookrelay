'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { WebhookRelaySocket, socketUrlFromBase } = require('../lib/socket');

function collectingSocket(opts = {}) {
    const seen = { webhooks: [], statuses: [] };
    const socket = new WebhookRelaySocket({
        baseUrl: 'https://my.webhookrelay.com',
        auth: { key: 'k', secret: 's' },
        buckets: ['b-1'],
        onWebhook: (event) => seen.webhooks.push(event),
        onStatus: (status, message) => seen.statuses.push({ status, message }),
        ...opts,
    });
    return { socket, seen };
}

test('socketUrlFromBase derives the wss URL', () => {
    assert.strictEqual(socketUrlFromBase('https://my.webhookrelay.com/'), 'wss://my.webhookrelay.com/v1/socket');
    assert.strictEqual(socketUrlFromBase('http://localhost:9300'), 'ws://localhost:9300/v1/socket');
});

test('webhook frames are delivered with a bucket_id alias', () => {
    const { socket, seen } = collectingSocket();
    socket._handle(
        JSON.stringify({
            type: 'webhook',
            meta: { id: 'log-1', bucked_id: 'b-1', bucket_name: 'node-red', output_name: '' },
            body: '{}',
            method: 'POST',
        })
    );
    assert.strictEqual(seen.webhooks.length, 1);
    assert.strictEqual(seen.webhooks[0].meta.bucket_id, 'b-1');
});

test('outputNames scopes delivery to our own output (and no-output buckets)', () => {
    const { socket, seen } = collectingSocket({ outputNames: ['', 'node-red'] });
    const frame = (outputName) =>
        JSON.stringify({ type: 'webhook', meta: { id: 'x', output_name: outputName } });
    socket._handle(frame('node-red'));
    socket._handle(frame(''));
    socket._handle(frame('some-other-output'));
    assert.strictEqual(seen.webhooks.length, 2);
});

test('without outputNames every webhook frame is delivered', () => {
    const { socket, seen } = collectingSocket();
    socket._handle(JSON.stringify({ type: 'webhook', meta: { id: 'x', output_name: 'anything' } }));
    assert.strictEqual(seen.webhooks.length, 1);
});

test('unauthorized status is fatal and stops reconnection', () => {
    const { socket, seen } = collectingSocket();
    socket._handle(JSON.stringify({ type: 'status', status: 'unauthorized', message: 'bad key' }));
    assert.deepStrictEqual(seen.statuses, [{ status: 'unauthorized', message: 'bad key' }]);
    assert.strictEqual(socket.closed, true);
});

test('non-JSON and unknown frames are ignored', () => {
    const { socket, seen } = collectingSocket();
    socket._handle('not json');
    socket._handle(JSON.stringify({ type: 'status', status: 'something-new' }));
    assert.strictEqual(seen.webhooks.length, 0);
});

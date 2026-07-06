'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const api = require('../lib/api');

test('resolveAuth: token key/secret pair', () => {
    const auth = api.resolveAuth({ key: 'abc', secret: 'def' });
    assert.deepStrictEqual(auth, { type: 'token', key: 'abc', secret: 'def' });
    assert.strictEqual(api.authHeader(auth), 'Basic ' + Buffer.from('abc:def').toString('base64'));
});

test('resolveAuth: API key pasted into the secret field', () => {
    const auth = api.resolveAuth({ key: '', secret: 'sk-12345' });
    assert.deepStrictEqual(auth, { type: 'apikey', key: 'whr', secret: 'sk-12345' });
    assert.strictEqual(api.authHeader(auth), 'Bearer sk-12345');
});

test('resolveAuth: API key pasted into the key field', () => {
    const auth = api.resolveAuth({ key: 'sk-12345', secret: '' });
    assert.deepStrictEqual(auth, { type: 'apikey', key: 'whr', secret: 'sk-12345' });
});

test('resolveAuth: trims whitespace and rejects empty credentials', () => {
    assert.deepStrictEqual(api.resolveAuth({ key: ' abc ', secret: ' def ' }), {
        type: 'token',
        key: 'abc',
        secret: 'def',
    });
    assert.strictEqual(api.resolveAuth({}), null);
    assert.strictEqual(api.resolveAuth({ key: 'not-an-api-key', secret: '' }), null);
});

test('inputEndpointUrl: uses the server-assigned input domain when present', () => {
    assert.strictEqual(
        api.inputEndpointUrl('https://my.webhookrelay.com', {
            id: 'abc-123',
            custom_domain: 'slug.hooks.webhookrelay.com',
        }),
        'https://slug.hooks.webhookrelay.com'
    );
    assert.strictEqual(
        api.inputEndpointUrl('https://my.webhookrelay.com', {
            id: 'abc-123',
            custom_domain: 'hooks.example.com',
            path_prefix: '/github',
        }),
        'https://hooks.example.com/github'
    );
});

test('inputEndpointUrl: falls back to the API path form without a domain', () => {
    assert.strictEqual(
        api.inputEndpointUrl('https://relay.example.com', { id: 'abc-123' }),
        'https://relay.example.com/v1/webhooks/abc-123'
    );
});

test('buildResponsePayload: top-level response message', () => {
    const payload = api.buildResponsePayload({
        meta: { id: 'log-1', bucket_id: 'b-1' },
        status: 201,
        body: 'hello',
        headers: { 'content-type': 'text/plain' },
    });
    assert.deepStrictEqual(payload, {
        id: 'log-1',
        bucket_id: 'b-1',
        response_body: Buffer.from('hello').toString('base64'),
        status_code: 201,
        response_headers: { 'content-type': ['text/plain'] },
    });
});

test('buildResponsePayload: falls back to msg.payload and aliases bucked_id', () => {
    const payload = api.buildResponsePayload({
        payload: {
            meta: { id: 'log-2', bucked_id: 'b-2' },
            status: 200,
            body: { ok: true },
            headers: { 'x-multi': ['a', 'b'] },
        },
    });
    assert.strictEqual(payload.id, 'log-2');
    assert.strictEqual(payload.bucket_id, 'b-2');
    assert.strictEqual(Buffer.from(payload.response_body, 'base64').toString(), '{"ok":true}');
    assert.deepStrictEqual(payload.response_headers, { 'x-multi': ['a', 'b'] });
});

test('buildResponsePayload: defaults status to 200 and body to empty', () => {
    const payload = api.buildResponsePayload({ meta: { id: 'log-3' } });
    assert.strictEqual(payload.status_code, 200);
    assert.strictEqual(payload.response_body, '');
});

test('buildResponsePayload: rejects messages without meta.id', () => {
    assert.throws(() => api.buildResponsePayload({}), /meta\.id/);
    assert.throws(() => api.buildResponsePayload({ meta: { id: '' } }), /meta\.id/);
});

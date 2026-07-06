<p align="center">
    <a href="https://webhookrelay.com" rel="noopener" target="_blank"><img width="100" src="https://webhookrelay.com/images/sat_logo.png"></a>
</p>

[![CI](https://github.com/webhookrelay/node-red-contrib-webhookrelay/actions/workflows/ci.yml/badge.svg)](https://github.com/webhookrelay/node-red-contrib-webhookrelay/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/node-red-contrib-webhookrelay.svg)](https://www.npmjs.com/package/node-red-contrib-webhookrelay)

# node-red-contrib-webhookrelay

Receive webhooks (and reply to them) in Node-RED **without exposing it to the
internet**. Webhooks are received on a public [Webhook Relay](https://webhookrelay.com)
endpoint and streamed to Node-RED over an outbound WebSocket — no public IP,
no NAT/firewall configuration, no tunnel and no agent to run.

## What problem does it solve?

Node-RED is great at receiving and processing events but is not considered
safe to expose to the internet directly (more info
[here](https://github.com/node-red/cookbook.nodered.org/wiki/How-to-safely-expose-Node-RED-to-the-Internet)).
Exposing it would also require a public cloud instance or router NAT/firewall
changes. This node avoids all of that: Node-RED opens the connection itself.

## Setup

1. Get an [API key or token](https://my.webhookrelay.com/tokens) (free tier available)
2. Install the node:

   ```bash
   npm install node-red-contrib-webhookrelay
   ```

3. Drag the **webhook relay** node into a flow and open it:
   - paste your credentials — an API key (`sk-…`) goes into the **secret**
     field (leave **key** empty); a classic token pair fills both fields
   - keep the default bucket `node-red` (or name your own)
4. Wire the output to a debug node and **Deploy**.

That's it — the node **automatically configures everything in Webhook Relay**:
the bucket (with streaming enabled), a public input endpoint named `node-red`
(with your configured response) and an internal output the event stream is
scoped to. Everything is find-or-create and nothing is ever deleted, so the
public URL stays stable across redeploys.

The public endpoint URL is logged on deploy (also visible on the
[buckets page](https://my.webhookrelay.com/buckets)):

```
bucket "node-red": send webhooks to https://<generated>.hooks.webhookrelay.com
```

Point any webhook provider (GitHub, Stripe, IFTTT, a smartphone, …) at that
URL and the requests appear as messages in your flow.

## Output message

```json
{
    "topic": "node-red",
    "payload": {
        "type": "webhook",
        "meta": {
            "id": "xxxxx-xxxx-xxxx-ab1d-89a8b0505693",
            "bucket_id": "12302faf-43bd-43c4-ab1d-89a8b0505693",
            "bucket_name": "node-red",
            "input_id": "544a6fe8-83fe-4361-a264-0fd486e1665d",
            "input_name": "node-red",
            "output_name": "node-red"
        },
        "headers": {
            "Content-Type": ["application/json"]
        },
        "query": "",
        "body": "{\n\t\"msg\": \"hello Node-RED!\"\n}",
        "method": "PUT"
    }
}
```

`payload.body` is the raw request body string — parse JSON with a JSON node or
`JSON.parse()`.

## Sending responses back to the caller

By default the endpoint replies immediately with the **static** status code and
body configured on the node. To respond dynamically from your flow instead, set
the node's **Response** option to *From flow*, then send a message into the
node's input:

```javascript
return {
    meta: msg.payload.meta, // from the original webhook — carries the message ID
    status: 200,
    body: JSON.stringify({ ok: true }),
    headers: { "content-type": ["application/json"] }
};
```

A ready-made flow is available in the editor under **Import → Examples →
node-red-contrib-webhookrelay**.

## Development & testing

See [AGENTS.md](AGENTS.md) for the local Docker-based Node-RED setup, tests
and the release process.

## Alternative methods

You can also use the Webhook Relay CLI — one-way webhook forwarding:

```bash
relay forward --bucket node-red http://127.0.0.1:1880/your/http/endpoint
```

Or exposing the whole Node-RED instance through a tunnel:

```bash
relay connect http://127.0.0.1:1880
```

## Pricing — free + paid options

Webhook Relay has a free tier that is enough for a lot of integrations, and
paid plans support the project: https://webhookrelay.com/pricing/

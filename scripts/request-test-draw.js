'use strict';

// Server operator only. No Discord connection here: the running bot owns all draws.
const fs = require('node:fs');
const path = require('node:path');

function requestTestDraw(directory, channelId, messageId) {
    if (!/^\d+$/.test(channelId)) throw new Error('Specify the numeric channel ID.');
    const event = JSON.parse(fs.readFileSync(path.join(directory, channelId + '.json'), 'utf8'));
    if (event.test !== true || event.state !== 'open' || !/^\d+$/.test(event.id)) {
        throw new Error('No open test in this channel.');
    }
    const players = Object.keys(event.tickets).length;
    const required = event.awards.reduce((sum, p) => sum + p.count, 0);
    const status = { channelId, messageId: event.id, players, required };
    if (messageId === undefined) return status;
    if (event.id !== messageId || players < required) throw new Error('Message changed or insufficient participants.');
    fs.writeFileSync(path.join(directory, `test-${event.id}.request`), '', { flag: 'wx', mode: 0o600 });
    return { ...status, requested: true };
}
module.exports = { requestTestDraw };

if (require.main === module) {
    const [, , channelId, action, messageId] = process.argv;
    if (action !== undefined && (action !== '--publish' || !messageId)) {
        throw new Error('Usage: node scripts/request-test-draw.js CHANNEL_ID [--publish TEST_MESSAGE_ID]');
    }
    console.log(requestTestDraw(path.join(__dirname, '..', 'lottery-data'), channelId, messageId));
}

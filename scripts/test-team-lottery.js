'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const discord = require('discord.js');
const { createLottery } = require('../team-lottery');
const { requestTestDraw } = require('./request-test-draw');
const root = path.join(__dirname, '..');
const req = require('node:module').createRequire(path.join(root, 'index.js'));
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'shin-lottery-'));
const calls = [], errors = [];
const channel = {
    id: '1001',
    messages: { async edit(id, data) { calls.push({ id, edit: true, ...data }); } },
    async send(data) {
        const post = { id: String(10000 + calls.length), ...data };
        calls.push(post);
        return post;
    }
};
const perms = admin => ({ has: flag => admin && flag === discord.PermissionFlagsBits.ManageGuild });
const read = () => JSON.parse(fs.readFileSync(path.join(directory, '1001.json'), 'utf8'));
const idOf = (post, button = 0) => post.components[0].toJSON().components[button].custom_id;
let client, lottery;
let clock = Date.parse('2026-12-31T16:00:00Z'); // Jan 1, 01:00 JST
function boot() {
    class FakeClient extends EventEmitter { constructor() { super(); client = this; } async login() {} }
    vm.runInNewContext(fs.readFileSync(path.join(root, 'index.js'), 'utf8'), {
        require(name) {
            if (name === 'dotenv') return { config() {} };
            if (name === 'discord.js') return { ...discord, Client: FakeClient };
            if (name === './team-lottery') return { createLottery: () => {
                lottery = createLottery({ directory, pause: async () => {}, now: () => clock });
                return lottery;
            } };
            return req(name);
        },
        __dirname: root, process: { env: {} }, console, Buffer, URL,
        setInterval() { throw new Error('No background jobs allowed'); }
    });
}
async function cmd(action, admin = true) {
    await client.listeners(discord.Events.MessageCreate)[0]({
        author: { id: '99', bot: false }, member: { permissions: perms(admin) },
        content: '!宝くじ ' + action, guildId: '1000', channel, async reply(payload) { calls.push(payload); }
    });
    return calls.at(-1);
}
async function click(customId, id, user = '99', admin = true, age = 0) {
    const replies = [];
    await client.listeners(discord.Events.InteractionCreate)[0]({
        isButton: () => true, customId, guildId: '1000', user: { id: user },
        channel, message: { id, createdTimestamp: Date.now() - age }, memberPermissions: perms(admin),
        async update(data) { this.replied = true; replies.push(data); },
        async followUp(data) { replies.push(data); }, async reply(data) { replies.push(data); }
    });
    return replies.at(-1);
}
async function test() {
    boot();
    assert.match((await cmd('開催', false)).content, /サーバー管理/);
    assert.match((await cmd('開催\n１等｜1｜重複')).content, /追加の賞/);
    assert.match((await cmd('開催\n２等｜1｜重複')).content, /追加の賞/);
    assert.match((await cmd('開催\n6等｜２｜花束')).content, /追加の賞/);
    const first = await cmd('開催');
    assert.equal(read().awards.length, 5);
    assert.match((await cmd('抽選')).content, /あと20名/);
    const cancel = idOf(await cmd('中止'));
    await click(cancel, '2');
    assert.equal(read().state, 'cancelled');
    const post = await cmd('開催');
    assert.deepEqual(read().awards, [
        { name: '1等', count: 1, gift: '100万G' },
        { name: '2等', count: 2, gift: '50万G' },
        { name: '3等', count: 3, gift: '10万G' },
        { name: '4等', count: 4, gift: '5万G' },
        { name: '5等', count: 10, gift: '1万G' }
    ]);
    assert.match(post.embeds[0].toJSON().fields[0].name, /計20名/);
    assert.match((await cmd('開催')).content, /開催中/);
    await click(idOf(first), first.id, '123');
    assert.deepEqual(read().tickets, {});
    const join = idOf(post);
    assert.match((await click(idOf(post, 1), post.id)).content, /参加していません/);
    const ticket = await click(join, post.id, '1', false);
    assert.equal(ticket.flags, discord.MessageFlags.Ephemeral);
    assert.match(ticket.content, /\d{4} 番/);
    assert.match((await cmd('抽選')).content, /あと19名/);
    const original = read().tickets;
    const repeats = await Promise.all(Array.from({length: 32}, () => click(join, post.id, '1', false)));
    assert.ok(repeats.every(r => r.content.includes('参加済み') && r.flags === discord.MessageFlags.Ephemeral));
    assert.deepEqual(read().tickets, original);
    boot();
    assert.match((await click(join, post.id, '1', false)).content, /参加済み/);
    assert.deepEqual(read().tickets, original);
    for (let n = 2; n <= 19; n++) await click(join, post.id, String(n), false);
    assert.match((await cmd('抽選')).content, /あと1名/);
    const last = await Promise.all(['20','21','22'].map(id => click(join, post.id, id, false)));
    assert.match(last[0].content, /100%/);
    assert.ok(last.slice(1).every(r => r.content.includes('受付は終了')));
    assert.match(calls.at(-1).embeds[0].toJSON().title, /受付終了/);
    assert.equal(idOf(calls.at(-1)), 'lottery:status');
    boot();
    assert.match((await click(join, post.id, '1', false)).content, /参加済み/);
    assert.match((await click(join, post.id, '21', false)).content, /受付は終了/);
    assert.match(idOf(await cmd('抽選')), /^lottery:draw:/);
    assert.match((await click(idOf(post, 1), post.id)).content, /100%.*\n1等 5% ／ 2等 10% ／ 3等 15% ／ 4等 20% ／ 5等 50%/);
    assert.equal(Object.keys(read().tickets).length, 20);
    assert.equal(new Set(Object.values(read().tickets)).size, 20);
    const draw = idOf(await cmd('抽選'));
    await click(draw, '3', '98');
    await click(draw, '3', '99', false);
    await click(draw, '3', '99', true, 91000);
    assert.equal(read().state, 'open');
    const send = channel.send;
    let sent = 0;
    channel.send = async data => {
        if (++sent === 2) throw new Error('simulated interruption');
        return send(data);
    };
    const originalError = console.error;
    console.error = (...args) => errors.push(args);
    try { await Promise.all([click(draw, '3'), click(draw, '3')]); }
    finally { console.error = originalError; channel.send = send; }
    const saved = read();
    assert.equal(errors.length, 1);
    assert.equal(saved.posted, 1);
    assert.equal(saved.state, 'drawing');
    assert.deepEqual(saved.awards.map(p => p.winners.length), [1, 2, 3, 4, 10]);
    const winners = saved.awards.flatMap(p => p.winners);
    assert.equal(new Set(winners.map(w => w[0])).size, 20);
    for (const [user, n] of winners) assert.equal(saved.tickets[user], n);
    boot();
    await click(idOf(await cmd('抽選')), '4');
    assert.equal(read().state, 'done');
    assert.deepEqual(read().awards, saved.awards);
    const results = calls.filter(c => c.nonce).map(c => c.embeds[0].toJSON());
    assert.deepEqual(results.map(e => e.title.split(' ')[1].slice(0, 2)), ['5等', '4等', '3等', '2等', '1等']);
    assert.deepEqual(results.map(e => e.fields[0].value), ['1万G', '5万G', '10万G', '50万G', '100万G']);
    assert.equal(calls.at(-1).embeds[0].toJSON().fields.length, 5);
    assert.match((await click(join, post.id, '500')).content, /締め切り/);
    assert.match((await cmd('抽選')).content, /受付中の回がありません/);
    await scheduledTest();
    console.log('team lottery passed: 20 seats, 32 duplicate clicks, racing last seat, five awards, restart and recovery');
}
async function scheduledTest() {
    const gateway = { channels: { fetch: async id => { assert.equal(id, channel.id); return channel; } } };
    const tick = () => lottery.runDue(gateway);
    const announcements = () => calls.filter(c => c.nonce);
    calls.length = 0;
    assert.match((await cmd('開催 2/30 15:00')).content, /存在しない/);
    assert.match((await cmd('開催 1/1 00:30')).content, /未来/);
    assert.match((await cmd('開催 25:00')).content, /存在しない/);
    const early = await cmd('開催 01:01');
    assert.match(early.embeds[0].toJSON().description, /2027\/01\/01 01:01/);
    clock += 60000;
    await tick();
    assert.equal(read().state, 'open');
    assert.equal(read().deadline, null);
    assert.match(calls.at(-1).content, /あと20名/);
    for (let n = 1; n <= 20; n++) await click(idOf(early), early.id, String(n), false);
    const stale = idOf(await cmd('抽選'));
    await cmd('予約 ２０２７／１／１ １５：００');
    await click(stale, '12');
    assert.equal(read().state, 'open');
    assert.match((await cmd('抽選')).content, /自動発表/);
    assert.throws(() => requestTestDraw(directory, channel.id, early.id));
    await click(idOf(await cmd('中止')), '13');
    const post = await cmd('開催 1/1 15:00');
    const deadline = Date.parse('2027-01-01T06:00:00Z');
    assert.equal(read().deadline, deadline);
    for (let n = 1; n <= 30; n++) await click(idOf(post), post.id, String(n), false);
    assert.equal(Object.keys(read().tickets).length, 20);
    assert.match((await click(idOf(post, 1), post.id)).content, /100%.*\n1等 5% ／ 2等 10% ／ 3等 15% ／ 4等 20% ／ 5等 50%/);
    clock = deadline - 1;
    await tick();
    assert.equal(announcements().length, 0);
    boot();
    clock = deadline;
    assert.match((await click(idOf(post), post.id, '500')).content, /締め切り/);
    await Promise.all([tick(), tick()]);
    assert.equal(read().state, 'done');
    boot();
    await tick();
    assert.equal(announcements().length, 5);
    const testPost = await cmd('テスト');
    assert.match(testPost.embeds[0].toJSON().title, /テスト/);
    assert.throws(() => requestTestDraw(directory, channel.id, testPost.id));
    for (let n = 1; n <= 20; n++) await click(idOf(testPost), testPost.id, String(n), false);
    assert.match((await cmd('予約 1/2 15:00')).content, /本番のみ/);
    assert.match((await cmd('抽選')).content, /合図/);
    clock += 86400000;
    assert.equal(requestTestDraw(directory, channel.id).players, 20);
    assert.throws(() => requestTestDraw(directory, channel.id, post.id));
    await tick();
    assert.equal(announcements().length, 5);
    requestTestDraw(directory, channel.id, testPost.id);
    await tick();
    assert.equal(announcements().length, 10);
    for (const post of announcements().slice(5)) assert.match(post.embeds[0].toJSON().author.name, /賞金配布なし/);
    assert.throws(() => requestTestDraw(directory, channel.id, testPost.id));
    console.log('lottery schedule passed: JST cutoff, restart, one-shot, shortage, test signal and odds');
}
test().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
    const file = path.join(directory, '1001.json');
    if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(directory);
});

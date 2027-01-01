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
    assert.match((await cmd('抽選')).content, /参加者がいません/);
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
    assert.deepEqual(post.embeds[0].toJSON().fields[0], { name: '🎁 賞金',
        value: '1等　100万G ×1名\n2等　50万G ×2名\n3等　10万G ×3名\n4等　5万G ×4名\n5等　1万G ×10名' });
    assert.match((await cmd('開催')).content, /開催中/);
    await click(idOf(first), first.id, '123');
    assert.deepEqual(read().tickets, {});
    const join = idOf(post);
    assert.match((await click(idOf(post, 1), post.id)).content, /参加していません/);
    const ticket = await click(join, post.id, '1', false);
    assert.equal(ticket.flags, discord.MessageFlags.Ephemeral);
    assert.match(ticket.content, /^🎟️ あなたの番号：\*\*\d{4}番\*\*\n参加者：1 \/ 20人\n/);
    assert.match(ticket.content, /1等 100%/);
    const original = read().tickets;
    const repeats = await Promise.all(Array.from({length: 32}, () => click(join, post.id, '1', false)));
    assert.ok(repeats.every(r => r.content.includes('参加済み') && r.flags === discord.MessageFlags.Ephemeral));
    assert.deepEqual(read().tickets, original);
    boot();
    assert.match((await click(join, post.id, '1', false)).content, /参加済み/);
    assert.deepEqual(read().tickets, original);
    for (let n = 2; n <= 19; n++) await click(join, post.id, String(n), false);
    assert.match((await cmd('抽選')).content, /参加 19名/);
    const last = await Promise.all(['20','21','22'].map(id => click(join, post.id, id, false)));
    assert.match(last[0].content, /参加者：20 \/ 20人/);
    assert.ok(last.slice(1).every(r => r.content.includes('受付は終了')));
    assert.match(calls.at(-1).embeds[0].toJSON().title, /受付終了/);
    assert.equal(idOf(calls.at(-1)), 'lottery:status');
    boot();
    assert.match((await click(join, post.id, '1', false)).content, /参加済み/);
    assert.match((await click(join, post.id, '21', false)).content, /受付は終了/);
    assert.match(idOf(await cmd('抽選')), /^lottery:draw:/);
    assert.match((await click(idOf(post, 1), post.id)).content, /今締め切ると：1等 5% ／ 2等 10% ／ 3等 15% ／ 4等 20% ／ 5等 50%/);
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
    await repairTest();
    await sizeTest();
    await liveCountTest();
    await deliveryTest();
    await organizerTest();
    console.log('team lottery passed: 20 seats, 32 duplicate clicks, racing last seat, five awards, restart and recovery');
}
async function scheduledTest() {
    const gateway = { channels: { fetch: async id => { assert.equal(id, channel.id); return channel; } } };
    const tick = () => lottery.runDue(gateway);
    const announcements = () => calls.filter(c => c.nonce && c.embeds?.[0]?.data?.title?.includes('当選発表'));
    calls.length = 0;
    assert.match((await cmd('開催 2/30 15:00')).content, /存在しない/);
    assert.match((await cmd('開催 1/1 00:30')).content, /未来/);
    assert.match((await cmd('開催 25:00')).content, /存在しない/);
    const early = await cmd('開催 01:01');
    assert.match(early.embeds[0].toJSON().description, /2027\/01\/01 01:01/);
    clock += 60000;
    await tick();
    assert.equal(read().state, 'empty');
    assert.equal(calls.filter(c => c.content?.includes('参加者がいなかった')).length, 1);
    assert.equal(calls.at(-1).components.length, 0);
    await tick();
    const changed = await cmd('開催');
    await click(idOf(changed), changed.id, '1', false);
    const stale = idOf(await cmd('抽選'));
    const oldCancel = idOf(await cmd('中止'));
    await cmd('予約 ２０２７／１／１ １５：００');
    assert.match((await click(stale, '12')).content, /変更/);
    assert.match((await click(oldCancel, '13')).content, /変更/);
    assert.equal(read().state, 'open');
    assert.match((await cmd('抽選')).content, /自動発表/);
    assert.throws(() => requestTestDraw(directory, channel.id, changed.id));
    await click(idOf(await cmd('中止')), '13');
    const post = await cmd('開催 1/1 15:00');
    const deadline = Date.parse('2027-01-01T06:00:00Z');
    assert.equal(read().deadline, deadline);
    for (let n = 1; n <= 30; n++) await click(idOf(post), post.id, String(n), false);
    assert.equal(Object.keys(read().tickets).length, 20);
    assert.match((await click(idOf(post, 1), post.id)).content, /今締め切ると：1等 5% ／ 2等 10% ／ 3等 15% ／ 4等 20% ／ 5等 50%/);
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
    for (const post of announcements().slice(5)) assert.equal(post.embeds[0].toJSON().author.name, '【テスト】きのこ年始ジャンボ宝くじ（賞金なし）');
    assert.match(testPost.embeds[0].toJSON().title, /^【テスト】🎟️ きのこ年始ジャンボ宝くじ｜受付中$/);
    assert.throws(() => requestTestDraw(directory, channel.id, testPost.id));
    console.log('lottery schedule passed: JST cutoff, restart, one-shot, shortage, test signal and odds');
}

async function repairTest() {
    const tick = () => lottery.runDue({ channels: { fetch: async () => channel } });
    const post = await cmd('開催 1/3 17:30');
    await click(idOf(post), post.id, '44', false);
    const original = read();
    const preview = await cmd('ダミー');
    assert.equal(preview.flags, discord.MessageFlags.SuppressNotifications);
    assert.equal(preview.embeds.length, 5);
    const sample = JSON.stringify(preview.embeds);
    assert.equal((sample.match(/ダミー\d\d/g) || []).length, 20);
    assert.equal(new Set(sample.match(/\d{4}番/g)).size, 20);
    assert.ok(!sample.includes('<@'));
    assert.deepEqual(read(), original);
    const edit = channel.messages.edit, write = fs.writeFileSync, log = console.error;
    const simulated = [];
    console.error = (...args) => simulated.push(args);
    try {
        const priorEdits = calls.filter(c => c.edit).length;
        fs.writeFileSync = () => { throw Object.assign(new Error(), {code:'ENOSPC'}); };
        await cmd('予約 1/3 18:00');
        fs.writeFileSync = write;
        assert.deepEqual(read(), original);
        assert.equal(calls.filter(c => c.edit).length, priorEdits);

        channel.messages.edit = async () => { throw Object.assign(new Error(), {code: 10008}); };
        await cmd('復旧');
        const fixed = read();
        assert.notEqual(fixed.id, post.id);
        assert.deepEqual(fixed.tickets, original.tickets);
        assert.equal(fixed.deadline, original.deadline);
        assert.match((await click('lottery:join', post.id, '52')).content, /最新/);
        assert.match((await click('lottery:join', fixed.id, '44')).content, /参加済み/);

        channel.messages.edit = async () => { throw Object.assign(new Error(), {code: 500}); };
        assert.match((await cmd('予約 1/3 18:00')).content, /保存済み/);
        assert.equal(read().deadline, Date.parse('2027-01-03T09:00:00Z'));
        assert.equal(read().panelPending, true);
        channel.messages.edit = edit;
        boot();
        await tick();
        assert.ok(!read().panelPending);
        assert.match(calls.at(-1).embeds[0].toJSON().description, /18:00/);
        assert.deepEqual(read().tickets, original.tickets);
    } finally {
        channel.messages.edit = edit;
        fs.writeFileSync = write;
        console.error = log;
    }
    assert.equal(simulated.length, 2);
    clock = read().deadline;
    await tick();
    assert.equal(read().state, 'done');
    assert.deepEqual(read().awards.map(a => a.count), [1]);
    console.log('lottery recovery passed: isolated preview, deleted message, stale button, disk failure and retry');
}

async function sizeTest() {
    const tick = () => lottery.runDue({ channels: { fetch: async () => channel } });
    for (let n = 1; n <= 20; n++) {
        const post = await cmd(n === 1 ? 'テスト' : '開催');
        for (let user = 1; user <= n; user++) await click(idOf(post), post.id, String(user), false);
        if (n === 1) {
            requestTestDraw(directory, channel.id, post.id);
            await tick();
        } else if (n === 6) {
            await cmd('予約 1/3 18:01');
            clock += 60000;
            await tick();
        } else {
            await click(idOf(await cmd('抽選')), '123');
        }
        const event = read();
        assert.equal(event.state, 'done');
        const expected = [1,2,3,4,10].flatMap((k, i) => Array(k).fill(i + 1)).slice(0,n);
        assert.deepEqual(event.awards.flatMap(p => p.winners.map(() => parseInt(p.name))), expected);
        assert.equal(new Set(event.awards.flatMap(p => p.winners.map(([id]) => id))).size, n);
        for (const p of event.awards) {
            for (const [user, ticket] of p.winners) {
                const result = await click('lottery:status', event.id, user, false);
                assert.equal(result.flags, discord.MessageFlags.Ephemeral);
                assert.equal(ticket, event.tickets[user]);
                assert.ok(result.content.includes(p.name + '　' + p.gift));
                assert.equal(result.content.includes('テスト・賞金なし'), n === 1);
            }
        }
        assert.match((await click('lottery:status', event.id, '500', false)).content, /参加していません/);
    }
    console.log('all 1-20 entry counts passed: top-down allocation, unique winners, private results');
}
async function liveCountTest() {
    const post = await cmd('開催 1/4 15:00');
    const counter = message => message.embeds[0].toJSON().description.split('\n')[0];
    assert.equal(counter(post), '🎟️ 参加者：0 / 20人（残り20枠）');
    assert.equal(post.embeds[0].toJSON().description, '🎟️ 参加者：0 / 20人（残り20枠）\n📅 発表：**2027/01/04 15:00**\n\n' +
        '先着20名・無料・1人1枚（全員当選！）\nボタンを押すと4桁の番号が届きます。\n※20名未満の場合は上位賞から順に抽選');
    const start = calls.length;
    const edit = channel.messages.edit;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    channel.messages.edit = async (id, data) => {
        await gate;
        await edit(id, data);
    };
    try {
        const first = click(idOf(post), post.id, '100001', false);
        const rest = Array.from({ length: 11 }, (_, i) => click(idOf(post), post.id, String(100002 + i), false));
        assert.equal(Object.keys(read().tickets).length, 12);
        release();
        await Promise.all([first, ...rest]);
    } finally {
        release();
        channel.messages.edit = edit;
    }
    const updates = calls.slice(start);
    assert.equal(updates.length, 2);
    assert.ok(updates.every(m => m.edit && m.id === post.id));
    assert.equal(counter(updates[0]), '🎟️ 参加者：1 / 20人（残り19枠）');
    assert.match(counter(updates[1]), /12 \/ 20人.*残り8枠/);
    assert.doesNotMatch(JSON.stringify(updates[1].embeds), /<@|\d{4}番|100001/);
    assert.match(updates[1].embeds[0].toJSON().description, /15:00/);
    assert.equal(read().panelPending, undefined);
    await click(idOf(post), post.id, '100001', false);
    await click(idOf(post, 1), post.id, '100001', false);
    assert.equal(calls.length, start + 2);
    await cmd('予約 1/4 16:00');
    assert.match(counter(calls.at(-2)), /12 \/ 20人.*残り8枠/);
    const log = console.error;
    try {
        console.error = () => {};
        channel.messages.edit = async () => { throw Object.assign(new Error(), {code: 500}); };
        const response = await click(idOf(post), post.id, '100013', false);
        assert.equal(response.flags, discord.MessageFlags.Ephemeral);
        assert.equal(read().panelPending, true);
    } finally { console.error = log; channel.messages.edit = edit; }
    boot();
    await lottery.runDue({ channels: { fetch: async () => channel } });
    assert.match(counter(calls.at(-1)), /13 \/ 20人.*残り7枠/);
    assert.equal(read().panelPending, undefined);
    await click(idOf(await cmd('中止')), '4');
    const testPost = await cmd('テスト');
    assert.match(testPost.embeds[0].toJSON().description, /^🎟️ 参加者：0 \/ 20人（残り20枠）\n【テスト】賞金なし・手動発表\n\n先着20名/);
    await click(idOf(testPost), testPost.id, '100001', false);
    assert.equal(counter(calls.at(-1)), '🎟️ 参加者：1 / 20人（残り19枠）');
    await click(idOf(await cmd('中止')), '5');
    console.log('live count passed: simultaneous joins, no duplicate edits, privacy, reschedule and retry');
}
async function deliveryTest() {
    const post = await cmd('開催');
    const tick = () => lottery.runDue({ channels: { fetch: async () => channel } });
    const originalEdit = channel.messages.edit, send = channel.send, log = console.error;
    const delivered = [], simulated = [];
    try {
        console.error = (...args) => simulated.push(args);
        for (let i = 1; i < 20; i++) await click(idOf(post), post.id, String(i), false);
        channel.messages.edit = async () => { throw Object.assign(new Error(), {code: 500}); };
        await click(idOf(post), post.id, '20', false);
        assert.equal(read().panelPending, true);
        assert.match((await click(idOf(post), post.id, '21')).content, /受付は終了/);
        channel.messages.edit = originalEdit;
        boot();
        await tick();
        assert.equal(read().panelPending, undefined);
        assert.match(calls.at(-1).embeds[0].toJSON().title, /満員/);
        assert.match(calls.at(-1).embeds[0].toJSON().description, /20 \/ 20人.*満員/);
        channel.guildId = '1000';
        channel.client = { user: { id: 'bot' } };
        channel.messages.fetch = async () => delivered;
        channel.send = async data => {
            delivered.push({author: channel.client.user, embeds: data.embeds.map(e => e.toJSON())});
            if (delivered.length === 1) throw new Error('reply lost after successful send');
            return send(data);
        };
        await click(idOf(await cmd('抽選')), '123');
        assert.equal(read().pendingPost, true);
        const winners = read().awards;
        boot();
        await click(idOf(await cmd('抽選')), '124');
        assert.deepEqual(read().awards, winners);
        assert.equal(read().state, 'done');
        assert.equal(delivered.length, 5);
        assert.equal(new Set(delivered.map(m => m.embeds[0].title)).size, 5);
        assert.equal(simulated.length, 2);
    } finally {
        channel.send = send;
        channel.messages.edit = originalEdit;
        console.error = log;
    }
    console.log('delivery passed: full panel retry, lost response and no duplicate announcement');
}
async function organizerTest() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shin-organizer-'));
    const own = createLottery({ directory: dir, pause: async () => {}, now: () => clock, organizers: ['777', '888'] });
    const out = [];
    const room = { id: '2002', messages: { async edit() {} }, async send(data) { out.push(data); return { id: '20020', ...data }; } };
    const say = (author, member, action) => own.onMessage({ author: { id: author, bot: false }, member, guildId: '1000',
        channel: room, content: '!宝くじ ' + action, async reply(data) { out.push(data); } });
    const plain = roles => ({ permissions: perms(false), roles: { cache: new Map(roles.map(r => [r, {}])) } });
    try {
        await say('555', plain(['111']), '状況');
        assert.match(out.at(-1).content, /主催者登録/);
        await say('777', plain([]), '状況');
        assert.match(out.at(-1).content, /宝くじはありません/);
        await say('556', plain(['888']), '開催 1/5 15:00');
        assert.match(out.at(-1).embeds[0].toJSON().title, /きのこ年始ジャンボ宝くじ｜受付中/);
        await say('557', { permissions: perms(false), roles: ['888'] }, '中止');
        const cancel = out.at(-1).components[0].toJSON().components[0].custom_id;
        const replies = [];
        const press = (user, member) => own.onButton({ customId: cancel, guildId: '1000', user: { id: user }, channel: room,
            member, memberPermissions: perms(false), message: { id: '20021', createdTimestamp: Date.now() },
            async update(data) { this.replied = true; replies.push(data); }, async reply(data) { replies.push(data); },
            async followUp(data) { replies.push(data); } });
        await press('557', { roles: [] });
        assert.match(replies.at(-1).content, /主催者のみ/);
        await press('557', { roles: ['888'] });
        assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '2002.json'), 'utf8')).state, 'cancelled');
        // Named (non-Discord) entry renders as plain name without <@...> mention.
        await say('777', plain([]), '開催');
        const saved = JSON.parse(fs.readFileSync(path.join(dir, '2002.json'), 'utf8'));
        saved.tickets['ゆうさん'] = 1234;
        saved.tickets['555'] = 5678;
        fs.writeFileSync(path.join(dir, '2002.json'), JSON.stringify(saved));
        await say('777', plain([]), '抽選');
        const drawId = out.at(-1).components[0].toJSON().components[0].custom_id;
        await own.onButton({ customId: drawId, guildId: '1000', user: { id: '777' }, channel: room,
            member: plain([]), memberPermissions: perms(false), message: { id: '20022', createdTimestamp: Date.now() },
            async update() { this.replied = true; }, async reply() {}, async followUp() {} });
        const announced = out.filter(m => m.nonce).map(m => m.embeds[0].toJSON().description).join('\n');
        assert.match(announced, /🎟️ \*\*1234番\*\*　ゆうさん/);
        assert.doesNotMatch(announced, /<@ゆうさん>/);
        assert.match(announced, /🎟️ \*\*5678番\*\*　<@555>/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    console.log('organizer passed: listed user and role IDs can operate, others cannot');
}
test().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
    const file = path.join(directory, '1001.json');
    if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(directory);
});

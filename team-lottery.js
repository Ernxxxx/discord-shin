'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomInt } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags,
    PermissionFlagsBits, escapeMarkdown } = require('discord.js');

const prefix = /^[!！]宝くじ(?:\s+|$)/u;
const noMentions = { parse: [], repliedUser: false };
const NAME = 'きのこ年始ジャンボ宝くじ';
const help = [
    `🎟️ **${NAME}**　` + '先着20名・無料・1人1枚（全員当選！）',
    '1等 100万G×1 ／ 2等 50万G×2 ／ 3等 10万G×3 ／ 4等 5万G×4 ／ 5等 1万G×10',
    '**主催者用**（サーバー管理権限または主催者登録・同じチャンネルで操作）',
    '`!宝くじ 開催 1/1 15:00`　募集開始・指定日時に自動発表（日本時間）',
    '`!宝くじ テスト`　テスト募集（賞金なし・手動発表）',
    '`!宝くじ 予約 1/1 15:00`　発表日時を変更',
    '`!宝くじ 状況`　参加状況を確認',
    '`!宝くじ 抽選`　締め切って発表',
    '`!宝くじ 中止`　受付中の回を中止',
    '`!宝くじ 復旧`　募集投稿を再掲（参加記録は保持）',
    '`!宝くじ ダミー`　架空の20名で発表例を表示'
].join('\n');

class Rule extends Error {}

const jst = 9 * 3600000;
function parseDeadline(input, now) {
    const match = /^(?:(?:(\d{4})[/-])?(\d{1,2})[/-](\d{1,2})\s+)?(\d{1,2}):(\d{2})$/.exec(input.normalize('NFKC'));
    if (!match) throw new Rule('日本時間で「1/1 15:00」または「2027/1/1 15:00」のように指定してください。');
    const today = new Date(now + jst);
    const [, y = today.getUTCFullYear(), m = today.getUTCMonth() + 1, d = today.getUTCDate(), h, min] = match;
    const local = new Date(Date.UTC(+y, m - 1, +d, +h, +min));
    if (local.getUTCFullYear() !== +y || local.getUTCMonth() !== m - 1 || local.getUTCDate() !== +d ||
        local.getUTCHours() !== +h || local.getUTCMinutes() !== +min) throw new Rule('存在しない日時です。');
    const deadline = local.getTime() - jst;
    if (deadline <= now) throw new Rule('発表には未来の日時を指定してください。年の省略時は今年、日付の省略時は本日です。');
    return deadline;
}

const when = t => new Date(t + jst).toISOString().slice(0, 16).replace('T', ' ').replaceAll('-', '/');
function timing(event) {
    if (event.test) return '【テスト】賞金なし・手動発表';
    return event.deadline ? `📅 発表：**${when(event.deadline)}**` : '📅 発表：主催者が実施';
}

function prizes(lines) {
    if (lines.some(s => s.trim())) throw new Rule('先着20名分の賞が設定済みです。追加の賞は指定できません。');
    return [
        { name: '1等', count: 1, gift: '100万G' },
        { name: '2等', count: 2, gift: '50万G' },
        { name: '3等', count: 3, gift: '10万G' },
        { name: '4等', count: 4, gift: '5万G' },
        { name: '5等', count: 10, gift: '1万G' }
    ];
}

const slots = list => list.reduce((n, p) => n + p.count, 0);
const count = event => Object.keys(event.tickets).length;
const full = event => event.limit && count(event) >= event.limit;
const stateLabel = event => event.state === 'open' && full(event) ? '満員・受付終了' : states[event.state];
const number = n => String(n).padStart(4, '0');
const label = p => `${escapeMarkdown(p.name)}　${escapeMarkdown(p.gift)} ×${p.count}名`;
const winners = (p, demo = false) => p.winners.map(([user, n]) =>
    `🎟️ **${number(n)}番**　${demo || !/^\d+$/.test(user) ? escapeMarkdown(user) : `<@${user}>`}`).join('\n');
const states = { open: '受付中', drawing: '発表中', done: '当選結果', cancelled: '中止', empty: '参加者なし・終了' };

function allocation(awards, size) {
    const result = [];
    for (const award of awards) {
        if (!size) break;
        const count = Math.min(size, award.count);
        result.push({ ...award, count });
        size -= count;
    }
    return result;
}

function newNumber(tickets) {
    const used = new Set(Object.values(tickets));
    let n;
    do { n = randomInt(1, 10000); } while (used.has(n));
    return n;
}

function odds(event) {
    const n = count(event);
    if (!n) return '';
    const rate = k => Number((100 * k / n).toFixed(2)) + '%';
    return '今締め切ると：' + allocation(event.awards, n).map(p => `${escapeMarkdown(p.name)} ${rate(p.count)}`).join(' ／ ');
}

function button(id, text, style = ButtonStyle.Secondary) {
    return new ButtonBuilder().setCustomId('lottery:' + id).setLabel(text).setStyle(style);
}

function panel(event) {
    const { state, awards } = event;
    const embed = new EmbedBuilder().setTitle(`${event.test ? '【テスト】' : ''}🎟️ ${NAME}｜${stateLabel(event)}`)
        .setColor(state === 'done' ? 0xffb632 : 0x5865f2);
    const buttons = [];
    if (state === 'open') {
        const intro = full(event) ? '満員のため締め切りました。発表をお待ちください。'
            : '先着20名・無料・1人1枚（全員当選！）\nボタンを押すと4桁の番号が届きます。\n※20名未満の場合は上位賞から順に抽選';
        const limit = event.limit || slots(awards);
        const joined = count(event);
        const seats = joined < limit ? `残り${limit - joined}枠` : '満員';
        const counter = `🎟️ 参加者：${joined} / ${limit}人（${seats}）`;
        embed.setDescription(`${counter}\n${timing(event)}\n\n${intro}`)
            .setFooter({ text: '結果はこのチャンネルで発表します' });
        embed.addFields({ name: '🎁 賞金', value: awards.map(label).join('\n') });
        if (!full(event)) buttons.push(button('join', '🎟️ くじを引く', ButtonStyle.Primary));
    } else if (state === 'empty') {
        embed.setDescription('参加者がいなかったため終了しました。');
    } else if (state === 'cancelled') {
        embed.setDescription('この回は中止しました。');
    } else {
        const thanks = event.test ? 'テストのため賞金はありません。' : 'おめでとうございます！ 賞金は主催者からお渡しします。';
        embed.setDescription(`参加 ${count(event)}名（全員当選）\n` + (state === 'done' ? thanks : 'まもなく発表します！'));
        if (state === 'done') {
            for (const p of awards) embed.addFields({ name: label(p), value: winners(p) });
        }
    }
    if (state === 'done') buttons.push(button('status', '自分の結果を確認'));
    if (state === 'open' || state === 'drawing') buttons.push(button('status', '自分の番号を確認'));
    return { allowedMentions: noMentions, embeds: [embed],
        components: buttons.length ? [new ActionRowBuilder().addComponents(buttons)] : [] };
}

function draw(event) {
    const pool = Object.entries(event.tickets);
    if (!pool.length) throw new Rule('参加者がいません。');
    event.awards = allocation(event.awards, pool.length);
    for (const p of event.awards) {
        p.winners = [];
        for (let i = 0; i < p.count; i++) {
            p.winners.push(pool.splice(randomInt(pool.length), 1)[0]);
        }
    }
    event.state = 'drawing';
    event.posted = 0;
}

function announcement(event, index, demo = false) {
    const p = event.awards[index];
    const title = demo ? `【ダミー】${NAME}（賞金なし）` : event.test ? `【テスト】${NAME}（賞金なし）` : `🎟️ ${NAME}`;
    const progress = `${event.awards.length - index} / ${event.awards.length}`;
    return new EmbedBuilder().setAuthor({ name: title })
        .setTitle(`${index === 0 ? '👑' : '🎉'} ${escapeMarkdown(p.name)} 当選発表`)
        .setDescription(winners(p, demo)).addFields({ name: '🎁 賞金', value: escapeMarkdown(p.gift) })
        .setColor(index === 0 ? 0xffb632 : 0x5865f2)
        .setFooter({ text: `${demo ? '架空の当選例' : 'おめでとうございます！'}　${progress}` });
}

function preview() {
    const event = { tickets: {}, awards: prizes([]) };
    for (let i = 1; i <= slots(event.awards); i++) {
        event.tickets[`ダミー${String(i).padStart(2, '0')}`] = newNumber(event.tickets);
    }
    draw(event);
    return {
        embeds: event.awards.map((_, i) => announcement(event, i, true)).reverse(),
        flags: MessageFlags.SuppressNotifications,
        allowedMentions: noMentions
    };
}

// Shin is a single PM2 process. Keep synchronous mutations atomic across button presses.
function createLottery({ directory = path.join(__dirname, 'lottery-data'), pause = wait, now = Date.now,
    organizers = (process.env.LOTTERY_ORGANIZERS || '').split(/[\s,]+/).filter(id => /^\d+$/.test(id)) } = {}) {
    const busy = new Set();
    // Organizers: "Manage Server" holders, or user/role IDs listed in LOTTERY_ORGANIZERS.
    function organizer(userId, member, permissions) {
        if (permissions?.has(PermissionFlagsBits.ManageGuild) || organizers.includes(userId)) return true;
        const roles = member?.roles;
        return organizers.some(id => roles?.cache ? roles.cache.has(id) : Array.isArray(roles) && roles.includes(id));
    }
    const refreshingCounts = new Set();
    const retryAfter = new Map();
    function file(channel) {
        if (!/^\d+$/.test(channel)) throw new Rule('サーバーのチャンネルで操作してください。');
        return path.join(directory, channel + '.json');
    }
    function read(channel) {
        const target = file(channel);
        return fs.existsSync(target) ? JSON.parse(fs.readFileSync(target, 'utf8')) : null;
    }
    function save(channel, event) {
        const target = file(channel);
        fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
        fs.writeFileSync(target + '.tmp', JSON.stringify(event), { mode: 0o600 });
        fs.renameSync(target + '.tmp', target);
    }

    // The saved event is authoritative. Retry interrupted edits after a restart.
    async function syncPanel(channel, event) {
        const data = panel(event);
        try { await channel.messages.edit(event.id, data); }
        catch (error) {
            if (error.code !== 10008) throw error;
            const oldId = event.id;
            const replacement = await channel.send({ ...data, nonce: `fix-${oldId}`, enforceNonce: true });
            event.id = replacement.id;
            event.revision = (event.revision || 0) + 1;
        }
        delete event.panelPending;
        save(channel.id, event);
        retryAfter.delete(channel.id);
    }

    async function updatePanel(channel, event) {
        event.panelPending = true;
        save(channel.id, event);
        try { await syncPanel(channel, event); }
        catch (error) {
            console.error('Lottery panel sync failed:', channel.id, error.code || error.name);
            throw new Rule(`設定は保存済みです。${event.state === 'open' ? timing(event) : stateLabel(event)}\n投稿の更新を再試行します。「!宝くじ 復旧」でも更新できます。`);
        }
    }

    // Keep accepting tickets during a Discord edit. Only the latest count needs
    // to be sent if several people join before that edit finishes.
    async function refreshCount(channel, event) {
        const id = channel.id;
        if (refreshingCounts.has(id)) return;
        busy.add(id);
        refreshingCounts.add(id);
        try {
            while (true) {
                await channel.messages.edit(event.id, panel(event));
                const latest = read(id);
                if (!latest || latest.id !== event.id || latest.state !== 'open') return;
                if (count(latest) === count(event)) {
                    delete latest.panelPending;
                    save(id, latest);
                    retryAfter.delete(id);
                    return;
                }
                event = latest;
            }
        } catch (error) {
            // The durable panelPending flag lets runDue retry or recreate a deleted post.
            console.error('Lottery count update failed:', id, error.code || error.name);
        } finally {
            refreshingCounts.delete(id);
            busy.delete(id);
        }
    }

    async function publish(channel, event) {
        if (event.state !== 'drawing') return syncPanel(channel, event);
        if (!event.posted && !event.pendingPost) await syncPanel(channel, event);
        while (event.posted < event.awards.length) {
            if (event.posted) await pause(5000);
            const index = event.awards.length - 1 - event.posted;
            const embed = announcement(event, index);
            const marker = `https://discord.com/channels/${channel.guildId}/${channel.id}/${event.id}`;
            if (channel.guildId) embed.setURL(marker);
            // If a send succeeded but progress was not saved, reconcile before retrying.
            let sent;
            if (event.pendingPost && channel.guildId) {
                const recent = await channel.messages.fetch({ limit: 100 });
                sent = recent.find(m => m.author.id === channel.client.user.id &&
                    m.embeds[0]?.url === marker && m.embeds[0]?.title === embed.data.title);
            }
            if (!sent) {
                event.pendingPost = true;
                save(channel.id, event);
                await channel.send({ embeds: [embed], allowedMentions: noMentions,
                    nonce: `${event.id}-${index}`, enforceNonce: true });
            }
            delete event.pendingPost;
            event.posted++;
            save(channel.id, event);
        }
        event.state = 'done';
        await updatePanel(channel, event);
    }

    // Only the matching test message can consume an operator's one-off signal.
    function signal(event) {
        return path.join(directory, `test-${event.id}.request`);
    }
    function due(event) {
        return event.test ? fs.existsSync(signal(event)) : event.deadline && now() >= event.deadline;
    }
    async function processDue(client, id) {
        if (busy.has(id) || retryAfter.get(id) > now()) return;
        const event = read(id);
        if (!event) return;
        const start = event.state === 'open' && due(event);
        const resume = event.state === 'drawing' && event.automatic;
        if (!start && !resume && !event.panelPending && !event.emptyNotice) return;
        busy.add(id);
        try {
            const channel = await client.channels.fetch(id);
            if (start) {
                if (count(event) === 0) {
                    event.state = 'empty';
                    event.emptyNotice = true;
                    event.panelPending = true;
                } else {
                    draw(event);
                    event.automatic = true;
                    delete event.panelPending;
                }
                save(id, event);
                if (event.test) fs.unlinkSync(signal(event));
            }
            if (event.emptyNotice) {
                await channel.send({ content: `🎟️ ${NAME}は参加者がいなかったため終了しました。`,
                    allowedMentions: noMentions, nonce: `none-${event.id}`, enforceNonce: true });
                delete event.emptyNotice;
                save(id, event);
            }
            if (event.state === 'drawing') await publish(channel, event);
            else if (event.panelPending) await syncPanel(channel, event);
            retryAfter.delete(id);
        } finally { busy.delete(id); }
    }
    async function runDue(client) {
        if (!fs.existsSync(directory)) return;
        const files = fs.readdirSync(directory).filter(name => /^\d+\.json$/.test(name));
        await Promise.all(files.map(async name => {
            const id = name.slice(0, -5);
            try { await processDue(client, id); }
            catch (error) {
                retryAfter.set(id, now() + 60000);
                console.error('Lottery scheduled draw failed:', id, error.code || error.name);
            }
        }));
    }

    async function command(message) {
        const channel = message.channel;
        const reply = content => message.reply({ content, allowedMentions: noMentions });
        const [header, ...lines] = message.content.replace(prefix, '').trim().split(/\r?\n/);
        const [action, ...args] = header.trim().split(/\s+/);
        if (!message.guildId || !['開催', 'テスト', '予約', '状況', '抽選', '中止', '復旧', 'ダミー', 'プレビュー'].includes(action)) return reply(help);
        if (args.length && !['開催', '予約'].includes(action)) throw new Rule('日時指定は本番の「開催」「予約」で使えます。');
        if (!organizer(message.author.id, message.member, message.member?.permissions)) throw new Rule('主催者の操作には「サーバー管理」権限か主催者登録が必要です。');
        if (busy.has(channel.id)) throw new Rule('ただいま処理中です。');
        if (action === 'ダミー' || action === 'プレビュー') return channel.send(preview());
        const event = read(channel.id);
        if (action === '開催' || action === 'テスト') {
            if (event && ['open', 'drawing'].includes(event.state)) throw new Rule('すでに開催中です。「!宝くじ 状況」で確認できます。');
            const awards = prizes(lines);
            const next = { state: 'open', tickets: {}, awards, test: action === 'テスト',
                limit: slots(awards), deadline: args.length ? parseDeadline(args.join(' '), now()) : null };
            busy.add(channel.id);
            try {
                const post = await channel.send(panel(next));
                next.id = post.id;
                try { save(channel.id, next); }
                catch (error) {
                    await post.edit({ content: '募集を開始できませんでした。', components: [], embeds: [] });
                    throw error;
                }
                retryAfter.delete(channel.id);
            } finally { busy.delete(channel.id); }
            return;
        }
        if (!event) throw new Rule('このチャンネルに宝くじはありません。');
        const summary = `${event.test ? '【テスト】' : ''}${stateLabel(event)}　参加 ${count(event)}名 ／ 定員 ${event.limit || slots(event.awards)}名`;
        if (action === '状況') return reply(`${summary}\n${event.state === 'open' ? timing(event) + '\n' : ''}https://discord.com/channels/${message.guildId}/${channel.id}/${event.id}`);
        if (action === '復旧') {
            if (event.state === 'drawing') throw new Rule('発表中です。中断した場合は「!宝くじ 抽選」で再開できます。');
            if (event.state === 'open' && due(event)) throw new Rule('締切を迎えました。発表をお待ちください。');
            busy.add(channel.id);
            try { await updatePanel(channel, event); }
            finally { busy.delete(channel.id); }
            return reply(`参加記録を保って更新しました。https://discord.com/channels/${message.guildId}/${channel.id}/${event.id}`);
        }
        if (action === '予約') {
            if (event.state !== 'open' || event.test || due(event)) throw new Rule('受付中の本番のみ予約できます。');
            const next = { ...event, deadline: parseDeadline(args.join(' '), now()), revision: (event.revision || 0) + 1 };
            busy.add(channel.id);
            try { await updatePanel(channel, next); }
            finally { busy.delete(channel.id); }
            return reply(timing(next));
        }
        const cancel = action === '中止';
        if (event.state === 'open' && !cancel && (event.test || event.deadline)) {
            throw new Rule(event.test ? 'テストは主催者の合図で発表します。' : `${when(event.deadline)} に自動発表します。`);
        }
        if (event.state !== 'open' && !(event.state === 'drawing' && !cancel)) throw new Rule('受付中の回がありません。');
        if (!cancel && !count(event)) throw new Rule('参加者がいません。受付を続けます。');
        const mode = cancel ? 'cancel' : event.state === 'drawing' ? 'resume' : 'draw';
        const caption = { draw: '締め切って抽選', cancel: '開催を中止', resume: '確定済みの結果で発表を再開' }[mode];
        await message.reply({ content: `${summary}\n${caption}しますか？ 操作した主催者のみ90秒以内に確定できます。`,
            allowedMentions: noMentions, components: [new ActionRowBuilder().addComponents(
                button(`${mode}:${event.id}:${message.author.id}:${event.revision || 0}`, caption, ButtonStyle.Danger))] });
    }

    async function interact(i) {
        if (!i.guildId || i.user.bot) return;
        const channel = i.channel;
        const [, mode, id, owner, revision] = i.customId.split(':');
        const user = i.user.id;
        const event = read(channel.id);
        if (!event || event.id !== (id || i.message.id)) throw new Rule('この回の受付は終了しています。最新の募集を確認してください。');
        if (mode === 'join' || mode === 'status') {
            if (event.state === 'cancelled') throw new Rule('この回は中止されました。');
            if (event.state === 'empty') throw new Rule('この回は参加者なしで終了しました。');
            if (mode === 'join' && (event.state !== 'open' || due(event))) throw new Rule('この回は締め切りました。');
            const alreadyJoined = Object.hasOwn(event.tickets, user);
            if (mode === 'join' && !alreadyJoined) {
                if (full(event)) throw new Rule('先着20名に達したため、受付は終了しました。');
                if (busy.has(channel.id) && !refreshingCounts.has(channel.id)) throw new Rule('処理中です。少し待ってもう一度押してください。');
                event.tickets[user] = newNumber(event.tickets);
                event.panelPending = true;
                save(channel.id, event);
            }
            const ticket = event.tickets[user];
            const text = ticket ? `🎟️ あなたの番号：**${number(ticket)}番**` : 'この回には参加していません。';
            const notice = mode === 'join' && alreadyJoined ? '参加済みです（1人1枚）。\n' : '';
            if (event.state === 'done') {
                const win = event.awards.find(p => p.winners.some(([winner]) => winner === user));
                const detail = win ? `\n🎉 **${win.name}　${win.gift}**${event.test ? '（テスト・賞金なし）' : ''}` : '';
                return i.reply({ content: text + detail, flags: MessageFlags.Ephemeral, allowedMentions: noMentions });
            }
            const limit = event.limit || slots(event.awards);
            const info = [`参加者：${count(event)} / ${limit}人`, odds(event)].filter(Boolean).join('\n');
            const result = { content: `${notice}${text}\n${info}`, flags: MessageFlags.Ephemeral };
            if (mode !== 'join' || alreadyJoined) return i.reply(result);
            await Promise.all([i.reply(result), refreshCount(channel, event)]);
            return;
        }
        if (owner !== user || !organizer(user, i.member, i.memberPermissions)) throw new Rule('操作した主催者のみ確定できます。');
        if (revision !== String(event.revision || 0)) throw new Rule('予約が変更されました。もう一度コマンドを実行してください。');
        if (Date.now() - i.message.createdTimestamp > 90000) throw new Rule('確認期限切れです。もう一度コマンドを実行してください。');
        if (busy.has(channel.id) || event.state !== ({ draw: 'open', cancel: 'open', resume: 'drawing' })[mode]) throw new Rule('処理中または実行済みです。');
        if (event.state === 'open' && (due(event) || (mode === 'draw' && (event.deadline || event.test)))) throw new Rule('予約または締切を確認してください。');
        busy.add(channel.id);
        try {
            // Persist the result before any asynchronous Discord request; recovery never redraws.
            if (mode === 'draw') draw(event);
            if (mode === 'cancel') {
                event.state = 'cancelled';
                event.panelPending = true;
            } else {
                delete event.panelPending;
            }
            save(channel.id, event);
            await i.update({ content: mode === 'cancel' ? '開催を中止しました。' : '抽選結果が確定しました。', components: [] });
            await publish(channel, event);
        } finally { busy.delete(channel.id); }
    }

    function failure(error) {
        if (error instanceof Rule) return error.message;
        console.error('Lottery operation failed:', error.code || error.name);
        return '処理が中断されました。「!宝くじ 状況」で確認してください。発表中なら「!宝くじ 抽選」で再開できます。';
    }
    return {
        runDue,
        matches: content => prefix.test(content),
        async onMessage(message) {
            try { await command(message); }
            catch (error) { await message.reply({ content: failure(error), allowedMentions: noMentions }).catch(failure); }
        },
        async onButton(i) {
            try { await interact(i); }
            catch (error) {
                const data = { content: failure(error), flags: MessageFlags.Ephemeral };
                await (i.replied || i.deferred ? i.followUp(data) : i.reply(data)).catch(failure);
            }
        }
    };
}
module.exports = { createLottery };

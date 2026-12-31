'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomInt } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags,
    PermissionFlagsBits, escapeMarkdown } = require('discord.js');

const prefix = /^[!！]宝くじ(?:\s+|$)/u;
const noMentions = { parse: [], repliedUser: false };
const help = [
    '🎟️ **チーム宝くじ**　無料・1人1枚。参加は募集のボタンから！',
    '主催者（サーバー管理権限あり）は同じチャンネルで操作してください。',
    '`!宝くじ 開催`　1等 100万G（1名）・2等 50万G（2名）・3等 10万G（5名）で募集開始',
    '追加の賞は同じメッセージの次の行から、上位順に「4等｜人数｜景品」で1行ずつ。',
    '`!宝くじ 状況`　参加人数と募集へのリンク',
    '`!宝くじ 抽選`　確認後、下位賞から順番に発表',
    '`!宝くじ 中止`　確認後、受付中の回を中止'
].join('\n');

class Rule extends Error {}

function prizes(lines) {
    const list = [
        { name: '1等', count: 1, gift: '100万G' },
        { name: '2等', count: 2, gift: '50万G' },
        { name: '3等', count: 5, gift: '10万G' }
    ];
    for (const line of lines.filter(s => s.trim())) {
        const parts = line.split(/[|｜]/).map(s => s.trim());
        const [name, count, gift] = parts;
        if (parts.length !== 3 || !name || name.length > 12 || !gift || gift.length > 50 ||
            !/^(?:[1-9]|1\d|20)$/.test(count.normalize('NFKC')) ||
            /[<>@]/.test(name + gift) || list.some(p => p.name.normalize('NFKC') === name.normalize('NFKC'))) {
            throw new Rule('追加の賞は「4等｜2｜景品名」の形式です。賞名は重複なしで12文字以内、人数は1〜20、景品は50文字以内。メンションは使えません。');
        }
        list.push({ name, count: Number(count.normalize('NFKC')), gift });
    }
    if (list.length > 10 || slots(list) > 50) throw new Rule('全体で10賞・50名までです。');
    return list;
}

const slots = list => list.reduce((n, p) => n + p.count, 0);
const count = event => Object.keys(event.tickets).length;
const number = n => String(n).padStart(4, '0');
const label = p => `${escapeMarkdown(p.name)}　${escapeMarkdown(p.gift)}（${p.count}名）`;
const winners = p => p.winners.map(([user, n]) => `🎟️ **${number(n)} 番**　<@${user}>`).join('\n');
const states = { open: '受付中', drawing: '発表中', done: '当選結果', cancelled: '中止' };

function button(id, text, style = ButtonStyle.Secondary) {
    return new ButtonBuilder().setCustomId('lottery:' + id).setLabel(text).setStyle(style);
}

function panel(event) {
    const { state, awards } = event;
    const embed = new EmbedBuilder().setTitle(`🎟️ チーム宝くじ ｜ ${states[state]}`)
        .setColor(state === 'done' ? 0xffb632 : 0x5865f2);
    const buttons = [];
    if (state === 'open') {
        embed.setDescription('「くじを引く」で参加！ 4桁の番号を本人だけに表示します。\n無料・1人1枚。発券済みの番号から重複なしで抽選します。')
            .setFooter({ text: '当選番号と当選者はこのチャンネルに掲載します。' });
        embed.addFields({ name: `🎁 景品（計${slots(awards)}名）`, value: awards.slice(0, 5).map(label).join('\n') });
        if (awards.length > 5) embed.addFields({ name: '🎁 その他の賞', value: awards.slice(5).map(label).join('\n') });
        buttons.push(button('join', '🎟️ くじを引く', ButtonStyle.Primary));
    } else if (state === 'cancelled') {
        embed.setDescription('この回のくじは無効です。');
    } else {
        embed.setDescription(`参加 ${count(event)}名 ／ 当選 ${slots(awards)}名\n` +
            (state === 'done' ? 'おめでとうございます！ 景品は主催者からお渡しします。' : '受付終了。まもなく当選者を発表します！'));
        if (state === 'done') {
            for (const p of awards) embed.addFields({ name: label(p), value: winners(p) });
        }
    }
    if (state !== 'cancelled') buttons.push(button('status', '番号・参加人数を確認'));
    return { allowedMentions: noMentions, embeds: [embed],
        components: buttons.length ? [new ActionRowBuilder().addComponents(buttons)] : [] };
}

function draw(event) {
    const pool = Object.entries(event.tickets);
    if (pool.length < slots(event.awards)) throw new Rule(`あと${slots(event.awards) - pool.length}名必要です。受付は続いています。`);
    for (const p of event.awards) {
        p.winners = [];
        for (let i = 0; i < p.count; i++) {
            p.winners.push(pool.splice(randomInt(pool.length), 1)[0]);
        }
    }
    event.state = 'drawing';
    event.posted = 0;
}

// Shin is a single PM2 process. Keep synchronous mutations atomic across button presses.
function createLottery({ directory = path.join(__dirname, 'lottery-data'), pause = wait } = {}) {
    const busy = new Set();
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

    async function publish(channel, event) {
        const edit = async data => {
            try { await channel.messages.edit(event.id, data); }
            catch (error) {
                if (error.code !== 10008) throw error;
                if (event.state !== 'drawing') await channel.send(data);
            }
        };
        await edit(panel(event));
        if (event.state === 'cancelled') return;
        while (event.posted < event.awards.length) {
            if (event.posted) await pause(5000);
            const index = event.awards.length - 1 - event.posted;
            const p = event.awards[index];
            const embed = new EmbedBuilder().setAuthor({ name: 'チーム宝くじ' })
                .setTitle(`${index === 0 ? '👑' : '🎉'} ${escapeMarkdown(p.name)}　当選発表！`)
                .setDescription(winners(p)).addFields({ name: '🎁 景品', value: escapeMarkdown(p.gift) })
                .setColor(index === 0 ? 0xffb632 : 0x5865f2)
                .setFooter({ text: `おめでとうございます！　${event.posted + 1} / ${event.awards.length}` });
            await channel.send({ embeds: [embed], allowedMentions: noMentions,
                nonce: `${event.id}-${index}`, enforceNonce: true });
            event.posted++;
            save(channel.id, event);
        }
        event.state = 'done';
        await edit(panel(event));
        save(channel.id, event);
    }

    async function command(message) {
        const channel = message.channel;
        const reply = content => message.reply({ content, allowedMentions: noMentions });
        const [action, ...lines] = message.content.replace(prefix, '').trim().split(/\r?\n/);
        if (!message.guildId || !['開催', '状況', '抽選', '中止'].includes(action.trim())) return reply(help);
        if (!message.member?.permissions.has(PermissionFlagsBits.ManageGuild)) throw new Rule('主催者の操作には「サーバー管理」権限が必要です。');
        if (busy.has(channel.id)) throw new Rule('ただいま処理中です。');
        const event = read(channel.id);
        if (action.trim() === '開催') {
            if (event && ['open', 'drawing'].includes(event.state)) throw new Rule('すでに開催中です。「!宝くじ 状況」で確認できます。');
            const next = { state: 'open', tickets: {}, awards: prizes(lines) };
            busy.add(channel.id);
            try {
                const post = await channel.send(panel(next));
                next.id = post.id;
                try { save(channel.id, next); }
                catch (error) {
                    await post.edit({ content: '募集を開始できませんでした。', components: [], embeds: [] });
                    throw error;
                }
            } finally { busy.delete(channel.id); }
            return;
        }
        if (!event) throw new Rule('このチャンネルに宝くじはありません。');
        const summary = `${states[event.state]}　参加 ${count(event)}名 ／ 当選枠 ${slots(event.awards)}名`;
        if (action.trim() === '状況') return reply(`${summary}\nhttps://discord.com/channels/${message.guildId}/${channel.id}/${event.id}`);
        const cancel = action.trim() === '中止';
        if (event.state !== 'open' && !(event.state === 'drawing' && !cancel)) throw new Rule('受付中の回がありません。');
        if (!cancel && count(event) < slots(event.awards)) throw new Rule(`${summary}。あと${slots(event.awards)-count(event)}名必要です。受付を続けます。`);
        const mode = cancel ? 'cancel' : event.state === 'drawing' ? 'resume' : 'draw';
        const caption = { draw: '締め切って抽選', cancel: '開催を中止', resume: '確定済みの結果で発表を再開' }[mode];
        await message.reply({ content: `${summary}\n${caption}しますか？ 操作した主催者のみ90秒以内に確定できます。`,
            allowedMentions: noMentions, components: [new ActionRowBuilder().addComponents(
                button(`${mode}:${event.id}:${message.author.id}`, caption, ButtonStyle.Danger))] });
    }

    async function interact(i) {
        if (!i.guildId || i.user.bot) return;
        const channel = i.channel;
        const [, mode, id, owner] = i.customId.split(':');
        const user = i.user.id;
        const event = read(channel.id);
        if (!event || event.id !== (id || i.message.id)) throw new Rule('この回の受付は終了しています。最新の募集を確認してください。');
        if (mode === 'join' || mode === 'status') {
            if (event.state === 'cancelled') throw new Rule('この回は中止されました。');
            if (mode === 'join' && event.state !== 'open') throw new Rule('この回は締め切りました。');
            if (mode === 'join' && !event.tickets[user]) {
                const used = new Set(Object.values(event.tickets));
                const free = [];
                for (let n = 1; n <= 9999; n++) if (!used.has(n)) free.push(n);
                if (!free.length) throw new Rule('発券上限に達しました。');
                event.tickets[user] = free[randomInt(free.length)];
                save(channel.id, event);
            }
            const ticket = event.tickets[user];
            const text = ticket ? `あなたの番号は **${number(ticket)} 番** です。` : 'この回には参加していません。';
            return i.reply({ content: `🎟️ ${text}\n参加 ${count(event)}名`, flags: MessageFlags.Ephemeral });
        }
        if (owner !== user || !i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) throw new Rule('操作した主催者のみ確定できます。');
        if (Date.now() - i.message.createdTimestamp > 90000) throw new Rule('確認期限切れです。もう一度コマンドを実行してください。');
        if (busy.has(channel.id) || event.state !== ({ draw: 'open', cancel: 'open', resume: 'drawing' })[mode]) throw new Rule('処理中または実行済みです。');
        busy.add(channel.id);
        try {
            // Persist the result before any asynchronous Discord request; recovery never redraws.
            if (mode === 'draw') draw(event);
            if (mode === 'cancel') event.state = 'cancelled';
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

// 收件箱：把邮件和飞书 12368 短信变成「待确认」条目，用户点确认后才进项目（2026-11-27 探索分支）。
//
// 存储：<HOME>/inbox/{mail|fs}-<hash>/{meta.json, body.md, attachments/…}；状态 new → accepted / ignored / done。
// - 收取（mail_fetch）：himalaya 列最新若干封 → 按 Message-ID 去重 → 取原始邮件、拆正文与附件 → 落盘。
//   · 正文里有法院送达短信（【某法院】+ 链接）→ 直接交给 courtFetch（只开 zxfw 官方链接；唯一命中项目即归位）。
//   · 其他邮件：按「同一线程 → 案号 → 曾经归过的发件人 → 客户名」猜去向（猜不准不预填），等 AI 分诊、等用户确认。
// - 飞书渠道：读「12368短信收取」飞书群（凭证在转发机器人的 feishu_bot.json，路径存设置 feishu.config_path），
//   认出含人民法院在线服务链接（zxfw.court.gov.cn）的转发短信走同一条法院管线（fs- 条目，source=feishu）；群里其他消息忽略。只读接口，不向飞书写任何东西。
// - 分诊（inbox_triage）：AI 读条目后写一份结构化判断（是不是任务、客户、任务类型、建议事项名、期限）。只写判断，不动文件。
// - 确认（inbox_accept）：建项目/事项或归入已有项目，正文存 .md、附件移进客户文件目录。只能由用户确认后调用。
// 邮件内容不可信：本模块只按固定规则搬文件，从不执行邮件里的任何「指示」，也不发信。

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { ITEM_CATEGORIES, presetOf } from './presets.mjs';
import {
  HOME, UserError, addCounselItem, clientShort, createProject, feishuSettings, getConfig, listProjects, normName, nowIso, readJson, resolveItem, resolveProject, safeName, withFileLock, writeJsonAtomic,
} from './store.mjs';
import { courtFetch, courtMetaOf, matchProjects, parseSms } from './court.mjs';
import { himalayaBin, himalayaCheck, himalayaImapServer, listEnvelopes, parseMail, probeTcp, readRaw, refusalHint, startBridge } from './mail.mjs';
import { feishuChats, feishuFetch, feishuTest, resolveFeishu } from './feishu.mjs';
import { draftView } from './draft-state.mjs';

export const inboxDir = () => path.join(HOME, 'inbox');
const SEEN_FILE = () => path.join(inboxDir(), '_mail_seen.json');
const FETCH_LOCK = () => path.join(inboxDir(), '_fetch.lock');
const PROGRESS_FILE = () => path.join(inboxDir(), '_fetch_progress.json');
const OPEN = new Set(['new']);

/** 收取进度（看板「收取」弹窗轮询）：合并写入 _fetch_progress.json；reset＝新一次收取开头整份重写，不带上一次的残留。 */
export function writeProgress(patch, { reset = false } = {}) {
  const f = PROGRESS_FILE();
  withFileLock(f, () => {
    writeJsonAtomic(f, { ...(reset ? {} : readJson(f, {}) || {}), ...patch, updated_at: nowIso() });
  });
}
export const readProgress = () => readJson(PROGRESS_FILE(), null) || { running: false, stage: 'idle' };

const ymd6 = (d = new Date()) => `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
// 条目 id：mail-（邮件）/ fs-（飞书 12368 短信）/ wx-（微信疑似任务）+ 12 位哈希
export const ITEM_ID = /^(mail|fs|wx)-[0-9a-f]{12}$/;
const idOf = (messageId) => `mail-${crypto.createHash('sha1').update(String(messageId)).digest('hex').slice(0, 12)}`;

function itemDir(id) {
  if (!ITEM_ID.test(String(id || ''))) throw new UserError(`收件条目 id 不对：${id}`);
  const d = path.join(inboxDir(), id);
  if (!fs.existsSync(path.join(d, 'meta.json'))) throw new UserError(`收件条目不存在：${id}`);
  return d;
}
export const readMeta = (id) => readJson(path.join(itemDir(id), 'meta.json'), null);
export function updateMeta(id, fn) {
  const f = path.join(itemDir(id), 'meta.json');
  return withFileLock(f, () => {
    const m = readJson(f, null);
    const next = fn(m) || m;
    writeJsonAtomic(f, next);
    return next;
  });
}

export function allMetas() {
  let names = [];
  try { names = fs.readdirSync(inboxDir()).filter((n) => ITEM_ID.test(n)); } catch { return []; }
  return names.map((n) => readJson(path.join(inboxDir(), n, 'meta.json'), null)).filter(Boolean);
}

// ---------------------------------------------------------------- 去向猜测

/** 按固定规则猜去向：线程 → 案号 → 发件人历史 → 客户名。猜不准返回 null（和中转站一样：宁可不填，不可填错）。 */
export function suggestFor(mail, metas = allMetas(), projects = null) {
  const accepted = metas.filter((m) => m.status === 'accepted' && m.accepted?.project_id);
  const thread = new Set([mail.in_reply_to, ...(mail.references || [])].filter(Boolean));
  const prev = accepted.find((m) => thread.has(m.message_id));
  if (prev) return { project_id: prev.accepted.project_id, project_name: prev.accepted.project_name, item_rel: prev.accepted.item_rel || '', via: 'thread', thread_of: prev.id, reason: `回复的是已归入「${prev.accepted.project_name}」的邮件` };
  const text = `${mail.subject}\n${mail.text}`.slice(0, 20000);
  for (const c of parseSms(text).case_numbers) {
    const hits = matchProjects(c);
    if (hits.length === 1) return { project_id: hits[0].project.id, project_name: hits[0].project.name, item_rel: '', via: 'case', reason: `内容里的案号 ${c}` };
  }
  const sender = mail.from?.[0]?.email || '';
  if (sender) {
    const ps = [...new Set(accepted.filter((m) => m.from?.email === sender).map((m) => m.accepted.project_id))];
    if (ps.length === 1) {
      const m = accepted.find((x) => x.accepted.project_id === ps[0]);
      return { project_id: ps[0], project_name: m.accepted.project_name, item_rel: '', via: 'sender', reason: `${sender} 以前的邮件都归在这个项目` };
    }
  }
  // 客户名：全称或简称（「某某集团法务群」对「某某集团有限公司」）；多个对上时只认最长的那个名字，仍须唯一客户
  const list = (projects || listProjects()).filter((p) => p.status !== 'closed' && p.client);
  const hay = normName(`${mail.subject} ${mail.from?.[0]?.name || ''} ${text.slice(0, 3000)}`);
  const keyOf = (p) => [normName(p.client), normName(clientShort(p.client))].filter((k) => k.length >= 3).find((k) => hay.includes(k)) || '';
  const hits = list.map((p) => ({ p, k: keyOf(p) })).filter((x) => x.k);
  const maxLen = Math.max(0, ...hits.map((x) => x.k.length));
  const byClient = hits.filter((x) => x.k.length === maxLen).map((x) => x.p);
  const clients = [...new Set(byClient.map((p) => normName(p.client)))];
  if (clients.length === 1) {
    const counsel = byClient.filter((p) => p.category === 'counsel');
    const pick = counsel.length === 1 ? counsel[0] : byClient.length === 1 ? byClient[0] : null;
    if (pick) return { project_id: pick.id, project_name: pick.name, item_rel: '', via: 'client', reason: `内容里出现客户「${pick.client}」` };
  }
  return null;
}

// ---------------------------------------------------------------- 收取

function takeLock() {
  fs.mkdirSync(inboxDir(), { recursive: true });
  try {
    fs.mkdirSync(FETCH_LOCK());
    return true;
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    try { if (Date.now() - fs.statSync(FETCH_LOCK()).mtimeMs > 15 * 60000) { fs.rmSync(FETCH_LOCK(), { recursive: true, force: true }); fs.mkdirSync(FETCH_LOCK()); return true; } } catch { /* */ }
    return false;
  }
}

export function uniqueName(dir, name) {
  const base = safeName(name, 120) || '附件';
  const ext = path.extname(base);
  const stem = base.slice(0, base.length - ext.length);
  let n = base;
  for (let i = 2; fs.existsSync(path.join(dir, n)); i++) n = `${stem}(${i})${ext}`;
  return n;
}

const who = (a) => (a ? (a.name ? `${a.name} <${a.email}>` : a.email) : '');
function bodyMd(m, attachments) {
  return [
    `# ${m.subject || '（无主题）'}`,
    '',
    `- 发件人：${who(m.from[0])}`,
    `- 时间：${m.date}`,
    m.to.length ? `- 收件人：${m.to.map(who).join('，')}` : '',
    m.cc.length ? `- 抄送：${m.cc.map(who).join('，')}` : '',
    attachments.length ? `- 附件：${attachments.map((a) => a.name).join('，')}` : '',
    '',
    '---',
    '',
    m.text || '（正文为空）',
    '',
  ].filter((x) => x !== '').join('\n').replace('\n---\n', '\n\n---\n\n');
}

/**
 * 收取明细（看板「收取」弹窗逐条展示、事后核对用）：每封邮件 / 每条群消息一行，连「已收过跳过」「窗口外」「群里普通消息」也记，
 * 便于查缺补漏。onChange 每记一条就回调一次（mailFetch 用它把明细实时写进进度文件）。只放摘要，不放全文与附件内容。
 */
export function fetchLog(onChange = () => {}) {
  const entries = [];
  return {
    entries,
    push(e) { entries.push({ at: nowIso(), ...e }); onChange(entries); },
  };
}
const clip = (t, n) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);
/** 新建条目的明细行：法院送达带归位结果，普通邮件带附件与预填去向。 */
function logOfMeta(meta) {
  return {
    ch: meta.source === 'feishu' ? 'feishu' : 'mail', type: meta.kind === 'court' ? 'court' : 'mail', id: meta.id, status: meta.status,
    subject: meta.subject || '', from: meta.from || null, date: meta.received_at || '', excerpt: clip(meta.excerpt, 240),
    attachments: (meta.attachments || []).map((a) => ({ name: a.name, size: a.size })),
    court: meta.court || null, suggest: meta.suggest ? { project_name: meta.suggest.project_name, reason: meta.suggest.reason } : null,
  };
}

/** 送达短信转发邮件：正文里有【法院】和链接。 */
const looksCourt = (text) => { const s = parseSms(text); return !!(s.court && s.links.length); };

/**
 * 飞书 12368 群：拉最近窗口消息，认出含 zxfw 官网链接（zxfw.court.gov.cn）的转发短信，走与邮件法院短信相同的处理
 * （courtFetch 只开 zxfw 官方链接、案号唯一命中即归位；同一封经两个渠道来的由 sdbh 去重兜底）。
 * 群里其他消息一律忽略，不建条目。返回 {status, added[], court[], ignored, errors}。fetchImpl 可注入（自检用假飞书）。
 */
export async function feishuInbox({ seenSet = new Set(), courtImpl = courtFetch, fetchImpl, minutes = 1440, log = fetchLog(), onProgress = (p) => writeProgress({ feishu: p }) } = {}) {
  const added = [];
  const court = [];
  const errors = [];
  let ignored = 0;
  let dup = 0;
  const stat = { status: 'fetching', minutes, scanned: 0, total: 0, done: 0, ignored: 0, dup: 0 };
  onProgress(stat);
  const fr = await feishuFetch({ minutes, ...(fetchImpl ? { fetchImpl } : {}) });
  if (fr.status === 'off') { onProgress({ ...stat, status: 'off' }); return { status: 'off', added, court, ignored, errors: [] }; } // 停用或没配：不用飞书，静默跳过
  if (fr.status !== 'ok') {
    onProgress({ ...stat, status: 'failed' });
    for (const e of fr.errors || []) log.push({ ch: 'feishu', type: 'error', error: e });
    return { status: 'failed', added, court, ignored, errors: fr.errors };
  }
  const courtItems = fr.items.filter((x) => x.court);
  Object.assign(stat, { status: 'reading', scanned: fr.items.length, total: courtItems.length });
  onProgress(stat);
  const dateOf = (it) => (it.create_time ? new Date(it.create_time).toISOString() : '');
  for (const it of fr.items) {
    // 群里的普通消息与测试消息：不建条目，但记一行摘要——没带官网链接的送达短信会落在这里，核对时能看出来
    if (!it.court) { ignored++; stat.ignored = ignored; log.push({ ch: 'feishu', type: 'ignored', date: dateOf(it), excerpt: clip(it.text, 120) }); continue; }
    const id = `fs-${crypto.createHash('sha1').update(it.message_id).digest('hex').slice(0, 12)}`;
    const dir = path.join(inboxDir(), id);
    // 已处理过（id 去重；seen 被截断时靠条目目录兜底）
    if (seenSet.has(it.message_id) || fs.existsSync(path.join(dir, 'meta.json'))) {
      seenSet.add(it.message_id);
      dup++; stat.dup = dup; stat.done++;
      log.push({ ch: 'feishu', type: 'seen', id, date: dateOf(it), excerpt: clip(it.court.body, 120) });
      onProgress(stat);
      continue;
    }
    seenSet.add(it.message_id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'body.md'), `${it.text}\n`, 'utf8');
    const meta = {
      id, source: 'feishu', status: 'new', kind: 'court',
      message_id: it.message_id, chat_id: it.chat_id,
      date: new Date(it.create_time || Date.now()).toISOString(),
      received_at: new Date(it.create_time || Date.now()).toISOString(),
      fetched_at: nowIso(), attachments: [], excerpt: it.text.replace(/\s+/g, ' ').slice(0, 300),
      suggest: null, triage: null, accepted: null, history: [{ at: nowIso(), action: 'fetched' }],
    };
    let r;
    try { r = await courtImpl({ text: it.court.body }); } catch (err) { r = { status: 'error', error: err.message, documents: [] }; }
    meta.court = courtMetaOf(r);
    meta.subject = [meta.court.court || '法院送达', meta.court.case_number].filter(Boolean).join(' · ');
    const filed = r.collected?.batch || (r.status === 'duplicate' && r.previous?.project);
    meta.status = filed ? 'done' : 'new';
    if (meta.status === 'done') meta.history.push({ at: nowIso(), action: 'court_done' });
    writeJsonAtomic(path.join(dir, 'meta.json'), meta);
    added.push(summary(meta));
    court.push({ id, ...meta.court });
    log.push(logOfMeta(meta));
    stat.done++;
    onProgress(stat);
  }
  onProgress({ ...stat, status: 'ok' });
  return { status: 'ok', added, court, ignored, dup, errors };
}

/**
 * 收件（邮箱 + 飞书 12368 群）进收件箱。返回 {status, added[], court[], skipped, errors[], feishu}。
 * status 反映邮箱分支：ok / busy（另一次收取在跑）/ no_tool / list_failed；飞书分支单独放在 feishu 字段，失败不影响邮箱。
 * deps 可注入（自检）：runImpl 给 himalaya，courtImpl 给法院送达，feishuImpl 给飞书渠道。
 */
export async function mailFetch(args = {}, { runImpl, courtImpl = courtFetch, bin, feishuImpl = feishuInbox } = {}) {
  const cfg = getConfig().mail;
  const account = args.account ?? cfg.account;
  const mailbox = args.mailbox || cfg.mailbox;
  const exe = bin ?? himalayaBin();
  if (!takeLock()) return { status: 'busy', added: [], court: [], skipped: 0, errors: ['另一次收取还在进行，稍后再试'] };
  try {
    const seenFile = SEEN_FILE();
    const seen = readJson(seenFile, { ids: [], last_fetch_at: '' }) || { ids: [], last_fetch_at: '' };
    const seenSet = new Set(seen.ids);
    const firstRun = !seen.last_fetch_at;
    // 首次只看最近 N 天（默认 3 天），之后看上次收取前一天以来的，避免把整个邮箱历史搬进来
    const since = firstRun ? Date.now() - cfg.since_days * 86400000 : Date.parse(seen.last_fetch_at) - 86400000;
    const res = { status: 'ok', added: [], court: [], skipped: 0, errors: [], first_run: firstRun };
    const metas = allMetas();
    let projCache = null;
    const startedAt = nowIso();
    // 进度＋明细：两个渠道各一份状态（status/计数），明细逐条追加；每变一次整份写进进度文件，看板弹窗实时读
    const ch = {
      mail: { status: 'connecting', account: account || '', mailbox, since: new Date(since).toISOString(), first_run: firstRun, listed: 0, total: 0, done: 0, added: 0, court: 0, seen: 0, old: 0, failed: 0 },
      feishu: { status: 'pending', total: 0, done: 0 },
    };
    const flush = (extra = {}) => writeProgress({ mail: ch.mail, feishu: ch.feishu, log: log.entries, ...extra });
    const log = fetchLog(() => flush());
    writeProgress({ running: true, stage: 'mail_list', started_at: startedAt, mail: ch.mail, feishu: ch.feishu, log: [] }, { reset: true });
    const brief = (e) => ({ ch: 'mail', subject: e.subject || '', from: e.from || null, date: e.date || '' });
    // —— 邮箱分支：没有 himalaya 只跳过邮箱，不影响飞书渠道
    if (!exe) {
      const msg = '本机没有 himalaya（读邮件的命令行工具），邮箱这条渠道没跑；每日简报能读邮件的话，说明它装在别处，请在设置里核对';
      res.errors.push(msg);
      ch.mail.status = 'no_tool';
      log.push({ ch: 'mail', type: 'error', error: msg });
    } else {
      const ls = await listEnvelopes({ bin: exe, account, mailbox, pageSize: Math.max(5, Math.min(100, Number(args.limit) || 30)) }, runImpl);
      if (!ls.ok) { res.status = 'list_failed'; res.errors.push(ls.error); ch.mail.status = 'failed'; log.push({ ch: 'mail', type: 'error', error: ls.error }); }
      else {
        const todo = ls.envelopes.filter((e) => !(Number.isFinite(Date.parse(e.date)) && Date.parse(e.date) < since) && !(e.message_id && seenSet.has(e.message_id)));
        Object.assign(ch.mail, { status: 'reading', listed: ls.envelopes.length, total: todo.length });
        flush({ stage: 'mail_read' });
        for (const e of ls.envelopes) {
          const t = Date.parse(e.date);
          if (Number.isFinite(t) && t < since) { res.skipped++; ch.mail.old++; log.push({ ...brief(e), type: 'old' }); continue; }
          if (e.message_id && seenSet.has(e.message_id)) { res.skipped++; ch.mail.seen++; log.push({ ...brief(e), type: 'seen', id: idOf(e.message_id) }); continue; }
          flush({ current: e.subject || String(e.id) });
          const raw = await readRaw(e.id, { bin: exe, account, mailbox }, runImpl);
          ch.mail.done++;
          if (!raw.ok) { res.errors.push(`「${e.subject || e.id}」：${raw.error}`); ch.mail.failed++; log.push({ ...brief(e), type: 'error', error: raw.error }); continue; }
          let m;
          try { m = parseMail(raw.raw); } catch (err) { res.errors.push(`「${e.subject || e.id}」解析失败：${err.message}`); ch.mail.failed++; log.push({ ...brief(e), type: 'error', error: `解析失败：${err.message}` }); continue; }
          const mid = m.message_id || e.message_id || `${e.id}|${e.date}|${e.subject}`;
          seenSet.add(e.message_id || mid);
          seenSet.add(mid);
          const id = idOf(mid);
          const dir = path.join(inboxDir(), id);
          if (fs.existsSync(path.join(dir, 'meta.json'))) { res.skipped++; ch.mail.seen++; log.push({ ...brief(e), type: 'seen', id }); continue; }
          fs.mkdirSync(path.join(dir, 'attachments'), { recursive: true });
          const atts = [];
          for (const a of m.attachments) {
            const name = uniqueName(path.join(dir, 'attachments'), a.filename);
            fs.writeFileSync(path.join(dir, 'attachments', name), a.data);
            atts.push({ name, size: a.data.length, type: a.content_type });
          }
          fs.writeFileSync(path.join(dir, 'body.md'), bodyMd(m, atts), 'utf8');
          const meta = {
            id, source: 'mail', status: 'new', kind: 'mail',
            account: account || '', mailbox, envelope_id: e.id,
            message_id: mid, in_reply_to: m.in_reply_to, references: m.references,
            subject: m.subject || e.subject || '', from: m.from[0] || e.from, to: m.to, cc: m.cc,
            date: m.date || e.date, received_at: Number.isFinite(Date.parse(m.date || e.date)) ? new Date(Date.parse(m.date || e.date)).toISOString() : nowIso(),
            fetched_at: nowIso(), attachments: atts, excerpt: m.text.replace(/\s+/g, ' ').slice(0, 300),
            suggest: null, triage: null, accepted: null, history: [{ at: nowIso(), action: 'fetched' }],
          };
          if (looksCourt(`${m.subject}\n${m.text}`)) {
            // 法院送达短信：交给 court_fetch（只开 zxfw 官方链接、案号唯一命中即归位）；处理完这条就算办结
            meta.kind = 'court';
            let r;
            try { r = await courtImpl({ text: `${m.subject}\n${m.text}` }); } catch (err) { r = { status: 'error', error: err.message, documents: [] }; }
            meta.court = courtMetaOf(r);
            // 已归进项目＝办结；留在中转站或没下成的保持待处理，让用户在看板上看到
            const filed = r.collected?.batch || (r.status === 'duplicate' && r.previous?.project);
            meta.status = filed ? 'done' : 'new';
            if (meta.status === 'done') meta.history.push({ at: nowIso(), action: 'court_done' });
            res.court.push({ id, ...meta.court });
          } else {
            meta.suggest = suggestFor(m, metas, (projCache ||= listProjects()));
          }
          writeJsonAtomic(path.join(dir, 'meta.json'), meta);
          metas.push(meta);
          res.added.push(summary(meta));
          ch.mail.added++;
          if (meta.kind === 'court') ch.mail.court++;
          log.push(logOfMeta(meta));
        }
        ch.mail.status = 'ok';
      }
    }
    flush({ stage: 'feishu', current: undefined });
    // —— 飞书 12368 群分支：配置缺失/失败只记进 feishu 字段与 errors，不拖垮邮箱
    try {
      // 飞书窗口：从上次飞书收取成功往回找（多看 1 小时重叠，靠消息 id 去重），至少 24 小时、最多 7 天——
      // ZCode 周末没开，周一一收也能补上周五晚的送达短信；首次按「首次回看天数」
      const fsLast = Date.parse(seen.feishu_last_at || '');
      const fsMinutes = Math.min(7 * 1440, Math.max(1440, Number.isFinite(fsLast) ? Math.ceil((Date.now() - fsLast) / 60000) + 60 : cfg.since_days * 1440));
      ch.feishu = { status: 'fetching', minutes: fsMinutes, total: 0, done: 0 };
      flush();
      const fr = await feishuImpl({ seenSet, courtImpl, minutes: fsMinutes, log, onProgress: (p) => { ch.feishu = { ...p }; flush(); } });
      if (fr.status === 'ok') seen.feishu_last_at = startedAt;
      // 注入的假飞书（自检）不回调进度：按返回值补齐终态
      ch.feishu = { ...ch.feishu, status: fr.status, minutes: fsMinutes, ignored: fr.ignored ?? ch.feishu.ignored ?? 0, added: fr.added.length };
      res.feishu = { status: fr.status, processed: fr.added.length, ignored: fr.ignored, errors: fr.errors || [], minutes: fsMinutes };
      res.added.push(...fr.added);
      res.court.push(...fr.court);
      res.errors.push(...(fr.errors || []));
    } catch (e) {
      res.feishu = { status: 'error', processed: 0, errors: [String(e?.message || e)] };
      res.errors.push(...res.feishu.errors);
      ch.feishu = { ...ch.feishu, status: 'failed' };
      log.push({ ch: 'feishu', type: 'error', error: res.feishu.errors[0] });
    }
    // last_fetch_at 只在邮箱分支没失败时前移：失败时保持旧锚点，邮箱窗口不丢；飞书是固定 24 小时窗＋id 去重，不受影响
    if (res.status !== 'list_failed') seen.last_fetch_at = startedAt;
    writeJsonAtomic(seenFile, { ...seen, ids: [...seenSet].slice(-3000) });
    res.channels = ch;
    res.log = log.entries;
    // 收完的结论也留在进度文件里：弹窗关了以后，首页「上次收取明细」还能翻出来核对
    flush({ finished_at: nowIso(), result: { status: res.status, skipped: res.skipped, first_run: firstRun, errors: res.errors, auto: !!args.auto } });
    return res;
  } finally {
    writeProgress({ running: false, stage: 'done' });
    try { fs.rmSync(FETCH_LOCK(), { recursive: true, force: true }); } catch { /* */ }
  }
}

/**
 * 收件渠道就绪情况（设置页自检用）。test=true 时真连并真登录一次：himalaya 读版本＋账号 imap.server 指向回环时探端口
 * （探不通按设置的「本地桥启动命令」拉起一次再探）＋真实登录列一封信封（授权码被删/改错当场报）、飞书换一次凭证。
 * list_chats=true 且飞书连通时带机器人所在的群列表（设置页「检测群」用）。
 * deps 可注入（自检）：runImpl 给 himalaya，fetchImpl 给飞书，imapFile/probeImpl/spawnImpl 给配置路径、端口探活与拉桥。
 */
export async function inboxChannels({ test = false, list_chats = false, runImpl, fetchImpl, bin = himalayaBin(), imapFile, probeImpl = probeTcp, spawnImpl } = {}) {
  const cfg = getConfig();
  const raw = feishuSettings();
  // verified＝这次真连过并通过；只查配置时为 false（界面显示「已配置」而不是「已连通」）
  const mail = { ok: !!bin, verified: false, bin, account: cfg.mail.account || '', mailbox: cfg.mail.mailbox, since_days: cfg.mail.since_days, auto_minutes: cfg.mail.auto_minutes, error: '' };
  if (!bin) mail.error = '本机没有 himalaya（读邮件的命令行工具）';
  else if (test) {
    const h = await himalayaCheck(bin, runImpl);
    mail.ok = h.ok;
    mail.version = h.version;
    mail.error = h.error;
    // --version 不碰网络，测不出「配置指向的本地桥没在跑」（2026-11-30 真机故障）：
    // imap.server 指向回环时真探一次端口；探不通且设置里填了「本地桥启动命令」就自动拉起一次再探（只拉一次，起没起来以重探为准）
    if (h.ok) {
      const srv = himalayaImapServer(mail.account, imapFile);
      let reachable = true;
      if (srv?.loopback) {
        reachable = await probeImpl(srv.host, srv.port, 3000);
        if (!reachable) {
          const cmd = String(cfg.mail.bridge_start || '').trim();
          if (cmd) {
            startBridge(cmd, spawnImpl);
            await new Promise((res) => setTimeout(res, 3000));
            reachable = await probeImpl(srv.host, srv.port, 3000);
            if (reachable) mail.note = `本地桥（${srv.host}:${srv.port}）没在跑，已按设置的启动命令拉起`;
            else mail.error = `${refusalHint(srv.port)}（已按设置的启动命令自动拉起过一次，还是连不上：桥可能起得慢，等十几秒再点一次「测试连接」；仍不行就检查填的命令是否写对。）`;
          } else {
            mail.error = refusalHint(srv.port);
          }
        }
      }
      // 通道通了还要真登录一次（列 1 封信封即止）：授权码被删/改错时，--version 和探端口都测不出来（2026-12-01 真机缺口）
      if (reachable) {
        const ls = await listEnvelopes({ bin, account: mail.account, mailbox: mail.mailbox, pageSize: 1 }, runImpl);
        mail.ok = ls.ok;
        mail.verified = ls.ok;
        if (!ls.ok) mail.error = ls.error;
      } else {
        mail.ok = false;
        mail.verified = false;
      }
    }
  }
  // 配置态只解析不联网；test=true 才真连（换一次凭证）。off＝停用或没配（不用飞书），不算未就绪
  const r = resolveFeishu(raw);
  const feishu = {
    ok: r.ok, off: !!r.off, verified: false, enabled: raw.enabled, source: r.ok ? r.source : (raw.app_id ? 'direct' : raw.config_path ? 'file' : ''),
    app_id: raw.app_id, config_path: raw.config_path, chat_id: r.chatId || raw.chat_id || '',
    error: r.ok ? '' : r.error,
  };
  if (test && r.ok) {
    const t = await feishuTest(raw, ...(fetchImpl ? [{ fetchImpl }] : []));
    feishu.ok = t.ok;
    feishu.verified = t.ok;
    feishu.error = t.ok ? '' : t.error;
  }
  // 检测群恰恰是「还没填群 id」的时候用：不能以 r.ok（要求群 id）为前提，feishuChats 自己只要求凭证
  if (test && list_chats && !r.off) {
    const x = await feishuChats(raw, ...(fetchImpl ? [{ fetchImpl }] : []));
    feishu.chats = x.chats;
    feishu.chats_error = x.ok ? '' : x.error;
  }
  return { mail, feishu };
}

// ---------------------------------------------------------------- 自动收取

/** 自动收取的状态（看板/设置显示用）。 */
export function mailAutoState() {
  const seen = readJson(SEEN_FILE(), {}) || {};
  return { minutes: getConfig().mail.auto_minutes, baseline: !!seen.last_fetch_at, last_fetch_at: seen.last_fetch_at || '', last_auto: seen.last_auto || null };
}

/**
 * 定时器每分钟调一次：到点就收（不经 AI，只做收取、法院送达自动处理、按规则猜去向）。
 * 不收的情况：关了（0）、还没手动成功收过一次（不在用户不知情时首次把邮箱搬进来）、离上次收取或上次尝试不到间隔。
 * 失败也记下尝试时间，下一个间隔再试，不会每分钟重试。返回 {ran, reason?, result?}。
 */
export async function mailAutoTick({ now = Date.now(), fetchImpl = mailFetch } = {}) {
  const st = mailAutoState();
  if (!st.minutes) return { ran: false, reason: 'off' };
  if (!st.baseline) return { ran: false, reason: 'no_baseline' };
  const last = Math.max(Date.parse(st.last_fetch_at) || 0, Date.parse(st.last_auto?.at) || 0);
  if (now - last < st.minutes * 60000) return { ran: false, reason: 'not_due' };
  const mark = (patch) => {
    const f = SEEN_FILE();
    withFileLock(f, () => writeJsonAtomic(f, { ...(readJson(f, {}) || {}), last_auto: patch }));
  };
  mark({ at: new Date(now).toISOString(), status: 'running' });
  let r;
  try { r = await fetchImpl({ auto: true }); } catch (e) { r = { status: 'error', added: [], court: [], errors: [String(e?.message || e)] }; }
  mark({ at: new Date(now).toISOString(), status: r.status, added: (r.added || []).length, court: (r.court || []).length, error: r.status === 'ok' ? (r.errors || []).join('；').slice(0, 300) : (r.errors || []).join('；').slice(0, 300) });
  return { ran: true, result: r };
}

// ---------------------------------------------------------------- 查看

/** 看板用的草稿状态（不带产出清单与日志）。running＝进程还在（含疑似卡住），沿用旧字段。 */
function draftBrief(m) {
  const v = draftView(m);
  return { started_at: v.started_at, status: v.status, minutes: v.minutes, running: v.status === 'running' || v.status === 'stuck', outputs: v.outputs.length, reply_draft: v.reply_draft };
}

export function summary(m) {
  return {
    id: m.id, source: m.source || 'mail', chat: m.chat || '', signals: m.signals || null, status: m.status, kind: m.kind, subject: m.subject, from: m.from, received_at: m.received_at,
    attachments: (m.attachments || []).map((a) => a.name), excerpt: m.excerpt,
    suggest: m.suggest, triage: m.triage, court: m.court || null, accepted: m.accepted,
    draft: m.draft ? draftBrief(m) : null,
    replied: (m.replies || []).length,
  };
}

/** 收件条目清单。status：open（待处理，默认）/ all / accepted / ignored / done。AI 判为「不是任务」的不算待处理。 */
export function inboxList({ status = 'open', limit = 50 } = {}) {
  const list = allMetas()
    .filter((m) => status === 'all' || (status === 'open' ? OPEN.has(m.status) && m.triage?.is_task !== false : m.status === status || (status === 'skipped' && OPEN.has(m.status) && m.triage?.is_task === false)))
    .sort((a, b) => String(b.received_at).localeCompare(String(a.received_at)));
  return list.slice(0, limit).map(summary);
}

/**
 * 看板用：待处理条数 + 前几条；首轮初稿已出、还没回信的（replies，待定稿回信）；
 * 首轮初稿还在跑、疑似卡住或失败的（drafts，看板显示运行分钟数，失败给「看日志」「重跑」）。
 */
export function inboxBoard() {
  const open = inboxList({ status: 'open', limit: 200 });
  const untriaged = open.filter((m) => !m.triage && m.kind === 'mail').length;
  const withDraft = allMetas()
    .filter((m) => m.status === 'accepted' && m.draft && !(m.replies || []).length)
    .sort((a, b) => String(b.draft.started_at).localeCompare(String(a.draft.started_at)))
    .map(summary);
  const replies = withDraft.filter((m) => m.draft.status === 'done').slice(0, 12);
  const drafts = withDraft.filter((m) => m.draft.status !== 'done').slice(0, 12);
  return { open: open.length, untriaged, items: open.slice(0, 12), replies, drafts, auto: mailAutoState() };
}

/** 一条的完整内容（正文最多 maxChars 字）。 */
export function inboxRead(id, { maxChars = 20000 } = {}) {
  const dir = itemDir(id);
  const meta = readMeta(id);
  let body = '';
  try { body = fs.readFileSync(path.join(dir, 'body.md'), 'utf8'); } catch { /* */ }
  return { ...summary(meta), to: meta.to, cc: meta.cc, date: meta.date, body: body.slice(0, maxChars), truncated: body.length > maxChars, dir, attachment_dir: path.join(dir, 'attachments') };
}

// ---------------------------------------------------------------- 分诊（AI 写判断，不动文件）

const TASK_TYPES = ['合同审核', '出具意见', '咨询回复', '起草文书', '诉讼材料', '其他'];

export function inboxTriage(id, t = {}) {
  const meta = readMeta(id);
  if (!meta) throw new UserError(`收件条目不存在：${id}`);
  const triage = {
    is_task: t.is_task !== false,
    summary: String(t.summary || '').slice(0, 300),
    task_type: TASK_TYPES.includes(t.task_type) ? t.task_type : (t.task_type ? '其他' : ''),
    client: safeName(t.client || '', 120),
    item_category: String(t.item_category || '').trim(),
    item_name: safeName(t.item_name || '', 60),
    due: /^\d{4}-\d{2}-\d{2}$/.test(String(t.due || '')) ? t.due : '',
    reason: String(t.reason || '').slice(0, 300),
    at: nowIso(),
  };
  let project = null;
  if (t.project) {
    const p = resolveProject(t.project);
    project = { project_id: p.id, project_name: p.name, item_rel: t.item_rel ? resolveItem(p.id, t.item_rel).rel : '', via: 'ai', reason: triage.reason || `AI 分诊${triage.client ? `：客户「${triage.client}」` : ''}` };
  }
  return summary(updateMeta(id, (m) => {
    m.triage = triage;
    if (project) m.suggest = project;
    m.history.push({ at: nowIso(), action: 'triaged', is_task: triage.is_task });
    return m;
  }));
}

// ---------------------------------------------------------------- 确认（用户点了才调）

function moveFile(src, dst) {
  try { fs.renameSync(src, dst); } catch (e) {
    if (e.code !== 'EXDEV' && e.code !== 'EPERM') throw e;
    fs.copyFileSync(src, dst);
    fs.rmSync(src, { force: true });
  }
}

/** 项目里收「客户来件」的目录：事项卷→事项/01_客户文件；诉讼→02_客户提供；专项→02_客户提供；其他→01_收到材料。 */
function clientDocsDir(p, itemDir) {
  if (itemDir) return path.join(itemDir, presetOf(p.category).item_structure?.dirs?.[0] || '01_客户文件');
  const matter = readJson(path.join(p.root, 'matter.json'), {}) || {};
  const role = matter.layout?.dirs?.client_docs || presetOf(p.category).directories.find(([, r]) => r === 'client_docs')?.[0] || '01_收到材料';
  return path.join(p.root, role);
}

/**
 * 确认收件：
 *   project（已有项目）或 create {category, client, name, case_number}（新建项目）二选一；
 *   顾问/专项项目还要 item_rel（已有事项）或 item {category, name}（新建事项）。
 * 正文存为「YYMMDD_邮件_主题.md」（微信条目为 YYMMDD_微信_主题.md），附件原名，一起移进客户来件目录（诉讼/其他项目放进以邮件命名的子文件夹）。
 */
export function inboxAccept(id, opts = {}) {
  const meta = readMeta(id);
  if (!meta) throw new UserError(`收件条目不存在：${id}`);
  if (meta.status !== 'new') throw new UserError(`这封邮件已经${{ accepted: '归入项目', ignored: '忽略', done: '处理完' }[meta.status] || meta.status}了`);
  if (!opts.project && !opts.create) throw new UserError('要么指定已有项目（project），要么给出新建项目（create）');
  let created = null;
  let p;
  if (opts.create) {
    const r = createProject({ ...opts.create, notes: opts.create.notes || `由${meta.source === 'wechat' ? `微信（${meta.chat}）` : '邮件'}「${meta.subject}」新建` });
    created = r.project;
    p = resolveProject(r.project.root);
  } else p = resolveProject(opts.project);
  let item = null;
  if (ITEM_CATEGORIES.includes(p.category)) {
    if (opts.item_rel) item = resolveItem(p.id, opts.item_rel);
    else if (opts.item?.name) {
      const r = addCounselItem(p.id, { category: opts.item.category, name: opts.item.name });
      item = { rel: r.rel.replace(/\\/g, '/'), dir: r.item_dir, created: true };
    } else throw new UserError(`「${p.name}」是${p.category_label}项目，要指定事项（已有事项 item_rel，或新建事项 item {category, name}）`);
  }
  const base = clientDocsDir(p, item?.dir);
  const label = meta.source === 'wechat' ? '微信' : '邮件';
  const sub = item ? '' : safeName(`${ymd6(new Date(meta.received_at))}_${label}_${meta.subject || '无主题'}`, 60);
  const dest = sub ? path.join(base, sub) : base;
  fs.mkdirSync(dest, { recursive: true });
  const src = itemDir(id);
  const files = [];
  const bodyName = uniqueName(dest, `${ymd6(new Date(meta.received_at))}_${label}_${safeName(meta.subject || '无主题', 40)}.md`);
  fs.copyFileSync(path.join(src, 'body.md'), path.join(dest, bodyName));
  files.push({ from: 'body.md', to: path.join(dest, bodyName), copied: true });
  for (const a of meta.attachments || []) {
    const from = path.join(src, 'attachments', a.name);
    if (!fs.existsSync(from)) continue;
    const name = uniqueName(dest, a.name);
    moveFile(from, path.join(dest, name));
    files.push({ from: path.join('attachments', a.name), to: path.join(dest, name) });
  }
  // 同一线程的后续来信（客户回复）归到原来那封所在的事项：记下接的是哪一封，事项里追加文件、不新建
  const sug = meta.suggest;
  const threadOf = sug?.via === 'thread' && sug.thread_of && sug.project_id === p.id && (sug.item_rel || '') === (item?.rel || '') ? sug.thread_of : '';
  const accepted = {
    project_id: p.id, project_name: p.name, root: p.root, category: p.category, item_rel: item?.rel || '',
    created_project: !!created, created_item: !!item?.created, dest, files, at: nowIso(), ...(threadOf ? { thread_of: threadOf } : {}),
  };
  return summary(updateMeta(id, (m) => {
    m.status = 'accepted';
    m.accepted = accepted;
    m.history.push({ at: nowIso(), action: 'accepted', project: p.name, item_rel: accepted.item_rel });
    return m;
  }));
}

/** 忽略 / 恢复 / 撤销归入（附件搬回收件箱；新建的项目与事项保留，告诉用户要删请自己删）/ 办结（不回信）。 */
export function inboxDismiss(id, action = 'ignore') {
  const meta = readMeta(id);
  if (!meta) throw new UserError(`收件条目不存在：${id}`);
  if (action === 'ignore') {
    if (meta.status !== 'new') throw new UserError('只有待处理的邮件能忽略');
    return summary(updateMeta(id, (m) => { m.status = 'ignored'; m.history.push({ at: nowIso(), action: 'ignored' }); return m; }));
  }
  if (action === 'restore') {
    if (!['ignored', 'done'].includes(meta.status) && meta.triage?.is_task !== false) throw new UserError('只有忽略过、处理完或判为非任务的邮件能恢复');
    return summary(updateMeta(id, (m) => {
      m.status = 'new';
      if (m.triage) m.triage.is_task = true;
      m.history.push({ at: nowIso(), action: 'restored' });
      return m;
    }));
  }
  if (action === 'undo') {
    if (meta.status !== 'accepted') throw new UserError('这封邮件还没归入项目');
    const src = itemDir(id);
    const missing = [];
    for (const f of meta.accepted.files || []) {
      if (!fs.existsSync(f.to)) { missing.push(path.basename(f.to)); continue; }
      if (f.copied) fs.rmSync(f.to, { force: true });
      else moveFile(f.to, path.join(src, f.from));
    }
    try { if (meta.accepted.dest && !meta.accepted.item_rel && !fs.readdirSync(meta.accepted.dest).length) fs.rmdirSync(meta.accepted.dest); } catch { /* */ }
    const was = meta.accepted;
    const r = summary(updateMeta(id, (m) => {
      m.status = 'new';
      m.accepted = null;
      m.history.push({ at: nowIso(), action: 'undone', project: was.project_name });
      return m;
    }));
    return { ...r, undone: { project_name: was.project_name, created_project: was.created_project, created_item: was.created_item, item_rel: was.item_rel, missing } };
  }
  if (action === 'done') {
    if (meta.status !== 'accepted') throw new UserError('只有已归入项目的邮件能标记办结');
    return summary(updateMeta(id, (m) => { m.status = 'done'; m.reply_pending = null; m.history.push({ at: nowIso(), action: 'closed_without_reply' }); return m; }));
  }
  throw new UserError(`不认识的操作：${action}（ignore / restore / undo / done）`);
}

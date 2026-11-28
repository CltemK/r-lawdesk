// 【已冻结 2026-11-27】用户决定：微信夹杂语音、电话，上下文不一定都在微信里，AI 不一定能判断是否需要承办——先打磨邮件与法院短信。
// 本模块的 MCP 工具（wechat_watchlist / wechat_intake）已从 server.mjs 撤下，代码与模块级自检保留，解冻时重新注册即可。
//
// 微信疑似任务（2026-11-27 探索）：微信里任务、寒暄、转发、群通知混在一起，只做「提醒」——进收件箱标「微信·疑似」，用户点了才建。
//
// 分工：读聊天记录交给 AI（与每日简报读微信同一套工具 wechat-decrypt，只看关注的会话），AI 把它认为是任务的消息交给 wechat_intake；
// 本模块不信任 AI 的判断，按固定规则再筛一道（三层过滤的后两层由代码兜底）：
//   ① 关注会话：设置里列的群/联系人（名字包含即算），加上在办项目的客户简称（可关）；
//   ② 强信号：带了文件、出现案号；弱信号：请求类用语（帮忙看下/审一下/出个意见/起草/截止…）、@律师；
//   ③ AI 置信度：low 一律略过。
// 关注会话里有任一信号或 AI 判 high → 待处理；不在关注会话的只有「强信号 + high」才进；其余记为「判为非任务」（可恢复，不打扰）。
// 文件按文件名去本机微信文件目录里找（WeChat 4：<账号>/msg/file/YYYY-MM/；3.x：<账号>/FileStorage/File/YYYY-MM/），找到就复制进收件箱。
// 微信不能代发：回复只出草稿，由律师复制到微信里发。

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { UserError, clientShort, getConfig, listProjects, normName, nowIso, writeJsonAtomic } from './store.mjs';
import { parseSms } from './court.mjs';
import { wechatAccountDir } from './digest.mjs';
import { allMetas, inboxDir, suggestFor, summary, uniqueName } from './inbox.mjs';

const ASK = /帮忙|麻烦|请(您|你)?(看|审|改|出|起草|准备|核|确认)|审(一)?下|看(一)?下|过(一)?下|出(个|一份)?(意见|方案|函)|起草|拟(一份|个)?|修改|改(一)?下|把关|截止|之前(给|发|回)|今天|明天|后天|周[一二三四五六日天]前|尽快|急/;

/** 关注会话：设置的群/联系人 + （可选）在办项目客户简称。 */
export function watchlist() {
  const cfg = getConfig().wechat;
  let clients = [];
  if (cfg.auto_clients) {
    try {
      clients = [...new Set(listProjects().filter((p) => p.status !== 'closed' && p.client).map((p) => clientShort(p.client)).filter((x) => normName(x).length >= 2))];
    } catch { clients = []; }
  }
  return { chats: cfg.chats, auto_clients: cfg.auto_clients, clients };
}

export function inWatch(chat, wl = watchlist()) {
  const c = normName(chat);
  if (!c) return '';
  // 多个都包含时取最长的（「某某集团」与「某某」都对上时认前者）
  const longest = (list) => list.filter((x) => c.includes(normName(x))).sort((a, b) => normName(b).length - normName(a).length)[0] || '';
  return longest(wl.chats) || (wl.auto_clients ? longest(wl.clients) : '');
}

export function signalsOf({ quote = '', context = '', files = [] }, lawyer = getConfig().default_lawyer) {
  const text = `${quote}\n${context}`;
  const name = String(lawyer || '').replace(/律师$/, '');
  return {
    files: files.length,
    case_numbers: parseSms(text).case_numbers,
    ask: ASK.test(text),
    mention: /@\S*律师/.test(text) || (name.length >= 2 && text.includes(`@${name}`)),
  };
}

function monthDirs(base) {
  try { return fs.readdirSync(base).filter((n) => /^\d{4}-\d{2}$/.test(n)).sort().reverse(); } catch { return []; }
}

/** 在本机微信文件目录里按文件名找（给了月份先找该月，否则找最近 3 个月）；绝对路径必须在微信账号目录内。 */
export function findWechatFile(f, accountDir = wechatAccountDir()) {
  const want = typeof f === 'string' ? { name: f } : (f || {});
  const name = path.basename(String(want.name || want.path || ''));
  if (!name) return '';
  if (want.path && path.isAbsolute(want.path)) {
    if (!accountDir) return '';
    const abs = path.resolve(want.path);
    const root = path.resolve(accountDir);
    const inside = process.platform === 'win32' ? abs.toLowerCase().startsWith(root.toLowerCase() + path.sep) : abs.startsWith(root + path.sep);
    return inside && fs.existsSync(abs) && fs.statSync(abs).isFile() ? abs : '';
  }
  if (!accountDir) return '';
  for (const base of [path.join(accountDir, 'msg', 'file'), path.join(accountDir, 'FileStorage', 'File')]) {
    const months = monthDirs(base);
    const order = want.month && months.includes(want.month) ? [want.month, ...months.filter((m) => m !== want.month)] : months;
    for (const m of order.slice(0, want.month ? 4 : 3)) {
      const p = path.join(base, m, name);
      if (fs.existsSync(p)) return p;
    }
  }
  return '';
}

const parseTime = (t) => {
  const s = String(t || '').trim().replace(' ', 'T');
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : nowIso();
};

function bodyMd(it, chat, atts, missing) {
  return [
    `# 微信 · ${chat}`,
    '',
    `- 发送人：${it.sender || '（未知）'}`,
    `- 时间：${it.time || ''}`,
    atts.length ? `- 文件：${atts.map((a) => a.name).join('，')}` : null,
    missing.length ? `- 没在本机微信目录找到的文件：${missing.join('，')}（请在微信里另存后放进事项）` : null,
    '',
    '---',
    '',
    String(it.quote || '').split(/\r?\n/).map((l) => `> ${l}`).join('\n'),
    it.context ? `\n上下文：\n\n${it.context}` : null,
    '',
  ].filter((x) => x !== null).join('\n');
}

/**
 * 收 AI 从微信里挑出的疑似任务。items[]：{chat, sender, time, quote, context?, files?, summary?, task_type?, confidence, reason?}。
 * 返回 {added[], skipped[], duplicates, errors[]}；skipped 也落盘（判为非任务，可恢复），方便回看误判。
 */
export function wechatIntake(items = [], { accountDir = wechatAccountDir() } = {}) {
  if (!Array.isArray(items) || !items.length) throw new UserError('items 不能为空');
  const wl = watchlist();
  const metas = allMetas();
  let projects = null;
  const added = [];
  const skipped = [];
  const errors = [];
  let duplicates = 0;
  for (const it of items.slice(0, 50)) {
    const chat = String(it.chat || '').trim();
    const quote = String(it.quote || '').trim();
    if (!chat || !quote) { errors.push('缺会话名或原话，跳过一条'); continue; }
    const id = `wx-${crypto.createHash('sha1').update(`${chat}|${it.time || ''}|${quote}`).digest('hex').slice(0, 12)}`;
    const dir = path.join(inboxDir(), id);
    if (fs.existsSync(path.join(dir, 'meta.json'))) { duplicates++; continue; }
    const wanted = Array.isArray(it.files) ? it.files : [];
    const found = [];
    const missing = [];
    for (const f of wanted) {
      const p = findWechatFile(f, accountDir);
      if (p) found.push(p); else missing.push(path.basename(String(typeof f === 'string' ? f : f?.name || f?.path || '')));
    }
    const sig = signalsOf({ quote, context: it.context, files: wanted });
    const watched = inWatch(chat, wl);
    const conf = ['high', 'medium', 'low'].includes(it.confidence) ? it.confidence : 'medium';
    const strong = sig.files > 0 || sig.case_numbers.length > 0;
    const weak = sig.ask || sig.mention;
    let gate = '';
    if (conf === 'low') gate = 'AI 置信度低';
    else if (watched && !(strong || weak || conf === 'high')) gate = '关注会话里，但没有文件、案号、请求用语，AI 也没判高置信';
    else if (!watched && !(strong && conf === 'high')) gate = '不在关注会话，且不是「带文件或案号 + 高置信」';
    fs.mkdirSync(path.join(dir, 'attachments'), { recursive: true });
    const atts = [];
    for (const p of found) {
      const name = uniqueName(path.join(dir, 'attachments'), path.basename(p));
      fs.copyFileSync(p, path.join(dir, 'attachments', name));
      atts.push({ name, size: fs.statSync(p).size, type: '' });
    }
    fs.writeFileSync(path.join(dir, 'body.md'), bodyMd(it, chat, atts, missing), 'utf8');
    const subject = String(it.summary || '').trim() || quote.replace(/\s+/g, ' ').slice(0, 30);
    const meta = {
      id, source: 'wechat', kind: 'wechat', status: 'new', chat, watched,
      subject, from: { name: String(it.sender || ''), email: '' }, to: [], cc: [],
      date: String(it.time || ''), received_at: parseTime(it.time), fetched_at: nowIso(),
      attachments: atts, missing_files: missing, excerpt: quote.replace(/\s+/g, ' ').slice(0, 300),
      signals: { ...sig, watched: watched || '', confidence: conf },
      message_id: '', in_reply_to: '', references: [],
      suggest: null,
      triage: gate
        ? { is_task: false, summary: subject, task_type: '', client: '', item_category: '', item_name: '', due: '', reason: `自动略过：${gate}`, at: nowIso() }
        : { is_task: true, summary: subject, task_type: String(it.task_type || ''), client: '', item_category: '', item_name: String(it.summary || '').trim().slice(0, 20), due: '', reason: String(it.reason || ''), at: nowIso() },
      accepted: null, history: [{ at: nowIso(), action: 'wechat_intake', gate }],
    };
    if (!gate) meta.suggest = suggestFor({ subject: chat, text: `${quote}\n${it.context || ''}`, from: [{ name: meta.from.name, email: '' }], in_reply_to: '', references: [] }, metas, (projects ||= listProjects()));
    writeJsonAtomic(path.join(dir, 'meta.json'), meta);
    metas.push(meta);
    (gate ? skipped : added).push({ ...summary(meta), gate });
  }
  return { added, skipped, duplicates, errors, watchlist: wl };
}

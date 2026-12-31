#!/usr/bin/env node
// r-lawdesk · RSY
// 后台无人值守会话的护栏（PreToolUse）：只管带 LAWDESK_DRAFT 环境变量的无头会话——工作台起的邮件首轮初稿（draft.mjs）
// 与前置工作（prep.mjs，2026-12-09），普通会话由启动器 guard.sh / guard-win.cmd 在起 node 之前就放行。
// 联网与外部检索放行（用户 2026-11-27 定：起草要能查法条类案）。
// 拦：收发邮件、把材料往外发（上传/推送类命令）、未授权的云端 OCR、工作台里改收件箱/发信/设置/再起一轮的工具、写出项目目录、改原件目录、
// 弹登录窗的工具与打开浏览器的命令（2026-11-28：后台会话不往律师屏幕上弹窗）。
// 拦截方式：退出码 2 + stderr 说明原因（与 Claude Code 钩子同约定）；其余一律退出 0 放行，不输出任何内容。
// 本文件导出 decide() 供自检直接调用。

import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 发信：邮件客户端与发信命令一律不许（回信只能由用户在看板上预览后点发送）
const MAIL_CMD = /(^|[\s;&|(`"'])(himalaya|Send-MailMessage|sendmail|mutt|msmtp|swaks|blat)(\.exe)?(?=$|[\s;&|)`"'])|smtps?:\/\/|\bSmtpClient\b|\bnodemailer\b|\bsmtplib\b/i;
// 往外发材料：上传、推送、远程拷贝（只读的下载、检索不拦）
const UPLOAD_CMD = /(^|[\s;&|(`"'])(scp|sftp|ftp|rsync|ssh)(\.exe)?(?=$|[\s;&|)`"'])|\bgit\s+push\b|\bcurl\b[^|;&]*\s(-d|--data[\w-]*|-F|--form[\w-]*|-T|--upload-file|-X\s*(POST|PUT|PATCH))\b|\bwget\b[^|;&]*--post-(data|file)|\b(Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\b[^|;&]*-(Method\s+(Post|Put|Patch)|InFile|Body)\b/i;
// 云端 OCR（mineru.net）＝材料外发，须设置里已授权
const CLOUD_OCR_CMD = /(^|[\s;&|(`"'])mineru-open-api(\.cmd|\.exe)?(?=$|[\s;&|)`"'])|\bmineru\b[^|;&]*--remote\b/i;
const SHELL_TOOL = /bash|shell|terminal|powershell|command|exec/i;
const SHELL_MUTATE = /(?:^|[\s;&|])(?:rm|del|erase|mv|move|cp|copy|rmdir|rd|ren|rename|touch|tee|chmod|chown|attrib|sed\s+-i|perl\s+-[^\s]*i|Set-Content|Add-Content|Out-File|Remove-Item|Move-Item|Copy-Item|Rename-Item|New-Item|Clear-Content)(?:\.exe)?(?=$|[\s;&|"'])|>{1,2}\s*[^\s&]|writeFileSync|writeFile\(|open\([^)]*['"][wa]/i;
const WRITE_TOOL = /write|edit|create|delete|remove|move|rename|notebook/i;
// 工作台 MCP 工具采用严格只读/材料预处理白名单（避免新增写入/外部同步/执行类工具漏网）
const LAWDESK_ALLOW = new Set([
  'workflow_brief', 'lawdesk_tools', 'lawdesk_board', 'project_list', 'project_info', 'deadline_rules',
  'material_scan', 'material_update', 'material_progress', 'prep_status',
  'contract_host_check', 'delivery_check', 'kb_status', 'kb_search', 'kb_read',
  'checklist_list', 'checklist_get', 'habit_list',
]);
// 外部 MCP 里明显是发消息/发邮件的工具
const SEND_TOOL = /send|mail|email|smtp|message_create|post_message|reply/i;
// 登录/授权类工具（风鸟 riskbird_open_login、LawMCP login_panel 等）：会在用户屏幕上弹登录窗，无人值守没人扫码，
// 窗口一直挂着（2026-11-28 真机首跑踩到）。拦下后会话按纪律把「未登录未查」写进待确认事项。
const LOGIN_TOOL = /(^|_)(open_)?log_?in(_|$)|login_panel|sign_?in|oauth|authorize|open_auth/i;
// 在用户桌面上打开浏览器/网页的命令（同理：后台会话不该往屏幕上弹窗）
const BROWSER_CMD = /(^|[\s;&|(`"'])(xdg-open|open|start|explorer(\.exe)?)\s+(""\s+)?['"]?https?:\/\/|\bStart-Process\b[^|;&]*['"]?https?:\/\//i;

const within = (root, p) => {
  const r = path.resolve(root);
  const f = path.resolve(r, p);
  const a = process.platform === 'win32' ? r.toLowerCase() : r;
  const b = process.platform === 'win32' ? f.toLowerCase() : f;
  return b === a || b.startsWith(a + path.sep);
};

/** 原件目录（各目录预设里标只读的，包含真实【只读】后缀与专项卷委托材料）：后台会话一律不写。 */
export const READONLY_DIR = /[\\/](?:01_委托材料|01_客户文件|02_客户提供|06_对方提交|07_法院文件)(?:【只读】)?(?:[\\/]|$)/;
const READONLY_DIR_NAME = /(?:^|[\\/\s"'`])(?:01_委托材料|01_客户文件|02_客户提供|06_对方提交|07_法院文件)(?:【只读】)?(?=$|[\\/\s"'`])/;

// 已授权云端 OCR 的默认识别服务端点；自定义 endpoint 主机由入口参数 cloudOcrHosts 传入
const CLOUD_OCR_HOST = /(?:^|\.)(?:paddleocr\.aistudio-app\.com|mineru\.net)$/i;
const hostOf = (s) => {
  const str = String(s || '').trim();
  const m = str.match(/https?:\/\/([^\s/"'<>|;&]+)/i) || str.match(/^([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d+)?$/i);
  return m ? m[1].toLowerCase() : '';
};

/** cloudOcr=true 时允许命令行把材料 POST 给已配置的云端 OCR 端点；要求命令中所有 http(s) 目标主机均为已授权 OCR 端点，防止混传他站。 */
export function isAllowedCloudOcrUpload(cmd, { cloudOcr = false, cloudOcrHosts = [] } = {}) {
  if (!cloudOcr) return false;
  const extra = new Set(cloudOcrHosts.map(hostOf).filter(Boolean));
  const urls = String(cmd || '').match(/https?:\/\/[^\s/"'<>|;&]+/gi) || [];
  const hosts = urls.map(hostOf).filter(Boolean);
  return hosts.length > 0 && hosts.every((h) => CLOUD_OCR_HOST.test(h) || extra.has(h));
}

// 交叉复核只读子会话的 MCP 白名单（绝对只读、严禁递归调用 cross_review）
const CROSS_REVIEW_LAWDESK_ALLOW = new Set([
  'project_list', 'project_info', 'deadline_rules', 'kb_status', 'kb_search', 'kb_read',
  'checklist_list', 'checklist_get', 'habit_list', 'contract_host_check',
]);

/** 判定：返回 '' 放行，否则返回拦截原因。 */
export function decide(payload, env = process.env, { cloudOcr = false, cloudOcrHosts = [] } = {}) {
  const isCrossReview = !!env.LAWDESK_CROSS_REVIEW;
  if (!env.LAWDESK_DRAFT && !isCrossReview) return '';
  const name = String(payload?.tool_name || payload?.toolName || payload?.tool?.name || payload?.name || '');
  const input = payload?.tool_input || payload?.toolInput || payload?.input || payload?.arguments || {};
  const root = env.LAWDESK_DRAFT_ROOT || payload?.cwd || '';
  const prep = !!env.LAWDESK_PREP; // 前置工作会话：提示语里指向小结的「待律师确认或决策的事项」
  const why = (s) => isCrossReview
    ? `【律所工作台】交叉复核只读会话不允许${s}。请保持严格只读并直接输出评审 JSON。`
    : `【律所工作台】${prep ? '前置工作' : '首轮初稿'}会话不允许${s}。需要的内容请写进${prep ? '小结末尾「待律师确认或决策的事项」' : '初稿末尾「待确认事项」'}，由律师处理。`;

  if (/^mcp__/i.test(name) || name.includes('__')) {
    const shortName = name.split('__').pop();
    if (isCrossReview && /^cross_review/i.test(shortName)) {
      return why(`递归调用 ${shortName}`);
    }
    if (/lawdesk/i.test(name)) {
      const allowSet = isCrossReview ? CROSS_REVIEW_LAWDESK_ALLOW : LAWDESK_ALLOW;
      return allowSet.has(shortName) ? '' : why(`调用 ${name}（收发邮件、改收件箱、外部写入或改设置）`);
    }
    if (LOGIN_TOOL.test(shortName)) return why(`调用 ${name}（会在律师屏幕上弹登录窗，无人值守没人登录；这项查询跳过，在待确认事项里写明「未登录、未查」）`);
    return SEND_TOOL.test(shortName) ? why(`调用 ${name}（发消息/发邮件）`) : '';
  }
  if (SHELL_TOOL.test(name)) {
    const cmd = String(input.command || input.cmd || input.script || input.commandLine || '');
    if (MAIL_CMD.test(cmd)) return why('收发邮件（回信由律师在看板上预览后发送）');
    if (UPLOAD_CMD.test(cmd) && !isAllowedCloudOcrUpload(cmd, { cloudOcr, cloudOcrHosts })) {
      return cloudOcr
        ? why('把文件或数据上传到非云端 OCR 地址（allow_cloud_ocr 已授权：仅允许向 https://paddleocr.aistudio-app.com 或 https://mineru.net 等已配置 OCR 端点上传材料做文字识别；也可优先走工作台 material_update）')
        : why('把文件或数据上传、推送到外部');
    }
    if (BROWSER_CMD.test(cmd)) return why('在律师屏幕上打开浏览器或网页（后台会话不弹窗；要读网页请用联网检索工具）');
    if (!cloudOcr && CLOUD_OCR_CMD.test(cmd)) return why('用云端 OCR（会把材料上传到 mineru.net，设置里尚未授权；请用本机 mineru）');
    if (isCrossReview && SHELL_MUTATE.test(cmd)) return why('执行任何修改/删除/写入磁盘的命令');
    if (SHELL_MUTATE.test(cmd) && READONLY_DIR_NAME.test(cmd)) return why('改动原件目录（客户原件、对方提交、法院文件等只读）');
    return '';
  }
  if (WRITE_TOOL.test(name)) {
    if (isCrossReview) return why(`调用写入工具 ${name}（交叉复核必须保持绝对只读）`);
    const targets = [input.file_path, input.path, input.notebook_path, input.filePath, input.target, input.destination].filter((x) => typeof x === 'string' && x);
    for (const t of targets) {
      if (root && !within(root, t)) return why(`写项目目录以外的文件（${t}）`);
      if (READONLY_DIR.test(path.resolve(root || '.', t))) return why('改动原件目录（客户原件、对方提交、法院文件等只读）');
    }
  }
  return '';
}

function readStdin(timeoutMs = 2000) {
  return new Promise((resolve) => {
    let buf = '';
    const t = setTimeout(() => resolve(buf), timeoutMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { buf += c; });
    process.stdin.on('end', () => { clearTimeout(t); resolve(buf); });
    process.stdin.on('error', () => { clearTimeout(t); resolve(buf); });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let code = 0;
  try {
    if (process.env.LAWDESK_DRAFT || process.env.LAWDESK_CROSS_REVIEW) {
      const raw = await readStdin();
      let payload = {};
      try { payload = raw ? JSON.parse(raw) : {}; } catch { payload = {}; }
      let cloudOcr = false;
      const cloudOcrHosts = [];
      try {
        const cfg = (await import('../mcp/lib/store.mjs')).getConfig();
        cloudOcr = cfg.allow_cloud_ocr === true;
        if (cfg.ocr?.paddle?.endpoint) cloudOcrHosts.push(cfg.ocr.paddle.endpoint);
      } catch { /* 读不到按未授权 */ }
      const reason = decide(payload, process.env, { cloudOcr, cloudOcrHosts });
      if (reason) { process.stderr.write(reason); code = 2; }
    }
  } catch { code = 0; }
  process.exit(code);
}

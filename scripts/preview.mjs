// 本地预览：不装 ZCode 也能在浏览器里看/操作面板。
//   node scripts/preview.mjs           用临时演示数据（自动造几个项目、客户和一个运行中标记）
//   node scripts/preview.mjs --real    用本机真实配置（~/.zcode/r-lawdesk 与已设置的案件库）
// 然后浏览器打开 http://127.0.0.1:8399/ （?theme=dark 看深色）
import esbuild from 'esbuild';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const real = process.argv.includes('--real');
const port = Number(process.env.PORT || 8399);

if (!real) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lawdesk-preview-'));
  process.env.LAWDESK_HOME = path.join(tmp, 'home');
  delete process.env.LAWDESK_LIBRARY_ROOT;
  const { callTool } = await import(pathToFileURL(path.join(root, 'r-lawdesk', 'mcp', 'server.mjs')).href);
  const store = await import(pathToFileURL(path.join(root, 'r-lawdesk', 'mcp', 'lib', 'store.mjs')).href);
  const c = async (n, a) => { const r = await callTool(n, a); if (r.isError) throw new Error(r.content[0].text); return r.structuredContent; };
  await c('lawdesk_settings', { library_root: path.join(tmp, '律所案件库'), default_lawyer: '张律师' });
  const a = await c('project_create', { name: '某某贸易诉我方买卖合同纠纷', category: '诉讼', client: '湖北某某科技有限公司', role: '被告', opponents: ['某某贸易有限公司'], cause: '买卖合同纠纷', court: '武汉市中级人民法院', case_number: '(2026)鄂01民初999号' });
  const b = await c('project_create', { category: '顾问', client: '某某集团有限公司', cause: '常年法律顾问' });
  await c('counsel_item_add', { project: b.project.id, category: '合同审核', name: '租赁合同审查' });
  await c('project_create', { name: '某某建工工程款仲裁', category: '仲裁', client: '某某建工集团', role: '申请人', opponents: ['某某置业有限公司'], cause: '建设工程施工合同纠纷', court: '武汉仲裁委员会' });
  const sp = await c('project_create', { name: '股权收购尽调', category: '专项', client: '湖北某某科技有限公司', status: '暂停' });
  // 0.4.45 专项卷事项（与常法同构）：研究与分析类事项 + 一份建议命中的待归文件
  await c('counsel_item_add', { project: sp.project.id, category: '研究与分析', name: '标的公司章程网核' });
  fs.writeFileSync(path.join(sp.staging_dir, `${sp.folder}_标的公司章程网核-底稿.pdf`), 's');
  await c('project_create', { name: '某市法律服务采购投标', category: '其他', client: '本所' });
  const d = await c('project_create', { name: '某某物流劳动争议', category: '诉讼', client: '某某物流有限公司', role: '被告', cause: '劳动争议' });
  await c('project_update', { project: d.project.id, status: '结案' });
  // 期限（只读展示，来自 _case_state.json）与中转站待归集材料
  const soon = new Date(Date.now() + 2 * 86400000);
  const soonStr = `${soon.getFullYear()}-${String(soon.getMonth() + 1).padStart(2, '0')}-${String(soon.getDate()).padStart(2, '0')}`;
  await c('deadline_save', { project: a.project.id, title: '举证期限届满', date: soonStr, verified: true });
  await c('deadline_save', { project: a.project.id, rule: 'R01', event_date: soonStr });
  const litStg = a.staging_dir; // 诉讼类公共中转站
  for (const f of [`${a.folder}_开庭传票.pdf`, '民事起诉状.pdf', '民事答辩状（我方）.docx', 'IMG_2031.jpg']) fs.writeFileSync(path.join(litStg, f), f);
  fs.mkdirSync(path.join(litStg, '客户微信截图'), { recursive: true });
  for (const f of ['1.png', '2.png']) fs.writeFileSync(path.join(litStg, '客户微信截图', f), f);
  fs.writeFileSync(path.join(b.staging_dir, `${b.folder}_采购合同（送审）.docx`), 'x');
  // 常法归集的常态：文件名含事项名 → 建议直接落到该事项的 01_客户文件
  fs.writeFileSync(path.join(b.staging_dir, `${b.folder}_租赁合同审查-补充协议.pdf`), 'y');
  // 成果（lawdesk-casebench 登记的 artifacts）与一个已归集批次——沉浸页成果卡、归集页「最近归集」有内容可看
  const stateFile = path.join(a.project.root, '_case_state.json');
  const cs = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  cs.artifacts = [
    { artifact_id: 'DR-0002', kind: 'draft', title: '质证意见（对方证据）v2', path: '05_法律文书/质证意见v2.docx', created_at: new Date().toISOString() },
    { artifact_id: 'AA-0001', kind: 'analysis', title: '应诉方案（含证据收集清单）v1', path: '03_研究与分析/应诉方案v1.md', created_at: new Date().toISOString() },
  ];
  fs.writeFileSync(stateFile, JSON.stringify(cs, null, 2));
  fs.writeFileSync(path.join(litStg, '授权委托书.pdf'), 'z');
  await c('intake_collect', { category: '诉讼', by: 'lawyer', items: [{ rel: '授权委托书.pdf', project: a.project.id, dest: '01_委托材料' }] });
  store.markRunning('sess_demo', path.join(b.project.root, '01_合同审核'), '审一下这份采购合同');
  // 昨日简报夹具（0.4.39 首页简报卡）：今天跑批、覆盖昨天，caption/全文/图卡齐全——确定性数据供预览与 e2e 断言
  {
    const p2 = (n) => String(n).padStart(2, '0');
    const now = new Date();
    const yst = new Date(now.getTime() - 86400000);
    const runYmd = `${now.getFullYear()}${p2(now.getMonth() + 1)}${p2(now.getDate())}`;
    const ymd = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
    const yMMdd = `${p2(yst.getMonth() + 1)}${p2(yst.getDate())}`;
    const dg = path.join(tmp, '简报');
    const arch = path.join(dg, 'archive', `${runYmd}-briefing`);
    fs.mkdirSync(arch, { recursive: true });
    fs.writeFileSync(path.join(arch, `day-${yMMdd}.timeline.json`), JSON.stringify({ events: [{ at: `${ymd(yst)}T10:25:00+08:00`, title: '演示事件' }] }));
    // 1×1 真 PNG（base64）：缩略图 <img> 不破图；e2e/selftest 只看文件名不看内容
    fs.writeFileSync(path.join(arch, `briefing_${yMMdd}-fullday.png`), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64'));
    fs.writeFileSync(path.join(dg, `caption_${runYmd.slice(4)}.txt`), '【昨日工作简报 · 演示】\n最急：某某贸易案举证期限届满前交换证据。\n要点：租赁合同审查交付；采购合同归集；投标资格核验。邮件收 1 发 0。');
    fs.writeFileSync(path.join(dg, `briefing_${yMMdd}fullday.txt`), '【昨日工作简报 · 演示全文】\n■ 邮件：某某贸易举证通知。\n■ 微信：租赁合同审查交付、采购合同归集。');
    await c('lawdesk_settings', { digest_dir: dg });
  }
  // 收件待确认（2026-11-27）：假 himalaya 收两封——一封已分诊的合同审核任务、一封未分诊的咨询
  {
    const inbox = await import(pathToFileURL(path.join(root, 'r-lawdesk', 'mcp', 'lib', 'inbox.mjs')).href);
    const b64 = (t) => Buffer.from(t).toString('base64');
    const mails = {
      1: { mid: 'demo1@x', from: '王经理 <wang@jituan.example>', subject: '采购合同请审核', at: 2, body: '律师好，附件是采购合同，请本周五前给修改意见。\n某某集团有限公司 法务部', att: '采购合同.docx' },
      2: { mid: 'demo2@x', from: 'li@wuliu.example', subject: '员工辞退的问题咨询', at: 5, body: '有个员工长期旷工，我们能否直接解除劳动合同？' },
    };
    const raw = (m) => Buffer.from([`Message-ID: <${m.mid}>`, `From: ${m.from}`, `Subject: =?utf-8?B?${b64(m.subject)}?=`, `Date: ${new Date(Date.now() - m.at * 3600e3).toUTCString()}`,
      'Content-Type: multipart/mixed; boundary="B"', '', '--B', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64(m.body),
      ...(m.att ? ['--B', `Content-Disposition: attachment; filename*=utf-8''${encodeURIComponent(m.att)}`, 'Content-Transfer-Encoding: base64', '', b64('PK')] : []), '--B--', ''].join('\r\n'));
    const runImpl = async (bin, args) => {
      if (args.includes('--version')) return { code: 0, stdout: 'himalaya 3.0.0' };
      if (args.includes('list')) return { code: 0, stdout: JSON.stringify({ envelopes: Object.entries(mails).map(([id, m]) => ({ id, messageId: m.mid, subject: m.subject, from: [{ email: m.from }], date: new Date(Date.now() - m.at * 3600e3).toISOString() })) }) };
      return { code: 0, stdout: raw(mails[args.at(-1)]) };
    };
    const r = await inbox.mailFetch({}, { runImpl, bin: 'himalaya', courtImpl: async () => ({ status: 'no_link' }) });
    const t1 = r.added.find((m) => m.subject === '采购合同请审核');
    await c('inbox_triage', { id: t1.id, is_task: true, task_type: '合同审核', summary: '审核采购合同，本周五前出修改意见', client: '某某集团有限公司', project: b.project.id, item_category: '合同审核', item_name: '采购合同审核' });
    // 待定稿回信：再收一封、归入事项、伪造一轮已结束的首轮初稿（回信草稿 + 定稿文件）；发件账号用演示 himalaya 配置
    mails[3] = { mid: 'demo3@x', from: '赵总 <zhao@jituan.example>', subject: '租赁合同补充协议', at: 1, body: '请看下补充协议能不能签。', att: '补充协议.docx' };
    const r3 = await inbox.mailFetch({}, { runImpl, bin: 'himalaya', courtImpl: async () => ({ status: 'no_link' }) });
    const t3 = r3.added[0];
    const acc = await c('inbox_accept', { id: t3.id, project: b.project.id, item: { category: '合同审核', name: '补充协议审核' } });
    const work = path.join(path.dirname(acc.accepted.dest), '02_律师工作');
    fs.writeFileSync(path.join(work, '261127_回信草稿.md'), '# 回信草稿\n\n赵总您好：\n\n补充协议已审，修订稿见附件。主要两点：一是租金调整条款需写明计算基数；二是提前解约的违约金建议设上限。\n\n如无异议即可安排签署。');
    fs.writeFileSync(path.join(work, '补充协议（定稿）.docx'), 'final');
    fs.writeFileSync(path.join(work, '补充协议审查意见.docx'), 'opinion');
    inbox.updateMeta(t3.id, (m) => { m.draft = { pid: 0, started_at: new Date(Date.now() - 3600e3).toISOString(), out_dir: work, brief: path.join(work, '00_首轮任务书.md'), log: '' }; return m; });
    const hc = path.join(tmp, 'himalaya.toml');
    fs.writeFileSync(hc, '[accounts.work]\nemail = "lawyer@law.example"\ndefault = true\n');
    process.env.HIMALAYA_CONFIG = hc;
  }
  console.log(`演示数据：${tmp}`);
}

const { callTool } = await import(pathToFileURL(path.join(root, 'r-lawdesk', 'mcp', 'server.mjs')).href);
const hostJs = (await esbuild.build({ entryPoints: [path.join(root, 'scripts', 'preview-host.js')], bundle: true, format: 'iife', write: false, logLevel: 'warning' })).outputFiles[0].text;
const hostHtml = `<!doctype html><html><head><meta charset="utf-8"><title>r-lawdesk 预览</title>
<style>body{margin:0;display:flex;gap:16px;padding:16px;background:#d9dce1;font:12px sans-serif}html[data-theme=dark] body{background:#0b0c0e;color:#ccc}
#wrap{width:440px;flex:none;border-radius:10px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,.2)}iframe{width:100%;height:900px;border:0;display:block}
#log{white-space:pre-wrap;font:11px monospace;flex:1;max-height:900px;overflow:auto}</style></head>
<body><script>{const q=new URLSearchParams(location.search);const w=q.get("w");if(w)document.write('<style>#wrap{width:'+(+w)+'px!important}#log{display:none}</style>');}</script><div id="wrap"><iframe id="panel" sandbox="allow-scripts allow-same-origin allow-forms allow-modals"></iframe></div><pre id="log"></pre>
<script>${hostJs.replace(/<\/script/gi, '<\\/script')}</script></body></html>`;

http.createServer(async (req, res) => {
  try {
    if (req.method === 'POST' && req.url === '/call') {
      let body = '';
      for await (const ch of req) body += ch;
      const p = JSON.parse(body);
      const r = await callTool(p.name, p.arguments || {});
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(r));
    }
    // 简报图卡与触发：预览里也给真文件（演示夹具或 --real 真数据），缩略图/弹窗可见；触发只回执不真跑
    if (req.url.startsWith('/api/digest.png')) {
      const { digestInfo } = await import(pathToFileURL(path.join(root, 'r-lawdesk', 'mcp', 'lib', 'digest.mjs')).href);
      const d = digestInfo();
      if (!d.has_png || !d.png_path) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': 'image/png' });
      return res.end(fs.readFileSync(d.png_path));
    }
    if (req.url.startsWith('/api/digest-run')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ action: 'skipped', reason: '预览环境不实际生成简报' }));
    }
    if (req.url.startsWith('/board.html')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(fs.readFileSync(path.join(root, 'r-lawdesk', 'dist', 'board.html')));
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(hostHtml);
  } catch (e) {
    res.writeHead(500);
    res.end(String(e?.stack || e));
  }
}).listen(port, '127.0.0.1', () => console.log(`预览：http://127.0.0.1:${port}/`));

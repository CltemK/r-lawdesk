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
  await c('lawdesk_settings', { library_root: path.join(tmp, '律所案件库'), default_lawyer: '张律师', draft_guard_ok: 'preview' }); // 护栏标记：预览里能打开「开始前置工作」弹窗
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
  // 时间轴排布回归（2026-11-30 文字重叠）：长标题、同日两项、贴右缘的期限
  {
    const dstr = (n) => { const t = new Date(Date.now() + n * 86400000); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; };
    await c('deadline_save', { project: a.project.id, title: '884号、972号案完成集中补证、原件核对和提交价值初判意见', date: dstr(5) });
    await c('deadline_save', { project: a.project.id, title: '开庭 15:00（山东省淄博市张店区人民法院第三法庭）', date: dstr(9) });
    await c('deadline_save', { project: a.project.id, title: '我方上诉期届满（2026-12 判决书送达起算）', date: dstr(12) });
    await c('deadline_save', { project: a.project.id, title: '对方举证期限届满', date: dstr(12) });
    await c('deadline_save', { project: a.project.id, title: '缴纳上诉费', date: dstr(13) });
  }
  const litStg = a.staging_dir; // 诉讼类公共中转站
  for (const f of [`${a.folder}_开庭传票.pdf`, '民事起诉状.pdf', '民事答辩状（我方）.docx', 'IMG_2031.jpg']) fs.writeFileSync(path.join(litStg, f), f);
  fs.mkdirSync(path.join(litStg, '客户微信截图'), { recursive: true });
  for (const f of ['1.png', '2.png']) fs.writeFileSync(path.join(litStg, '客户微信截图', f), f);
  fs.writeFileSync(path.join(b.staging_dir, `${b.folder}_采购合同（送审）.docx`), 'x');
  // 常法归集的常态：文件名含事项名 → 建议直接落到该事项的 01_客户文件
  fs.writeFileSync(path.join(b.staging_dir, `${b.folder}_租赁合同审查-补充协议.pdf`), 'y');
  // 材料（2026-12-09）：诉讼项目的原件目录里放几份材料并登记（只登记不转换——演示用的是假文件，不跑真识别；
  // 材料卡能看到待转换、文本件、暂不支持三种状态，事项行与概览条带「待处理」）
  for (const [rel, body] of [['02_客户提供/购销合同（扫描件）.pdf', 'pdf'], ['02_客户提供/送货单.xlsx', 'x'], ['07_法院文件/应诉通知书.pdf', 'pdf'], ['04_我方证据材料/微信聊天记录.txt', '聊天记录'], ['01_委托材料/现场照片.zip', 'zip']]) {
    const f = path.join(a.project.root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, body);
  }
  await c('material_update', { project: a.project.id, convert: false });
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
  // AI 额度卡（2026-11-30）：演示账号 + 只拦四家上游域名的假 fetch（预览离线、不碰真实 Key）
  await c('ai_quota_accounts', { accounts: [
    { provider: 'glm', label: 'GLM 主账号', key: 'demo-glm-key-0001' },
    { provider: 'kimi', label: 'Kimi Coding', key: 'sk-kimi-demo-0002' },
    { provider: 'deepseek', label: 'DeepSeek', key: 'sk-demo-0003' },
    { provider: 'minimax', label: 'MiniMax', key: 'demo-minimax-0004', enabled: true },
  ] });
  {
    const realFetch = globalThis.fetch;
    const H = 3600000;
    const DEMO = {
      'open.bigmodel.cn': { success: true, data: { level: 'pro', limits: [
        { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 38, nextResetTime: Date.now() + 2.3 * H },
        { type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage: 71, nextResetTime: Date.now() + 52 * H },
        { type: 'TIME_LIMIT', unit: 5, number: 1, percentage: 12, usage: 1000, remaining: 880 } ] } },
      'api.kimi.com': { usages: { limit_5h: { used_ratio: '0.88', reset_time: new Date(Date.now() + 0.6 * H).toISOString() }, limit_7d: { used_ratio: 0.42, reset_time: new Date(Date.now() + 96 * H).toISOString() } } },
      'api.deepseek.com': { is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '86.42', granted_balance: '10.00', topped_up_balance: '76.42' }] },
    };
    globalThis.fetch = async (url, opts) => {
      const host = new URL(String(url)).hostname;
      if (host === 'api.minimaxi.com') return new Response('{}', { status: 401 });
      if (DEMO[host]) { await new Promise((r) => setTimeout(r, 400)); return new Response(JSON.stringify(DEMO[host]), { status: 200, headers: { 'content-type': 'application/json' } }); }
      return realFetch(url, opts);
    };
  }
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
    // 首轮初稿失败（进程退出、没写出回信草稿）与运行中各一条：看板显示「看日志/重跑」与运行分钟数
    mails[4] = { mid: 'demo4@x', from: '钱经理 <qian@jituan.example>', subject: '劳动合同模板修改', at: 0.5, body: '劳动合同模板请帮忙更新。', att: '劳动合同模板.docx' };
    mails[5] = { mid: 'demo5@x', from: '孙主管 <sun@jituan.example>', subject: '供应商保密协议', at: 0.3, body: '请审一下保密协议。', att: '保密协议.docx' };
    const r4 = await inbox.mailFetch({}, { runImpl, bin: 'himalaya', courtImpl: async () => ({ status: 'no_link' }) });
    const dlog = path.join(process.env.LAWDESK_HOME, 'draft-run.log');
    fs.writeFileSync(dlog, `\n===== ${new Date(Date.now() - 40 * 60000).toISOString()} 无头会话 cwd=演示 =====\n（没找到 zcode-builtin.json，CLI 可能报「无法定位 Built-in Provider Config」）\nError: 无法定位 Built-in Provider Config\n`);
    for (const [t, item, o] of [[r4.added.find((m) => m.subject.includes('劳动')), '劳动合同模板修改', { pid: 0, ago: 40 }], [r4.added.find((m) => m.subject.includes('保密')), '保密协议审核', { pid: process.pid, ago: 12 }]]) {
      const a = await c('inbox_accept', { id: t.id, project: b.project.id, item: { category: '合同审核', name: item } });
      const w = path.join(path.dirname(a.accepted.dest), '02_律师工作');
      fs.mkdirSync(w, { recursive: true });
      inbox.updateMeta(t.id, (m) => { m.draft = { pid: o.pid, started_at: new Date(Date.now() - o.ago * 60000).toISOString(), out_dir: w, brief: path.join(w, '00_首轮任务书.md'), log: dlog, log_offset: 0 }; return m; });
    }
    // 法院送达留在中转站（2026-11-28 B）：新案号对不上任何项目；假送达平台，传票与起诉状读得出文字
    {
      const court = await import(pathToFileURL(path.join(root, 'r-lawdesk', 'mcp', 'lib', 'court.mjs')).href);
      const hd = new Date(Date.now() + 9 * 86400000);
      const docs = {
        a: `传票\n案号（2026）鄂0111民初456号\n案由：房屋租赁合同纠纷\n被传唤人：某某物业管理有限公司\n传唤事由：开庭\n应到时间：${hd.getFullYear()}年${hd.getMonth() + 1}月${hd.getDate()}日 上午9时30分\n应到处所：第三法庭`,
        b: '民事起诉状\n原告：张某某，男，1980年5月生，汉族\n被告：某某物业管理有限公司，住所地武汉市洪山区\n诉讼请求：1.判令被告返还押金……',
        c: '',
      };
      const fakeFetch = async (url) => {
        const api = url.split('/').pop();
        const json = (o) => ({ ok: true, status: 200, headers: new Headers(), text: async () => JSON.stringify(o) });
        if (api === 'getWsListBySdbhNew') return json({ code: 200, success: true, data: [
          { c_wsmc: '传票', c_fymc: '武汉市洪山区人民法院', wjlj: 'https://oss.example/a', c_wjgs: 'pdf' },
          { c_wsmc: '民事起诉状', c_fymc: '武汉市洪山区人民法院', wjlj: 'https://oss.example/b', c_wjgs: 'pdf' },
          { c_wsmc: '举证通知书', c_fymc: '武汉市洪山区人民法院', wjlj: 'https://oss.example/c', c_wjgs: 'pdf' },
        ] });
        return { ok: true, status: 200, headers: new Headers(), arrayBuffer: async () => Buffer.from(`%PDF-1.4\n%${url.slice(-1)}\n`) };
      };
      const pdfTextImpl = (f) => ({ ran: true, text: docs[/%([abc])\n/.exec(fs.readFileSync(f, 'latin1'))?.[1]] || '' });
      const courtImpl = (args) => court.courtFetch(args, { fetchImpl: fakeFetch, wait: async () => {}, pdfTextImpl, ocrImpl: async () => ({ engine: '', text: '', error: '预览：不跑 OCR' }) });
      mails[6] = { mid: 'demo6@x', from: '短信转发 <sms@law.example>', subject: '法院短信', at: 0.5, body: '【武汉市洪山区人民法院】您好，请查收（2026）鄂0111民初456号案件的送达文书：https://zxfw.court.gov.cn/zxfw/#/pagesAjkj/app/wssd/index?qdbh=dq1&sdbh=ds1&sdsin=dx1' };
      await inbox.mailFetch({}, { runImpl, bin: 'himalaya', courtImpl });
    }
    const hc = path.join(tmp, 'himalaya.toml');
    fs.writeFileSync(hc, '[accounts.work]\nemail = "lawyer@law.example"\ndefault = true\n');
    process.env.HIMALAYA_CONFIG = hc;
    const demoLogo = path.join(root, 'branding', 'icon.png');
    await c('lawdesk_settings', { mail: { signature: { title: '律师', firm: '某某律师事务所', phone: '010-0000 0000', email: 'lawyer@law.example', address: '北京市某区某路 1 号', ...(fs.existsSync(demoLogo) ? { logo: demoLogo } : {}) } } });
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

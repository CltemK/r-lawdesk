// 自检：临时目录里走一遍 设置 → 建项目（四类，按 lawdesk-casebench 协议）→ 常法/专项事项 →
// 文件中转站（解压、建议、移动归集、撤销、回收）→ 期限（含日历/规则/损坏/并发回归）→ 存量案件兼容 →
// 运行中/未读钩子 → 看板 → 技能冲突检查。（客户库已删：客户只作纯文本字段，2026-11-10）
// 用法：npm test（HOME 指向临时目录，不碰真实 ~/.zcode 与案件库）
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
const importAbs = (p) => import(pathToFileURL(p).href); // Windows 上动态 import 必须用 file:// URL

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'r-lawdesk');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lawdesk-'));
process.env.HOME = path.join(tmp, 'userhome');
process.env.USERPROFILE = process.env.HOME;
process.env.LAWDESK_HOME = path.join(tmp, 'home');
// 自检全程不访问真 GitHub：公开版 package.json 填了发布仓库，board_data 会在后台查新版本；
// 新版本检查那段用本机假服务时再显式指定仓库（否则会合并进尚未结束的真实请求）
process.env.LAWDESK_UPDATE_REPO = '';
delete process.env.LAWDESK_LIBRARY_ROOT;
delete process.env.ZCODE_DATA_BASE_DIR;
const lib = path.join(tmp, '案件库');
const year = String(new Date().getFullYear());

const { callTool, dispatch, TOOLS } = await importAbs(path.join(ROOT, 'mcp', 'server.mjs'));
const store = await importAbs(path.join(ROOT, 'mcp', 'lib', 'store.mjs'));
const call = async (name, args = {}) => {
  const r = await callTool(name, args);
  if (r.isError) throw new Error(`${name}: ${r.content[0].text}`);
  return r.structuredContent;
};
const exists = (...p) => fs.existsSync(path.join(...p));

// ---- 未配置时给出引导
const r0 = await callTool('project_list', {});
assert.equal(r0.isError, true);
assert.match(r0.content[0].text, /案件库根目录/);
await call('lawdesk_settings', { library_root: lib, default_lawyer: '张律师' });

// ---- 诉讼：lawdesk-casebench litigation 预设（新建一律落在 <库根>/诉讼/ 下）
const lit = await call('project_create', {
  name: '某某贸易诉我方买卖合同纠纷', category: '诉讼', client: '湖北某某科技有限公司',
  role: '被告', opponents: ['甲乙丙贸易有限公司'], cause: '买卖合同纠纷', court: '武汉中院',
  procedure_kind: '诉讼', stage: '一审',
});
const p1 = lit.project;
assert.equal(lit.folder, `湖北某某科技_诉讼_某某贸易诉我方买卖合同纠纷_${year}`);
assert.equal(path.dirname(p1.root), path.join(lib, '诉讼'), '诉讼项目建在分类文件夹下');
for (const d of ['01_委托材料', '02_客户提供', '03_研究与分析', '04_我方证据材料', '05_法律文书', '06_对方提交', '07_法院文件', '90_转换件']) {
  assert.ok(exists(p1.root, d), `诉讼缺目录 ${d}`);
}
assert.equal(lit.staging_dir, path.join(lib, '诉讼', '12_诉讼中转站'), '收料走分类公共中转站');
assert.ok(!exists(p1.root, '12_文件中转站'), '单个项目不再自建中转站');
assert.ok(exists(p1.root, '00-案件信息.md') && exists(p1.root, '00-案件笔记.md'));
const m1 = store.readJson(path.join(p1.root, 'matter.json'));
const s1 = store.readJson(path.join(p1.root, '_case_state.json'));
assert.equal(m1.matter.type, 'litigation');
assert.equal(s1.matter_id, m1.matter.id, '状态文件与 matter.id 一致（否则 lawdesk-casebench 报 MatterIdConflict）');
assert.deepEqual(m1.layout.readonly_dirs, ['02_客户提供', '06_对方提交', '07_法院文件']);
assert.equal(p1.name, '某某贸易诉我方买卖合同纠纷', '显示名用 matter.title');

// 仲裁归入诉讼
const arb = (await call('project_create', { name: '某某建工工程款仲裁', category: '仲裁', client: '某某建工集团' })).project;
assert.equal(arb.category, 'litigation');

// ---- 顾问：常法卷 + 事项
await assert.rejects(call('project_create', { category: '顾问' }), /必须填客户/);
const cou = await call('project_create', { category: '顾问', client: '某某集团有限公司' });
assert.equal(cou.folder, `某某集团_常法_${year}`, '与技能示例「某某集团_常法_2026」一致');
assert.equal(store.readJson(path.join(cou.project.root, 'matter.json')).matter.type, 'counsel');
for (const d of ['00_委托与日程', '01_合同审核', '05_律师函', '06_工作报告']) assert.ok(exists(cou.project.root, d));
const item = await call('counsel_item_add', { project: cou.project.id, category: '合同审核', name: '租赁合同审查' });
assert.match(item.rel, /^01_合同审核[\\/]\d{6}_租赁合同审查$/);
for (const d of ['01_客户文件', '02_律师工作', '90_转换件']) assert.ok(exists(item.item_dir, d));
await assert.rejects(call('counsel_item_add', { project: cou.project.id, category: '合同审核', name: '租赁合同审查' }), /同日同名/);
await assert.rejects(call('counsel_item_add', { project: p1.id, category: '合同审核', name: 'x' }), /只有常法卷与专项卷/);

// ---- v0.4.22 专注工作台：project_workspace（事项清单/成果）+ 会话→事项勾稽
fs.writeFileSync(path.join(item.item_dir, '02_律师工作', '审查意见.md'), '# 意见');
const ws = await call('project_workspace', { project: cou.project.id });
const wsItem = (ws.items || []).find((x) => x.rel.replace(/\\/g, '/') === item.rel.replace(/\\/g, '/'));
assert.ok(wsItem, 'project_workspace 给出事项清单');
assert.equal(wsItem.cat, '合同审核');
assert.equal(wsItem.label, '租赁合同审查');
assert.match(wsItem.date, /^20\d\d-\d\d-\d\d$/);
assert.equal(wsItem.files.work, 1, '事项内 02_律师工作 文件计数');
const wsOut = await call('project_workspace', { project: cou.project.id, item_rel: wsItem.rel });
assert.ok((wsOut.outputs || []).some((o) => o.title === '审查意见.md'), '事项级成果列出 02_律师工作 文件');
// 勾稽：links 落盘后 board_data 的会话带 item_rel
store.addSessionLink('task_x', cou.project.root, wsItem.rel);
const boardWs = await call('board_data', {});
const couBoard = boardWs.projects.find((x) => x.id === cou.project.id);
assert.ok(!(couBoard.sessions || []).some((s) => s.item_rel === wsItem.rel), '无该会话时 board_data 不误标（task_x 不在索引里）');
assert.equal(typeof store.sessionLinks().task_x, 'object', 'links 文件可读回');
store.setSessionIntent(cou.project.root, wsItem.rel);
assert.ok(store.sessionIntent()?.item_rel === wsItem.rel, '意图登记/读取');
store.clearSessionIntent();
assert.equal(store.sessionIntent(), null, '意图清除');

// ---- v0.4.26 事项改名/删除：日期前缀沿用、勾稽同步改指、删除进回收站
const renamed = await call('counsel_item_rename', { project: cou.project.id, item_rel: wsItem.rel, name: '租赁合同复审' });
assert.equal(renamed.to.replace(/\\/g, '/').split('/')[1].replace(/^\d{6}_/, ''), '租赁合同复审', '改名保留日期前缀');
assert.equal(store.sessionLinks().task_x?.item_rel, renamed.to, '勾稽挂接同步改指新路径');
assert.ok(exists(path.join(cou.project.root, renamed.to), '02_律师工作', '审查意见.md'), '改名后文件还在');
const renamedBack = await call('counsel_item_rename', { project: cou.project.id, item_rel: renamed.to, name: '租赁合同审查' });
assert.ok(renamedBack.to !== renamed.to, '旧名已空出，可改回');
const unchanged = await call('counsel_item_rename', { project: cou.project.id, item_rel: renamedBack.to, name: '租赁合同审查' });
assert.ok(unchanged.unchanged, '名字没变＝幂等返回（不报错不移动）');
const wsRenamed = await call('project_workspace', { project: cou.project.id });
assert.ok((wsRenamed.items || []).some((x) => x.rel.replace(/\\/g, '/') === renamedBack.to.replace(/\\/g, '/')), '改名后事项清单出新名');
const noConfirmItem = await call('counsel_item_delete', { project: cou.project.id, item_rel: renamedBack.to });
assert.equal(noConfirmItem.confirm, false, '不带 confirm＝不执行，返回提示（与 project_delete 同模式）');
const deleted = await call('counsel_item_delete', { project: cou.project.id, item_rel: renamedBack.to, confirm: true });
assert.match(path.basename(deleted.moved_to), new RegExp(`^\\d{8}_\\d{6}_${renamedBack.to.split(/[\\\\/]/)[1]}$`), '删除＝带时间戳整夹进回收站');
assert.ok(!exists(path.join(cou.project.root, renamedBack.to)), '原事项目录已移走');
assert.equal(store.sessionLinks().task_x, undefined, '删除后勾稽挂接解除');
const wsAfterDel = await call('project_workspace', { project: cou.project.id });
assert.ok(!(wsAfterDel.items || []).some((x) => x.rel.replace(/\\/g, '/') === renamedBack.to.replace(/\\/g, '/')), '删除后事项清单不再列出');
// 删掉的那个事项的目录结构给后面归集段留一个干净现场：重建一个同名事项
const item2 = await call('counsel_item_add', { project: cou.project.id, category: '合同审核', name: '租赁合同审查' });
item.rel = item2.rel; item.item_dir = item2.item_dir;

// ---- 专项 / 其他
const spe = (await call('project_create', { name: '股权收购尽调', category: '专项', client: '湖北某某科技有限公司', status: '暂停' })).project;
assert.equal(store.readJson(path.join(spe.root, 'matter.json')).matter.type, 'non-litigation');
assert.ok(exists(spe.root, '04_文书与交付'));
assert.ok(store.readJson(path.join(spe.root, 'matter.json')).layout.item_structure, '0.4.45 专项卷 matter.json 带 item_structure');

// ---- 0.4.45 专项事项：与常法卷同构（类别＝研究与分析→03_研究与分析 / 文书与交付→04_文书与交付）
await assert.rejects(call('counsel_item_add', { project: spe.id, category: '合同审核', name: 'x' }), /事项类别只能是/);
const speItem = await call('counsel_item_add', { project: spe.id, category: '研究与分析', name: '标的公司章程核查' });
assert.match(speItem.rel, /^03_研究与分析[\\/]\d{6}_标的公司章程核查$/, '研究与分析事项落 03_研究与分析');
for (const d of ['01_客户文件', '02_律师工作', '90_转换件']) assert.ok(exists(speItem.item_dir, d));
const speItem2 = await call('counsel_item_add', { project: spe.id, category: '文书与交付', name: '尽调意见书' });
assert.match(speItem2.rel, /^04_文书与交付[\\/]\d{6}_尽调意见书$/, '文书与交付事项落 04_文书与交付');
const speWs = await call('project_workspace', { project: spe.id });
assert.equal(speWs.items.length, 2, '专项卷 workspace 给出事项清单');
const spRenamed = await call('counsel_item_rename', { project: spe.id, item_rel: speItem.rel, name: '标的公司章程网核' });
assert.match(spRenamed.to, /^03_研究与分析[\\/]\d{6}_标的公司章程网核$/, '专项事项改名保留日期前缀');
speItem.rel = spRenamed.to; speItem.item_dir = path.join(spe.root, spRenamed.to);
const spDel = await call('counsel_item_delete', { project: spe.id, item_rel: speItem2.rel, confirm: true });
assert.ok(!exists(path.join(spe.root, speItem2.rel)), '专项事项删除进回收站');
const oth = (await call('project_create', { name: '所务杂项', category: '其他' })).project;
assert.equal(oth.category, 'other');
const bid = (await call('project_create', { name: '某市法律服务采购投标', category: '投标', client: '本所' })).project;
assert.equal(bid.category, 'other', '投标归入其他');

// ---- 文件中转站（单项目旧模式：存量案件仍有自己的收料口）
const stgDir = path.join(p1.root, '12_文件中转站');
fs.mkdirSync(stgDir, { recursive: true }); // 新建项目不再自建，测试模拟存量案件手动放入
fs.writeFileSync(path.join(stgDir, '开庭传票.pdf'), 'a');
fs.writeFileSync(path.join(stgDir, '民事起诉状.docx'), 'b');   // 我方被告 → 对方提交
fs.writeFileSync(path.join(stgDir, '民事答辩状.docx'), 'c');   // 我方被告 → 己方文书
fs.writeFileSync(path.join(stgDir, 'IMG_2031.jpg'), 'd');      // 无建议
fs.writeFileSync(path.join(stgDir, 'IMG_2031 - 副本.jpg'), 'd'); // 重复件
fs.mkdirSync(path.join(stgDir, '客户发来的聊天记录'));
fs.writeFileSync(path.join(stgDir, '客户发来的聊天记录', '1.png'), 'e');
function makeZip(entries) {
  const locals = []; const central = []; let off = 0;
  for (const [name, text] of entries) {
    const nb = Buffer.from(name, 'utf8'); const data = Buffer.from(text); const comp = zlib.deflateRawSync(data);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x800, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nb.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x800, 8); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, nb, comp); central.push(ch, nb); off += 30 + nb.length + comp.length;
  }
  const cd = Buffer.concat(central); const eo = Buffer.alloc(22); eo.writeUInt32LE(0x06054b50, 0);
  eo.writeUInt16LE(entries.length, 8); eo.writeUInt16LE(entries.length, 10); eo.writeUInt32LE(cd.length, 12); eo.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, eo]);
}
fs.writeFileSync(path.join(stgDir, '法院材料.zip'), makeZip([['(2026)鄂01民初999号民事判决书.pdf', 'f'], ['../evil.txt', 'x']]));

const scan = await call('intake_scan', { project: p1.id });
const flat = [];
const walk = (ns) => ns.forEach((n) => (n.kind === 'file' ? flat.push(n) : walk(n.children)));
walk(scan.tree);
const byName = Object.fromEntries(flat.map((n) => [n.name, n]));
assert.equal(byName['开庭传票.pdf'].suggest, '07_法院文件/程序性文件');
assert.equal(byName['民事起诉状.docx'].suggest, '06_对方提交/一审');
assert.equal(byName['民事答辩状.docx'].suggest, '05_法律文书/一审（己方）');
assert.equal(byName['(2026)鄂01民初999号民事判决书.pdf'].suggest, '07_法院文件/裁判与实体文书', 'zip 已解压并给出建议');
assert.equal(byName['IMG_2031.jpg'].suggest, undefined, '认不出的不给建议');
assert.equal(byName['IMG_2031.jpg'].dup, true, '内容相同标重复');
assert.ok(!fs.existsSync(path.join(p1.root, 'evil.txt')) && !fs.existsSync(path.join(tmp, 'evil.txt')), 'zip-slip 被挡');
// 0.4.46 解压成功后原压缩包自动移入 _回收站（防 _解压 归集后重解压「复活」＝看起来像复制）
assert.ok(!exists(stgDir, '法院材料.zip'), '原压缩包不再留在中转站');
assert.ok(exists(stgDir, '_回收站', '法院材料.zip'), '原压缩包移入 _回收站可找回');
assert.equal(scan.extracted.find((x) => x.name === '法院材料.zip')?.archived, '_回收站/法院材料.zip', 'extracted 报告带归档去向');
assert.ok(scan.dests.find((d) => d.dir === '07_法院文件').subs.includes('程序性文件'));
assert.ok(!scan.dests.some((d) => d.dir === '12_文件中转站'), '中转站不在去向里');

// 越界与中转站自身去向被拒
let bad = await callTool('intake_collect', { project: p1.id, items: [{ rel: '开庭传票.pdf', dest: '../外面' }] });
assert.match(bad.content[0].text, /✗/);
bad = await callTool('intake_collect', { project: p1.id, items: [{ rel: '开庭传票.pdf', dest: '12_文件中转站/x' }] });
assert.match(bad.content[0].text, /中转站自身/);

fs.mkdirSync(path.join(p1.root, '04_我方证据材料', '预建空夹'), { recursive: true }); // 用户事先建的空目录：撤销不得误删
const col = await call('intake_collect', { project: p1.id, items: [
  { rel: '开庭传票.pdf', dest: '07_法院文件/程序性文件', date_prefix: true },
  { rel: '民事起诉状.docx', dest: '06_对方提交/一审' },
  { rel: '客户发来的聊天记录', dest: '02_客户提供' },
  { rel: 'IMG_2031.jpg', dest: '04_我方证据材料', new_name: '送货单照片' },
] });
assert.equal(col.moved, 4);
assert.match(col.batch, /^B\d{6}-[0-9a-f]{4}$/);
assert.ok(!exists(stgDir, '开庭传票.pdf'), '移动而非复制');
assert.ok(fs.readdirSync(path.join(p1.root, '07_法院文件', '程序性文件')).some((f) => /^\d{6}_开庭传票\.pdf$/.test(f)));
assert.ok(exists(p1.root, '02_客户提供', '客户发来的聊天记录', '1.png'), '整目录移动');
assert.ok(exists(p1.root, '04_我方证据材料', '送货单照片.jpg'), '改名保留扩展名');
const stState = store.readJson(path.join(stgDir, '_staging.json'));
assert.equal(stState.batches.length, 1);
// 诉讼台 staging.py 按键名取字段：必备字段齐全即兼容；created（本次新建的最上一级目录）为附加字段，Python 侧忽略
for (const k of ['dest', 'kind', 'new_name', 'orig_name', 'rel', 'return_to', 'sha256']) assert.ok(k in stState.batches[0].items[0], `批次条目含 ${k}（与 staging.py 一致）`);
assert.equal(stState.batches[0].items.find((x) => x.rel === '开庭传票.pdf').created, '07_法院文件/程序性文件', '记下本次新建的目录');
assert.equal(stState.batches[0].items.find((x) => x.rel === 'IMG_2031.jpg').created, null, '去向已存在 → 不记');

// 撤销 → 回到中转站原名
const und = await call('intake_undo', { project: p1.id });
assert.equal(und.restored, 4);
assert.ok(exists(stgDir, '开庭传票.pdf') && exists(stgDir, '客户发来的聊天记录', '1.png') && exists(stgDir, 'IMG_2031.jpg'));
assert.ok(!exists(p1.root, '07_法院文件', '程序性文件'), '撤销后空子目录清掉');
assert.ok(exists(p1.root, '04_我方证据材料', '预建空夹'), '撤销不删用户事先建的空目录');
assert.ok(exists(p1.root, '07_法院文件'), '一级目录保留');
// 回收站
const tr = await call('intake_trash', { project: p1.id, rels: ['IMG_2031 - 副本.jpg'] });
assert.equal(tr.moved.length, 1);
assert.ok(exists(stgDir, '_回收站', 'IMG_2031 - 副本.jpg'));
const info = await call('project_info', { project: p1.id });
assert.ok(info.pending >= 5, '待归集计数不含 _回收站 与 _staging.json');

// ---- 0.4.46 复活回归：_解压 目录归集走后，重扫不得从残留 zip 再解压（原包解压即入 _回收站）
fs.writeFileSync(path.join(stgDir, '复活测试.zip'), makeZip([['复活件.txt', 'r']]));
const scan2 = await call('intake_scan', { project: p1.id });
assert.ok(exists(stgDir, '复活测试_解压', '复活件.txt'), '新 zip 解压落位');
assert.ok(!exists(stgDir, '复活测试.zip') && exists(stgDir, '_回收站', '复活测试.zip'), '解压后原包自动入 _回收站');
assert.ok(scan2.extracted.find((x) => x.name === '复活测试.zip')?.ok, 'extracted 报告 ok');
const c2 = await call('intake_collect', { project: p1.id, items: [{ rel: '复活测试_解压', dest: '02_客户提供' }] });
assert.equal(c2.moved, 1, '解压目录整夹归集');
const scan3 = await call('intake_scan', { project: p1.id });
assert.ok(!scan3.tree.some((n) => n.name.startsWith('复活测试')), '归集后重扫不再「复活」');
assert.ok(exists(p1.root, '02_客户提供', '复活测试_解压', '复活件.txt'), '归集落位正确');

// ---- 撤销部分失败：成功项出账、失败项留账可重试；全部成功才销账（2026-11-10 审计 A5）
fs.writeFileSync(path.join(stgDir, '留账测试-a.pdf'), 'ra');
fs.writeFileSync(path.join(stgDir, '留账测试-b.pdf'), 'rb');
const pc = await call('intake_collect', { project: p1.id, items: [
  { rel: '留账测试-a.pdf', dest: '03_研究与分析' },
  { rel: '留账测试-b.pdf', dest: '03_研究与分析' },
] });
assert.equal(pc.moved, 2);
const stJson = path.join(stgDir, '_staging.json');
const itA = store.readJson(stJson).batches.at(-1).items.find((x) => x.rel === '留账测试-a.pdf');
fs.rmSync(path.join(p1.root, itA.dest, itA.new_name)); // 模拟其中一件已不在原位
const pu = await call('intake_undo', { project: p1.id });
assert.equal(pu.restored, 1);
assert.equal(pu.errors.length, 1);
const kept = store.readJson(stJson).batches.find((b) => b.id === pu.batch);
assert.ok(kept && kept.items.length === 1 && kept.items[0].rel === '留账测试-a.pdf', '失败项留在批次里（可重试）');
fs.writeFileSync(path.join(p1.root, itA.dest, itA.new_name), 'ra-back'); // 文件放回原位
const pu2 = await call('intake_undo', { project: p1.id, batch: pu.batch });
assert.equal(pu2.restored, 1);
assert.ok(!store.readJson(stJson).batches.some((b) => b.id === pu.batch), '重试成功后批次销账');

// 常法：公共中转站（顾问类）+ 建议去向与事项子目录去向
fs.writeFileSync(path.join(cou.staging_dir, `${cou.folder}_采购合同（送审）.docx`), 'g');
const cscan = await call('intake_scan', { category: '顾问' });
assert.equal(cscan.tree[0].project?.id, cou.project.id, '文件名含案卷名 → 猜到项目');
assert.equal(cscan.tree[0].suggest, '01_合同审核');
const couDests = cscan.dests.find((x) => x.project.id === cou.project.id).dirs;
assert.ok(couDests.find((d) => d.dir === '01_合同审核').subs.some((s) => /^\d{6}_租赁合同审查\/01_客户文件$/.test(s)));
// v0.4.11：常法「事项」清单（归集弹窗的数据源——去向=某单位的某事项，文件进 01_客户文件）
const couItems = cscan.dests.find((x) => x.project.id === cou.project.id).items;
const it1 = couItems.find((x) => x.label === '租赁合同审查');
assert.ok(it1 && it1.cat === '合同审核' && it1.dest === `${item.rel.replace(/\\/g, '/')}/01_客户文件`, 'dests[].items 给出事项去向');
const ccol = await call('intake_collect', { category: '顾问', items: [{ rel: `${cou.folder}_采购合同（送审）.docx`, project: cou.project.id, dest: `${item.rel.replace(/\\/g, '/')}/01_客户文件` }] });
assert.equal(ccol.moved, 1);
assert.ok(!exists(cou.staging_dir, `${cou.folder}_采购合同（送审）.docx`), '移动不留副本');

// 0.4.45 专项公共中转站：文件名含事项名 → 建议进事项 01_客户文件；dests[].items 给出事项去向（专项卷同构）
const spStg = path.join(lib, '专项', '12_专项中转站');
fs.writeFileSync(path.join(spStg, `${spe.folder}_标的公司章程网核材料.pdf`), 'sp');
const spscan = await call('intake_scan', { category: '专项' });
const spDest = spscan.dests.find((x) => x.project.id === spe.id);
assert.ok(spDest.items.some((x) => x.cat === '研究与分析' && x.dest === `${speItem.rel.replace(/\\/g, '/')}/01_客户文件`), '专项 dests[].items 给出事项去向');
const spFlat = [];
const spWalk = (ns) => ns.forEach((n) => (n.kind === 'file' ? spFlat.push(n) : spWalk(n.children)));
spWalk(spscan.tree);
const spByName = Object.fromEntries(spFlat.map((n) => [n.name, n]));
assert.equal(spByName[`${spe.folder}_标的公司章程网核材料.pdf`].suggest, `${speItem.rel.replace(/\\/g, '/')}/01_客户文件`, '文件名含事项名 → 建议进事项 01_客户文件');

// ---- 诉讼公共中转站：文件名猜项目 + 项目内建议 + 归集/撤销
const sharedStg = path.join(lib, '诉讼', '12_诉讼中转站');
fs.writeFileSync(path.join(sharedStg, `${p1.folder}_开庭传票.pdf`), 's1');
const ss = await call('intake_scan', { category: '诉讼' });
const sflat = [];
const swalk = (ns) => ns.forEach((n) => (n.kind === 'file' ? sflat.push(n) : swalk(n.children)));
swalk(ss.tree);
const sByName = Object.fromEntries(sflat.map((n) => [n.name, n]));
assert.equal(sByName[`${p1.folder}_开庭传票.pdf`].project?.id, p1.id, '文件名含案卷名 → 猜到项目');
assert.equal(sByName[`${p1.folder}_开庭传票.pdf`].suggest, '07_法院文件/程序性文件');
let sbad = await callTool('intake_collect', { category: '诉讼', items: [{ rel: `${p1.folder}_开庭传票.pdf`, project: p1.id, dest: '../外面' }] });
assert.match(sbad.content[0].text, /✗/, '越界被拒');
const scol = await call('intake_collect', { category: '诉讼', items: [{ rel: `${p1.folder}_开庭传票.pdf`, project: p1.id, dest: '07_法院文件/程序性文件' }] });
assert.equal(scol.moved, 1);
assert.ok(exists(p1.root, '07_法院文件', '程序性文件', `${p1.folder}_开庭传票.pdf`));
const sund = await call('intake_undo', { category: '诉讼' });
assert.equal(sund.restored, 1);
assert.ok(exists(sharedStg, `${p1.folder}_开庭传票.pdf`), '撤销回到公共中转站');

// ---- 期限：写入/读取/删除（_case_state.json 与 lawdesk-casebench 同库）
const ds = await call('deadline_save', { project: p1.id, title: '上诉期届满（判决送达）', date: '2026-12-31' });
assert.equal(ds.deadlines.length, 1);
await assert.rejects(call('deadline_save', { project: p1.id, title: '坏日期', date: '31-12-2026' }), /YYYY-MM-DD/);
const d2 = await call('deadline_save', { project: p1.id, id: ds.saved.id, title: '举证期限', date: '2026-12-10' });
assert.equal(d2.deadlines.length, 1);
const dinfo = await call('project_info', { project: p1.id });
assert.equal(dinfo.project.deadlines[0].title, '举证期限');
assert.equal(dinfo.project.next_deadline.date, '2026-12-10', '最近期限取最早');
await call('deadline_remove', { project: p1.id, id: d2.saved.id });
assert.equal((await call('project_info', { project: p1.id })).project.deadlines.length, 0);
// 规则库：查规则 + 按规则登记（起算日自动算截止日）+ 办结
const rl = await call('deadline_rules', { query: '判决书' });
assert.ok(rl.rules.length >= 1 && rl.rules[0].id === 'R01', '文书映射命中 R01');
const rAll = await call('deadline_rules', {});
assert.equal(rAll.rules.length, 13, '13 条规则全量');
const dr = await call('deadline_save', { project: p1.id, rule: 'R01', event_date: '2026-11-01' });
assert.equal(dr.saved.date, '2026-11-16', '判决送达+15日');
assert.match(dr.saved.basis || '', /第171条/, '登记条目挂法律依据');
const dr2 = await call('deadline_save', { project: p1.id, id: dr.saved.id, title: dr.saved.title, date: dr.saved.date, status: 'done' });
assert.equal(dr2.saved.status, 'closed', '办结（与 lawdesk-casebench 一致用 closed）');
assert.equal(dr.saved.verified, false, '按规则推算的期限默认未核验');
assert.match(dr.saved.deadline_id, /^DL-\d{4}$/, '编号与 lawdesk-casebench 一致');
assert.equal(ds.saved.verified, false, '手动登记默认未核验');

// 法定期间推算：开始日不计入；按月/年的到期月无对应日取月末（民法典第 203 条）
for (const [d0, n, u, want] of [['2026-11-08', 15, '日', '2026-11-23'], ['2026-08-31', 6, '月', '2027-02-28'],
  ['2028-02-29', 2, '年', '2030-02-28'], ['2026-12-31', 6, '月', '2027-06-30'], ['2027-12-20', 15, '日', '2028-01-04'],
  ['2028-01-31', 1, '月', '2028-02-29']]) {
  assert.equal(store.addPeriod(d0, n, u), want, `${d0} + ${n}${u}`);
}
const dm = await call('deadline_save', { project: p1.id, rule: 'R03', event_date: '2026-08-31' });
assert.equal(dm.saved.date, '2027-02-28', '再审 6 个月月末对齐');
assert.match(dm.note, /节假日/, '提示未顺延节假日');

// 与 lawdesk-casebench bench.py 互通（同一 _case_state.json）：插件写的期限不应让技能崩
//（用随插件分发的通用版技能自检，仓库自包含，不依赖外部路径）
const bench = path.resolve(ROOT, 'skills', 'lawdesk-casebench', 'scripts', 'bench.py');
const py = ['python3', 'python'].find((x) => spawnSync(x, ['--version']).status === 0);
if (fs.existsSync(bench) && py) {
  const runBench = (...a) => spawnSync(py, [bench, '--actor', 'selftest', ...a], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } });
  // 旧版插件写过的条目（{id:"D…", status:"done"}）也要被就地规范
  const stPath = path.join(p1.root, '_case_state.json');
  const st = store.readJson(stPath);
  st.deadlines.unshift({ id: 'Dlegacy1', title: '旧插件条目', date: '2026-12-20', verified: true, status: 'open' });
  store.writeJsonAtomic(stPath, st);
  const add = runBench('deadline', 'add', '--case', p1.root, '--title', '技能登记', '--date', '2026-12-25');
  assert.equal(add.status, 0, add.stderr);
  const benchId = JSON.parse(add.stdout).deadline_id;
  // 面板改技能登记的那条：不重复
  const before = (await call('project_info', { project: p1.id })).project.deadlines.length;
  const ed = await call('deadline_save', { project: p1.id, id: benchId, title: '技能登记（改）' });
  assert.equal(ed.deadlines.length, before, '修改技能登记的期限不产生重复');
  assert.ok(ed.deadlines.every((x) => /^DL-\d{4}$/.test(x.deadline_id || '')), '旧条目已就地补 deadline_id');
  const close = runBench('deadline', 'list', '--case', p1.root);
  assert.equal(close.status, 0, `bench list 不再 KeyError：${close.stderr}`);
  assert.ok(close.stdout.includes(benchId), 'bench list 读得到插件侧改过的条目');
  const val = runBench('validate', '--case', p1.root);
  assert.equal(JSON.parse(val.stdout).status, 'valid', val.stdout);
} else {
  console.log('（跳过 bench.py 互通测试：仓库里没有 lawdesk-casebench 或本机没有 python）');
}

// ---- 日历日期：不存在的日期数据层拒绝（审计 A6）
await assert.rejects(call('deadline_save', { project: p1.id, title: '不存在的二月三十一', date: '2026-02-31' }), /真实存在|YYYY-MM-DD/);
await assert.rejects(call('deadline_save', { project: p1.id, title: '平年二月二十九', date: '2027-02-29' }), /真实存在|YYYY-MM-DD/);
const leap = await call('deadline_save', { project: p1.id, title: '闰年二月二十九', date: '2028-02-29' });
assert.equal(leap.saved.date, '2028-02-29', '闰年 02-29 放行');
await call('deadline_remove', { project: p1.id, id: leap.saved.id });
await assert.rejects(call('deadline_save', { project: p1.id, title: '坏起算日', rule: 'R01', event_date: '2026-11-31' }), /不存在的日期|真实存在|YYYY-MM-DD/);

// ---- 规则仅限诉讼：顾问项目用规则在数据层被拒（审计 A7；此前只有 UI 拦，MCP 直调可绕）
await assert.rejects(call('deadline_save', { project: cou.project.id, rule: 'R01', event_date: '2026-11-01' }), /只适用于诉讼类/);
const couFree = await call('deadline_save', { project: cou.project.id, title: '顾问自由登记', date: '2026-12-15' });
assert.equal(couFree.saved.date, '2026-12-15', '非诉讼直接给 date 登记正常');

// ---- 状态文件损坏：写入中止、原文件字节不变（审计 A4：一次读失败曾把全部状态覆盖成空）
{
  const stPath = path.join(p1.root, '_case_state.json');
  const before = fs.readFileSync(stPath, 'utf8');
  fs.writeFileSync(stPath, '{ 这不是 JSON');
  const corrupted = fs.readFileSync(stPath, 'utf8');
  await assert.rejects(call('deadline_save', { project: p1.id, title: '损坏后的写入', date: '2026-12-05' }), /中止|损坏/);
  assert.equal(fs.readFileSync(stPath, 'utf8'), corrupted, '写入中止，损坏的原文未被覆盖成空状态');
  fs.writeFileSync(stPath, before); // 恢复
  const healed = await call('deadline_save', { project: p1.id, title: '恢复后的写入', date: '2026-12-06' });
  assert.ok(healed.deadlines.some((x) => x.title === '恢复后的写入'), '恢复后可正常写入');
  await call('deadline_remove', { project: p1.id, id: healed.saved.id });
}
// 当前程序＝类型+阶段（v0.4.18）：推阶段 / 切类型都把旧组合进历史，历史不可删
const up1 = await call('project_update', { project: p1.id, stage: '二审', role: '上诉人', case_number: '（2026）鄂01民终1号' });
assert.equal(up1.project.procedure_stage, '二审', '仅推进阶段');
assert.deepEqual(up1.project.procedure_history, ['诉讼·一审（被告）'], '旧组合连同当时的我方地位进历史');
assert.equal(up1.project.procedure_history_detail[0].case_number, '', '旧阶段带走当时案号（建案未填）');
assert.equal(up1.project.role, '上诉人', '新阶段地位');
const up2 = await call('project_update', { project: p1.id, procedure_kind: '仲裁', stage: '审理' });
assert.equal(up2.project.procedure_kind, '仲裁', '切程序类型');
assert.deepEqual(up2.project.procedure_history, ['诉讼·一审（被告）', '诉讼·二审（上诉人）'], '历史只增不减');
assert.equal(up2.project.procedure_history_detail[1].case_number, '（2026）鄂01民终1号', '二审案号随阶段入史');
const up3 = await call('project_update', { project: p1.id, procedure_kind: '劳动仲裁', stage: '审理' });
assert.deepEqual(up3.project.procedure_history.slice(-1), ['仲裁·审理（上诉人）'], '类型切换留痕');
const up4 = await call('project_update', { project: p1.id, procedure_kind: '诉讼', stage: '一审' });
assert.equal(up4.project.procedure_kind + '·' + up4.project.procedure_stage, '诉讼·一审');
assert.equal(up4.project.procedure_kind, '诉讼', '切回诉讼');
// 历经阶段整表替换（补录/改/删，2026-11-25）
const up5 = await call('project_update', { project: p1.id, role: '被告', case_number: '', procedure_history: [
  { kind: '诉讼', stage: '一审', role: '被告', case_number: '（2026）鄂0102民初9号', court: '武昌区法院', source: 'manual' },
  { kind: '', stage: '' }, // 空条目丢弃
] });
assert.deepEqual(up5.project.procedure_history, ['诉讼·一审（被告）'], '整表替换');
assert.equal(up5.project.procedure_history_detail[0].source, 'manual');
assert.equal(up5.project.preservation.claimant, false, '被告方不是保全请求方');
assert.equal(up5.project.preservation.prompt, false);

// 存量项目没设过程序、只有一审式地位，直接推到二审 → 补「诉讼·一审（被告）」入史
{
  const lg = (await call('project_create', { name: '存量推进测试案', category: '诉讼', client: '某某存量公司', role: '被告' })).project;
  const u = await call('project_update', { project: lg.id, procedure_kind: '诉讼', stage: '二审', role: '上诉人' });
  assert.deepEqual(u.project.procedure_history, ['诉讼·一审（被告）'], '推断一审地位入史');
  await call('project_delete', { project: lg.id, confirm: true });
}

// 只登过「当前程序阶段」（编辑表单）的存量诉讼案：看板按诉讼显示并推断「诉讼·一审」（不落盘），程序弹窗保存才入史
{
  const lg = (await call('project_create', { name: '只登阶段测试案', category: '诉讼', client: '某某阶段公司', role: '原审被告', stage: '二审' })).project;
  assert.equal(lg.procedure_kind, '诉讼', '诉讼阶段按诉讼显示');
  assert.deepEqual(lg.procedure_history, ['诉讼·一审（被告）'], '按原审地位推断一审');
  assert.equal(lg.procedure_history_implied, true);
  // 程序弹窗原样保存（类型默认诉讼、阶段不变）＋推断条目整表落盘：不会把「二审」再入一次史
  const u = await call('project_update', { project: lg.id, procedure_kind: '诉讼', stage: '二审', procedure_history: lg.procedure_history_detail });
  assert.deepEqual(u.project.procedure_history, ['诉讼·一审（被告）'], '保存后只有一审一条');
  assert.equal(u.project.procedure_history_implied, false, '已落盘不再是推断');
  const first = (await call('project_create', { name: '一审测试案', category: '诉讼', client: '某某一审公司', role: '原告', stage: '一审' })).project;
  assert.deepEqual(first.procedure_history, [], '一审不推断');
  await call('project_delete', { project: lg.id, confirm: true });
  await call('project_delete', { project: first.id, confirm: true });
}

// ---- 财产保全（2026-11-25）：请求方提示 → 已申请强提醒 → 登记 R06（按财产类型）后解除
{
  const pl = (await call('project_create', { name: '保全测试案', category: '诉讼', client: '某某保全公司', procedure_kind: '诉讼', stage: '二审', role: '被上诉人',
    procedure_history: [{ kind: '诉讼', stage: '一审', role: '原告', case_number: '（2026）鄂0102民初7号' }] })).project;
  assert.deepEqual(pl.procedure_history, ['诉讼·一审（原告）'], '建案补录既往阶段');
  assert.ok(pl.preservation.claimant && pl.preservation.prompt && !pl.preservation.alert, '一审原告 → 提示是否已申请保全');
  const a1 = await call('project_update', { project: pl.id, preservation: 'applied' });
  assert.ok(a1.project.preservation.applied && a1.project.preservation.alert && !a1.project.preservation.prompt, '已申请未登记 → 强提醒');
  assert.ok(exists(pl.root, '07_法院文件', '保全裁定'), '建好保全裁定收件夹');
  const bad = await callTool('deadline_save', { project: pl.id, rule: 'R06', asset: '现金', event_date: '2026-03-01' });
  assert.ok(bad.isError, '财产类型校验');
  const d1 = await call('deadline_save', { project: pl.id, rule: 'R06', asset: '银行存款', event_date: '2026-03-01' });
  assert.equal(d1.saved.date, '2027-03-01', '冻结银行存款 1 年');
  assert.match(d1.saved.title, /冻结银行存款/);
  const d2 = await call('deadline_save', { project: pl.id, rule: 'R06', asset: '不动产', event_date: '2026-03-01' });
  assert.equal(d2.saved.date, '2029-03-01', '查封不动产 3 年');
  const a2 = (await call('project_list', {})).projects.find((x) => x.id === pl.id);
  assert.ok(!a2.preservation.alert && a2.preservation.deadlines === 2, '登记后解除强提醒');
  const a3 = await call('project_update', { project: pl.id, preservation: 'not_applied' });
  assert.equal(a3.project.preservation.applied, false);
  assert.ok(!a3.project.preservation.prompt, '答过「未申请」不再提示');
  // 归集建议：保全裁定进 07_法院文件/保全裁定
  const stgL = path.join(lib, '诉讼', '12_诉讼中转站');
  fs.writeFileSync(path.join(stgL, `${pl.folder}_财产保全裁定.pdf`), 'x');
  const sc = await call('intake_scan', { category: '诉讼' });
  const nd = sc.tree.find((n) => n.name === `${pl.folder}_财产保全裁定.pdf`);
  assert.equal(nd?.suggest, '07_法院文件/保全裁定', '保全裁定建议去向');
  fs.rmSync(path.join(stgL, `${pl.folder}_财产保全裁定.pdf`));
  await call('project_delete', { project: pl.id, confirm: true });
}

// ---- 删除项目：confirm 缺省不执行；执行后整卷进 99_回收站、列表消失、可恢复
const doomed = (await call('project_create', { name: '待删测试案', category: '诉讼', client: '某某待删公司' })).project;
fs.writeFileSync(path.join(doomed.root, '01_委托材料', '委托书.txt'), 'x');
const noConfirm = await call('project_delete', { project: doomed.id });
assert.equal(noConfirm.structuredContent === undefined || noConfirm.confirm === false, true, '不带 confirm 不执行');
const del = await call('project_delete', { project: doomed.id, confirm: true });
assert.ok(del.moved_to.includes('99_回收站'), '进了回收站');
assert.ok(fs.existsSync(del.moved_to), '回收站目录存在');
assert.ok(fs.existsSync(path.join(del.moved_to, '01_委托材料', '委托书.txt')), '整卷文件随迁');
assert.ok(!fs.existsSync(doomed.root), '原目录已移走');
assert.ok(!(await call('project_list', {})).projects.some((p) => p.id === doomed.id), '列表不再显示');
assert.ok(!(await call('project_list', {})).projects.some((p) => String(p.root).includes('99_回收站')), '回收站里的不算项目');
// 运行中的项目拒绝删除
store.markRunning('sess_del', p1.root, 'x');
await assert.rejects(() => call('project_delete', { project: p1.id, confirm: true }), /运行中/, '运行中拒绝删除');
store.clearRunning('sess_del');

// ---- 公共中转站：整夹旧案卷（含 matter.json）不被当成项目；同客户多项目不猜
fs.mkdirSync(path.join(sharedStg, '客户发来的旧案卷'), { recursive: true });
store.writeJsonAtomic(path.join(sharedStg, '客户发来的旧案卷', 'matter.json'), { matter: { id: 'x-in-staging', name: '中转站里的旧案卷', type: 'litigation' } });
assert.ok(!(await call('project_list', {})).projects.some((p) => p.id === 'x-in-staging'), '中转站里的案卷不算项目');
const twin = (await call('project_create', { name: '另一件', category: '诉讼', client: '湖北某某科技有限公司' })).project;
fs.writeFileSync(path.join(sharedStg, '湖北某某科技有限公司营业执照.pdf'), 'lic');
const tscan = await call('intake_scan', { category: '诉讼' });
const tnode = (function f(ns) { for (const x of ns) { if (x.kind === 'file' && x.name === '湖北某某科技有限公司营业执照.pdf') return x; if (x.children) { const r = f(x.children); if (r) return r; } } })(tscan.tree);
assert.equal(tnode.project, undefined, '同客户多个项目并列时不预填项目');
// 撤销清理只到去向子目录，一级预设目录保留（即便空了）
fs.writeFileSync(path.join(sharedStg, '孤件.pdf'), 'solo');
await call('intake_collect', { category: '诉讼', items: [{ rel: '孤件.pdf', project: twin.id, dest: '07_法院文件/程序性文件' }] });
await call('intake_undo', { category: '诉讼' });
assert.ok(exists(twin.root, '07_法院文件'), '一级预设目录不因撤销被删');
assert.ok(!exists(twin.root, '07_法院文件', '程序性文件'), '归集新建的子目录被清掉');

// ---- 存量案件（旧目录名 + 旧收料口）照样认
const legacy = path.join(lib, '旧案件');
fs.mkdirSync(path.join(legacy, '12 - 📥 原始案卷'), { recursive: true });
fs.mkdirSync(path.join(legacy, '08 - 🏛️ 法院送达'), { recursive: true });
store.writeJsonAtomic(path.join(legacy, 'matter.json'), { schema_version: 1, matter: { id: 'legacy-1', name: '旧案件', type: 'litigation', status: 'active' },
  engagement: { role: '原告' }, layout: { dirs: { court: '08 - 🏛️ 法院送达' } } });
fs.writeFileSync(path.join(legacy, '12 - 📥 原始案卷', '判决书.pdf'), 'h');
const lscan = await call('intake_scan', { project: 'legacy-1' });
assert.equal(lscan.staging_name, '12 - 📥 原始案卷');
assert.equal(lscan.tree[0].suggest, '08 - 🏛️ 法院送达/裁判与实体文书');

// ---- 运行中 / 运行完未读（真进程跑钩子）
const hook = path.join(ROOT, 'hooks', 'running.mjs');
const runHook = (mode, payload) => spawnSync(process.execPath, [hook, mode], { input: JSON.stringify(payload), env: process.env, encoding: 'utf8' });
let h = runHook('start', { session_id: 'sess_1', cwd: path.join(cou.project.root, '01_合同审核'), prompt: '审合同' });
assert.equal(h.status, 0); assert.equal(h.stdout, '');
let board = await call('lawdesk_board');
assert.equal(board.projects[0].id, cou.project.id, '运行中置顶');
runHook('stop', { session_id: 'sess_1' });
board = await call('board_data');
const bp = board.projects.find((p) => p.id === cou.project.id);
assert.equal(bp.running, false); assert.equal(bp.unread, true);
assert.equal(board.projects[0].id, cou.project.id, '运行完未读仍靠前');
store.clearUnread({ sessionIds: ['sess_1'] });
await call('project_update', { project: p1.id, status: '结案' });
board = await call('board_data');
assert.equal(board.projects.at(-1).status, 'closed', '结案沉底');
assert.equal(board.counts.by_category.other, 2);

// ---- 技能冲突检查
let doc = await call('lawdesk_doctor');
assert.equal(doc.issues.length, 0, '没装技能时无冲突');
const sk = path.join(process.env.HOME, '.zcode', 'skills', 'lawdesk-casebench');
fs.mkdirSync(path.join(sk, 'assets', 'presets'), { recursive: true });
fs.mkdirSync(path.join(sk, 'references'), { recursive: true });
fs.writeFileSync(path.join(sk, 'SKILL.md'), '---\nname: lawdesk-casebench\ndescription: 案件管理\n---\n\n负责建案、matter.json、整理案件材料（归类建目）。\n');
fs.writeFileSync(path.join(sk, 'references', 'old.md'), '旧版收料口：12 - 📥 原始案卷\n');
fs.writeFileSync(path.join(sk, 'assets', 'presets', 'litigation.json'), JSON.stringify({ directories: [{ dir: '01_委托材料' }, { dir: '08_庭审笔录' }] }));
fs.mkdirSync(path.join(process.env.HOME, '.zcode', 'commands'), { recursive: true });
fs.writeFileSync(path.join(process.env.HOME, '.zcode', 'commands', 'intake.md'), '# my intake');
doc = await call('lawdesk_doctor');
const titles = doc.issues.map((i) => i.title).join('\n');
assert.match(titles, /目录预设不一致：litigation/);
assert.match(titles, /材料整理方式冲突/);
assert.match(titles, /收料口名称不一致/);
assert.match(titles, /命令 \/intake 重名/);
assert.match(titles, /「其他」类项目/);
const hit = doc.issues.find((i) => /材料整理方式/.test(i.title)).hits[0];
assert.ok(hit.file.endsWith('SKILL.md') && hit.line === 6, '给出文件与行号');
assert.ok(doc.counts.conflict >= 2);

// ---- JSON-RPC 面
const list = await dispatch({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
assert.equal(list.result.tools.length, TOOLS.length);
assert.ok(!list.result.tools.some((t) => t.name === 'intake_organize'), '旧一键整理已下线');
const res = await dispatch({ jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri: 'ui://r-lawdesk/board.html' } });
assert.ok(res.result?.contents?.[0]?.text?.includes('<html'), '面板资源可读（先 npm run build）');
assert.ok(fs.existsSync(path.join(ROOT, 'skills', 'lawdesk-casebench', 'SKILL.md')), '插件自带通用版技能（0.5.0 起）');

// ---- 并发写共享 JSON：多进程同时标记/登记期限，一个都不能少（审计 A3：曾 40 进程只剩 1-2 条）
{
  const { spawn } = await import('node:child_process');
  const storeUrl = JSON.stringify(pathToFileURL(path.join(ROOT, 'mcp', 'lib', 'store.mjs')).href);
  const runChildren = (snippets) => Promise.all(snippets.map((code) => new Promise((resolve) => {
    const c = spawn(process.execPath, ['--input-type=module', '-e', code], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    c.stderr.on('data', (d) => { err += d; });
    c.on('close', (code2) => resolve({ code: code2, err }));
  })));
  const N = 20;
  const marks = await runChildren(Array.from({ length: N }, (_, i) =>
    `import { markRunning } from ${storeUrl}; markRunning('conc-${i}', ${JSON.stringify(p1.root)}, '并发');`));
  assert.ok(marks.every((r) => r.code === 0), `并发标记全部成功：${marks.filter((r) => r.code !== 0).map((r) => r.err.slice(0, 120))}`);
  const concN = Object.keys(store.loadRunning()).filter((k) => k.startsWith('conc-')).length;
  assert.equal(concN, N, `${N} 个并发运行标记一条不丢（旧实现只剩个位数）`);
  const dls = await runChildren(Array.from({ length: 12 }, (_, i) =>
    `import { deadlineSave } from ${storeUrl}; deadlineSave(${JSON.stringify(p1.root)}, { title: '并发期限${i}', date: '2026-12-01' });`));
  assert.ok(dls.every((r) => r.code === 0), `并发登记期限全部成功：${dls.filter((r) => r.code !== 0).map((r) => r.err.slice(0, 120))}`);
  const mine = (await call('project_info', { project: p1.id })).project.deadlines.filter((x) => x.title.startsWith('并发期限'));
  assert.equal(mine.length, 12, '12 条并发期限一条不丢');
  assert.equal(new Set(mine.map((x) => x.deadline_id)).size, 12, '编号不重复');
}

// ---- 会话读取：运行中（task_status=NULL）的已命名会话必须可见（审计 A8）
try {
  const { DatabaseSync } = await import('node:sqlite');
  const zdir = path.join(tmp, 'zcode-data');
  fs.mkdirSync(path.join(zdir, 'v2'), { recursive: true });
  const db = new DatabaseSync(path.join(zdir, 'v2', 'tasks-index.sqlite'));
  db.exec('CREATE TABLE tasks (task_id TEXT PRIMARY KEY, workspace_path TEXT, updated_at INTEGER, title TEXT, task_status TEXT, deleted INTEGER DEFAULT 0, archived INTEGER DEFAULT 0)');
  const ws = path.join(tmp, 'ws-a');
  fs.mkdirSync(ws, { recursive: true });
  const ins = db.prepare('INSERT INTO tasks (task_id, workspace_path, updated_at, title, task_status, deleted) VALUES (?,?,?,?,?,?)');
  ins.run('t-done', ws, 2000, '已完成的会话', 'completed', 0);
  ins.run('t-shell', ws, 0, '', null, 0);            // 空壳草稿：无标题无时间 → 过滤
  ins.run('t-live', ws, 3000, '运行中的会话', null, 0); // 已命名+有效时间+NULL 状态 → 必须可见
  ins.run('t-del', ws, 4000, '已删除的会话', 'completed', 1);
  db.close();
  const prev = process.env.LAWDESK_ZCODE_DATA_DIR;
  process.env.LAWDESK_ZCODE_DATA_DIR = zdir;
  const { zcodeSessions, normRoot } = await importAbs(path.join(ROOT, 'mcp', 'lib', 'zcode-sessions.mjs'));
  const sess = zcodeSessions({ maxAgeMs: 0 });
  const ids = (sess.byRoot.get(normRoot(ws)) || []).map((x) => x.task_id);
  assert.ok(sess.available, '临时索引可读');
  assert.ok(ids.includes('t-live'), '运行中（状态 NULL）的已命名会话立即可见（A8）');
  assert.ok(ids.includes('t-done'), '已完成会话可见');
  assert.ok(!ids.includes('t-shell'), '空壳草稿仍被过滤');
  assert.ok(!ids.includes('t-del'), '已删除会话不显示');
  if (prev === undefined) delete process.env.LAWDESK_ZCODE_DATA_DIR; else process.env.LAWDESK_ZCODE_DATA_DIR = prev;
} catch (e) {
  if (/sqlite/i.test(String(e?.message || e))) console.log('（跳过 A8 sqlite 回归：运行时无 node:sqlite）');
  else throw e;
}

// ---- 0.4.49 会话归属重做：挂接归一 / 改挂解除 / 意图按「会话创建时间」配对（旧会话永不被改挂）/ 草稿绑定 / session_link
// 用户报「某个会话在不同事项间乱跑」的根因：旧实现按「侧栏选中行 / 更新时间」认会话，意图生效期内点开任何旧会话都会被改挂。
{
  // 挂接路径归一：早期写进去的是反斜杠（counsel_item_add 返回 path.relative），与目录扫描出的 rel 对不上就归不了一组
  store.addSessionLink('task_bs', cou.project.root, '01_合同审核\\261107_租赁合同审查');
  assert.equal(store.sessionLinks().task_bs.item_rel, '01_合同审核/261107_租赁合同审查', '挂接路径读出来统一成正斜杠');
  const mv = store.setSessionLink('task_bs', cou.project.root, '03_日常咨询/261107_咨询');
  assert.deepEqual([mv.from, mv.to, mv.changed], ['01_合同审核/261107_租赁合同审查', '03_日常咨询/261107_咨询', true], 'setSessionLink 改挂');
  assert.equal(store.setSessionLink('task_bs', cou.project.root, '03_日常咨询\\261107_咨询').changed, false, '挂接没变＝不落盘');
  assert.equal(store.setSessionLink('task_bs', cou.project.root, '').to, '', 'item_rel 传空＝解除挂接');
  assert.equal(store.sessionLinks().task_bs, undefined);
  // 兼容 0.4.22–0.4.48 的单槽意图文件
  fs.writeFileSync(path.join(store.HOME, 'session-intent.json'), JSON.stringify({ root: cou.project.root, item_rel: '01_合同审核\\261107_x', at: new Date().toISOString() }));
  assert.equal(store.sessionIntent()?.item_rel, '01_合同审核/261107_x', '旧版单槽意图文件仍读得出（路径已归一）');
  store.clearSessionIntent();
  assert.equal(store.sessionIntent(), null);
  // 同一事项 2 秒内连点不重复登记；不同时间各留各的（两次点击留下两个草稿，各对各的登记时间）
  store.setSessionIntent(cou.project.root, wsItem.rel);
  store.setSessionIntent(cou.project.root, wsItem.rel);
  assert.equal(store.sessionIntents().length, 1, '连点不重复登记');
  fs.writeFileSync(path.join(store.HOME, 'session-intent.json'), JSON.stringify({ intents: [
    { root: cou.project.root, item_rel: wsItem.rel, at: new Date(Date.now() - 5000).toISOString() },
  ] }));
  store.setSessionIntent(cou.project.root, wsItem.rel);
  assert.equal(store.sessionIntents().length, 2, '隔了一段时间的第二次登记单独保留');
  store.clearSessionIntent();
}
try {
  const { DatabaseSync } = await import('node:sqlite');
  const itA = store.normRel((await call('counsel_item_add', { project: cou.project.id, category: '合同审核', name: '归属验证甲' })).rel);
  const itB = store.normRel((await call('counsel_item_add', { project: cou.project.id, category: '合同审核', name: '归属验证乙' })).rel);
  // 仿 ZCode 任务索引（带 created_at 列，与真表一致）
  const zdir = path.join(tmp, 'zcode-data2');
  fs.mkdirSync(path.join(zdir, 'v2'), { recursive: true });
  const db = new DatabaseSync(path.join(zdir, 'v2', 'tasks-index.sqlite'));
  db.exec('CREATE TABLE tasks (task_id TEXT PRIMARY KEY, workspace_path TEXT, updated_at INTEGER, created_at INTEGER, title TEXT, task_status TEXT, deleted INTEGER DEFAULT 0, archived INTEGER DEFAULT 0)');
  const wsB = path.join(tmp, 'ws-b');
  fs.mkdirSync(wsB, { recursive: true });
  const T = Date.now() - 10 * 60 * 1000; // 意图登记时刻（10 分钟前）
  const now = T + 5 * 60 * 1000;
  const ins = db.prepare('INSERT INTO tasks (task_id, workspace_path, updated_at, created_at, title, task_status) VALUES (?,?,?,?,?,?)');
  ins.run('old1', cou.project.root, now, T - 5 * 86400000, '五天前的旧会话', 'completed'); // 今天又聊过：旧实现会把它挂到新事项
  ins.run('old2', cou.project.root, now, T - 60000, '一分钟前的旧会话', 'completed');
  ins.run('n1', cou.project.root, now, T + 3000, '意图之后 3 秒新建', 'completed');
  ins.run('n2', cou.project.root, now, T + 35000, '意图之后 35 秒新建', 'completed');
  ins.run('noc', cou.project.root, now, null, '索引给不出创建时间', 'completed');
  ins.run('bx', wsB, now, T + 5000, '别的项目下的会话', 'completed');
  db.close();
  process.env.LAWDESK_ZCODE_DATA_DIR = zdir;
  const { zcodeSessions: zs, normRoot: nrm } = await importAbs(path.join(ROOT, 'mcp', 'lib', 'zcode-sessions.mjs'));
  const sess = () => zs({ maxAgeMs: 0 });
  const sessionsOf = (root) => sess().byRootFull.get(nrm(root)) || [];
  assert.equal(sessionsOf(cou.project.root).length, 5, 'byRootFull 给出该工作区全部会话');
  assert.equal((sess().byRoot.get(nrm(cou.project.root)) || []).length, 5, 'byRoot 仍是看板用的那份（≤6 条）');
  assert.equal(sess().byTask.get('bx')?.created_at, T + 5000, 'byTask 可按会话 id 反查');
  const ids = ['old1', 'old2', 'n1', 'n2', 'noc', 'bx'];
  const wipe = () => { for (const t of ids) store.setSessionLink(t, cou.project.root, ''); store.clearSessionIntent(); };
  const intentFile = path.join(store.HOME, 'session-intent.json');
  const iso = (ms) => new Date(ms).toISOString();
  const setIntents = (list) => fs.writeFileSync(intentFile, JSON.stringify({ intents: list.map((x) => ({ root: cou.project.root, ...x })) }));
  const intent = (item_rel, at, draft_id = '') => ({ item_rel, at: iso(at), ...(draft_id ? { draft_id } : {}) });
  const linked = () => Object.fromEntries(Object.entries(store.sessionLinks()).filter(([k]) => ids.includes(k)).map(([k, v]) => [k, v.item_rel]));

  // ① 乱跑回归：意图登记之后，同项目下的旧会话哪怕今天刚聊过也不挂；只挂意图之后新建的
  wipe();
  setIntents([intent(itA, T)]);
  assert.deepEqual(store.resolveSessionIntents(sessionsOf, now), [{ task_id: 'n1', root: cou.project.root, item_rel: itA }], '只挂意图之后新建的会话（最早的一条）');
  assert.deepEqual(linked(), { n1: itA }, '旧会话 old1/old2、创建时间不明的 noc 都没被动');
  assert.equal(store.sessionLinks().n1.by, 'auto', '自动归属的记录标 by:auto');
  assert.equal(store.sessionIntents().length, 0, '配上的意图即消费');
  // ② 多条意图：每条会话认领「创建时间之前最近的一条」——与发消息的先后无关
  wipe();
  setIntents([intent(itA, T), intent(itB, T + 30000)]);
  store.resolveSessionIntents(sessionsOf, now);
  assert.deepEqual(linked(), { n1: itA, n2: itB }, 'n1→甲、n2→乙');
  // ③ 没有意图之后新建的会话：不挂，意图留着等
  wipe();
  setIntents([intent(itA, T), intent(itB, T + 30000)]);
  assert.deepEqual(store.resolveSessionIntents((root) => sessionsOf(root).filter((s) => ['old1', 'old2'].includes(s.task_id)), now), []);
  assert.equal(store.sessionIntents().length, 2);
  // ④ 索引给不出创建时间（created_at=0）：不按时间猜
  wipe();
  setIntents([intent(itA, T)]);
  assert.deepEqual(store.resolveSessionIntents((root) => sessionsOf(root).filter((s) => s.task_id === 'noc'), now), []);
  // ⑤ 已绑定草稿的意图：只认草稿 id 那条会话，别的会话再新也不认领
  wipe();
  setIntents([intent(itA, T, 'old1')]);
  store.resolveSessionIntents(sessionsOf, now);
  assert.deepEqual(linked(), { old1: itA }, '绑定是准的：挂的就是那条草稿，哪怕它创建得早');
  assert.equal(store.sessionIntents().length, 0);
  // ⑥ 草稿绑定：只绑「这一次上报里新出现的草稿」；用户转去点开旧会话，意图不会被改绑到旧会话上
  wipe();
  setIntents([intent(itA, T)]);
  const S = (sessionId, isDraft, workspacePath = cou.project.root) => ({ sessionId, workspacePath, isDraft, focused: true });
  assert.deepEqual(store.bindSessionDrafts([S('dOld', true)], T - 60000), { bound: 0 }, '意图登记之前就开着的草稿：上报时还没有意图');
  assert.deepEqual(store.bindSessionDrafts([S('dOld', true)], T + 1000), { bound: 0 }, '意图登记后它仍开着：不是这次点击开的，不绑');
  assert.deepEqual(store.bindSessionDrafts([S('dOld', true), S('dA', true), S('dOut', true, wsB)], T + 2000), { bound: 1 }, '只绑新出现的草稿，且限同一工作区');
  assert.equal(store.sessionIntents()[0].draft_id, 'dA');
  assert.deepEqual(store.bindSessionDrafts([S('dA', true)], T + 3000), { bound: 0 }, '同一草稿重复上报不重复绑');
  // 用户没发这条草稿，先去点开同项目下的旧会话：草稿从可见列表消失、旧会话出现（它今天还有更新）
  assert.deepEqual(store.bindSessionDrafts([S('old1', false)], T + 4000), { bound: 0 });
  assert.equal(store.sessionIntents()[0].draft_id, 'dA', '意图仍绑在它自己的草稿上');
  store.resolveSessionIntents(sessionsOf, now);
  assert.deepEqual(linked(), {}, '旧会话没被挂（e2e-pro ④′-1 同一场景的端到端回归）');
  // startDraft 刚返回的那次上报带 root：那条 focused 的草稿就是刚开的，不要求「新出现」
  wipe();
  setIntents([intent(itA, T)]);
  assert.deepEqual(store.bindSessionDrafts([S('dNew', true), S('dOld', true)], T + 5000, { root: cou.project.root }), { bound: 1 });
  assert.equal(store.sessionIntents()[0].draft_id, 'dNew', 'startDraft 返回：绑 focused 的那条');
  wipe();
  // ⑦ 过期：未绑定 15 分钟、已绑定 7 天
  wipe();
  setIntents([intent(itA, T - 20 * 60000)]);
  assert.deepEqual(store.resolveSessionIntents(sessionsOf, now), []);
  assert.equal(store.sessionIntents().length, 0, '未绑定意图过期清除');
  setIntents([intent(itA, T, 'zzz')]);
  store.resolveSessionIntents(sessionsOf, now + 8 * 86400000);
  assert.equal(store.sessionIntents().length, 0, '已绑定意图 7 天后清除');
  // ⑧ 已经挂接过的会话（含手动移动过）不参与配对、也不占用意图
  wipe();
  store.setSessionLink('n1', cou.project.root, itB);
  setIntents([intent(itA, T)]);
  store.resolveSessionIntents(sessionsOf, now);
  assert.deepEqual(linked(), { n1: itB, n2: itA }, '手动挂的 n1 没被改，意图由 n2 认领');
  wipe();

  // ---- session_link 工具：移动 / 解除（只能在同一项目的事项之间）
  const link = (args) => call('session_link', { project: cou.project.id, ...args });
  await assert.rejects(call('session_link', { project: p1.id, task_id: 'n1', item_rel: '' }), /没有事项/, '诉讼项目没有事项挂接');
  await assert.rejects(link({ task_id: 'no-such', item_rel: itA }), /找不到/, '索引里没有的会话拒绝');
  await assert.rejects(link({ task_id: 'bx', item_rel: itA }), /不是「.*」|移不到别的项目/, '别的项目下的会话不能挂过来');
  await assert.rejects(link({ task_id: 'n2', item_rel: '01_合同审核/261101_不存在' }), /事项不存在|事项路径不对/, '事项必须存在');
  const l1 = await link({ task_id: 'n2', item_rel: itA });
  assert.deepEqual([l1.from, l1.to, l1.changed], ['', itA, true]);
  assert.equal(linked().n2, itA);
  assert.equal(store.sessionLinks().n2.by, 'manual', '手动挂接的记录标 by:manual（审计台账时不按「挂错」报）');
  const wsl = await call('project_workspace', { project: cou.project.id });
  assert.equal(wsl.sessions.length, 5, 'project_workspace 带回该项目全部会话');
  assert.equal(wsl.sessions.find((s) => s.task_id === 'n2').item_rel, itA, '会话带所属事项');
  const bd = (await call('board_data', {})).projects.find((x) => x.id === cou.project.id);
  assert.equal(bd.sessions.find((s) => s.task_id === 'n2').item_rel, itA, 'board_data 的会话带 item_rel');
  assert.equal((await call('project_workspace', { project: cou.project.id })).items.find((x) => store.normRel(x.rel) === itA)?.sessions, 1, '事项的挂接会话数（新建的事项不因清单缓存而缺席）');
  assert.equal((await link({ task_id: 'n2', item_rel: itA })).changed, false, '挂接没变＝幂等');
  assert.equal((await link({ task_id: 'n2', item_rel: '' })).to, '', '空 item_rel＝解除挂接');
  assert.equal(linked().n2, undefined);
  delete process.env.LAWDESK_ZCODE_DATA_DIR;
} catch (e) {
  if (/sqlite/i.test(String(e?.message || e))) console.log('（跳过会话归属 sqlite 回归：运行时无 node:sqlite）');
  else throw e;
}

// ---- 扩展桥（0.4.49）：真 helper + 真扩展模块（r-lawdesk/extension，这里给一个仿 ZCode 接口的 ctx）
// 登记 / 领指令 / startDraft 往返 / 可见会话上报绑草稿 / 扩展不在线回 offline
try {
  const { startHelper } = await importAbs(path.join(ROOT, '..', 'lawdesk-pro', 'src', 'host', 'helper.mjs'));
  const extMod = await importAbs(path.join(ROOT, 'extension', 'index.mjs'));
  process.env.LAWDESK_ZCODE_DATA_DIR = path.join(tmp, 'zcode-data-none'); // 不去读本机真实的 ZCode 会话索引
  const token = 'ab'.repeat(16);
  const server = await startHelper({ port: 0, token, log: () => {} });
  try {
    const port = server.address().port;
    const H = { 'content-type': 'application/json', 'x-lawdesk-token': token };
    const post = (p, body) => fetch(`http://127.0.0.1:${port}${p}`, { method: 'POST', headers: H, body: JSON.stringify(body) }).then((x) => x.json());
    assert.equal(fs.readFileSync(path.join(store.HOME, 'helper-port'), 'utf8').trim(), String(port), 'helper 把实际端口落盘给扩展');
    store.clearSessionIntent();
    assert.deepEqual(await post('/api/start-draft', { root: cou.project.root, text: '工作目录：X' }), { ok: false, error: 'offline', message: '' }, '扩展没登记过＝offline（注入层据此走备用路径）');
    // 清单声明与模块入口对得上（main 必须是插件根目录内真实存在的文件）
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, '.zcode-plugin', 'plugin.json'), 'utf8'));
    assert.ok(fs.existsSync(path.join(ROOT, manifest.extension.main)), 'plugin.json 的 extension.main 指向真实文件');
    assert.match(manifest.extension.engines.zcode, /^\^1\./);
    assert.deepEqual(manifest.extension.grants ?? [], [], '用到的 workbench.* 接口不需要授权');
    let started = 0;
    const inputs = [];
    let visible = [];
    const fakeCtx = {
      log: { info() {}, warn() {}, error() {} },
      workbench: {
        async startDraft(input) { started++; inputs.push(input); visible = [{ sessionId: 'dr1', workspace: { workspacePath: input.workspace?.workspacePath }, isDraft: true, focused: true }]; },
        async visibleSessions() { return visible; },
        onDidChange() { return { dispose() {} }; },
      },
    };
    const bridge = extMod.createBridge({ getContext: () => fakeCtx, base: () => `http://127.0.0.1:${port}`, token: () => token, log: { info() {}, warn() {}, error() {} }, file: () => {} });
    bridge.start();
    let side = null;
    for (let i = 0; i < 40 && !side?.ext_connected; i++) { await new Promise((r) => setTimeout(r, 150)); side = await fetch(`http://127.0.0.1:${port}/api/sidebar`, { headers: H }).then((x) => x.json()); }
    assert.equal(side.ext_connected, true, '扩展经 /api/ext/hello 登记上');
    // 指令往返：helper 派 startDraft → 扩展调 workbench.startDraft({ text, workspace }) → 结果回传
    store.setSessionIntent(cou.project.root, '01_合同审核/261107_桥接验证');
    assert.deepEqual(await post('/api/start-draft', { root: cou.project.root, text: '工作目录：X' }), { ok: true });
    assert.equal(started, 1);
    assert.deepEqual(inputs[0], { text: '工作目录：X', workspace: { workspacePath: cou.project.root } });
    for (let i = 0; i < 20 && store.sessionIntents()[0]?.draft_id !== 'dr1'; i++) await new Promise((r) => setTimeout(r, 150));
    assert.equal(store.sessionIntents()[0]?.draft_id, 'dr1', 'startDraft 返回的草稿绑到该工作区的意图');
    // 接口报错：错误码原样回传（注入层据此走备用路径）
    fakeCtx.workbench.startDraft = async () => { const e = new Error('no window is listening'); e.code = 'host-unavailable'; throw e; };
    const fail = await post('/api/start-draft', { root: cou.project.root, text: '工作目录：X' });
    assert.equal(fail.ok, false);
    assert.equal(fail.error, 'host-unavailable');
    store.clearSessionIntent();
    bridge.stop();
  } finally {
    server.close();
    store.clearSessionIntent();
  }
} catch (e) {
  if (/sqlite|fetch/i.test(String(e?.message || e))) console.log('（跳过扩展桥回归：运行时缺 node:sqlite 或 fetch）');
  else throw e;
}

// 昨日简报（0.4.39）：夹具扫描（covers_date 推断/跨年回退/caption 配对/today_done）+ 显式关闭
{
  const p2 = (n) => String(n).padStart(2, '0');
  const now = new Date();
  const yst = new Date(now.getTime() - 86400000);
  const runYmd = `${now.getFullYear()}${p2(now.getMonth() + 1)}${p2(now.getDate())}`;
  const ymd = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  const yMMdd = `${p2(yst.getMonth() + 1)}${p2(yst.getDate())}`;
  const dg = path.join(tmp, 'digest');
  const arch = path.join(dg, 'archive', `${runYmd}-briefing`);
  fs.mkdirSync(arch, { recursive: true });
  fs.writeFileSync(path.join(arch, `day-${ymd(yst)}.timeline.json`), JSON.stringify({ events: [{ at: `${ymd(yst)}T10:25:00+08:00` }] }));
  fs.writeFileSync(path.join(arch, `briefing_${yMMdd}-fullday.png`), 'PNG-fixture');
  fs.writeFileSync(path.join(dg, `caption_${runYmd.slice(4)}.txt`), '【昨日工作简报 · 夹具】\n最急：演示事项。');
  fs.writeFileSync(path.join(dg, `briefing_${yMMdd}fullday.txt`), '【昨日工作简报 · 夹具全文】\n■ 演示。');
  await call('lawdesk_settings', { digest_dir: dg });
  let b = await call('board_data', {});
  assert.ok(b.digest.enabled && b.digest.available, '简报夹具被识别');
  assert.equal(b.digest.covers_date, ymd(yst), 'covers_date 取 timeline 首事件日期');
  assert.equal(b.digest.run_date, ymd(now), 'run_date 取归档目录名');
  assert.match(b.digest.caption, /夹具/, 'caption 与跑批日配对');
  assert.match(b.digest.briefing, /夹具全文/, 'briefing 与覆盖日配对');
  assert.ok(b.digest.today_done && b.digest.has_png, 'today_done 按「今天的归档有 PNG」判定');
  // 跨年回退：0101 跑批覆盖 1231（无 timeline 走文件名 MMDD + 跑批年 - 1）
  const nyArch = path.join(dg, 'archive', `${now.getFullYear() + 1}0101-briefing`);
  fs.mkdirSync(nyArch, { recursive: true });
  fs.writeFileSync(path.join(nyArch, 'briefing_1231-fullday.png'), 'PNG');
  b = await call('board_data', {});
  assert.equal(b.digest.covers_date, `${now.getFullYear()}-12-31`, '跨年覆盖日回退一年（文件名兜底）');
  fs.rmSync(nyArch, { recursive: true, force: true });
  // 简报依赖自检（随 lawdesk_doctor）：四项齐全、产物目录就绪、微信工具标「需自行确认」
  {
    const dd = (await call('lawdesk_doctor')).digest_deps;
    assert.deepEqual(dd.items.map((i) => i.key), ['dir', 'automation', 'himalaya', 'wechat'], '简报依赖四项');
    assert.equal(dd.items[0].status, 'ok', '产物目录存在＝就绪');
    assert.equal(dd.items[3].status, 'manual', '微信工具无法自动检测');
    assert.match(dd.log_file, /digest-run\.log$/, '给出运行日志路径');
  }
  // 显式关闭：digest_dir 空串 → enabled=false（面板整卡隐藏）
  await call('lawdesk_settings', { digest_dir: '' });
  b = await call('board_data', {});
  assert.ok(!b.digest.enabled && !b.digest.available, "digest_dir='' 显式关闭");
}

// ---- 事项类型可增删改（2026-11-25，存案件库根 _lawdesk.json）
{
  let t = await call('item_types', { category: '顾问' });
  assert.deepEqual(t.item_types.map((x) => x.label), ['合同审核', '制度审核', '日常咨询', '专项意见', '律师函'], '默认类型');
  t = await call('item_types', { category: '顾问', action: 'add', label: '合规审查' });
  assert.equal(t.item_types.at(-1).dir, '07_合规审查', '新增类型自动编号（接在 06_工作报告 之后）');
  assert.ok((await callTool('item_types', { category: '顾问', action: 'add', label: '合规审查' })).isError, '重名拒绝');
  t = await call('item_types', { category: '顾问', action: 'rename', from: '日常咨询', to: '咨询答复' });
  assert.equal(t.item_types.find((x) => x.label === '咨询答复').dir, '03_日常咨询', '改名不动目录');
  t = await call('item_types', { category: '顾问', action: 'remove', label: '律师函' });
  assert.ok(!t.item_types.some((x) => x.label === '律师函'));
  assert.ok(exists(lib, '_lawdesk.json'), '设置存在案件库根');
  const cp = (await call('project_create', { category: '顾问', client: '某某类型测试有限公司' })).project;
  assert.ok(exists(cp.root, '07_合规审查') && !exists(cp.root, '05_律师函'), '新建项目按当前类型建目录');
  const it = await call('counsel_item_add', { project: cp.id, category: '合规审查', name: '数据合规' });
  assert.match(it.rel, /^07_合规审查\/\d{6}_数据合规$/);
  const it2 = await call('counsel_item_add', { project: cp.id, category: '咨询答复', name: '劳动用工咨询' });
  assert.match(it2.rel, /^03_日常咨询\//, '改名后的类型落原目录');
  assert.ok((await callTool('counsel_item_add', { project: cp.id, category: '律师函', name: 'x' })).isError, '已删类型不可选');
  const ws = await call('project_workspace', { project: cp.id });
  assert.ok(ws.items.some((x) => x.cat === '咨询答复'), '事项显示新类型名');
  assert.equal((await call('board_data', {})).config.item_types.counsel.length, 5, '看板拿到类型清单');
  t = await call('item_types', { category: '顾问', action: 'reset' });
  assert.equal(t.item_types.length, 5);
  assert.ok((await callTool('item_types', { category: '诉讼', action: 'add', label: 'x' })).isError, '诉讼无事项类型');
  await call('project_delete', { project: cp.id, confirm: true });
}

// ---- 公共中转站旧名迁移：12_文件中转站 → 12_<分类>中转站（批次记录随目录走）
{
  const otherDir = path.join(lib, '其他');
  const newer = path.join(otherDir, '12_其他中转站');
  if (fs.existsSync(newer)) fs.rmSync(newer, { recursive: true, force: true });
  fs.mkdirSync(path.join(otherDir, '12_文件中转站'), { recursive: true });
  fs.writeFileSync(path.join(otherDir, '12_文件中转站', '旧收件.txt'), 'x');
  const sc = await call('intake_scan', { category: '其他' });
  assert.equal(sc.staging_dir, newer, '首次访问即改名');
  assert.ok(!exists(otherDir, '12_文件中转站') && exists(newer, '旧收件.txt'), '旧目录内容整体迁移');
  assert.equal(sc.staging_name, '12_其他中转站');
}

// 版本号四处一致（ZCode 按版本缓存插件：plugin.json 与 marketplace 不一致时会装到旧缓存——0.4.11 曾出现 plugin.json 停在 0.4.10）
{
  const ver = (f) => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')).version;
  const vPlugin = ver(path.join(ROOT, '.zcode-plugin', 'plugin.json'));
  const vPkg = ver(path.join(ROOT, 'package.json'));
  const vMkt = JSON.parse(fs.readFileSync(path.join(ROOT, '..', 'marketplace.json'), 'utf8').replace(/^\uFEFF/, '')).plugins.find((x) => x.name === 'r-lawdesk').version;
  const vSrv = (fs.readFileSync(path.join(ROOT, 'mcp', 'server.mjs'), 'utf8').match(/SERVER_INFO = \{ name: 'r-lawdesk', version: '([^']+)'/) || [])[1];
  assert.deepEqual([vPkg, vMkt, vSrv], [vPlugin, vPlugin, vPlugin], `版本号不一致：plugin.json ${vPlugin} / package.json ${vPkg} / marketplace ${vMkt} / SERVER_INFO ${vSrv}`);
}
// ---- 新版本检查（2026-11-26）：本机假 GitHub；Release 优先，没有 Release 退到 Tags；忽略预发布与非版本号标签
{
  const upd = await importAbs(path.join(ROOT, 'mcp', 'lib', 'update.mjs'));
  assert.ok(upd.newer('1.10.0', '1.9.9') && upd.newer('v2.0.0', '1.99.99') && !upd.newer('1.1.0', '1.1.0') && !upd.newer('1.2.0-beta', '1.1.0'));
  const http = await import('node:http');
  let mode = 'release';
  const srv = http.createServer((req, res) => {
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.url.startsWith('/repos/o/r/releases/latest')) return mode === 'release' ? send(200, { tag_name: 'v9.1.0', name: 'v9.1.0', html_url: 'https://github.com/o/r/releases/tag/v9.1.0', body: '修了几个问题', published_at: '2026-11-20T00:00:00Z' }) : send(404, {});
    if (req.url.startsWith('/repos/o/r/tags')) return send(200, [{ name: 'v1.0.0' }, { name: 'v9.2.0-beta' }, { name: 'nightly' }, { name: 'v1.0.10' }]);
    send(404, {});
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  process.env.LAWDESK_UPDATE_API = `http://127.0.0.1:${srv.address().port}`;
  process.env.LAWDESK_UPDATE_REPO = '';
  assert.equal(upd.updateState('1.1.0').status, 'off-build', '未配置发布仓库＝不检查');
  process.env.LAWDESK_UPDATE_REPO = 'o/r';
  let u = (await callTool('update_check', {})).structuredContent;
  assert.equal(u.status, 'available'); assert.equal(u.latest, '9.1.0'); assert.equal(u.source, 'release'); assert.match(u.notes, /修了/);
  assert.equal((await callTool('board_data', {})).structuredContent.update.status, 'available', 'board_data 读缓存带回');
  mode = 'none';
  u = (await callTool('update_check', {})).structuredContent;
  assert.equal(u.latest, '1.0.10', '无 Release 时取最大的正式版本号 Tag'); assert.equal(u.status, 'latest');
  await callTool('lawdesk_settings', { check_update: false });
  assert.equal(upd.updateState('1.1.0').status, 'off');
  await callTool('lawdesk_settings', { check_update: true });
  srv.close();
  process.env.LAWDESK_UPDATE_API = 'http://127.0.0.1:9'; // 连不上：报错但保留上次版本
  u = await upd.refreshUpdate('1.1.0');
  assert.ok(u.error && u.latest === '1.0.10');
  delete process.env.LAWDESK_UPDATE_API; process.env.LAWDESK_UPDATE_REPO = '';
}

// ---- 简报依赖：himalaya 账号解析、微信工具识别（2026-11-26）
{
  const digest = await importAbs(path.join(ROOT, 'mcp', 'lib', 'digest.mjs'));
  const hf = path.join(tmp, 'himalaya.toml');
  fs.writeFileSync(hf, 'display-name = "X"\n[accounts.work]\ndefault = true\nemail = "me@firm.example"\nbackend.type = "imap"\n[accounts.work.folder.aliases]\ninbox = "INBOX"\n[accounts."home"]\nemail = "p@mail.example"\n');
  assert.deepEqual(digest.himalayaAccounts(hf), [{ name: 'work', email: 'me@firm.example', default: true }, { name: 'home', email: 'p@mail.example', default: false }], 'himalaya 账号');
  const wx = path.join(tmp, 'wechat-decrypt');
  const acc = path.join(tmp, 'xwechat_files', 'wxid_demo_ab12', 'db_storage');
  fs.mkdirSync(acc, { recursive: true });
  fs.mkdirSync(path.join(wx, 'decrypted'), { recursive: true });
  fs.writeFileSync(path.join(wx, 'config.json'), JSON.stringify({ db_dir: acc, keys_file: 'all_keys.json', decrypted_dir: 'decrypted' }));
  let w = digest.wechatStatus();
  assert.notEqual(w.status, 'ok', '未登记目录、家目录下没有工具：不算就绪');
  await call('lawdesk_settings', { wechat_tool_dir: wx });
  w = digest.wechatStatus();
  assert.equal(w.status, 'warn', '缺密钥 → 缺失');
  assert.match(w.detail, /wxid_demo_ab12/, '认出读取的微信账号目录');
  assert.match(w.tech, /find_all_keys/, '技术细节留给 AI');
  assert.doesNotMatch(w.detail + w.fix, /config\.json|db_dir|PATH/, '面板文案不出现技术词');
  fs.writeFileSync(path.join(wx, 'all_keys.json'), '{}');
  assert.equal(digest.wechatStatus().status, 'ok', '密钥齐 → 就绪');
  await call('lawdesk_settings', { wechat_tool_dir: '' });
}

// ---- 会话再次发起（UserPromptSubmit）即清掉它的运行完未读
{
  const pr = (await call('project_list', {})).projects[0];
  store.markRunning('s_rerun', pr.root, 'x'); store.markFinished('s_rerun', pr.root);
  assert.ok(store.loadUnread().s_rerun, '跑完 → 未读');
  store.markRunning('s_rerun', pr.root, 'y');
  assert.equal(store.loadUnread().s_rerun, undefined, '再发一条 → 未读清除');
  assert.equal(store.allProjects().find((x) => x.root === pr.root).running_ids.includes('s_rerun'), true, '看板带运行中会话 id');
  store.clearRunning('s_rerun');
}

console.log(`selftest ok（${TOOLS.length} 个工具；临时目录 ${tmp}）`);
if (!process.env.KEEP) fs.rmSync(tmp, { recursive: true, force: true });

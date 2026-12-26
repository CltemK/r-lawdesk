#!/usr/bin/env node
// Wave 1 Track C 综合测试：Bid Radar (WP-07)、材料管道增强 (WP-08)、快递挂案与谈案快线清单 (WP-10)。
// 纯 Node 24 标准库，全量离线 mock，不触碰真实外部网络或用户生产数据目录。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import {
  filterNotices,
  foldNotices,
  listAdapters,
  matchAwards,
  openBidRadarStore,
  parseBudget,
  radarList,
  radarMark,
  radarRefresh,
  radarRules,
  radarToProject,
  scoreNotice,
  titleSimilarity,
} from '../r-lawdesk/mcp/lib/bid-radar/index.mjs';
import { getChecklist, listChecklists, searchChecklists } from '../r-lawdesk/mcp/lib/checklists.mjs';
import {
  courierAdd,
  courierDelete,
  courierGet,
  courierList,
  courierUpdate,
  detectCarrier,
} from '../r-lawdesk/mcp/lib/courier.mjs';
import {
  checkPdfEncrypted,
  classifyQrPayload,
  extractDocxImages,
  extractQrHints,
  materialFingerprintCheck,
  recordConverted,
  retryPdfPages,
  reuseConvertedMarkdown,
  sha256File,
  splicePageBlocks,
} from '../r-lawdesk/mcp/lib/materials-extra.mjs';

// ---------------------------------------------------------------- 测试框架辅助

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err?.stack || err}`);
  }
}

/** 构造标准 ZIP（用于生成测试用 .docx，包含 stored 与 deflate 条目）。 */
function buildZipBuffer(files) {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };

  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const raw = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, 'utf8');
    const method = f.deflate ? 8 : 0;
    const comp = f.deflate ? zlib.deflateRawSync(raw) : raw;
    const crc = crc32(raw);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, nameBuf, comp);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt32LE(offset, 42);
    centrals.push(cd, nameBuf);

    offset += lh.length + nameBuf.length + comp.length;
  }

  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, cdBuf, eocd]);
}

function mockResponse(body, { status = 200, contentType = 'application/json' } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => (k.toLowerCase() === 'content-type' ? contentType : '') },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

// ---------------------------------------------------------------- 执行测试

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'yc-radar-mat-test-'));

try {
  console.log('\n[1/4] Bid Radar (WP-07)');

  await test('parseBudget parses 元 / 万元 / 亿元 / comma formats', () => {
    assert.equal(parseBudget('50万元'), 500_000);
    assert.equal(parseBudget('120.5万'), 1_205_000);
    assert.equal(parseBudget('380,000元'), 380_000);
    assert.equal(parseBudget('1.2亿元'), 120_000_000);
    assert.equal(parseBudget(250_000), 250_000);
    assert.equal(parseBudget(''), null);
  });

  await test('filterNotices scores keywords, region, budget, and rejects exclude words', () => {
    const rules = [
      {
        id: 'r1',
        name: '湖北法律顾问',
        enabled: true,
        keywords: ['常年法律顾问', '专项法律服务', '律师库'],
        regions: ['湖北', '武汉'],
        min_budget: 100_000,
        max_budget: 2_000_000,
        exclude_words: ['废标', '流标'],
      },
    ];
    const sample = [
      { source: 'dfmc', source_id: '1', title: '武汉市某国企2026年常年法律顾问采购公告', region: '湖北武汉', budget_text: '35万元', deadline: '2026-12-30' },
      { source: 'dfmc', source_id: '2', title: '武汉市某单位常年法律顾问废标公告', region: '湖北武汉', budget_text: '35万元' },
      { source: 'dfmc', source_id: '3', title: '北京市某单位常年法律顾问采购公告', region: '北京', budget_text: '50万元' },
      { source: 'dfmc', source_id: '4', title: '湖北省某局常年法律顾问采购公告', region: '湖北', budget_text: '5万元' },
    ];
    const { kept, rejected } = filterNotices(sample, rules);
    assert.equal(kept.length, 1);
    assert.equal(kept[0].source_id, '1');
    assert.ok(kept[0].score > 40);
    assert.deepEqual(kept[0].matched_keywords, ['常年法律顾问']);
    assert.equal(rejected.length, 3);
    assert.equal(scoreNotice(sample[1], rules).excludedBy, '废标');
  });

  await test('foldNotices deduplicates across sources by project_code and title similarity', () => {
    assert.ok(titleSimilarity('【湖北】某城投集团2026年常年法律顾问公开招标公告', '某城投集团2026年常年法律顾问采购公告') >= 0.9);
    const items = [
      { source: 'dfmc', source_id: 'a1', title: '某城投集团2026年常年法律顾问公开招标公告', project_code: 'WHCT-2026-001', budget: 500_000, deadline: '2026-12-30', purchaser: '某城投集团', url: 'https://etp.dfmc.com.cn/1', score: 70 },
      { source: 'alphalawyer', source_id: 'g1', title: '【湖北】某城投集团2026年常年法律顾问项目招标公告', project_code: 'whct2026001', score: 65 },
      { source: 'alphalawyer', source_id: 'c1', title: '湖北交投破产管理人备选律师库遴选公告', score: 60 },
      { source: 'dfmc', source_id: 'a2', title: '湖北交投破产管理人备选律师库采购公告', budget: 300_000, url: 'https://etp.dfmc.com.cn/2', score: 62 },
    ];
    const { notices, groups } = foldNotices(items);
    assert.equal(groups.length, 2);
    const primaries = notices.filter((n) => n.is_primary);
    const secondaries = notices.filter((n) => !n.is_primary);
    assert.equal(primaries.length, 2);
    assert.equal(secondaries.length, 2);
    // 信息更完整的 dfmc 条目应成为主记录
    assert.equal(primaries.find((n) => n.project_code === 'WHCT-2026-001')?.source, 'dfmc');
  });

  await test('matchAwards links winning announcements back to tracked notices', () => {
    const notices = [
      { id: 'bn-1', title: '某城投集团2026年常年法律顾问公开招标公告', project_code: 'WHCT-2026-001', purchaser: '某城投集团集团' },
      { id: 'bn-2', title: '湖北省某医院专项法律服务竞争性磋商公告', project_code: '', purchaser: '湖北省人民医院' },
    ];
    const awards = [
      { source: 'dfmc', source_id: 'aw-1', title: '某城投集团2026年常年法律顾问中标结果公告', project_code: 'WHCT-2026-001', summary: '中标供应商：某某律师事务所，中标金额：42万元' },
      { source: 'alphalawyer', source_id: 'aw-2', title: '湖北省某医院专项法律服务成交公告', purchaser: '湖北省人民医院', winner: '某律师事务所', win_amount_text: '18万元' },
      { source: 'alphalawyer', source_id: 'aw-3', title: '某无关物业保洁项目中标公告', purchaser: '无关单位' },
    ];
    const res = matchAwards(awards, notices);
    assert.equal(res.matched.length, 2);
    assert.equal(res.unmatched.length, 1);
    const hit1 = res.matched.find((m) => m.notice_id === 'bn-1');
    assert.equal(hit1.reason, 'project_code');
    assert.equal(hit1.award.winner, '某某律师事务所');
    assert.equal(hit1.award.win_amount, 420_000);
    const hit2 = res.matched.find((m) => m.notice_id === 'bn-2');
    assert.equal(hit2.reason, 'purchaser+title');
  });

  await test('radarRefresh + dfmc & alphalawyer adapters + legalOnly toggle + SQLite + radarToProject', async () => {
    const adapters = listAdapters().map((a) => a.id).sort();
    assert.deepEqual(adapters, ['alphalawyer', 'dfmc'], 'only dfmc and alphalawyer adapters should be registered');
    const dbPath = path.join(tmpRoot, 'bid-radar.sqlite');

    const mockFetch = async (url, init) => {
      if (url.includes('etp.dfmc.com.cn')) {
        const bodyParams = new URLSearchParams(String(init?.body || ''));
        const content = bodyParams.get('content') || '';
        const allItems = [
          {
            infoid: 'dfmc-101',
            title: '对张家港子公司进行法律尽调项目',
            zbbh: 'DF26Z-JJ-FW-00468',
            jianshedanwei: '襄阳达安汽车检测中心有限公司',
            zbfs: '竞价采购',
            infodate: '2026-12-17',
            bmjzsj: '2026-12-22 23:59:59',
            infourl: '/jyxx/004002/004002001/20261217/dfmc-101.html',
            categorynum: '004002001',
            categoryname: '采购公告',
          },
          {
            infoid: 'dfmc-aw-101',
            title: '对张家港子公司进行法律尽调项目成交候选人公示',
            zbbh: 'DF26Z-JJ-FW-00468',
            jianshedanwei: '襄阳达安汽车检测中心有限公司',
            zbfs: '竞价采购',
            infodate: '2026-12-23',
            bmjzsj: '2026-12-26 23:59:59',
            infourl: '/jyxx/004002/004002003/20261223/dfmc-aw-101.html',
            categorynum: '004002003',
            categoryname: '成交候选人公示',
          },
          {
            infoid: 'dfmc-102',
            title: '液氨燃料采购',
            zbbh: 'DF26D-XB-HW-00999',
            jianshedanwei: '襄阳达安汽车检测中心有限公司',
            zbfs: '询比采购',
            infodate: '2026-12-24',
            bmjzsj: '2026-12-28 23:59:59',
            infourl: '/jyxx/004002/004002001/20261224/dfmc-102.html',
            categorynum: '004002001',
            categoryname: '采购公告',
          },
        ];
        const filtered = content ? allItems.filter((x) => x.title.includes(content)) : allItems;
        return mockResponse({ custom: { count: filtered.length, infodata: filtered } });
      }
      return mockResponse('', { status: 404 });
    };

    // 1. legalOnly=true 模式：仅保留法律相关公告；alphalawyer 在无接口时如实报 ok=false 不伪造数据
    const refLegal = await radarRefresh({
      sources: ['dfmc', 'alphalawyer'],
      keywords: ['法律', '尽调'],
      legalOnly: true,
      fetchImpl: mockFetch,
      lawmcpDir: path.join(tmpRoot, 'empty-lawmcp'),
      dbPath,
    });

    assert.equal(refLegal.ok, true);
    assert.equal(refLegal.kept_notices, 1);
    assert.equal(refLegal.awards_matched, 1);
    assert.equal(refLegal.sources_status.find((s) => s.source === 'dfmc')?.ok, true);
    assert.equal(refLegal.sources_status.find((s) => s.source === 'alphalawyer')?.ok, false);
    assert.match(refLegal.sources_status.find((s) => s.source === 'alphalawyer')?.error || '', /法律招标/);

    // 2. legalOnly=false 模式：拉取并保留全部非招标采购公告（含液氨燃料采购）
    const refAll = await radarRefresh({
      sources: ['dfmc'],
      keywords: ['法律', '尽调'],
      legalOnly: false,
      fetchImpl: mockFetch,
      dbPath,
    });
    assert.equal(refAll.ok, true);
    assert.equal(refAll.kept_notices, 2);

    // 列表按 legalOnly 切换验证
    const onlyLegalList = radarList({ dbPath, legalOnly: true, legalKeywords: ['法律', '尽调'] });
    assert.equal(onlyLegalList.total, 1);
    assert.equal(onlyLegalList.notices[0].procurement_method, '竞价采购');
    assert.equal(onlyLegalList.notices[0].url, 'https://etp.dfmc.com.cn/jyxx/004002/004002001/20261217/dfmc-101.html');
    assert.ok(onlyLegalList.source_runs.length >= 2, 'source_runs persisted in SQLite');

    const fullList = radarList({ dbPath, legalOnly: false });
    assert.equal(fullList.total, 2);

    // 规则 CRUD
    const addedRule = radarRules({
      action: 'upsert',
      rule: { id: 'rule-test', name: '测试专项规则', keywords: ['合规'], regions: [], enabled: true },
      dbPath,
    });
    assert.equal(addedRule.ok, true);
    assert.ok(addedRule.rules.some((r) => r.id === 'rule-test'));
    const delRule = radarRules({ action: 'delete', id: 'rule-test', dbPath });
    assert.equal(delRule.deleted, true);

    const target = onlyLegalList.notices[0];
    assert.equal(target.award_count, 1);

    const marked = radarMark({ noticeId: target.id, status: 'saved', note: '重点跟进', dbPath });
    assert.equal(marked.bookmark.status, 'saved');

    // 一键转投标项目
    const bidRoot = path.join(tmpRoot, '02招投标与入库');
    const converted = radarToProject({ noticeId: target.id, targetRoot: bidRoot, dbPath });
    assert.equal(converted.ok, true);
    assert.equal(converted.bookmark.status, 'converted');
    assert.ok(fs.existsSync(converted.summary_path));
    assert.ok(fs.existsSync(converted.bid_state_path));
    assert.ok(fs.existsSync(path.join(converted.project_dir, '01_招标文件')));
    const summaryText = fs.readFileSync(converted.summary_path, 'utf8');
    assert.ok(summaryText.includes('DF26Z-JJ-FW-00468'));
    assert.ok(summaryText.includes('竞价采购'));

    const store = openBidRadarStore(dbPath);
    const detail = store.getNotice(target.id);
    store.close();
    assert.equal(detail.status, 'converted');
    assert.equal(detail.awards.length, 1);
  });

  await test('alphalawyer adapter reads 本机 AlphaLawyer 配置目录 config/session, refreshes 401 token, and maps /radar/api/v2/bidding/list', async () => {
    const mockLawMcp = path.join(tmpRoot, 'mock-lawmcp');
    fs.mkdirSync(path.join(mockLawMcp, 'config'), { recursive: true });
    fs.mkdirSync(path.join(mockLawMcp, 'data'), { recursive: true });
    fs.writeFileSync(path.join(mockLawMcp, 'config', 'alphalawyer.json'), JSON.stringify({
      baseUrl: 'https://alphalawyer.cn',
      auth: { alphaCliSession: { enabled: true, autoRefresh: true } },
      endpoints: {
        searchLegalBids: {
          method: 'GET',
          path: '/radar/api/v2/bidding/list',
          request: { location: 'query', fieldMap: { query: 'query', page: 'pageIndex', pageSize: 'pageSize' }, static: { ifFocus: 0 } },
          response: {
            root: 'data',
            items: 'itemsList',
            total: 'totalCount',
            successPath: 'isSuccess',
            messagePath: 'resultMsg',
            fields: {
              id: 'bid',
              title: 'title',
              publishDate: 'publishDate',
              deadline: 'bidEndTime',
              procurementMethod: 'bidTypeLevel2',
              purchaser: 'buyer',
              province: 'province',
              city: 'city',
              budgetWan: 'budget',
              winner: 'winner',
              winAmountWan: 'bidAmount',
            },
            detailUrlTemplate: 'https://alphalawyer.cn/alpha-tool/#/app/bid-detail/{id}',
          },
        },
      },
    }), 'utf8');
    fs.writeFileSync(path.join(mockLawMcp, 'data', 'alpha-session.json'), JSON.stringify({
      token: 'expired-token',
      refreshToken: 'valid-refresh',
      deviceType: 'ai',
    }), 'utf8');

    let calls = 0;
    const mockAlphaFetch = async (url, init) => {
      if (url.includes('/user/api/v1/token/refresh')) {
        return mockResponse({ isSuccess: true, code: 200, data: { token: 'fresh-token', refreshToken: 'valid-refresh-2' } });
      }
      if (url.includes('/radar/api/v2/bidding/list')) {
        calls++;
        if (init?.headers?.token === 'expired-token') {
          return mockResponse({ isSuccess: false, resultMsg: 'expired' }, { status: 401 });
        }
        assert.equal(init?.headers?.token, 'fresh-token');
        assert.ok(decodeURIComponent(url).includes('信息类型_1:招标公告,标题:法律||律师'));
        return mockResponse({
          isSuccess: true,
          data: {
            totalCount: 2,
            itemsList: [
              {
                bid: 'alpha-bid-001',
                title: '湖北省交通规划设计院2027年常年法律顾问服务询比采购公告',
                publishDate: '2026-12-23',
                bidEndTime: '2026-12-28',
                bidTypeLevel2: '询价',
                buyer: '湖北省交通规划设计院股份有限公司',
                province: '湖北省',
                city: '武汉市',
                budget: 15,
              },
              {
                bid: 'alpha-aw-001',
                title: '湖北省交通规划设计院2027年常年法律顾问服务成交公告',
                publishDate: '2026-12-24',
                bidTypeLevel2: '成交',
                buyer: '湖北省交通规划设计院股份有限公司',
                winner: '某某律师事务所',
                bidAmount: 14.5,
              },
            ],
          },
        });
      }
      return mockResponse('', { status: 404 });
    };

    const dbPath2 = path.join(tmpRoot, 'alpha-radar.sqlite');
    const ref = await radarRefresh({
      sources: ['alphalawyer'],
      keywords: ['法律', '律师'],
      legalOnly: true,
      lawmcpDir: mockLawMcp,
      fetchImpl: mockAlphaFetch,
      dbPath: dbPath2,
    });

    assert.equal(ref.ok, true);
    assert.equal(calls, 2, 'should retry once after 401 token refresh');
    assert.equal(ref.kept_notices, 1);
    assert.equal(ref.awards_matched, 1);

    const savedSession = JSON.parse(fs.readFileSync(path.join(mockLawMcp, 'data', 'alpha-session.json'), 'utf8'));
    assert.equal(savedSession.token, 'fresh-token');

    const listed = radarList({ dbPath: dbPath2, source: 'alphalawyer', legalOnly: true, legalKeywords: ['法律', '律师'] });
    assert.equal(listed.total, 1);
    assert.equal(listed.notices[0].budget, 150_000);
    assert.equal(listed.notices[0].budget_text, '15万元');
    assert.equal(listed.notices[0].region, '湖北省·武汉市');
    assert.equal(listed.notices[0].procurement_method, '询价');
    assert.equal(listed.notices[0].url, 'https://alphalawyer.cn/alpha-tool/#/app/bid-detail/alpha-bid-001');
    assert.ok(listed.facets.regions.some((r) => r.value === '湖北省'));
    assert.ok(listed.facets.procurement_methods.some((m) => m.value === '询价'));
    assert.ok(listed.source_runs[0].query_desc.includes('信息类型_1:招标公告'));

    // 验证旧版隐藏 bid_rules（如残留 regions: ['湖北']）不会暗箱吞掉其他地区或无地区的 DFMC 公告，且支持多维筛选
    const store2 = openBidRadarStore(dbPath2);
    store2.upsertRule({ id: 'rule-legal-core', name: '旧残留规则', enabled: true, keywords: ['法律'], regions: ['西藏'], exclude_words: ['顾问'] });
    store2.close();
    const refNoBlackbox = await radarRefresh({
      sources: ['alphalawyer'],
      keywords: ['法律', '律师'],
      legalOnly: true,
      lawmcpDir: mockLawMcp,
      fetchImpl: mockAlphaFetch,
      dbPath: dbPath2,
    });
    assert.equal(refNoBlackbox.kept_notices, 1, 'legacy hidden bid_rules.regions must not silently drop notices');
    assert.equal(refNoBlackbox.rejected_notices, 0);

    // 验证地区、采购方式、截止状态、发布时间筛选
    assert.equal(radarList({ dbPath: dbPath2, region: '湖北省', legalOnly: false }).total, 1);
    assert.equal(radarList({ dbPath: dbPath2, region: '广东省', legalOnly: false }).total, 0);
    assert.equal(radarList({ dbPath: dbPath2, procurementMethod: '询价', legalOnly: false }).total, 1);
    assert.equal(radarList({ dbPath: dbPath2, procurementMethod: '竞价采购', legalOnly: false }).total, 0);
    assert.equal(radarList({ dbPath: dbPath2, deadlineState: 'active', legalOnly: false }).total, 1);
    assert.equal(radarList({ dbPath: dbPath2, publishDays: 30, legalOnly: false }).total, 1);
  });

  console.log('\n[2/4] Material Pipeline Enhancements (WP-08)');

  await test('SHA-256 fingerprint ledger reuses converted Markdown for renamed/duplicated files', async () => {
    const proj = path.join(tmpRoot, 'case-mat');
    const origDir = path.join(proj, '02_客户提供');
    const convDir = path.join(proj, '90_转换件', '02_客户提供');
    fs.mkdirSync(origDir, { recursive: true });
    fs.mkdirSync(convDir, { recursive: true });

    const fileA = path.join(origDir, '借款合同.pdf');
    const fileB = path.join(origDir, '借款合同_重命名副本.pdf');
    fs.writeFileSync(fileA, 'FAKE-PDF-BINARY-CONTENT-2026');
    fs.copyFileSync(fileA, fileB);

    const digest = await sha256File(fileA);
    const mdA = path.join(convDir, '借款合同.pdf.md');
    fs.writeFileSync(
      mdA,
      `<!-- source: 02_客户提供/借款合同.pdf | sha256: ${digest} | method: text-layer | date: 2026-12-24 -->\n\n# 借款合同.pdf\n\n<!-- 第 1 页 -->\n甲方向乙方出借人民币50万元。\n`,
      'utf8',
    );

    recordConverted(proj, {
      sha256: digest,
      srcRel: '02_客户提供/借款合同.pdf',
      outRel: '90_转换件/02_客户提供/借款合同.pdf.md',
      method: 'text-layer',
      pages: 1,
    });

    const check = await materialFingerprintCheck(proj, fileB);
    assert.equal(check.hit, true);
    assert.equal(check.source, 'ledger');
    assert.equal(check.sha256, digest);

    const reused = reuseConvertedMarkdown(proj, '02_客户提供/借款合同_重命名副本.pdf', check);
    assert.equal(reused.ok, true);
    const reusedText = fs.readFileSync(reused.targetPath, 'utf8');
    assert.ok(reusedText.includes('<!-- source: 02_客户提供/借款合同_重命名副本.pdf |'));
    assert.ok(reusedText.includes('甲方向乙方出借人民币50万元。'));
  });

  await test('splicePageBlocks & retryPdfPages splice re-OCR pages without altering other pages', async () => {
    const mdPath = path.join(tmpRoot, 'sample-converted.md');
    const initial = [
      '<!-- source: 02_客户提供/证据.pdf | sha256: abc | method: mineru | date: 2026-12-24 -->',
      '',
      '# 证据.pdf',
      '',
      '<!-- 第 1 页 -->',
      '第一页原文保留不动。',
      '',
      '<!-- 第 2 页 -->',
      '〔待视觉识读：模糊乱码〕',
      '',
      '<!-- 第 3 页 -->',
      '第三页原文保留不动。',
      '',
    ].join('\n');
    fs.writeFileSync(mdPath, initial, 'utf8');

    const pure = splicePageBlocks(initial, { 2: '第二页清晰重识内容', 4: '新增第四页内容' });
    assert.ok(pure.includes('第一页原文保留不动。'));
    assert.ok(pure.includes('第二页清晰重识内容'));
    assert.ok(!pure.includes('模糊乱码'));
    assert.ok(pure.includes('<!-- 第 4 页 -->\n新增第四页内容'));

    const res = await retryPdfPages('virtual.pdf', mdPath, [2], {
      ocrFn: async (_pdf, pg) => `第 ${pg} 页 OCR 重试成功：金额 128,000 元。`,
    });
    assert.equal(res.ok, true);
    assert.deepEqual(res.updatedPages, [2]);
    assert.equal(res.failedPages.length, 0);
    const saved = fs.readFileSync(mdPath, 'utf8');
    assert.ok(saved.includes('第 2 页 OCR 重试成功：金额 128,000 元。'));
    assert.ok(saved.includes('第一页原文保留不动。'));
    assert.ok(saved.includes('第三页原文保留不动。'));
  });

  await test('extractDocxImages extracts word/media/* images, dedups, and runs OCR hook', async () => {
    const docxPath = path.join(tmpRoot, 'evidence.docx');
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const jpgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 8, 7, 6, 5]);
    const zipBuf = buildZipBuffer([
      { name: '[Content_Types].xml', data: '<Types/>', deflate: true },
      { name: 'word/document.xml', data: '<w:document/>', deflate: true },
      { name: 'word/media/image1.png', data: pngBytes, deflate: true },
      { name: 'word/media/image2.jpg', data: jpgBytes, deflate: false },
      { name: 'word/media/image3_dup.png', data: pngBytes, deflate: true }, // 重复图应去重
      { name: 'word/media/audio1.wav', data: Buffer.from('RIFF'), deflate: false }, // 非图片应跳过
    ]);
    fs.writeFileSync(docxPath, zipBuf);

    const outDir = path.join(tmpRoot, 'docx-imgs');
    const res = await extractDocxImages(docxPath, {
      destDir: outDir,
      ocrFn: async (_imgPath, info) => `OCR(${info.name}) 转账凭证 50,000 元`,
    });

    assert.equal(res.ok, true);
    assert.equal(res.count, 2);
    assert.equal(res.skipped.length, 2);
    assert.ok(fs.existsSync(res.images[0].path));
    assert.ok(res.markdownSection.includes('OCR(image1.png) 转账凭证 50,000 元'));
    assert.ok(res.markdownSection.includes('OCR(image2.jpg) 转账凭证 50,000 元'));
  });

  await test('extractQrHints classifies invoice, court service, and enterprise QR payloads', async () => {
    const inv = classifyQrPayload('01,04,4200231130,12345678,50000.00,20261201,12345678901234567890,ABCD');
    assert.equal(inv.type, 'invoice');
    assert.equal(inv.parsed.invoice_no, '12345678');
    assert.equal(inv.parsed.amount, '50000.00');

    const res = await extractQrHints('mock-img.png', {
      decodeFn: async () => [
        'https://zjsfgkw.court.gov.cn/service/12345',
        'https://www.gsxt.gov.cn/index.html?code=91420100MA4K12345X',
      ],
    });
    assert.equal(res.ok, true);
    assert.equal(res.available, true);
    assert.equal(res.hints.length, 2);
    assert.equal(res.hints[0].type, 'court_service');
    assert.equal(res.hints[1].type, 'enterprise');
    assert.equal(res.hints[1].parsed.credit_code, '91420100MA4K12345X');
  });

  await test('checkPdfEncrypted distinguishes plain PDF, encrypted PDF, and non-PDF', async () => {
    const plainPdf = path.join(tmpRoot, 'plain.pdf');
    const encPdf = path.join(tmpRoot, 'encrypted.pdf');
    const notPdf = path.join(tmpRoot, 'note.txt');

    fs.writeFileSync(plainPdf, '%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n');
    fs.writeFileSync(encPdf, '%PDF-1.7\n1 0 obj\n<< /Filter /Standard /V 4 /R 4 >>\nendobj\ntrailer\n<< /Root 2 0 R /Encrypt 1 0 R >>\n%%EOF\n');
    fs.writeFileSync(notPdf, 'plain text');

    const r1 = await checkPdfEncrypted(plainPdf);
    assert.equal(r1.isPdf, true);
    assert.equal(r1.encrypted, false);
    assert.equal(r1.version, '1.7');

    const r2 = await checkPdfEncrypted(encPdf);
    assert.equal(r2.isPdf, true);
    assert.equal(r2.encrypted, true);

    const r3 = await checkPdfEncrypted(notPdf);
    assert.equal(r3.isPdf, false);
  });

  console.log('\n[3/4] Courier Tracking (WP-10)');

  await test('courier CRUD, carrier auto-detection, and _case_state.json sync', () => {
    assert.equal(detectCarrier('SF1234567890123'), 'SF');
    assert.equal(detectCarrier('EA123456789CN'), 'EMS');
    assert.equal(detectCarrier('1188990011223'), 'EMS');
    assert.equal(detectCarrier('73123456789012'), 'ZTO');
    assert.equal(detectCarrier('JDVA12345678901'), 'JD');

    const storePath = path.join(tmpRoot, 'couriers.json');
    const caseRoot = path.join(tmpRoot, 'case-courier');
    fs.mkdirSync(caseRoot, { recursive: true });
    const statePath = path.join(caseRoot, '_case_state.json');
    fs.writeFileSync(statePath, JSON.stringify({ schema: 1, title: '测试案件', issues: ['ISS-1'] }, null, 2));

    const added = courierAdd({
      projectId: 'proj-001',
      projectRoot: caseRoot,
      trackingNo: 'SF1456789012345',
      stage: '立案邮寄',
      recipient: '武汉市江岸区人民法院立案庭',
      note: '起诉状及证据一式三份',
      storePath,
    });
    assert.equal(added.ok, true);
    assert.equal(added.record.carrier, 'SF');
    assert.equal(added.synced_case_state, true);

    const list1 = courierList({ projectId: 'proj-001', storePath });
    assert.equal(list1.total, 1);

    const updated = courierUpdate(
      added.record.id,
      { status: 'delivered', signedBy: '立案庭收发室', proofNote: '顺丰电子签收单已归档' },
      { projectRoot: caseRoot, storePath },
    );
    assert.equal(updated.record.status, 'delivered');
    assert.equal(updated.record.signed_by, '立案庭收发室');
    assert.equal(updated.record.events.length, 2);

    const got = courierGet(added.record.id, { storePath });
    assert.equal(got.proof_note, '顺丰电子签收单已归档');

    // 验证 _case_state.json 既有字段未被覆盖，且 couriers 已同步
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.deepEqual(state.issues, ['ISS-1']);
    assert.equal(state.couriers.length, 1);
    assert.equal(state.couriers[0].status, 'delivered');

    const del = courierDelete(added.record.id, { projectRoot: caseRoot, storePath });
    assert.equal(del.deleted, true);
    assert.equal(courierList({ projectId: 'proj-001', storePath }).total, 0);
  });

  console.log('\n[4/4] Consultation Fast-Line Checklists (WP-10)');

  await test('loads all 5 legal consultation checklists with required 4 sections and supports search', () => {
    const list = listChecklists();
    assert.equal(list.length, 5);

    const expectedTitles = [
      '民间借贷纠纷',
      '劳动争议',
      '建设工程施工合同纠纷',
      '股权与公司纠纷',
      '房屋买卖与租赁纠纷',
    ];
    for (const title of expectedTitles) {
      const doc = getChecklist(title);
      assert.ok(doc, `Missing checklist: ${title}`);
      const headings = doc.sections.map((s) => s.heading).join(' ');
      assert.ok(headings.includes('必问事实'), `${title} missing 必问事实`);
      assert.ok(headings.includes('追问话术'), `${title} missing 追问话术`);
      assert.ok(headings.includes('法律关系要点'), `${title} missing 法律关系要点`);
      assert.ok(headings.includes('常见风险话术'), `${title} missing 常见风险话术`);
      for (const sec of doc.sections) {
        assert.ok(sec.items.length >= 3, `${title} / ${sec.heading} should have >= 3 actionable items`);
      }
    }

    const byId = getChecklist('labor-dispute');
    assert.equal(byId?.title, '劳动争议');

    const hits = searchChecklists('优先受偿权');
    assert.ok(hits.some((h) => h.id === 'construction-contract'));
    const hits2 = searchChecklists('LPR');
    assert.ok(hits2.some((h) => h.id === 'private-lending'));
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exitCode = 1;
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

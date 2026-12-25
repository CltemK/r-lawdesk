// 案卷快递追踪台账（WP-10）。
// 记录寄往法院/对方/当事人的 EMS、顺丰、中通等单号，绑定 projectId 与程序节点，
// 留存签收时间与送达凭证备注。默认存 ~/.zcode/r-lawdesk/couriers.json，
// 若提供 projectRoot 且存在 _case_state.json，则安全同步一份到案卷状态中。

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { HOME, nowIso, readJson, readJsonStrict, withFileLock, writeJsonAtomic } from './store.mjs';

export const DEFAULT_COURIER_STORE = () => path.join(HOME, 'couriers.json');

export const CARRIERS = {
  EMS: '中国邮政EMS',
  SF: '顺丰速运',
  ZTO: '中通快递',
  YTO: '圆通速递',
  STO: '申通快递',
  YD: '韵达快递',
  JD: '京东物流',
  OTHER: '其他快递',
};

export const COURIER_STATUSES = new Set(['created', 'in_transit', 'delivered', 'returned', 'exception']);

export const PROCEDURE_STAGES = [
  '立案邮寄',
  '证据补充',
  '举证质证',
  '律师函送达',
  '异议/申请',
  '上诉/再审',
  '执行材料',
  '其他',
];

/**
 * 根据单号前缀/长度猜测承运商编码。
 */
export function detectCarrier(trackingNo) {
  const s = String(trackingNo || '').trim().toUpperCase();
  if (!s) return 'OTHER';
  if (/^SF\d{10,15}$/.test(s)) return 'SF';
  if (/^(?:JD|JDV|JDX)[A-Z0-9]{9,16}$/.test(s)) return 'JD';
  if (/^(?:E[A-Z]\d{9}CN|1[012]\d{11})$/.test(s)) return 'EMS';
  if (/^(?:73|75|78)\d{12}$/.test(s)) return 'ZTO';
  if (/^YT\d{12,15}$/.test(s)) return 'YTO';
  if (/^77\d{13}$/.test(s)) return 'STO';
  if (/^(?:43|46)\d{13}$/.test(s)) return 'YD';
  return 'OTHER';
}

function loadStore(storePath) {
  const data = readJson(storePath, null);
  if (data && typeof data === 'object' && Array.isArray(data.records)) {
    return { schema: 1, updated_at: data.updated_at || '', records: data.records };
  }
  return { schema: 1, updated_at: '', records: [] };
}

/** 若案件根目录存在 _case_state.json，则将该项目关联的快递记录镜像同步到 couriers 字段（绝不破坏其他字段）。 */
function syncToCaseState(projectRoot, projectId, allRecords) {
  if (!projectRoot) return false;
  const statePath = path.join(projectRoot, '_case_state.json');
  if (!fs.existsSync(statePath)) return false;

  return withFileLock(statePath, () => {
    const state = readJsonStrict(statePath);
    if (!state || typeof state !== 'object') return false;
    state.couriers = allRecords.filter((r) => r.project_id === projectId);
    state.updated_at = nowIso();
    writeJsonAtomic(statePath, state, { backup: true });
    return true;
  });
}

/**
 * 新增一条案卷快递追踪记录。
 */
export function courierAdd({
  projectId = '',
  projectRoot = '',
  carrier = '',
  trackingNo,
  stage = '其他',
  recipient = '',
  address = '',
  sentAt = '',
  note = '',
  proofFile = '',
  proofNote = '',
  storePath = DEFAULT_COURIER_STORE(),
} = {}) {
  const cleanNo = String(trackingNo || '').trim();
  if (!cleanNo) throw new Error('缺少快递单号（trackingNo）');

  const carrierCode = CARRIERS[String(carrier || '').toUpperCase()]
    ? String(carrier).toUpperCase()
    : detectCarrier(cleanNo);

  const now = nowIso();
  const record = {
    id: `cr-${crypto.randomBytes(5).toString('hex')}`,
    project_id: String(projectId || '').trim(),
    project_root: String(projectRoot || '').trim(),
    carrier: carrierCode,
    carrier_name: CARRIERS[carrierCode] || CARRIERS.OTHER,
    tracking_no: cleanNo,
    stage: String(stage || '其他').trim(),
    recipient: String(recipient || '').trim(),
    address: String(address || '').trim(),
    status: 'created',
    sent_at: sentAt || now,
    delivered_at: '',
    signed_by: '',
    proof_file: String(proofFile || '').trim(),
    proof_note: String(proofNote || '').trim(),
    note: String(note || '').trim(),
    events: [{ at: sentAt || now, status: 'created', detail: `已登记（${CARRIERS[carrierCode] || carrierCode} ${cleanNo}）` }],
    created_at: now,
    updated_at: now,
  };

  let synced = false;
  withFileLock(storePath, () => {
    const store = loadStore(storePath);
    store.records.unshift(record);
    store.updated_at = now;
    writeJsonAtomic(storePath, store);
    if (projectRoot && record.project_id) {
      synced = syncToCaseState(projectRoot, record.project_id, store.records);
    }
  });

  return { ok: true, record, synced_case_state: synced };
}

/**
 * 查询快递记录（支持按 projectId、stage、status、keyword 过滤）。
 */
export function courierList({
  projectId = '',
  stage = '',
  status = '',
  keyword = '',
  storePath = DEFAULT_COURIER_STORE(),
} = {}) {
  const store = loadStore(storePath);
  let records = store.records;

  if (projectId) records = records.filter((r) => r.project_id === projectId);
  if (stage) records = records.filter((r) => r.stage === stage);
  if (status) records = records.filter((r) => r.status === status);
  if (keyword) {
    const kw = String(keyword).trim().toLowerCase();
    records = records.filter((r) =>
      `${r.tracking_no} ${r.recipient} ${r.address} ${r.note} ${r.stage} ${r.carrier_name}`.toLowerCase().includes(kw),
    );
  }

  return { records, total: records.length };
}

/**
 * 按 ID 获取单条快递记录。
 */
export function courierGet(id, { storePath = DEFAULT_COURIER_STORE() } = {}) {
  const store = loadStore(storePath);
  return store.records.find((r) => r.id === id) || null;
}

/**
 * 更新快递状态、签收信息或送达凭证。
 */
export function courierUpdate(id, patch = {}, { projectRoot = '', storePath = DEFAULT_COURIER_STORE() } = {}) {
  if (!id) throw new Error('缺少快递记录 id');
  if (patch.status && !COURIER_STATUSES.has(patch.status)) {
    throw new Error(`无效的快递状态：${patch.status}`);
  }

  let updated = null;
  let synced = false;

  withFileLock(storePath, () => {
    const store = loadStore(storePath);
    const idx = store.records.findIndex((r) => r.id === id);
    if (idx === -1) throw new Error(`未找到快递记录：${id}`);

    const cur = store.records[idx];
    const now = nowIso();
    const nextStatus = patch.status || cur.status;
    const events = Array.isArray(cur.events) ? [...cur.events] : [];

    if (patch.status && patch.status !== cur.status) {
      const detail = patch.eventDetail
        || (nextStatus === 'delivered'
          ? `已签收${patch.signedBy || patch.signed_by ? `（签收人：${patch.signedBy || patch.signed_by}）` : ''}`
          : `状态更新为 ${nextStatus}`);
      events.push({ at: patch.deliveredAt || patch.delivered_at || now, status: nextStatus, detail });
    } else if (patch.eventDetail) {
      events.push({ at: now, status: nextStatus, detail: String(patch.eventDetail) });
    }

    updated = {
      ...cur,
      stage: patch.stage !== undefined ? String(patch.stage) : cur.stage,
      recipient: patch.recipient !== undefined ? String(patch.recipient) : cur.recipient,
      address: patch.address !== undefined ? String(patch.address) : cur.address,
      status: nextStatus,
      delivered_at: patch.deliveredAt ?? patch.delivered_at ?? (nextStatus === 'delivered' && !cur.delivered_at ? now : cur.delivered_at),
      signed_by: patch.signedBy ?? patch.signed_by ?? cur.signed_by,
      proof_file: patch.proofFile ?? patch.proof_file ?? cur.proof_file,
      proof_note: patch.proofNote ?? patch.proof_note ?? cur.proof_note,
      note: patch.note !== undefined ? String(patch.note) : cur.note,
      events,
      updated_at: now,
    };

    store.records[idx] = updated;
    store.updated_at = now;
    writeJsonAtomic(storePath, store);

    const root = projectRoot || updated.project_root;
    if (root && updated.project_id) {
      synced = syncToCaseState(root, updated.project_id, store.records);
    }
  });

  return { ok: true, record: updated, synced_case_state: synced };
}

/**
 * 删除一条快递记录。
 */
export function courierDelete(id, { projectRoot = '', storePath = DEFAULT_COURIER_STORE() } = {}) {
  if (!id) throw new Error('缺少快递记录 id');
  let removed = null;
  let synced = false;

  withFileLock(storePath, () => {
    const store = loadStore(storePath);
    const idx = store.records.findIndex((r) => r.id === id);
    if (idx === -1) return;
    removed = store.records.splice(idx, 1)[0];
    store.updated_at = nowIso();
    writeJsonAtomic(storePath, store);

    const root = projectRoot || removed.project_root;
    if (root && removed.project_id) {
      synced = syncToCaseState(root, removed.project_id, store.records);
    }
  });

  return { ok: Boolean(removed), deleted: Boolean(removed), record: removed, synced_case_state: synced };
}

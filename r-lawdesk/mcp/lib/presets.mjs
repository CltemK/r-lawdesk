// 项目分类与目录预设。
//
// 诉讼 / 顾问 / 专项 三类与 lawdesk-casebench 技能（90-平台层/skills/lawdesk-casebench，0.4.x）的目录协议一致：
//   matter.type = litigation / counsel / non-litigation，目录一律 NN_名称（不含 emoji、空格、短横线），
//   目录清单与只读区照抄 assets/presets/*.json，建档时写 _case_state.json（缺了技能会报 MatterStateMissing）。
// 「其他」只做区分，不套技能规范：matter.type = other，几个通用目录。
// 收料口统一 12_文件中转站（与诉讼台 2026-11 起的「中转站 + 人工归集」一致）。

export const CATEGORIES = [
  { key: 'litigation', label: '诉讼', folder: '诉讼', type: 'litigation', nameLabel: '诉讼' },
  { key: 'counsel', label: '顾问', folder: '顾问', type: 'counsel', nameLabel: '常法' },
  { key: 'special', label: '专项', folder: '专项', type: 'non-litigation', nameLabel: '专项' },
  { key: 'other', label: '其他', folder: '其他', type: 'other', nameLabel: '其他' },
];

// 旧数据与口语里出现过的类型 → 规范分类
const TYPE_ALIASES = {
  litigation: 'litigation', lit: 'litigation', civil: 'litigation', arbitration: 'litigation',
  诉讼: 'litigation', 仲裁: 'litigation', 诉讼仲裁: 'litigation', 行政: 'litigation', 执行: 'litigation',
  counsel: 'counsel', advisory: 'counsel', retainer: 'counsel', 顾问: 'counsel', 常法: 'counsel', 常年顾问: 'counsel', 法律顾问: 'counsel',
  'non-litigation': 'special', nonlitigation: 'special', special: 'special', dd: 'special', due_diligence: 'special',
  专项: 'special', 非诉: 'special', 非诉专项: 'special', 尽调: 'special',
  other: 'other', misc: 'other', bid: 'other', tender: 'other', 其他: 'other', 其它: 'other', 投标: 'other', 招投标: 'other',
};

export function normCategory(v) {
  if (!v) return null;
  const s = String(v).trim();
  return TYPE_ALIASES[s] || TYPE_ALIASES[s.toLowerCase()] || null;
}

export function categoryOf(key) {
  return CATEGORIES.find((c) => c.key === key) || CATEGORIES[3];
}

export function categoryLabel(key) {
  return categoryOf(key).label;
}

export const STATUSES = [
  { key: 'active', label: '在办' },
  { key: 'paused', label: '暂停' },
  { key: 'closed', label: '结案' },
];

const STATUS_ALIASES = {
  active: 'active', open: 'active', 在办: 'active', 进行中: 'active', 办理中: 'active',
  paused: 'paused', pending: 'paused', 暂停: 'paused', 中止: 'paused', 搁置: 'paused',
  closed: 'closed', archived: 'closed', done: 'closed', 结案: 'closed', 已结: 'closed', 归档: 'closed',
  完结: 'closed', 已办结: 'closed', 已归档: 'closed',
};

export function normStatus(v) {
  if (!v) return null;
  const s = String(v).trim();
  return STATUS_ALIASES[s] || STATUS_ALIASES[s.toLowerCase()] || null;
}

export function statusLabel(key) {
  return (STATUSES.find((s) => s.key === key) || {}).label || '在办';
}

// 单项目旧收料口（存量案件）＝12_文件中转站；分类公共中转站 2026-11-25 起按分类命名（12_诉讼中转站…），
// 资源管理器「快速访问」只显示文件夹名，四个同名「12_文件中转站」无法区分（用户 11-25 提出）。
// 旧名公共中转站在首次访问时自动改名迁移（见 store.sharedStagingDir）。
export const STAGING_DIR = '12_文件中转站';
export const sharedStagingName = (category) => `12_${categoryOf(category).label}中转站`;
export const SHARED_STAGING_DIRS = CATEGORIES.map((c) => sharedStagingName(c.key));
// 存量案件的旧收料口，按序回落（不强制迁移）
export const LEGACY_STAGING_DIRS = ['12_原始案卷', '12 - 原始案卷', '12 - 📥 原始案卷', '12 - 原始材料'];
/** 所有中转站目录名（扫描跳过、去向排除、预览白名单共用）。 */
export const ALL_STAGING_DIRS = [STAGING_DIR, ...SHARED_STAGING_DIRS, ...LEGACY_STAGING_DIRS];

// directories: [目录, 角色, 只读]——照抄 lawdesk-casebench assets/presets
export const PRESETS = {
  litigation: {
    directories: [
      ['01_委托材料', 'engagement', false],
      ['02_客户提供', 'client_docs', true],
      ['03_研究与分析', 'research', false],
      ['04_我方证据材料', 'evidence', false],
      ['05_法律文书', 'drafting', false],
      ['06_对方提交', 'opponent', true],
      ['07_法院文件', 'court', true],
      ['90_转换件', 'converted', false],
    ],
    info: '00-案件信息.md',
  },
  counsel: {
    directories: [
      ['00_委托与日程', 'schedule', false],
      ['01_合同审核', 'contract_review', false],
      ['02_制度审核', 'policy_review', false],
      ['03_日常咨询', 'consultation', false],
      ['04_专项意见', 'drafting', false],
      ['05_律师函', 'lawyer_letter', false],
      ['06_工作报告', 'reports', false],
    ],
    // 01–05 按事项建子目录：YYMMDD_事项名/{01_客户文件【只读】, 02_律师工作, 90_转换件}
    item_structure: { dirs: ['01_客户文件', '02_律师工作', '90_转换件'], readonly: ['01_客户文件'] },
    item_categories: { 合同审核: '01_合同审核', 制度审核: '02_制度审核', 日常咨询: '03_日常咨询', 专项意见: '04_专项意见', 律师函: '05_律师函' },
    info: '00-项目信息.md',
  },
  special: {
    directories: [
      ['00_日程管理', 'schedule', false],
      ['01_委托材料', 'engagement', true],
      ['02_客户提供', 'client_docs', true],
      ['03_研究与分析', 'research', false],
      ['04_文书与交付', 'drafting', false],
      ['90_转换件', 'converted', false],
    ],
    // 03–04 按事项建子目录（0.4.45 起与常法卷同构）：YYMMDD_事项名/{01_客户文件【只读】, 02_律师工作, 90_转换件}
    item_structure: { dirs: ['01_客户文件', '02_律师工作', '90_转换件'], readonly: ['01_客户文件'] },
    // 类别键＝业务目录名去编号（与 counsel 口径一致，也是扫描派生的 cat）
    item_categories: { 研究与分析: '03_研究与分析', 文书与交付: '04_文书与交付' },
    info: '00-项目信息.md',
  },
  other: {
    directories: [
      ['01_收到材料', 'client_docs', false],
      ['02_工作文件', 'drafting', false],
      ['03_成果', 'deliverables', false],
      ['90_转换件', 'converted', false],
    ],
    info: '00-项目信息.md',
  },
};

export function presetOf(category) {
  return PRESETS[category] || PRESETS.other;
}

// 支持事项机制的项目分类（常法卷 + 专项卷；0.4.44 起专项与常法同构：类别=业务目录）
export const ITEM_CATEGORIES = ['counsel', 'special'];

// 文件名 → 建议去向（只预填，由律师确认）。诉讼另有诉辩文书判边规则（见 staging.mjs）；
// 其余照抄技能 preset 的 classification（match → target 目录）。
export const CLASSIFICATION = {
  litigation: [
    [['身份证', '营业执照', '授权书', '委托合同', '委托协议', '委托书', '委托代理合同', '代理合同', '法律服务协议'], '01_委托材料'],
    [['客户提供', '微信记录', '聊天截图', '沟通记录'], '02_客户提供'],
    [['法律服务方案', '案件分析', '诉讼策略', '判例', '法规', '法条', '司法解释', '指导案例', '检索报告', '参考', '行业规范'], '03_研究与分析'],
    [['证据', '鉴定', '公证书', '合同', '发票', '收据', '银行流水'], '04_我方证据材料'],
    [['对方', '被告提交', '原告提交', '反诉状'], '06_对方提交'],
    [['传票', '判决书', '裁定书', '调解书', '应诉通知书', '举证通知书', '庭审', '开庭笔录'], '07_法院文件'],
    [['起诉状', '答辩状', '代理词', '上诉状', '申请书', '异议书', '质证意见', '汇报', '总结', '报告'], '05_法律文书'],
  ],
  counsel: [
    [['常年法律顾问', '法律顾问合同', '顾问合同', '委托', '授权', '营业执照', '身份证', '工时', '台账'], '00_委托与日程'],
    [['合同审查', '合同审核', '送审', '审查意见'], '01_合同审核'],
    [['制度', '章程', '规章', '管理办法'], '02_制度审核'],
    [['咨询', '问答', '微信', '电话', '通话记录'], '03_日常咨询'],
    [['专项', '法律意见', '意见书'], '04_专项意见'],
    [['律师函', '催告函', '告知函', '交涉函'], '05_律师函'],
    [['月报', '季报', '年报', '工作报告', '服务报告', '总结'], '06_工作报告'],
  ],
  special: [
    [['委托', '授权', '法律服务合同'], '01_委托材料'],
    [['会议纪要', '邮件', '往来', '意见反馈', '底稿', '客户提供'], '02_客户提供'],
    [['法规', '检索', '分析', '研究', '网核', '访谈', '尽调'], '03_研究与分析'],
    [['意见书', '协议草案', '修订稿', '定稿', '报告', '申请书', '律师函'], '04_文书与交付'],
  ],
  other: [],
};

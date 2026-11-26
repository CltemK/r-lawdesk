#!/usr/bin/env node
// r-lawdesk · RSY
// r-lawdesk MCP 服务：律所工作台的程序性功能（客户管理、新建项目、文件中转站归集、项目看板、技能冲突检查）。
//
// - 本工作台不自带技能：办案方法交给 ZCode 里装的技能（如 lawdesk-casebench）；lawdesk_doctor 检查两者是否冲突。
// - 工具同时给模型与面板用；_meta.ui.visibility=["app"] 的只给面板。
// - lawdesk_board 结果挂 ui://r-lawdesk/board.html，桌面端显示为可交互看板卡片；
//   plugin.json 的 ui.surfaces 把同一页面注册为侧栏面板「律所工作台」。
// - 协议：stdio 上的 MCP（JSON-RPC 2.0，按行分隔），手写实现，只依赖 Node 标准库。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CATEGORIES, STATUSES, STAGING_DIR, presetOf } from './lib/presets.mjs';
import * as store from './lib/store.mjs';
import * as stg from './lib/staging.mjs';
import { mcpInventory, runDoctor, skillInventory, toggleSkill } from './lib/doctor.mjs';
import { zcodeSessions, normRoot } from './lib/zcode-sessions.mjs';
import { digestDeps, digestInfo } from './lib/digest.mjs';
import { refreshUpdate, updateState, updateText } from './lib/update.mjs';

const SERVER_INFO = { name: 'r-lawdesk', version: '1.1.1' };
const PROTOCOL_VERSION = '2024-11-05';
const BOARD_URI = 'ui://r-lawdesk/board.html';
const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_ONLY = { ui: { visibility: ['app'] } };

const CAT_ENUM = ['litigation', 'counsel', 'special', 'other', '诉讼', '仲裁', '顾问', '常法', '专项', '其他'];
const STATUS_ENUM = ['active', 'paused', 'closed', '在办', '暂停', '结案'];
// 库外绝对路径也认（2026-11-10 用户定：案件库不作安全边界，方便操作库外/搬迁中的案卷）
const PROJECT_REF = { type: 'string', description: '项目 id、名称（可部分匹配，须唯一）或项目目录绝对路径（含案件库外的路径，属有意设计）' };

const S = (description, extra = {}) => ({ type: 'string', description, ...extra });

const TOOLS = [
  {
    name: 'lawdesk_board',
    description:
      '打开律所工作台看板：四类项目（诉讼/顾问/专项/其他）按「运行中 → 运行完未读 → 在办 → 暂停 → 结案」排列，附客户、期限、中转站待归集数。' +
      '用户想看项目全貌、找项目、或要新建项目/管客户/归集材料时调用；桌面端显示可交互看板。',
    inputSchema: {
      type: 'object',
      properties: {
        category: S('只看某一类：诉讼/顾问/专项/其他（可省）', { enum: CAT_ENUM }),
        status: S('只看某一状态：在办/暂停/结案（可省）', { enum: STATUS_ENUM }),
      },
    },
    _meta: { ui: { resourceUri: BOARD_URI, visibility: ['model', 'app'] } },
  },
  {
    name: 'lawdesk_settings',
    description: '查看或设置工作台配置：案件库根目录 library_root、四类项目存放文件夹 category_dirs（默认 <库根>/<分类>，可分别指定绝对路径）、默认承办律师 default_lawyer、云端 OCR 授权 allow_cloud_ocr（仅限 MinerU 云端 API；本机 mineru CLI 解析不上传数据，不受此开关限制）、昨日简报产物目录 digest_dir、微信记录读取工具目录 wechat_tool_dir、新版本检查开关 check_update。不传参数即查看。',
    inputSchema: {
      type: 'object',
      properties: {
        library_root: S('案件库根目录（绝对路径），不存在会自动创建'),
        check_update: { type: 'boolean', description: '是否检查新版本（只向 GitHub 查询发布仓库的版本号，不发送任何案件或身份信息）：true（默认）/ false 关闭' },
        allow_cloud_ocr: { type: 'boolean', description: '允许云端 OCR（MinerU 云端 API，原件会上传 mineru.net＝材料外发）一次授权长期有效：false（默认）= 云端识别前先向用户说明「云端识别＝材料外发」并征得同意；true = 已授权，不再逐次询问。只在用户当次明确同意后设 true。本机 mineru CLI 解析不上传数据、不算外发，不受此开关限制' },
        digest_dir: S('「每日简报」产物目录（绝对路径，只登记不创建）；设置后启用首页简报卡与每日首开触发；空字符串或未设置＝不启用'),
        wechat_tool_dir: S('「每日简报」用的微信记录读取工具（wechat-decrypt 类）所在目录（绝对路径，只登记不创建）；填了自检优先看这里，空字符串＝改回自动查找'),
        category_dirs: {
          type: 'object',
          description: '四类项目存放文件夹：{ "litigation": 绝对路径, "counsel": …, "special": …, "other": … }；某项留空字符串 = 恢复默认 <库根>/<分类>',
          properties: {
            litigation: S('诉讼类项目文件夹'),
            counsel: S('顾问类项目文件夹'),
            special: S('专项类项目文件夹'),
            other: S('其他类项目文件夹'),
          },
        },
        default_lawyer: S('新建项目时默认的承办律师'),
      },
    },
  },
  {
    name: 'lawdesk_doctor',
    description: '检查 ZCode 里装的技能与本工作台约定是否冲突（目录预设、材料整理方式、收料口、目录命名、命令重名），列出技能文件与行号供用户修改。用户问「技能有没有冲突」或工作台行为与技能说法打架时调用。同时附带「每日简报」依赖自检（产物目录、标题带「简报」的自动化任务、himalaya 邮件命令与配置、微信记录工具），用户问简报为什么没出/怎么配置时也可调用。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'skill_toggle',
    description: '停用或启用一个用户级/工作区技能（把技能目录在 skills 与同级 skills-disabled 之间平移，可逆；插件自带技能不在此管理）。仅在用户于工作台设置页点「停用/启用」或明确要求时调用。',
    inputSchema: {
      type: 'object',
      properties: {
        dir: S('技能目录绝对路径（lawdesk_doctor 返回的 skill_list[].dir）'),
        enable: { type: 'boolean', description: 'true=启用（从 skills-disabled 挪回）；false=停用' },
      },
      required: ['dir', 'enable'],
    },
  },
  {
    name: 'update_check',
    description: '检查律所工作台有没有新版本（查 GitHub 发布仓库的 Release/Tag 版本号），有则给出更新说明链接与升级方法。用户问「有没有新版本/怎么升级」时调用。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'deadline_rules',
    description:
      '期限规则库（13 条，自原本工作台 20-期限库移植，均经核验；**仅诉讼类项目可用**，顾问/专项/其他项目直接给 date 自由登记）。' +
      '用户给到传票、判决书、裁定书、保全裁定、缴费通知、起诉状副本、举证通知书等文书，或说到上诉期/答辩期/举证期限/开庭日/再审/执行/保全续行/诉讼时效时，先查这里拿规则，再按起算日算出截止日，用 deadline_save 登记（可带 rule 与 event_date 自动计算）。' +
      '没有对应规则的（如缴费通知的缴费期限）按文书载明的日期登记，不要编造。',
    inputSchema: {
      type: 'object',
      properties: {
        query: S('检索词：规则名/类别（上诉、答辩、举证、开庭、保全、再审、执行、时效）或文书类型（传票、判决书、裁定书、保全裁定、缴费通知…）'),
      },
    },
  },
  {
    name: 'deadline_save',
    description: '新增或修改项目期限（存 _case_state.json，条目格式与 lawdesk-casebench 一致：deadline_id=DL-0001、status=open/closed）：带 id 改、不带 id 增。' +
      'date 必须是真实存在的日历日期（2026-02-31 这类会被拒绝）；rule 仅诉讼类项目可用（13 条均为民诉期间规则，数据层校验）。' +
      '按规则推算的日期遵循开始日不计入、月末对齐，但不顺延节假日；未经律师回原件核对前一律 verified=false。',
    inputSchema: {
      type: 'object',
      properties: {
        project: PROJECT_REF,
        id: S('期限 id（修改时必填，即 DL-0001 形式的 deadline_id）'),
        title: S('期限标题，如「上诉期届满（判决送达）」「举证期限」；带 rule 时可省（默认规则名）'),
        date: S('期限日期 YYYY-MM-DD；带 rule+event_date 时可省（按规则自动算）'),
        rule: S('期限规则 id（R01…R13，deadline_rules 查询）：标题默认规则名、日期可自动算、条目挂法律依据'),
        asset: S('仅 R06 查封/冻结：财产类型，决定期限长短（银行存款 1 年、动产 2 年、不动产/其他财产权 3 年）；配 event_date＝查封/冻结实施之日。一份保全裁定涉及多类财产的，每类各登记一条', { enum: ['银行存款', '动产', '不动产', '其他财产权'] }),
        event_date: S('起算日 YYYY-MM-DD（与 rule 的自动规则配合算截止日，如判决书送达日、收到起诉状副本日、保全措施日）'),
        verified: { type: 'boolean', description: '律师已回原件核对日期（默认 false；只有用户明确确认时才填 true）' },
        status: S('open/closed（默认 open；办结填 closed，done 视同 closed）', { enum: ['open', 'closed', 'done'] }),
      },
      required: ['project'],
    },
  },
  {
    name: 'deadline_remove',
    description: '删除项目期限。',
    inputSchema: {
      type: 'object',
      properties: { project: PROJECT_REF, id: S('期限 id（或「标题|日期」）') },
      required: ['project', 'id'],
    },
  },
  {
    name: 'project_list',
    description: '列出项目（排序：运行中 → 运行完未读 → 在办 → 暂停 → 结案）。可按分类、状态、客户、关键词过滤。',
    inputSchema: {
      type: 'object',
      properties: {
        category: S('诉讼/顾问/专项/其他', { enum: CAT_ENUM }),
        status: S('在办/暂停/结案', { enum: STATUS_ENUM }),
        client: S('客户名称（包含匹配）'),
        query: S('关键词：项目名、案由、案号、对方当事人等'),
      },
    },
  },
  {
    name: 'project_create',
    description:
      '新建项目，目录按 lawdesk-casebench 目录协议（NN_名称）：诉讼（含仲裁、行政、执行）01_委托材料…07_法院文件；顾问＝常法卷，00_委托与日程…06_工作报告，事项另用 counsel_item_add 建；' +
      `专项 00_日程管理…04_文书与交付；其他只建几个通用目录。项目建在该类项目的文件夹里（默认 <库根>/<分类>，设置里可改）；收料走分类公共中转站（12_诉讼中转站 / 12_顾问中转站 / 12_专项中转站 / 12_其他中转站）。另建 matter.json、_case_state.json、案件笔记与信息卡。` +
      '目录名默认按「客户简称_类型_事项简称_年度」生成（常法卷为「客户简称_常法_年度」）。客户只作纯文本记录，不做客户库与冲突检索。',
    inputSchema: {
      type: 'object',
      properties: {
        name: S('项目名称（事项简称），如「某某公司诉我方买卖合同纠纷」；顾问项目可省'),
        category: S('分类：诉讼/顾问/专项/其他（默认诉讼；仲裁、行政、执行都归诉讼）', { enum: CAT_ENUM }),
        client: S('委托人/客户名称（纯文本记录；顾问必填）'),
        folder_name: S('自定目录名（案卷名）；不填按命名规范自动生成'),
        year: S('案卷年度（默认今年；跨年写 2024_2026）'),
        role: S('我方地位：原告/被告/第三人/申请人/被申请人/上诉人/被上诉人…（诉讼用；归集建议据此判断诉辩文书是己方还是对方）'),
        opponents: { type: 'array', items: { type: 'string' }, description: '对方当事人 / 相对方' },
        cause: S('案由 / 顾问事项 / 专项事务内容'),
        procedure_kind: S('程序类型：诉讼 / 仲裁 / 劳动仲裁（与 stage 组成「当前程序」；不影响分类，仲裁、劳动仲裁都归「诉讼」类目录）'),
        court: S('法院、仲裁机构或劳动仲裁委等受理机构'),
        case_number: S('案号'),
        stage: S('当前程序阶段（与 procedure_kind 组合）：诉讼=一审/二审/执行/再审/检察监督；仲裁=审理/撤销裁决；劳动仲裁=审理'),
        lead_lawyer: S('承办律师（缺省用设置里的默认律师）'),
        procedure_history: {
          type: 'array',
          description: '历经阶段（按时间先后）：每条 {kind 程序, stage 阶段, role 该阶段我方地位, case_number 该阶段案号, court 该阶段受理机构}。例：接手二审上诉人、一审是被告 → [{kind:"诉讼", stage:"一审", role:"被告", case_number:"（2026）鄂0102民初123号"}]',
          items: { type: 'object', properties: { kind: S('程序'), stage: S('阶段'), role: S('该阶段我方地位'), case_number: S('该阶段案号'), court: S('该阶段受理机构') } },
        },
        status: S('初始状态（默认在办）', { enum: STATUS_ENUM }),
        notes: S('备注'),
      },
    },
  },
  {
    name: 'counsel_item_add',
    description: '在顾问（常法）或专项项目里新建事项：<业务目录>/YYMMDD_事项名/（01_客户文件【只读】、02_律师工作、90_转换件），与 lawdesk-casebench item add 同结构。顾问卷类别＝合同审核/制度审核/日常咨询/专项意见/律师函；专项卷类别＝研究与分析（入 03_研究与分析）/文书与交付（入 04_文书与交付）。',
    inputSchema: {
      type: 'object',
      properties: {
        project: PROJECT_REF,
        category: S('事项类型（可增删改，以 item_types 查到的当前清单为准；默认顾问＝合同审核/制度审核/日常咨询/专项意见/律师函，专项＝研究与分析/文书与交付）'),
        name: S('事项名，如「租赁合同审查」'),
      },
      required: ['project', 'category', 'name'],
    },
  },
  {
    name: 'item_types',
    description: '查看或增删改事项类型（顾问/专项项目的事项类别，存案件库根 _lawdesk.json，随案件库同步）。不传 action 即查看。' +
      'add＝新增（自动编号建业务目录 NN_名称，新建事项时才在项目里建出）；rename＝只改显示名，业务目录不动（防断会话挂接）；remove＝不再可选，既有事项与目录原样保留；reset＝恢复默认。',
    inputSchema: {
      type: 'object',
      properties: {
        category: S('顾问 / 专项', { enum: ['顾问', '专项', 'counsel', 'special'] }),
        action: S('add / rename / remove / reset（不传＝查看）', { enum: ['add', 'rename', 'remove', 'reset'] }),
        label: S('add/remove：类型名'),
        from: S('rename：原名'),
        to: S('rename：新名'),
      },
      required: ['category'],
    },
  },
  {
    name: 'counsel_item_rename',
    description: '改事项名（顾问/专项项目）：目录保留原日期前缀，只换名字；挂在该事项下的会话勾稽同步改指新路径。',
    inputSchema: {
      type: 'object',
      properties: {
        project: PROJECT_REF,
        item_rel: S('事项相对路径，如「01_合同审核/261107_租赁合同审查」（project_workspace items[].rel）'),
        name: S('新事项名（不带日期前缀也行，会自动沿用原前缀）'),
      },
      required: ['project', 'item_rel', 'name'],
    },
  },
  {
    name: 'counsel_item_delete',
    description: '删除事项（顾问/专项项目）＝事项目录整夹移入 <案件库根>/99_回收站（带时间戳，可恢复，不物理删除），并解除该事项的会话挂接。该事项有会话在跑时拒绝。删除前必须显式传 confirm=true。',
    inputSchema: {
      type: 'object',
      properties: {
        project: PROJECT_REF,
        item_rel: S('事项相对路径（project_workspace items[].rel）'),
        confirm: S('必须显式传 true 才执行', { type: 'boolean' }),
      },
      required: ['project', 'item_rel', 'confirm'],
    },
  },
  {
    name: 'project_update',
    description: '修改项目信息或状态（在办/暂停/结案）。只改传入的字段；改名只改显示名、不改目录名；改分类只改标记、不搬目录。',
    inputSchema: {
      type: 'object',
      properties: {
        project: PROJECT_REF,
        status: S('在办/暂停/结案', { enum: STATUS_ENUM }),
        name: S('显示名称'),
        category: S('分类', { enum: CAT_ENUM }),
        client: S('客户名称'),
        role: S('我方地位'),
        opponents: { type: 'array', items: { type: 'string' }, description: '对方当事人（整体替换）' },
        cause: S('案由/事项'),
        court: S('法院或仲裁机构'),
        case_number: S('案号'),
        stage: S('程序阶段（与 procedure_kind 组合；推进阶段同样把旧组合入历史）'),
        procedure_kind: S('当前程序类型：诉讼/仲裁/劳动仲裁。改了类型或阶段，旧组合连同当时的我方地位、案号、受理机构自动进历史（matter.procedure.history）；同时传 role/case_number/court 即为新阶段的值'),
        procedure_history: {
          type: 'array',
          description: '整表替换历经阶段（补录/修改/删除既往阶段；按时间先后）：每条 {kind 程序, stage 阶段, role 该阶段我方地位, case_number 该阶段案号, court 该阶段受理机构}。例：接手二审上诉人、一审是被告 → [{kind:"诉讼", stage:"一审", role:"被告", case_number:"（2026）鄂0102民初123号"}]',
          items: { type: 'object', properties: { kind: S('程序'), stage: S('阶段'), role: S('该阶段我方地位'), case_number: S('该阶段案号'), court: S('该阶段受理机构') } },
        },
        preservation: S('财产保全：applied＝已申请（自动建 07_法院文件/保全裁定 收件夹，随后须登记查封/冻结期限）、not_applied＝未申请、空串＝清除。只填用户明确告知的事实', { enum: ['applied', 'not_applied', ''] }),
        lead_lawyer: S('承办律师'),
        notes: S('备注'),
      },
      required: ['project'],
    },
  },
  {
    name: 'project_info',
    description: '查看单个项目详情：基本信息、各一级目录文件数、中转站待归集数、最近期限、是否有会话运行中。',
    inputSchema: { type: 'object', properties: { project: PROJECT_REF }, required: ['project'] },
  },
  {
    name: 'project_delete',
    description: '删除项目＝整卷移入 <案件库根>/99_回收站（带时间戳，可恢复，不物理删除）。运行中有会话的项目拒绝删除。删除前必须显式传 confirm=true。',
    inputSchema: {
      type: 'object',
      properties: {
        project: PROJECT_REF,
        confirm: { type: 'boolean', description: '必须显式传 true 才执行（防误删）' },
      },
      required: ['project', 'confirm'],
    },
  },
  {
    name: 'intake_scan',
    description:
      `查看文件中转站：传 category 走该类项目的**公共中转站**（<该类项目文件夹>/12_<分类>中转站，如 12_诉讼中转站；旧名 ${STAGING_DIR} 首次访问时自动改名，推荐日常用法），传 project 走单个项目的旧中转站（存量案件）。` +
      '自动解压 zip（解压成功后原压缩包自动移入中转站 _回收站，防 _解压 目录归集后重解压「复活」），树状列出待归集文件，标出重复件与「建议去向」（公共模式还会按文件名先猜目标项目，再猜项目内目录）。建议只是预填，去向必须由用户确认后再调 intake_collect；不要的条目可用 intake_trash 移入 _回收站。',
    inputSchema: {
      type: 'object',
      properties: {
        category: S('公共中转站模式：诉讼/顾问/专项/其他（与 project 二选一）', { enum: CAT_ENUM }),
        project: S('单项目模式：项目引用（存量案件的旧收料口）'),
      },
    },
  },
  {
    name: 'intake_collect',
    description:
      '把中转站里的文件或文件夹**移动**到用户确认的去向（非复制；撞名自动加 -2；可选加 YYMMDD_ 前缀），整批记录在 _staging.json，可用 intake_undo 撤销。' +
      '只能在用户明确确认每一项去向之后调用，不要自行决定去向。公共模式（category）每项还要给 project（目标项目 id 或案卷名）。',
    inputSchema: {
      type: 'object',
      properties: {
        category: S('公共中转站模式：诉讼/顾问/专项/其他（与 project 二选一）', { enum: CAT_ENUM }),
        project: S('单项目模式：项目引用'),
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              rel: S('中转站内相对路径（照抄 intake_scan 返回的 rel；文件夹则整夹移动）'),
              project: S('公共模式必填：目标项目 id 或案卷名'),
              dest: S('去向：项目内相对目录，如「07_法院文件/程序性文件」「01_合同审核/261107_租赁合同审查/01_客户文件」；填 "@suggest" 则按目标项目的规则逐件算建议目录（没有建议的那件报错留在中转站）'),
              new_name: S('新文件名（可省，扩展名自动随原件）'),
              date_prefix: { type: 'boolean', description: '文件名前加今天的 YYMMDD_' },
            },
            required: ['rel', 'dest'],
          },
        },
      },
      required: ['items'],
    },
  },
  {
    name: 'intake_undo',
    description: '撤销一批归集：按记录把文件移回中转站、恢复原名（缺省撤销最近一批）。传 category 或 project 之一指定中转站。部分项失败时：成功项照常移回，失败项保留在批次里，处理完可再撤销同一批次。',
    inputSchema: { type: 'object', properties: { category: S('公共中转站模式：诉讼/顾问/专项/其他', { enum: CAT_ENUM }), project: S('单项目模式：项目引用'), batch: S('批次 id（缺省最近一批）') } },
  },
  {
    name: 'intake_trash',
    description: '把中转站里的文件移入中转站内 _回收站/（不真删，可手工找回）。传 category 或 project 之一指定中转站。',
    inputSchema: {
      type: 'object',
      properties: {
        category: S('公共中转站模式：诉讼/顾问/专项/其他', { enum: CAT_ENUM }),
        project: S('单项目模式：项目引用'),
        rels: { type: 'array', items: { type: 'string' }, description: '中转站内相对路径' },
      },
      required: ['rels'],
    },
  },
  {
    name: 'board_data',
    description: '看板数据（面板用）。',
    inputSchema: {
      type: 'object',
      properties: { category: { type: 'string' }, status: { type: 'string' }, query: { type: 'string' } },
    },
    _meta: APP_ONLY,
  },
  {
    name: 'running_clear',
    description: '清除某项目的「运行中」与「运行完未读」标记（会话异常退出留下的残留，面板用）。',
    inputSchema: { type: 'object', properties: { project: PROJECT_REF }, required: ['project'] },
    _meta: APP_ONLY,
  },
  {
    name: 'project_workspace',
    description: '项目专注视图数据（面板用）：常法事项清单（目录名推导 + 文件计数 + 挂接会话数）、该项目下全部会话（带所属事项 item_rel）与成果（lawdesk-casebench 登记的 artifacts 优先，无登记退回成果目录文件）。',
    inputSchema: {
      type: 'object',
      properties: { project: PROJECT_REF, item_rel: S('事项相对路径（如 01_合同审核/261107_某某审查）——只看该事项的成果') },
      required: ['project'],
    },
    _meta: APP_ONLY,
  },
  {
    name: 'session_link',
    description:
      '把一条会话挂到顾问/专项项目的某个事项下，或解除挂接（回到项目级）。事项页「＋新会话」开的会话会自动挂到该事项；' +
      '会话开错了事项、或用户要把会话挪到别的事项时用本工具纠正归属。只能在同一项目的事项之间移动——会话的工作目录在新建时就固定了，ZCode 不支持把会话移到别的项目；要归到别的项目，请在那边新开会话。',
    inputSchema: {
      type: 'object',
      properties: {
        project: PROJECT_REF,
        task_id: S('会话 id（sess_…），取自 project_workspace 或 board_data 返回的 sessions[].task_id'),
        item_rel: S('挂到哪个事项：事项相对路径（project_workspace items[].rel，如「01_合同审核/261107_租赁合同审查」）；传空字符串＝解除挂接'),
      },
      required: ['project', 'task_id', 'item_rel'],
    },
  },
];

const RESOURCES = [
  { uri: BOARD_URI, name: '律所工作台', mimeType: 'text/html;profile=mcp-app', description: '项目看板：运行中优先、四类分区；新建项目、公共文件中转站归集、期限管理、技能冲突检查' },
];

// ---------------------------------------------------------------- 结果格式

function ok(text, structured) {
  const r = { content: [{ type: 'text', text }] };
  if (structured !== undefined) r.structuredContent = structured;
  return r;
}
function fail(text) {
  return { content: [{ type: 'text', text }], isError: true };
}

/** 期限一句话：「标题 日期（剩 N 天 / 已过 N 天）」。 */
function deadlineBrief(d) {
  return `${d.title} ${d.date}（${d.days_left < 0 ? `已过 ${-d.days_left} 天` : `剩 ${d.days_left} 天`}）`;
}

/** 中转站类工具的模式：传了 category＝分类公共中转站，否则＝单项目旧中转站（project）。 */
const isShared = (args) => args.category !== undefined && args.category !== '';

/** 扫描结果里的压缩包解压情况（公共 / 单项目两种模式同文案）。 */
const extractedLines = (r) => r.extracted.map((a) => `  压缩包 ${a.rel}：${a.ok ? `已解压到 ${a.to}（${a.files} 个文件）` : `⚠ ${a.error}`}`);

function projectLine(p) {
  const bits = [`[${p.category_label}·${p.status_label}]`, p.name];
  if (p.running) bits.unshift('▶运行中');
  else if (p.unread) bits.unshift('●运行完未读');
  if (p.client) bits.push(`客户：${p.client}`);
  if (p.cause) bits.push(p.cause);
  if (p.next_deadline) bits.push(`期限：${deadlineBrief(p.next_deadline)}`);
  return `- ${bits.join(' ｜ ')}（id=${p.id}）`;
}

function counts(projects) {
  const c = { total: projects.length, running: 0, unread: 0, by_status: {}, by_category: {} };
  for (const p of projects) {
    if (p.running) c.running++;
    else if (p.unread) c.unread++;
    c.by_status[p.status] = (c.by_status[p.status] || 0) + 1;
    c.by_category[p.category] = (c.by_category[p.category] || 0) + 1;
  }
  return c;
}

function withPending(p) {
  if (p.status === 'closed') return { ...p, pending: null };
  try {
    return { ...p, pending: stg.pendingCount(p.root, store.readJson(path.join(p.root, 'matter.json'))) };
  } catch {
    return { ...p, pending: null };
  }
}

function doctorSummary() {
  try {
    const d = runDoctor();
    return { counts: d.counts, checked_at: d.checked_at, mineru: d.mineru ? { level: d.mineru.level, ready: d.mineru.ready } : null };
  } catch {
    return null;
  }
}

/** 项目下的会话（带运行态与所属事项）：full=true 取该项目全部会话（项目页会话清单、移动会话用），
 *  否则只取最近 6 条（看板数据）。 */
function sessionsFor(p, sess, links, runningMap, { full = false } = {}) {
  const list = (full ? sess.byRootFull : sess.byRoot).get(normRoot(p.root)) || [];
  if (!list.length) return null;
  const rids = new Set((runningMap.get(store.pathKey(p.root)) || []).map((x) => x.session_id));
  // 勾稽：session-links.json 里挂到事项的会话带 item_rel（面板按事项分组）
  return list.map((s) => ({ ...s, running: rids.has(s.task_id), ...(links[s.task_id]?.item_rel ? { item_rel: links[s.task_id].item_rel } : {}) }));
}

function boardData(args = {}) {
  const cfg = store.getConfig();
  if (!cfg.library_root) {
    return { configured: false, update: updateState(SERVER_INFO.version), config: cfg, categories: CATEGORIES, statuses: STATUSES, projects: [], counts: counts([]), doctor: doctorSummary(), staging_pending: {}, digest: digestInfo() };
  }
  const all = store.allProjects(); // 全库只扫一遍：总计数与（过滤后的）列表共用
  // 案件下的 ZCode 会话（案件=项目，案件下多会话；读不到时为空数组，面板安静降级）
  const sess = zcodeSessions();
  // 归属意图配对（事项页「＋新会话」→ 该工作区里意图之后新建的会话挂到该事项）。
  // 主路径是辅助服务每次轮询时配对；这里再兜一次——不经辅助服务的面板（原生侧栏面板）也能挂上。
  if (store.sessionIntents().length) store.resolveSessionIntents((root) => sess.byRootFull.get(normRoot(root)) || []);
  const links = store.sessionLinks();
  const runningMap = store.runningByProject(); // 会话级运行标记（面板会话行显示「运行中」）
  const withSessions = (p) => {
    const list = sessionsFor(p, sess, links, runningMap);
    return list ? { ...p, sessions: list } : p;
  };
  const projects = store.sortProjects(store.filterProjects(all, args)).map(withPending).map(withSessions);
  const staging_pending = Object.fromEntries(CATEGORIES.map((c) => {
    let n = 0;
    try { n = stg.sharedPending(c.key); } catch { /* 库根/分类目录尚未建立 */ }
    return [c.key, n];
  }));
  return {
    configured: true, config: cfg, categories: CATEGORIES, statuses: STATUSES,
    projects, counts: counts(all), doctor: doctorSummary(), staging_pending,
    deadline_rules: store.deadlineRules(), generated_at: store.nowIso(),
    about: { version: SERVER_INFO.version, home: store.HOME, platform: process.platform, node: process.version },
    update: updateState(SERVER_INFO.version), // 新版本提示（只读缓存，过期才后台补查）
    digest: digestInfo(), // 昨日简报（微信+邮件）摘要，首页简报卡与触发状态
  };
}

/** 中转站树 → 缩进文本行（最多约 200 行）。withProject＝公共模式下在文件行标出猜到的目标项目。 */
function treeLines(nodes, { withProject = false } = {}, depth = 0, out = []) {
  for (const n of nodes) {
    const pad = '  '.repeat(depth + 1);
    if (n.kind === 'dir') {
      out.push(`${pad}📁 ${n.rel}/（${n.count} 个文件）`);
      treeLines(n.children, { withProject }, depth + 1, out);
    } else {
      const proj = withProject && n.project ? `〔项目：${n.project.name}〕` : '';
      out.push(`${pad}${n.rel}${n.dup ? ' 〔重复〕' : ''}${n.archive ? ' 〔压缩包，已解压〕' : ''}${proj}${n.suggest ? ` → 建议：${n.suggest}` : ''}`);
    }
    if (out.length > 200) break;
  }
  return out;
}

// ---------------------------------------------------------------- 工具实现

async function handleCall(name, args = {}) {
  switch (name) {
    case 'lawdesk_board': {
      const data = boardData({ category: args.category, status: args.status });
      if (!data.configured) {
        return ok(`案件库根目录尚未设置。请在看板里填写，或调用 lawdesk_settings 设置 library_root（建议：${data.config.suggested_root}）。`, data);
      }
      const c = data.counts;
      const head = `案件库：${data.config.library_root}\n共 ${c.total} 个项目：在办 ${c.by_status.active || 0}、暂停 ${c.by_status.paused || 0}、结案 ${c.by_status.closed || 0}；` +
        `运行中 ${c.running}、运行完未读 ${c.unread}。分类：${CATEGORIES.map((k) => `${k.label} ${c.by_category[k.key] || 0}`).join('、')}。待归集 ${Object.values(data.staging_pending || {}).reduce((a, b) => a + b, 0)} 个。`;
      const shown = data.projects.filter((p) => p.status !== 'closed').slice(0, 30);
      const body = shown.length ? `\n\n${shown.map(projectLine).join('\n')}` : '\n\n（没有在办或暂停的项目）';
      const doc = data.doctor?.counts?.conflict ? `\n\n⚠ 检出 ${data.doctor.counts.conflict} 处技能冲突，可调 lawdesk_doctor 查看。` : '';
      return ok(`${head}${body}${doc}`, data);
    }
    case 'board_data':
      return ok('ok', boardData(args));
    case 'lawdesk_settings': {
      const has = args.library_root !== undefined || args.default_lawyer !== undefined || args.category_dirs !== undefined || args.allow_cloud_ocr !== undefined || args.digest_dir !== undefined || args.wechat_tool_dir !== undefined || args.check_update !== undefined;
      const cfg = has ? store.setConfig(args) : store.getConfig();
      const dirs = CATEGORIES
        .map((c) => `  ${c.label}：${cfg.category_dirs?.[c.key] || `${cfg.library_root || '（未设置库根）'}\\${c.folder}（默认）`}`).join('\n');
      const digestDir = cfg.digest_dir ? cfg.digest_dir : cfg.digest_dir === '' ? '（已关闭）' : '（未设置——在面板设置页填写产物目录并保存后启用）';
      return ok(
        `案件库根目录：${cfg.library_root || '（未设置）'}${cfg.library_root_source === 'env' ? '（来自环境变量 LAWDESK_LIBRARY_ROOT）' : ''}\n四类项目文件夹：\n${dirs}\n默认承办律师：${cfg.default_lawyer || '（未设置）'}\n云端 OCR（MinerU 云端 API；本机 mineru CLI 解析不上传数据，不受此开关限制）：${cfg.allow_cloud_ocr ? '已授权（云端识别不再逐次询问）' : '未授权（云端识别前先征得同意；本机 mineru CLI 可直接用）'}\n昨日简报产物目录：${digestDir}`,
        cfg,
      );
    }
    case 'lawdesk_doctor': {
      const libRoot = store.getConfig().library_root || '';
      const d = { ...runDoctor({ force: true }), digest_deps: digestDeps(), skill_list: skillInventory(libRoot), mcp: mcpInventory(libRoot) };
      const dtag = { ok: '就绪', warn: '缺失', manual: '需自行确认' };
      const depLines = ['', '每日简报依赖：', ...d.digest_deps.items.map((i) => `  【${dtag[i.status]}】${i.title}：${i.detail}${i.tech ? `；${i.tech}` : ''}${i.fix ? `（${i.fix}）` : ''}`)];
      if (d.digest_deps.last_error) depLines.push(`  上次触发失败：${d.digest_deps.last_error}（日志 ${d.digest_deps.log_file}）`);
      const mu = d.mineru || {};
      depLines.push('', '文档识别（MinerU）：', `  技能：${mu.skill ? `已装（${mu.skill.scope}）` : '未装'}；云端客户端 mineru-open-api：${mu.cli || '未装'}；本机解析 mineru：${mu.local || '未装'}；云端 token：${mu.token ? '已配置' : '未配置'}`);
      if (!mu.ready) depLines.push('  建议：安装 MinerU 技能与 mineru-open-api（npm install -g mineru-open-api），或本机安装 mineru（pip install -U "mineru[all]"）——扫描件、图片才能识别成文字。');
      if (!d.issues.length) return ok([`已检查 ${d.skills.length} 个技能，未发现与工作台冲突的地方。`, ...depLines].join('\n'), d);
      const tag = { conflict: '冲突', warn: '注意', info: '提示' };
      const lines = [`已检查 ${d.skills.length} 个技能：冲突 ${d.counts.conflict}、注意 ${d.counts.warn}、提示 ${d.counts.info}。`];
      for (const i of d.issues) {
        lines.push('', `【${tag[i.level]}】${i.skill}（${i.scope}）· ${i.title}`, `  ${i.detail}`, `  建议：${i.fix}`);
        for (const h of i.hits || []) lines.push(`  - ${h.file}:${h.line}${h.text ? `  ${h.text}` : ''}`);
      }
      return ok([...lines, ...depLines].join('\n'), d);
    }
    case 'update_check': {
      const u = await refreshUpdate(SERVER_INFO.version);
      return ok(updateText(u), u);
    }
    case 'skill_toggle': {
      const r = toggleSkill(args.dir, !!args.enable);
      return ok(`${r.enabled ? '已启用' : '已停用'}技能：${path.basename(r.to)}（${r.from} → ${r.to}）。新开的会话生效。`, r);
    }
    case 'deadline_rules': {
      const lib = store.deadlineRules();
      const q = String(args.query || '').trim();
      const hits = !q
        ? lib.rules
        : lib.rules.filter((r) => {
            const docIds = lib.doc_map[q] || lib.doc_map[q.replace(/(通知书|书|通知)$/, '')] || [];
            return docIds.includes(r.id) || r.name.includes(q) || r.category.includes(q) || (r.text || '').includes(q);
          });
      const lines = [`期限规则库：${lib.rules.length} 条（${lib.source}）${q ? `，命中 ${hits.length} 条` : ''}`];
      for (const r of hits) {
        lines.push('', `${r.id}【${r.category}】${r.name}`, `  期限：${r.period}`, `  起算：${r.start_from}${r.auto ? `（可自动计算：起算日 + ${r.auto.n}${r.auto.unit}）` : '（需人工定日）'}`, `  依据：${r.basis}`);
      }
      if (q && hits.length) lines.push('', '按「deadline_save + rule + event_date」登记，截止日自动算；或在面板项目卡的「期限」里按规则登记。');
      return ok(lines.join('\n'), { query: q || null, rules: hits, doc_map: lib.doc_map });
    }
    case 'deadline_save': {
      const r = store.deadlineSave(args.project, args);
      return ok(`已保存「${r.project}」期限 ${r.saved.deadline_id}：${r.saved.title} ${r.saved.date}${r.saved.verified ? '' : '（未核验）'}（共 ${r.deadlines.length} 条）${r.note ? `\n注意：${r.note}` : ''}`, r);
    }
    case 'deadline_remove': {
      const r = store.deadlineRemove(args.project, args.id);
      return ok(`已删除「${r.project}」期限 ${r.removed}（剩 ${r.deadlines.length} 条）`, r);
    }
    case 'project_list': {
      const list = store.listProjects(args);
      return ok(list.length ? list.map(projectLine).join('\n') : '没有匹配的项目。', { projects: list });
    }
    case 'project_create': {
      const r = store.createProject(args);
      const p = r.project;
      const preset = presetOf(p.category);
      return ok(
        `已新建${p.category_label}项目「${p.name}」\n案卷目录：${p.root}\n分类公共中转站：${r.staging_dir}（该类新收材料都放这里，再逐件确认去向归集）` +
          `\n子目录：${preset.directories.map(([d]) => d).join('、')}` +
          (p.category === 'counsel' ? '\n常法卷按事项建子目录：用 counsel_item_add 新建事项。'
            : p.category === 'special' ? `\n专项卷按事项建子目录：用 counsel_item_add（类别＝${store.itemTypesOf('special').map((t) => t.label).join('/')}）新建事项。`
            : ''),
        r,
      );
    }
    case 'counsel_item_add': {
      const r = store.addCounselItem(args.project, { category: args.category, name: args.name });
      return ok(`已新建事项：${r.rel}（01_客户文件【只读】/ 02_律师工作 / 90_转换件）`, r);
    }
    case 'item_types': {
      const r = args.action ? store.itemTypesUpdate(args.category, args) : { category: args.category, item_types: store.itemTypesOf(args.category) };
      if (!r.item_types.length) return ok(`「${args.category}」没有事项类型（只有顾问、专项项目按事项建子目录）`, r);
      return ok(`${args.action ? '已更新。' : ''}事项类型：\n${r.item_types.map((t) => `  ${t.label}（目录 ${t.dir}）`).join('\n')}`, r);
    }
    case 'counsel_item_rename': {
      const r = store.renameCounselItem(args.project, args.item_rel, args.name);
      return ok(r.unchanged ? `事项名没变：${r.to}` : `已改名：${r.from} → ${r.to}${r.links_updated ? `（${r.links_updated} 条会话挂接同步改指）` : ''}`, r);
    }
    case 'counsel_item_delete': {
      if (args.confirm !== true) {
        return ok('未执行：counsel_item_delete 必须显式传 confirm=true（事项目录移入 99_回收站，可恢复）。确认要删请带 confirm 重发。', { confirm: false });
      }
      const r = store.deleteCounselItem(args.project, args.item_rel);
      return ok(`已删除事项「${r.rel}」（${r.project}）：整夹移入回收站\n${r.moved_to}\n${r.recover}`, r);
    }
    case 'project_update': {
      const { project, ...patch } = args;
      const r = store.updateProject(project, patch);
      return ok(`已更新「${r.project.name}」：${r.changed.join('、')}（当前：${r.project.category_label}·${r.project.status_label}）`, r);
    }
    case 'project_info': {
      const p = store.resolveProject(args.project);
      const running = store.runningByProject().get(store.pathKey(p.root)) || [];
      const sum = stg.dirSummary(p.root);
      const lines = [
        `${p.name}（${p.category_label}·${p.status_label}${running.length ? '·运行中' : ''}）`,
        `目录：${p.root}`,
        `客户：${p.client || '—'}${p.role && p.role !== 'unknown' ? ` ｜ 我方：${p.role}` : ''}${p.opponents.length ? ` ｜ 对方：${p.opponents.join('、')}` : ''}`,
      ];
      if (p.cause || p.court || p.case_number) lines.push(`案由/事项：${p.cause || '—'} ｜ ${p.court || ''} ${p.case_number || ''}`.trim());
      if (p.procedure_kind || p.procedure_history.length) lines.push(`程序：${p.procedure_history.length ? `${p.procedure_history.join(' → ')}${p.procedure_history_implied ? '（推断，未登记）' : ''} → ` : ''}${[p.procedure_kind, p.procedure_stage].filter(Boolean).join('·') || '（未定）'}${p.role ? `（${p.role}）` : ''}`);
      if (p.preservation?.applied === true) lines.push(`财产保全：已申请｜在册保全期限 ${p.preservation.deadlines} 条${p.preservation.alert ? '（⚠ 尚未登记查封/冻结期限：请用户提供保全裁定或放进 ' + p.preservation.dir + '，读取后按 R06 + asset 逐类登记）' : ''}`);
      else if (p.preservation?.prompt) lines.push('财产保全：未确认（我方为请求方，可问用户是否已申请保全）');
      if (p.next_deadline) lines.push(`最近期限：${deadlineBrief(p.next_deadline)}`);
      lines.push(`中转站：${sum.staging_dir}（待归集 ${sum.pending} 个）`, '目录（文件数）：');
      for (const d of sum.dirs) lines.push(`  ${d.dir}：${d.files}`);
      return ok(lines.join('\n'), { project: { ...p, running: running.length > 0, running_sessions: running }, ...sum });
    }
    case 'project_delete': {
      if (args.confirm !== true) {
        return ok('未执行：project_delete 必须显式传 confirm=true（整卷移入 99_回收站，可恢复）。确认要删请带 confirm 重发。', { confirm: false });
      }
      const r = store.deleteProject(args.project);
      return ok(`已删除「${r.project}」：整卷移入回收站\n${r.moved_to}\n${r.recover}`, r);
    }
    case 'intake_scan': {
      if (isShared(args)) {
        const r = stg.sharedScan(args.category);
        const lines = [`公共文件中转站（${r.category_label}）：${r.staging_dir}`, `待归集 ${r.counts.files} 个文件${r.counts.dirs ? `（${r.counts.dirs} 个文件夹）` : ''}，重复 ${r.counts.dups} 个，猜到项目/去向 ${r.counts.suggested} 个。`];
        lines.push(...extractedLines(r));
        if (r.tree.length) lines.push(...treeLines(r.tree, { withProject: true }));
        else lines.push('  （中转站是空的）');
        lines.push('', '该类项目：', ...r.projects.map((p) => `  ${p.name}（id=${p.id}）`));
        if (r.counts.files) lines.push('', '去向＝目标项目+项目内目录（常法卷＝某单位的某事项，专项卷＝某项目的某事项：dests[].items 列了每个事项的 dest，文件进事项的 01_客户文件）。请列给用户逐件确认后，再调 intake_collect（带 category）。');
        return ok(lines.join('\n'), r);
      }
      const p = store.resolveProject(args.project);
      const r = stg.scan(p.root);
      const lines = [`文件中转站：${r.staging_dir}`, `待归集 ${r.counts.files} 个文件${r.counts.dirs ? `（${r.counts.dirs} 个文件夹）` : ''}，重复 ${r.counts.dups} 个，有建议去向 ${r.counts.suggested} 个。`];
      lines.push(...extractedLines(r));
      if (r.tree.length) lines.push(...treeLines(r.tree));
      else lines.push('  （中转站是空的）');
      lines.push('', '可选去向：', ...r.dests.map((d) => `  ${d.dir}${d.subs.length ? `（子目录：${d.subs.slice(0, 12).join('、')}${d.subs.length > 12 ? '…' : ''}）` : ''}`));
      if (r.counts.files) lines.push('', '请把去向（尤其无建议的）列给用户确认后，再调 intake_collect。');
      return ok(lines.join('\n'), { project_id: p.id, ...r });
    }
    case 'intake_collect': {
      if (isShared(args)) {
        const r = stg.sharedCollect(args.category, args.items, { by: args.by || 'agent' });
        const lines = [`公共中转站归集（${args.category}）：移动 ${r.moved} 项${r.batch ? `（批次 ${r.batch}，可撤销）` : ''}`];
        for (const it of r.items) lines.push(`  ✓ ${it.rel} → ${it.project}/${it.dest}/${it.new_name}`);
        for (const e of r.errors) lines.push(`  ✗ ${e.rel}：${e.error}`);
        return ok(lines.join('\n'), r);
      }
      const p = store.resolveProject(args.project);
      const r = stg.collect(p.root, args.items, { by: args.by || 'agent' });
      const lines = [`归集：${p.name}，移动 ${r.moved} 项${r.batch ? `（批次 ${r.batch}，可撤销）` : ''}`];
      for (const it of r.items) lines.push(`  ✓ ${it.rel} → ${it.dest}/${it.new_name}`);
      for (const e of r.errors) lines.push(`  ✗ ${e.rel}：${e.error}`);
      return ok(lines.join('\n'), r);
    }
    case 'intake_undo': {
      if (isShared(args)) {
        const r = stg.sharedUndo(args.category, args.batch);
        return ok(`已撤销批次 ${r.batch}：移回 ${r.restored} 项${r.errors.length ? `，${r.errors.length} 项失败；${r.retry_hint}` : ''}`, r);
      }
      const p = store.resolveProject(args.project);
      const r = stg.undo(p.root, args.batch);
      return ok(`已撤销批次 ${r.batch}：移回 ${r.restored} 项${r.errors.length ? `，${r.errors.length} 项失败（${r.errors.map((e) => e.error).join('；')}）；${r.retry_hint}` : ''}`, r);
    }
    case 'intake_trash': {
      const r = isShared(args) ? stg.sharedTrash(args.category, args.rels) : stg.trash(store.resolveProject(args.project).root, args.rels);
      return ok(`已移入回收站 ${r.moved.length} 项${r.errors.length ? `，失败 ${r.errors.length} 项` : ''}`, r);
    }
    case 'running_clear': {
      const p = store.resolveProject(args.project);
      const running = store.runningByProject().get(store.pathKey(p.root)) || [];
      for (const s of running) store.clearRunning(s.session_id);
      const n = store.clearUnread({ projectRoot: p.root });
      return ok(`已清除「${p.name}」的运行中标记（${running.length} 个会话）与未读标记（${n} 个）`, { cleared: running.length, unread_cleared: n });
    }
    case 'project_workspace': {
      const p = store.resolveProject(args.project);
      const links = store.sessionLinks();
      const items = ['counsel', 'special'].includes(p.category) ? store.itemsOf(p, links) : [];
      const outputs = store.outputsOf(p, args.item_rel || '');
      // 该项目全部会话（看板数据每个项目只带最近 6 条）：项目页「会话」清单与移动会话要用全量
      const sessions = sessionsFor(p, zcodeSessions(), links, store.runningByProject(), { full: true }) || [];
      return ok('ok', { project: { id: p.id, name: p.name, category: p.category, root: p.root }, items, outputs, sessions });
    }
    case 'session_link': {
      const p = store.resolveProject(args.project);
      const taskId = String(args.task_id || '').trim();
      if (!taskId) throw new store.UserError('请指定会话（task_id）');
      const rel = store.normRel(args.item_rel);
      if (rel) store.resolveItem(p.id, rel); // 项目必须有事项、事项必须存在
      else if (!['counsel', 'special'].includes(p.category)) throw new store.UserError(`「${p.name}」是${p.category_label}项目，会话直接属于项目，没有事项挂接可解除`);
      // 会话必须真在这个项目的工作区下：会话的工作目录在新建时就固定了，不能挂到别的项目
      const idx = zcodeSessions();
      if (!idx.available) throw new store.UserError(`读不到 ZCode 的会话索引（${idx.reason || '原因未知'}），无法确认这条会话属于哪个项目`);
      const task = idx.byTask.get(taskId);
      if (!task) throw new store.UserError(`ZCode 会话索引里找不到「${taskId}」（可能已删除，或不在最近 5000 条会话之内）`);
      if (normRoot(task.root) !== normRoot(p.root)) {
        throw new store.UserError(`这条会话的工作目录是「${path.basename(task.root)}」，不是「${p.name}」。会话的工作目录在新建时就固定了，移不到别的项目；要在「${p.name}」下用，请在这个项目里新开会话`);
      }
      const r = store.setSessionLink(taskId, p.root, rel);
      const links = store.sessionLinks();
      return ok(rel ? `已把会话挂到「${rel}」` : '已解除挂接（会话回到项目级）', {
        project: { id: p.id, name: p.name },
        task_id: taskId,
        title: task.title,
        from: r.from,
        to: r.to,
        changed: r.changed,
        sessions: sessionsFor(p, idx, links, store.runningByProject(), { full: true }) || [],
      });
    }
    default:
      return fail(`未知工具：${name}`);
  }
}

/** 工具调用的统一出口：业务错误（UserError）原样给出可读提示，其他异常记 stderr。 */
async function callTool(name, args) {
  try {
    return await handleCall(name, args || {});
  } catch (e) {
    if (!(e instanceof store.UserError)) console.error('[r-lawdesk]', e?.stack || e);
    return fail(e instanceof store.UserError ? e.message : `调用失败：${e?.message || e}`);
  }
}

// ---------------------------------------------------------------- JSON-RPC

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}
function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

async function dispatch(msg) {
  const { id, method } = msg;
  if (method === 'initialize') {
    return rpcResult(id, { protocolVersion: msg.params?.protocolVersion || PROTOCOL_VERSION, capabilities: { tools: {}, resources: {} }, serverInfo: SERVER_INFO });
  }
  if (method === 'tools/list') return rpcResult(id, { tools: TOOLS });
  if (method === 'tools/call') return rpcResult(id, await callTool(msg.params?.name, msg.params?.arguments || {}));
  if (method === 'resources/list') return rpcResult(id, { resources: RESOURCES });
  if (method === 'resources/read') {
    const uri = String(msg.params?.uri || '');
    if (uri === BOARD_URI) {
      const file = path.join(PLUGIN_ROOT, 'dist', 'board.html');
      try {
        return rpcResult(id, { contents: [{ uri, mimeType: 'text/html;profile=mcp-app', text: fs.readFileSync(file, 'utf8') }] });
      } catch (e) {
        return rpcError(id, -32002, `面板页面读取失败（${fs.existsSync(file) ? 'IO 错误' : 'dist/board.html 缺失，请在开发工程跑 npm run build'}）：${e?.message || e}`);
      }
    }
    return rpcError(id, -32002, `未知资源：${uri}`);
  }
  if (method === 'ping') return rpcResult(id, {});
  if (id === undefined || id === null) return null; // 通知不回
  return rpcError(id, -32601, `method not found: ${method}`);
}

// 供自检脚本直接调用
export { callTool, dispatch, TOOLS };

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let pending = 0;
  let ended = false;
  const maybeExit = () => {
    if (ended && pending === 0) process.exit(0);
  };
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      pending++;
      dispatch(msg)
        .then((resp) => {
          if (resp) process.stdout.write(`${JSON.stringify(resp)}\n`);
        })
        .catch((e) => console.error('[r-lawdesk] dispatch:', e?.stack || e))
        .finally(() => {
          pending--;
          maybeExit();
        });
    }
  });
  process.stdin.on('end', () => {
    ended = true;
    maybeExit();
  });
  process.on('uncaughtException', (e) => console.error('[r-lawdesk] uncaught:', e?.stack || e));
  process.on('unhandledRejection', (e) => console.error('[r-lawdesk] unhandled:', e?.stack || e));
}

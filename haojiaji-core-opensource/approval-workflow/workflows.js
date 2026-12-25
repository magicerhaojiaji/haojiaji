'use strict';
/**
 * ledger/workflows.js —— 工作流定义：预置四条 + 用户自建的自定义工作流
 *
 * 口径（用户 2026-12-12 定，2026-12-13 扩充自定义工作流）：
 *   1. 所有人都能看工作流是什么、怎么走；
 *   2. 只有超级管理员能改，而且每次改动都要当场输入超级管理员密码（不缓存、不发临时票）；
 *   3. 改的是本地定义（触发、条件、动作、启停），不动历史通知，也不碰原有平台。
 *
 * 两类工作流：
 *   · 预置（custom 不为 true）—— 由系统预置的四条，靠 rule 关联 automations.js 的 RULES，
 *     只能启停，不能改条件，也不能删除（改口径要动代码，避免界面上改出灵异行为）；
 *   · 自定义（custom: true）—— 用户自己新建/复制来的，条件是声明式的 spec，
 *     由 wf_engine.js 解析执行；可以改名、改条件、启停、复制、删除。
 */

const crypto = require('crypto');
const store = require('./store.js');
const WFE = require('./wf_engine.js');

const TYPES = new Set([
  'SetRecordTrigger', 'ChangeRecordTrigger', 'TimerTrigger',
  'IfElseBranch', 'FindRecordAction', 'Loop', 'SendMessageAction', 'WebhookMessageAction', 'SendCardAction',
  'UpdateRecordAction', 'SetRecordAction', 'DelayAction', 'Delay', 'CreateRecordAction', 'Unknown',
]);

const LIMITS = {
  name: 40, note: 500, title: 80, summary: 400, nodes: 30, params: 2000,
  conditions: 8,      // 条件组最多 8 条
  actions: 8,         // 动作最多 8 个
  nested: 4,          // 条件判断里的「就执行 / 否则执行」各最多 4 个动作
  notEmpty: 5,        // 添加新记录时：最多挑 5 个"不为空"的字段
  formula: 500,       // 公式最多 500 字符
  value: 200,         // 阈值 / 状态值 / 标记值
  text: 400,          // 站内提醒正文
  delay: 3600,        // 延迟秒数上限
};

/* spec 的词表直接取自执行层，前后端与校验不会各说各话 */
const SPEC_TRIGGERS = WFE.ALL_TRIGGER_KEYS;      // 6 个新写法 + field/status/formula 兼容别名
const SPEC_PRIMARY_TRIGGERS = WFE.TRIGGERS.map((x) => x.k);
const SPEC_OPS = WFE.OPS.map((x) => x.k);
const SPEC_ACTIONS = WFE.ACTION_KEYS;

const err = (code, message, status = 400) => {
  const e = new Error(message);
  e.code = code;
  e.status = status;
  return e;
};

function read() {
  const doc = store.readJson(store.P.workflows, null);
  if (!doc || !Array.isArray(doc.items)) {
    return { version: 1, importedAt: null, source: null, items: [] };
  }
  return doc;
}

/** 列表：不带 params 明细，避免一次下发太多；自定义工作流只给摘要 */
function list() {
  const doc = read();
  return {
    total: doc.items.length,
    importedAt: doc.importedAt,
    items: doc.items.map((w) => ({
      id: w.id,
      name: w.name,
      enabled: !!w.enabled,
      trigger: w.trigger,
      note: w.note || '',
      nodeCount: Array.isArray(w.nodes) ? w.nodes.length : 0,
      rule: w.rule || null,
      custom: !!w.custom,
      specSummary: summaryOf(w),
      updatedAt: w.updatedAt || null,
      updatedBy: w.updatedBy || null,
    })),
  };
}

/** 列表用的摘要：条件的条数与动作的类型，够画"3 个条件 · 2 个动作" */
function summaryOf(w) {
  if (!w.custom || !w.spec) return null;
  const s = w.spec;
  return {
    triggerType: (s.trigger && s.trigger.type) || '',
    conjunction: s.conjunction === 'or' ? 'or' : 'and',
    conditionCount: Array.isArray(s.conditions) ? s.conditions.length : 0,
    actionCount: Array.isArray(s.actions) ? s.actions.length : 0,
    actionTypes: (Array.isArray(s.actions) ? s.actions : []).map((a) => a.type),
  };
}

function get(id) {
  const doc = read();
  const w = doc.items.find((x) => x.id === id);
  if (!w) throw err('E_NOT_FOUND', '工作流不存在', 404);
  return w;
}

function clampStr(v, n, fallback = '') {
  if (v == null) return fallback;
  return String(v).slice(0, n);
}

function normalizeNode(raw, i) {
  if (!raw || typeof raw !== 'object') throw err('E_BAD_NODE', `第 ${i + 1} 个节点格式不对`);
  const type = String(raw.type || 'Unknown');
  if (!TYPES.has(type)) throw err('E_BAD_NODE', `第 ${i + 1} 个节点类型不认识：${type}`);
  const title = clampStr(raw.title, LIMITS.title).trim();
  if (!title) throw err('E_BAD_NODE', `第 ${i + 1} 个节点缺标题`);
  let params = raw.params;
  if (params != null && typeof params !== 'object') throw err('E_BAD_NODE', `第 ${i + 1} 个节点参数必须是对象`);
  if (params && JSON.stringify(params).length > LIMITS.params) throw err('E_BAD_NODE', `第 ${i + 1} 个节点参数太长`);
  const link = (v) => (v == null || v === '' ? null : clampStr(v, 40));
  return {
    id: clampStr(raw.id, 40) || `n${i + 1}`,
    type,
    typeLabel: clampStr(raw.typeLabel, 20) || type,
    title,
    summary: clampStr(raw.summary, LIMITS.summary),
    params: params || {},
    next: link(raw.next),
    yes: link(raw.yes), // 条件分支：满足时走哪
    no: link(raw.no), // 条件分支：不满足时走哪
    body: link(raw.body), // 循环：循环体入口
  };
}

/* =====================================================================
   一、自定义工作流的 spec 校验
   ===================================================================== */

/** 结构清单只用来查错（表名/字段名写错时早报），拿不到就跳过存在性校验 */
function loadSchemaSafe() {
  try {
    const sch = require('./tables.js').loadSchema();
    return sch && Array.isArray(sch.tables) ? sch : null;
  } catch {
    return null;
  }
}

function indexOf(schema) {
  if (!schema) return null;
  const map = new Map();
  for (const t of schema.tables) map.set(t.name, t);
  return map;
}

function checkTable(idx, name, label) {
  if (!idx) return;
  if (!idx.has(name)) throw err('E_BAD_TABLE', `${label}：本地没有这张表「${name}」`);
}

function checkField(idx, tableName, fieldName, label) {
  if (!idx || !tableName || !fieldName) return;
  const t = idx.get(tableName);
  if (!t) return;
  if (!(t.fields || []).some((f) => f.name === fieldName)) {
    throw err('E_BAD_FIELD', `${label}：表「${tableName}」没有字段「${fieldName}」`);
  }
}

const isNumericText = (v) => {
  const s = String(v == null ? '' : v).trim().replace(/,/g, '');
  return s !== '' && Number.isFinite(Number(s));
};

/** 字段的原始类型（number / datetime / formula …），拿不到结构清单时返回 '' */
function rawTypeOf(schema, tableName, fieldName) {
  if (!schema || !tableName || !fieldName) return '';
  const t = schema.tables.find((x) => x.name === tableName);
  const f = t && (t.fields || []).find((x) => x.name === fieldName);
  return f ? f.rawType : '';
}

/** 解析并校验公式；失败时转成带中文前缀的业务错误 */
function checkFormula(text) {
  const formula = String(text == null ? '' : text);
  if (!formula.trim()) throw err('E_BAD_FORMULA', '公式不能为空');
  if (formula.length > LIMITS.formula) throw err('E_BAD_FORMULA', `公式最多 ${LIMITS.formula} 个字符`);
  try {
    WFE.parseFormula(formula);
  } catch (e) {
    throw err('E_BAD_FORMULA', `公式写法有问题：${e.message}`);
  }
  return formula;
}

/** 字段 + 运算符 + 值：触发器与条件组共用同一条校验口径 */
function checkCompared(src, idx, schema, table, label, { forceEq = false, allowEmptyField = false, kindOf = 'trigger' } = {}) {
  const field = clampStr(src.field, 60).trim();
  if (!field && !allowEmptyField) {
    throw err(kindOf === 'condition' ? 'E_BAD_CONDITIONS' : 'E_BAD_TRIGGER', `${label}缺字段`);
  }
  if (field) checkField(idx, table, field, label);
  const op = forceEq ? 'eq' : String(src.op || 'eq');
  if (!SPEC_OPS.includes(op)) throw err('E_BAD_TRIGGER', `${label}的运算符不认识：${op}`);
  if (forceEq && src.op && src.op !== 'eq') throw err('E_BAD_TRIGGER', `${label}只支持「等于」`);
  let value = clampStr(src.value, LIMITS.value).trim();
  if (op === 'empty' || op === 'notempty') {
    value = '';
  } else {
    if (!value) throw err('E_BAD_TRIGGER', `${label}缺比较值`);
    if (['gt', 'lt', 'gte', 'lte'].includes(op) && field) {
      const kind = WFE.fieldKind({ schema }, table, field);
      if (kind === 'number' && !isNumericText(value)) {
        throw err('E_BAD_TRIGGER', `${label}：「${field}」是数值字段，比较值要写数字`);
      }
    }
  }
  return { field, op, value };
}

/**
 * 触发器校验。六类对齐标准枚举；field / status / formula 是旧写法的兼容别名，
 * 落盘时保留原 type（旧数据不迁移），运行时等价到新的一类。
 */
function normalizeTrigger(raw, idx, schema) {
  const t = raw;
  if (!t || typeof t !== 'object') throw err('E_BAD_TRIGGER', '触发器格式不对');
  const type = String(t.type || '');
  if (!SPEC_TRIGGERS.includes(type)) throw err('E_BAD_TRIGGER', `不认识的触发方式：${type || '（空）'}`);
  const table = clampStr(t.table, 80).trim();
  if (!table) throw err('E_BAD_TRIGGER', '请选择要检查的数据表');
  checkTable(idx, table, '触发器');

  const out = { type, table };
  const kind = WFE.TRIGGER_ALIASES[type] || type;

  /* 1) 添加新记录时：挑几个"必须不为空"的字段，再要求记录是当天新增的 */
  if (kind === 'add') {
    if (!WFE.createdFieldOf({ schema }, table)) {
      throw err('E_BAD_TRIGGER', `表「${table}」没有发起时间/创建时间字段，判断不了"新增"`);
    }
    const list = (Array.isArray(t.notEmpty) ? t.notEmpty : [])
      .map((f) => clampStr(f, 60).trim()).filter(Boolean).slice(0, LIMITS.notEmpty);
    for (const f of list) checkField(idx, table, f, '「不为空」的字段');
    if (!list.length) throw err('E_BAD_TRIGGER', '请至少选一个「不为空」的字段，避免空白记录误触发');
    out.notEmpty = list;
    return out;
  }

  /* 2) 修改记录时（旧写法 field 同义） */
  if (kind === 'update') {
    const c = checkCompared(t, idx, schema, table, '触发条件');
    out.field = c.field;
    out.op = c.op;
    out.value = c.value;
    return out;
  }

  /* 3) 新增或修改满足条件（旧写法 status / formula 同义） */
  if (kind === 'change') {
    if (type === 'status') {
      const c = checkCompared(t, idx, schema, table, '状态值', { forceEq: true, allowEmptyField: true });
      out.field = c.field;
      out.op = 'eq';
      out.value = c.value;
      return out;
    }
    if (type === 'formula' || (t.formula != null && String(t.formula).trim())) {
      out.formula = checkFormula(t.formula);
      return out;
    }
    return out;
  }

  /* 4) 到达记录中的时间：必须选一个日期/时间字段 */
  if (kind === 'time') {
    const field = clampStr(t.field, 60).trim();
    if (!field) throw err('E_BAD_TRIGGER', '请选择记录里的日期/时间字段');
    checkField(idx, table, field, '时间字段');
    const raw = rawTypeOf(schema, table, field);
    if (raw && raw !== 'datetime') throw err('E_BAD_TRIGGER', `「${field}」不是日期/时间字段`);
    out.field = field;
    return out;
  }

  /* 5) 定时触发 */
  if (kind === 'schedule') {
    const time = clampStr(t.time, 5).trim();
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw err('E_BAD_TRIGGER', '定时时间要写成 06:30 这种形式');
    out.time = time;
    return out;
  }

  /* 6) 点击按钮时：只在详情页手动跑，不需要额外参数 */
  return out;
}

function normalizeCondition(raw, i, idx, schema, table) {
  if (!raw || typeof raw !== 'object') throw err('E_BAD_CONDITIONS', `第 ${i + 1} 个条件格式不对`);
  const field = clampStr(raw.field, 60).trim();
  if (!field) throw err('E_BAD_CONDITIONS', `第 ${i + 1} 个条件缺字段`);
  checkField(idx, table, field, `第 ${i + 1} 个条件的字段`);
  const op = String(raw.op || 'eq');
  if (!SPEC_OPS.includes(op)) throw err('E_BAD_CONDITIONS', `第 ${i + 1} 个条件的运算符不认识：${op}`);
  const value = clampStr(raw.value, LIMITS.value).trim();
  if (!['empty', 'notempty'].includes(op)) {
    if (!value) throw err('E_BAD_CONDITIONS', `第 ${i + 1} 个条件缺比较值`);
    if (['gt', 'lt', 'gte', 'lte'].includes(op)) {
      const kind = WFE.fieldKind({ schema }, table, field);
      if (kind === 'number' && !isNumericText(value)) {
        throw err('E_BAD_CONDITIONS', `第 ${i + 1} 个条件：「${field}」是数值字段，比较值要写数字`);
      }
    }
  }
  return { field, op, value: ['empty', 'notempty'].includes(op) ? '' : value };
}

function normalizeConditions(raw, idx, schema, table) {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw err('E_BAD_CONDITIONS', '条件组格式不对');
  if (raw.length > LIMITS.conditions) throw err('E_BAD_CONDITIONS', `条件最多 ${LIMITS.conditions} 条`);
  return raw.map((c, i) => normalizeCondition(c, i, idx, schema, table));
}

/** 条件判断里的子动作：只允许一层，不允许再嵌套 if */
function normalizeNested(raw, i, side) {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw err('E_BAD_ACTIONS', `第 ${i + 1} 个条件判断的「${side}」不是动作数组`);
  if (raw.length > LIMITS.nested) throw err('E_BAD_ACTIONS', `第 ${i + 1} 个条件判断的「${side}」最多 ${LIMITS.nested} 个动作`);
  return raw.map((a, k) => {
    if (a && a.type === 'if') throw err('E_BAD_ACTIONS', `第 ${i + 1} 个条件判断的「${side}」里不能再套条件判断`);
    return normalizeAction(a, k);
  });
}

function normalizeAction(raw, i) {
  if (!raw || typeof raw !== 'object') throw err('E_BAD_ACTIONS', `第 ${i + 1} 个动作格式不对`);
  const type = String(raw.type || '');
  if (!SPEC_ACTIONS.includes(type)) throw err('E_BAD_ACTIONS', `第 ${i + 1} 个动作类型不认识：${type || '（空）'}`);
  if (type === 'notice') {
    const text = clampStr(raw.text, LIMITS.text).trim();
    if (!text) throw err('E_BAD_ACTIONS', `第 ${i + 1} 个站内提醒缺正文`);
    const level = WFE.LEVELS.includes(raw.level) ? raw.level : 'info';
    const action = {
      type, level, text,
      title: clampStr(raw.title || '', LIMITS.name).trim(),
      suggest: clampStr(raw.suggest || '', LIMITS.value).trim(),
      personField: clampStr(raw.personField || '', 40).trim(),
    };
    return action;
  }
  if (type === 'mark') {
    const field = clampStr(raw.field, 40).trim();
    if (!field) throw err('E_BAD_ACTIONS', `第 ${i + 1} 个标记动作缺字段名`);
    return { type, field, value: clampStr(raw.value || '', LIMITS.value) };
  }
  if (type === 'message') {
    const text = clampStr(raw.text, LIMITS.text).trim();
    if (!text) throw err('E_BAD_ACTIONS', `第 ${i + 1} 个外部消息缺正文`);
    return { type, title: clampStr(raw.title || '', LIMITS.name).trim(), text };
  }
  if (type === 'delay') {
    const seconds = Math.max(1, Math.min(LIMITS.delay, Number(raw.seconds) || 60));
    return { type, seconds };
  }
  if (type === 'if') {
    const field = clampStr(raw.field, 60).trim();
    if (!field) throw err('E_BAD_ACTIONS', `第 ${i + 1} 个条件判断缺判断字段`);
    const op = String(raw.op || 'eq');
    if (!SPEC_OPS.includes(op)) throw err('E_BAD_ACTIONS', `第 ${i + 1} 个条件判断的运算符不认识：${op}`);
    const value = ['empty', 'notempty'].includes(op) ? '' : clampStr(raw.value, LIMITS.value).trim();
    if (!['empty', 'notempty'].includes(op) && !value) throw err('E_BAD_ACTIONS', `第 ${i + 1} 个条件判断缺比较值`);
    const thenList = normalizeNested(raw.then, i, '就执行');
    const elseList = normalizeNested(raw.else, i, '否则执行');
    return { type, field, op, value, then: thenList, else: elseList };
  }
  return { type }; // record
}

function normalizeActions(raw) {
  if (!Array.isArray(raw) || !raw.length) throw err('E_BAD_ACTIONS', '至少要有一个动作');
  if (raw.length > LIMITS.actions) throw err('E_BAD_ACTIONS', `动作最多 ${LIMITS.actions} 个`);
  return raw.map((a, i) => normalizeAction(a, i));
}

/** 校验并规范化一份 spec；返回的一定是可直接执行的形状 */
function validateSpec(raw) {
  if (!raw || typeof raw !== 'object') throw err('E_BAD_SPEC', '工作流定义格式不对');
  const schema = loadSchemaSafe();
  const idx = indexOf(schema);
  const trigger = normalizeTrigger(raw.trigger, idx, schema);
  const conditions = normalizeConditions(raw.conditions, idx, schema, trigger.table);
  const conjunction = raw.conjunction === 'or' ? 'or' : 'and';
  const actions = normalizeActions(raw.actions);
  /* 「新增或修改满足条件」的判定完全靠条件组，空条件等于"整表命中"，必须拦住 */
  if (trigger.type === 'change' && !trigger.formula && !conditions.length) {
    throw err('E_BAD_CONDITIONS', '「新增或修改满足条件」至少要有一条条件');
  }
  return { trigger, conjunction, conditions, actions };
}

/* =====================================================================
   二、把 spec 翻译成人话（列表与详情都用同一份摘要）
   ===================================================================== */

const OP_LABEL = new Map(WFE.OPS.map((x) => [x.k, x.label]));

function describeTrigger(spec) {
  const t = spec.trigger;
  const table = t.table || '';
  const kind = WFE.TRIGGER_ALIASES[t.type] || t.type;

  if (kind === 'add') {
    const need = (t.notEmpty || []).map((f) => `「${f}」`).join('、');
    return `当「${table}」新增记录，且${need || '任一字段'}不为空时`;
  }
  if (kind === 'update') {
    if (!t.field) return `当「${table}」有记录被修改时`;
    if (t.op === 'empty') return `「${table}」的「${t.field}」为空时`;
    if (t.op === 'notempty') return `「${table}」的「${t.field}」不为空时`;
    return `「${table}」的「${t.field}」${OP_LABEL.get(t.op) || t.op}「${t.value}」时`;
  }
  if (kind === 'change') {
    if (t.type === 'status') return `「${table}」的「${t.field || '状态'}」变为「${t.value}」时`;
    if (t.formula) {
      const f = String(t.formula);
      return `「${table}」里公式命中时：${f.length > 34 ? f.slice(0, 34) + '…' : f}`;
    }
    return `「${table}」的记录满足条件时`;
  }
  if (kind === 'time') {
    return `到了「${table}」的「${t.field}」当天时`;
  }
  if (kind === 'schedule') {
    return `每天 ${t.time} 检查一遍「${table}」`;
  }
  if (kind === 'button') {
    return `在详情页点「立即运行」时（「${table}」）`;
  }
  return `「${table}」满足条件时`;
}

const LEGACY_TYPE = {
  add: 'AddRecordTrigger',
  update: 'SetRecordTrigger',
  change: 'ChangeRecordTrigger',
  time: 'ReminderTrigger',
  schedule: 'TimerTrigger',
  button: 'ButtonTrigger',
  // 旧写法
  field: 'SetRecordTrigger',
  status: 'ChangeRecordTrigger',
  formula: 'ChangeRecordTrigger',
};

/** 旧字段 trigger{type,text,table,schedule} 继续保持可用：列表、旧页面、导出都读它 */
function triggerSummary(spec) {
  const t = spec.trigger;
  const kind = WFE.TRIGGER_ALIASES[t.type] || t.type;
  return {
    type: LEGACY_TYPE[t.type] || 'SetRecordTrigger',
    text: describeTrigger(spec),
    table: t.table || '',
    schedule: kind === 'schedule' ? t.time : '',
  };
}

/**
 * 复制一条预置工作流时用的初始条件（声明式，写死在这里）。
 * 只能做到"和原规则同口径"，但原规则里的合并/分档等细节无法表达，
 * 所以复制出来默认停用，由用户确认后再启用。
 */
const SEED_SPECS = {
  'prepaid.over': {
    trigger: { type: 'field', table: '家庭备用金预支申请2026', field: '超额提醒判定', op: 'gt', value: '0' },
    actions: [{
      type: 'notice', level: 'warn', title: '预支核销超额',
      text: '预支 {申请预支金额} 元，未核销 {未核销金额} 元，已超额',
      suggest: '核对票据核销金额，超出部分需补票或作废重报',
    }],
  },
  'prepaid.abnormal': {
    trigger: { type: 'field', table: '家庭专项支出2026', field: '核销检查状态', op: 'notempty' },
    conjunction: 'and',
    conditions: [
      { field: '核销检查状态', op: 'ne', value: '正常' },
      { field: '核销检查状态', op: 'ne', value: '非预支' },
    ],
    actions: [{
      type: 'notice', level: 'warn', title: '预支超额与异常',
      text: '核销检查状态：{核销检查状态}',
      suggest: '按提示核对关联预支单与支出金额',
    }],
  },
  'prepaid.loanDate': {
    trigger: { type: 'status', table: '家庭备用金预支申请2026', field: '申请状态', op: 'eq', value: '已通过' },
    conditions: [{ field: '放款日期', op: 'empty', value: '' }],
    actions: [{
      type: 'notice', level: 'info', title: '审批通过未记放款日',
      text: '预支已通过，但放款日期还空着',
      suggest: '补记放款日期，年度归属与核销进度都依赖它',
    }],
  },
  'prepaid.receiptDeadline': {
    trigger: { type: 'field', table: '家庭备用金预支申请2026', field: '是否该提醒', op: 'eq', value: '是' },
    actions: [{
      type: 'notice', level: 'warn', title: '补票期限提醒',
      text: '期限提示：{期限提示}，超期 {超期天数} 天',
      suggest: '补齐票据并核销，超期会影响年度支出口径',
    }],
  },
};

function seedSpecOf(src) {
  const seed = (src.rule && SEED_SPECS[src.rule]) || null;
  if (seed) return validateSpec(JSON.parse(JSON.stringify(seed)));
  // 兜底：没有种子条件的预置工作流，至少给一个当天定时检查，让用户自己补条件
  const table = (src.trigger && src.trigger.table) || '';
  if (!table) throw err('E_NO_SEED', '这条预置工作流没有可复制的数据表，请直接新建工作流');
  return validateSpec({ trigger: { type: 'schedule', table, time: '06:30' }, actions: [{ type: 'notice', text: `${src.name} 命中`, level: 'info' }] });
}

/* =====================================================================
   三、改动：保存 / 启停 / 新建 / 删除 / 复制
   ===================================================================== */

/**
 * 超级管理员门槛：角色 + 当场验密码，两个条件缺一不可。
 * verify 是外部注入的密码校验函数 (person, password) => boolean，由调用方接 auth.js。
 */
function gate({ person, password, verify, role }) {
  if (role !== 'super') throw err('E_FORBIDDEN', '只有超级管理员能改工作流', 403);
  if (typeof verify !== 'function') throw err('E_NO_VERIFIER', '服务端未接入密码校验', 500);
  if (!password) throw err('E_NEED_PASSWORD', '请输入超级管理员密码', 401);
  if (!verify(person, password)) throw err('E_BAD_PASSWORD', '密码不正确', 401);
}

/** 校验并合并一次修改；不允许改 id 与来源 */
function applyPatch(w, patch) {
  const p = patch || {};
  const next = { ...w };
  if (p.name != null) {
    const rawName = String(p.name);
    if (rawName.trim().length > LIMITS.name) throw err('E_BAD_NAME', `名称最多 ${LIMITS.name} 个字`);
    const name = clampStr(rawName, LIMITS.name).trim();
    if (!name) throw err('E_BAD_NAME', '名称不能为空');
    next.name = name;
  }
  if (p.note != null) next.note = clampStr(p.note, LIMITS.note);
  if (p.enabled != null) next.enabled = !!p.enabled;
  if (p.trigger != null) {
    if (typeof p.trigger !== 'object') throw err('E_BAD_TRIGGER', '触发器格式不对');
    next.trigger = {
      type: clampStr(p.trigger.type, 30, w.trigger && w.trigger.type) || 'SetRecordTrigger',
      text: clampStr(p.trigger.text, 120, ''),
      table: clampStr(p.trigger.table, 60, ''),
      schedule: clampStr(p.trigger.schedule, 40, ''),
    };
  }
  if (p.spec != null) {
    if (!w.custom) throw err('E_PRESET_PROTECTED', '预置工作流不能改条件，请先「复制」成自定义工作流再改', 403);
    next.spec = validateSpec(p.spec);
    next.trigger = triggerSummary(next.spec); // 摘要与条件永远同源
  }
  if (p.nodes != null) {
    if (!Array.isArray(p.nodes)) throw err('E_BAD_NODES', '节点必须是数组');
    if (p.nodes.length > LIMITS.nodes) throw err('E_BAD_NODES', `节点最多 ${LIMITS.nodes} 个`);
    next.nodes = p.nodes.map(normalizeNode);
    const ids = new Set();
    for (const n of next.nodes) {
      if (ids.has(n.id)) throw err('E_BAD_NODES', `节点 id 重复：${n.id}`);
      ids.add(n.id);
    }
    // 出口指向不存在的节点就清空，别把流程画断
    for (const n of next.nodes) {
      for (const k of ['next', 'yes', 'no', 'body']) {
        if (n[k] && !ids.has(n[k])) n[k] = null;
      }
    }
  }
  return next;
}

function save({ id, patch, person, password, verify, role }) {
  gate({ person, password, verify, role });

  const doc = read();
  const i = doc.items.findIndex((x) => x.id === id);
  if (i < 0) throw err('E_NOT_FOUND', '工作流不存在', 404);
  const before = doc.items[i];
  const after = applyPatch(before, patch);
  after.updatedAt = new Date().toISOString();
  after.updatedBy = person || 'super';
  doc.items[i] = after;
  store.writeJson(store.P.workflows, doc);
  store.appendAudit({
    actor: person || 'super',
    action: 'workflow.save',
    target: id,
    result: 'ok',
    note: [before.name !== after.name ? `改名 ${before.name} → ${after.name}` : '',
      before.enabled !== after.enabled ? (after.enabled ? '启用' : '停用') : '',
      JSON.stringify(before.nodes || []) !== JSON.stringify(after.nodes || []) ? '节点有改动' : '',
      JSON.stringify(before.spec || null) !== JSON.stringify(after.spec || null) ? '条件或动作有改动' : '']
      .filter(Boolean).join('；') || '无实质变化',
  });
  return after;
}

function toggle({ id, enabled, person, password, verify, role }) {
  return save({ id, patch: { enabled }, person, password, verify, role });
}

function newId(exists) {
  for (let i = 0; i < 20; i++) {
    const id = 'wf' + crypto.randomBytes(8).toString('hex').slice(0, 12);
    if (!exists.has(id)) return id;
  }
  throw err('E_ID_CONFLICT', '生成工作流编号失败，请重试', 500);
}

/** 新建自定义工作流 */
function create({ patch, person, password, verify, role }) {
  gate({ person, password, verify, role });
  const p = patch || {};
  if (String(p.name == null ? '' : p.name).trim().length > LIMITS.name) {
    throw err('E_BAD_NAME', `名称最多 ${LIMITS.name} 个字`);
  }
  const name = clampStr(p.name, LIMITS.name).trim();
  if (!name) throw err('E_BAD_NAME', '名称不能为空');
  const spec = validateSpec(p.spec);

  const doc = read();
  const id = newId(new Set(doc.items.map((x) => x.id)));
  const now = new Date().toISOString();
  const item = {
    id,
    name,
    enabled: p.enabled !== false, // 新建默认启用（前端可以传 false 先存草稿）
    trigger: triggerSummary(spec),
    note: clampStr(p.note, LIMITS.note),
    nodes: [],
    rule: null,
    custom: true,
    spec,
    updatedAt: now,
    updatedBy: person || 'super',
  };
  doc.items.push(item);
  store.writeJson(store.P.workflows, doc);
  store.appendAudit({ actor: person || 'super', action: 'workflow.create', target: id, result: 'ok', note: name });
  return item;
}

/** 删除自定义工作流；预置的一律拒绝（只能停用） */
function remove({ id, person, password, verify, role }) {
  gate({ person, password, verify, role });
  const doc = read();
  const i = doc.items.findIndex((x) => x.id === id);
  if (i < 0) throw err('E_NOT_FOUND', '工作流不存在', 404);
  const before = doc.items[i];
  if (!before.custom) throw err('E_PRESET_PROTECTED', '预置工作流不能删除，只能停用', 403);
  doc.items.splice(i, 1);
  store.writeJson(store.P.workflows, doc);
  store.appendAudit({ actor: person || 'super', action: 'workflow.delete', target: id, result: 'ok', note: before.name });
  return { id, name: before.name };
}

/** 复制：预置也能复制，复制出来的一定是可编辑的自定义工作流，默认停用 */
function clone({ id, person, password, verify, role, name }) {
  gate({ person, password, verify, role });
  const doc = read();
  const src = doc.items.find((x) => x.id === id);
  if (!src) throw err('E_NOT_FOUND', '工作流不存在', 404);

  const spec = src.custom && src.spec
    ? validateSpec(JSON.parse(JSON.stringify(src.spec)))
    : seedSpecOf(src);
  const wanted = clampStr(name || `${src.name} 副本`, LIMITS.name).trim() || `${src.name} 副本`;

  const newItem = {
    id: newId(new Set(doc.items.map((x) => x.id))),
    name: wanted,
    enabled: false,
    trigger: triggerSummary(spec),
    note: src.note || '',
    nodes: [],
    rule: null,
    custom: true,
    spec,
    updatedAt: new Date().toISOString(),
    updatedBy: person || 'super',
  };
  doc.items.push(newItem);
  store.writeJson(store.P.workflows, doc);
  store.appendAudit({
    actor: person || 'super', action: 'workflow.clone', target: newItem.id, result: 'ok',
    note: `从「${src.name}」复制`,
  });
  return newItem;
}

module.exports = {
  TYPES, LIMITS, SPEC_TRIGGERS, SPEC_PRIMARY_TRIGGERS, SPEC_OPS, SPEC_ACTIONS, SEED_SPECS,
  read, list, get, save, toggle, applyPatch,
  validateSpec, describeTrigger, triggerSummary, summaryOf,
  create, remove, clone,
};

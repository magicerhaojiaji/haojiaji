'use strict';
/**
 * ledger/wf_engine.js —— 自定义工作流的表达式、触发判定与动作执行
 *
 * 与其它两层的分工：
 *   workflows.js  只管"定义长什么样"（校验、增删改查、落盘）；
 *   automations.js 管预置的四条规则与站内通知的落盘（deliver）；
 *   本文件管"自定义工作流真的跑起来"：按 spec 判命中、按顺序执行动作。
 *
 * 2026-12-14 与多维表格对齐（用户给的官方枚举）：
 *   触发器：AddRecordTrigger 添加新记录时 / SetRecordTrigger 修改记录时 /
 *           ChangeRecordTrigger 新增或修改满足条件 / ReminderTrigger 到达记录中的时间 /
 *           TimerTrigger 定时触发 / ButtonTrigger 点击按钮时。
 *           接收消息入站类触发器：本地没有消息入站通道，不实现，也不假装能用。
 *   动作：  发送消息 / 发送外部消息（走本机已有的 webhook 通道）/ 更新记录（本地标记）/
 *           条件判断（If-Else）/ 延迟 / 写入执行记录。
 *           查找记录、新增记录、发送邮件、AI 生成文本没有真实数据源或通道，不实现。
 *
 * 三条硬约束（2026-12-13 定，仍然有效）：
 *   1. 公式必须自己解析，禁止 eval / new Function —— 表达式来自网页输入，等同外部输入；
 *   2. 缺失字段一律"不命中"，不抛异常 —— 原有平台字段改名不该让整个扫描挂掉；
 *   3. 动作要真落盘：站内提醒进 notices.json，标记进 workflow-marks.json，
 *      执行记录进 workflow-runs.json；后两个都是加密 JSON，与账本同一套密钥。
 *
 * 去重口径：同一条工作流 + 同一个对象 + 同一天只处理一次。
 *   通知 key = wf:<id>|<对象>|<日期>；标记按 工作流+对象+字段+日期；
 *   运行日志按 工作流+日期 一天一条（手动运行每次另记一条）。
 */

const fs = require('fs');
const path = require('path');
const dns = require('dns');
const net = require('net');
const crypto = require('crypto');
const store = require('./store.js');
const tables = require('./tables.js');
/* 出站 https 的公共守卫（和 server.js 的 Webhook 用同一份规则） */
const NET_GUARD = require('./net_guard.js');
/* 隐私落地：敏感列口径与账本出口共用 perm.js（银行卡 / 收款账户 / 收款账户N / 收款码） */
const perm = require('./perm.js');

/* 两个运行时产物放在账本目录里：FAM_LEDGER_DIR 指到临时目录时自动隔离，
   结构与 notices.json 一致，都是 {version:1, items:[...]}。
   多家庭（family-auth 最小路径适配）：这几个路径原先在 require 时固定；现在每次按当前上下文解析——
   账本目录 → store.P.base（家庭 ctx 下是 <ctx.dir>/ledger），webhooks → 家庭 ctx 的 <ctx.dir>/webhooks.json，
   无 ctx 时仍为旧 data/webhooks.json。导出名保持（动态 getter），旧单测 WFE.RUNS_FILE 等用法不变。 */
function marksFile() { return path.join(store.P.base, 'workflow-marks.json'); }
function runsFile() { return path.join(store.P.base, 'workflow-runs.json'); }
function webhooksFile() {
  const AUTH = require('../auth.js');
  const fam = typeof AUTH.currentFamily === 'function' ? AUTH.currentFamily() : null;
  return fam ? path.join(fam.dir, 'webhooks.json') : path.join(store.ROOT, 'data', 'webhooks.json');
}
const MARKS_MAX = 2000;
const RUNS_MAX = 500;
const FORMULA_MAX = 500;
const EVENTS_MAX = 200; // 单条工作流一次扫描最多处理多少行，兜住"条件写漏"的爆炸
const TARGETS_KEPT = 20; // 一条运行记录里最多留多少个对象明细

/* ---------------- 词表：直接照抄标准枚举，界面文案与之对齐 ---------------- */
const TRIGGERS = [
  {
    k: 'add', code: 'AddRecordTrigger', label: '添加新记录时',
    desc: '表里出现新记录、且指定的字段不为空时执行（避免空白记录误触发）',
  },
  {
    k: 'update', code: 'SetRecordTrigger', label: '修改记录时',
    desc: '某个字段满足条件时执行，可指定字段、运算符与触发值',
  },
  {
    k: 'change', code: 'ChangeRecordTrigger', label: '新增或修改满足条件',
    desc: '一组成员条件都满足时执行，条件可增删、可与/或组合',
  },
  {
    k: 'time', code: 'ReminderTrigger', label: '到达记录中的时间',
    desc: '到了记录里某个日期/时间当天就执行一次，适合补票期限、还款日',
  },
  {
    k: 'schedule', code: 'TimerTrigger', label: '定时触发',
    desc: '每天固定时间扫一遍整张表，同一天只执行一次',
  },
  {
    k: 'button', code: 'ButtonTrigger', label: '点击按钮时',
    desc: '不自动跑；在详情页点「立即运行」手动执行一次',
  },
];

/** 旧写法继续可跑：字段条件 / 状态变化 / 公式，运行时等价到新的三类 */
const TRIGGER_ALIASES = { field: 'update', status: 'change', formula: 'change' };

const ALL_TRIGGER_KEYS = [...TRIGGERS.map((x) => x.k), ...Object.keys(TRIGGER_ALIASES)];

const OPS = [
  { k: 'eq', label: '等于' },
  { k: 'ne', label: '不等于' },
  { k: 'gt', label: '大于' },
  { k: 'lt', label: '小于' },
  { k: 'gte', label: '大于等于' },
  { k: 'lte', label: '小于等于' },
  { k: 'contains', label: '包含' },
  { k: 'empty', label: '为空' },
  { k: 'notempty', label: '不为空' },
];

const ACTIONS = [
  {
    k: 'notice', code: 'SendMessageAction', label: '发送消息（站内）',
    desc: '写一条站内提醒，出现在「提醒」里',
  },
  {
    k: 'message', code: 'WebhookMessageAction', label: '发送外部消息',
    desc: '按「设置 → Webhook」里已启用的地址推一条 JSON（https + 公网地址校验，不跟随跳转）',
  },
  {
    k: 'mark', code: 'UpdateRecordAction', label: '更新记录（本地标记）',
    desc: '把标记写进本地标记表，不改原单据',
  },
  {
    k: 'if', code: 'IfElseBranch', label: '条件判断',
    desc: '满足条件走「就执行」，否则走「否则执行」，两级内可嵌套其它动作',
  },
  {
    k: 'delay', code: 'DelayAction', label: '延迟',
    desc: '本地没有异步执行器，运行时只记一条「已跳过」，不会阻塞扫描',
  },
  {
    k: 'record', code: '', label: '写入执行记录',
    desc: '在运行日志里留一条（现在每次运行都会记，保留它是为了兼容旧定义）',
  },
];

const ACTION_KEYS = ACTIONS.map((x) => x.k);
const NESTED_ACTION_KEYS = ACTION_KEYS.filter((x) => x !== 'if'); // 只允许一层 if
const LEVELS = ['info', 'warn', 'danger'];

/* 状态触发器与人员字段的兜底顺序：表里没有这些字段就落到「系统」 */
const STATUS_FALLBACK = '申请状态';
const PERSON_FIELDS = ['申请人', '提交人', '报销人', '付款人', '经办人', '借款人', '归还人'];
const TARGET_FIELDS = ['借款编号', '单号', '编号', '物品', '名称'];
const CREATED_FIELDS = ['发起时间', '提交时间', '创建时间'];

function wfError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/* =====================================================================
   一、公式：词法 → 语法树 → 逐行求值
   ===================================================================== */

const ID_START = /[A-Za-z_\u4e00-\u9fa5]/;
const ID_PART = /[A-Za-z0-9_\u4e00-\u9fa5]/;
const TWO_CHAR = ['>=', '<=', '==', '!=', '&&', '||'];
const ONE_CHAR = ['>', '<', '+', '-', '*', '/', '(', ')', '!'];

/**
 * 词法分析。支持：
 *   数字 12 / 12.5  字段名 金额  带括号字段 [总金额（元）]  字符串 '已通过' / "已通过"
 *   + - * / ( )  ! && ||  > >= < <= == !=
 */
function tokenize(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }

    if (c >= '0' && c <= '9' || (c === '.' && src[i + 1] >= '0' && src[i + 1] <= '9')) {
      let j = i;
      let dots = 0;
      while (j < src.length && (src[j] >= '0' && src[j] <= '9' || src[j] === '.')) {
        if (src[j] === '.') { dots++; if (dots > 1) throw wfError('E_FORMULA', `公式里的小数点写多了：第 ${j + 1} 个字符附近`); }
        j++;
      }
      const raw = src.slice(i, j);
      if (!Number.isFinite(Number(raw))) throw wfError('E_FORMULA', `公式里的数字看不懂：${raw}`);
      out.push({ t: 'num', v: Number(raw) });
      i = j;
      continue;
    }

    if (c === '[') {
      const end = src.indexOf(']', i + 1);
      if (end < 0) throw wfError('E_FORMULA', '公式里的 [ 没有配对 ]');
      const name = src.slice(i + 1, end).trim();
      if (!name) throw wfError('E_FORMULA', '公式里有一对空的 []');
      out.push({ t: 'id', v: name });
      i = end + 1;
      continue;
    }

    if (c === '\'' || c === '"') {
      const end = src.indexOf(c, i + 1);
      if (end < 0) throw wfError('E_FORMULA', `公式里的引号没有闭合：第 ${i + 1} 个字符`);
      out.push({ t: 'str', v: src.slice(i + 1, end) });
      i = end + 1;
      continue;
    }

    if (ID_START.test(c)) {
      let j = i + 1;
      while (j < src.length && ID_PART.test(src[j])) j++;
      out.push({ t: 'id', v: src.slice(i, j) });
      i = j;
      continue;
    }

    const two = src.slice(i, i + 2);
    if (TWO_CHAR.includes(two)) { out.push({ t: 'op', v: two }); i += 2; continue; }
    if (ONE_CHAR.includes(c)) { out.push({ t: 'op', v: c }); i++; continue; }
    throw wfError('E_FORMULA', `公式第 ${i + 1} 个字符「${c}」无法识别`);
  }
  if (!out.length) throw wfError('E_FORMULA', '公式不能为空');
  return out;
}

/**
 * 递归下降：or → and → 比较 → 加减 → 乘除 → 一元 → 基本项
 * 比较运算不连写（a > b > c 一律报错），避免歧义。
 */
function parseFormula(src) {
  const text = String(src == null ? '' : src);
  if (!text.trim()) throw wfError('E_FORMULA', '公式不能为空');
  if (text.length > FORMULA_MAX) throw wfError('E_FORMULA', `公式最多 ${FORMULA_MAX} 个字符`);
  const toks = tokenize(text);
  let i = 0;
  const peek = () => toks[i];
  const isOp = (v) => { const t = peek(); return !!t && t.t === 'op' && t.v === v; };
  const expect = (v) => {
    if (!isOp(v)) {
      const got = peek();
      throw wfError('E_FORMULA', `公式缺少「${v}」${got ? `，却读到「${got.v}」` : '，表达式提前结束了'}`);
    }
    i++;
  };

  function parseOr() {
    let a = parseAnd();
    while (isOp('||')) { i++; a = { n: 'or', a, b: parseAnd() }; }
    return a;
  }
  function parseAnd() {
    let a = parseCmp();
    while (isOp('&&')) { i++; a = { n: 'and', a, b: parseCmp() }; }
    return a;
  }
  function parseCmp() {
    const a = parseAdd();
    const t = peek();
    if (t && t.t === 'op' && ['>', '>=', '<', '<=', '==', '!='].includes(t.v)) {
      i++;
      const b = parseAdd();
      const after = peek();
      if (after && after.t === 'op' && ['>', '>=', '<', '<=', '==', '!='].includes(after.v)) {
        throw wfError('E_FORMULA', '公式里的比较运算不能连着写，请用 && 分开');
      }
      return { n: 'cmp', op: t.v, a, b };
    }
    return a;
  }
  function parseAdd() {
    let a = parseMul();
    while (isOp('+') || isOp('-')) { const op = peek().v; i++; a = { n: 'bin', op, a, b: parseMul() }; }
    return a;
  }
  function parseMul() {
    let a = parseUnary();
    while (isOp('*') || isOp('/')) { const op = peek().v; i++; a = { n: 'bin', op, a, b: parseUnary() }; }
    return a;
  }
  function parseUnary() {
    if (isOp('!')) { i++; return { n: 'un', op: '!', a: parseUnary() }; }
    if (isOp('-')) { i++; return { n: 'un', op: '-', a: parseUnary() }; }
    return parsePrimary();
  }
  function parsePrimary() {
    const t = peek();
    if (!t) throw wfError('E_FORMULA', '公式不完整：末尾缺一个值或字段名');
    if (t.t === 'num') { i++; return { n: 'num', v: t.v }; }
    if (t.t === 'str') { i++; return { n: 'str', v: t.v }; }
    if (t.t === 'id') { i++; return { n: 'id', v: t.v }; }
    if (t.v === '(') {
      i++;
      const a = parseOr();
      expect(')');
      return a;
    }
    throw wfError('E_FORMULA', `公式第 ${i + 1} 个记号「${t.v}」不能出现在这里`);
  }

  const ast = parseOr();
  if (i < toks.length) throw wfError('E_FORMULA', `公式多出一个「${toks[i].v}」，请检查括号是否配对`);
  return ast;
}

/** 取数：缺失字段返回 undefined（后续比较一律不命中） */
function fieldOf(row, name) {
  if (!row) return undefined;
  if (Object.prototype.hasOwnProperty.call(row, name)) return row[name];
  const key = String(name).trim();
  if (Object.prototype.hasOwnProperty.call(row, key)) return row[key];
  return undefined;
}

function toNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string') {
    const s = v.trim().replace(/,/g, '');
    if (!s) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function truthy(v) {
  if (v === undefined || v === null || v === false) return false;
  if (typeof v === 'number') return Number.isFinite(v) && v !== 0;
  if (typeof v === 'string') return v.trim() !== '';
  return true;
}

function cmpValue(op, a, b) {
  // 任何一侧缺失都不命中：这是"字段改名不该炸扫描"的底线
  if (a === undefined || a === null || b === undefined || b === null) return false;
  const x = toNumber(a);
  const y = toNumber(b);
  const numeric = x !== null && y !== null;
  if (op === '==' || op === '!=') {
    const eq = numeric ? x === y : String(a).trim() === String(b).trim();
    return op === '==' ? eq : !eq;
  }
  const left = numeric ? x : String(a).trim();
  const right = numeric ? y : String(b).trim();
  if (op === '>') return left > right;
  if (op === '>=') return left >= right;
  if (op === '<') return left < right;
  if (op === '<=') return left <= right;
  return false;
}

function evalAst(node, row) {
  switch (node.n) {
    case 'num': case 'str': return node.v;
    case 'id': return fieldOf(row, node.v);
    case 'un': {
      const v = evalAst(node.a, row);
      if (node.op === '!') return !truthy(v);
      const n = toNumber(v);
      return n === null ? undefined : -n;
    }
    case 'cmp': return cmpValue(node.op, evalAst(node.a, row), evalAst(node.b, row));
    case 'and': {
      const a = evalAst(node.a, row);
      return truthy(a) ? evalAst(node.b, row) : a;
    }
    case 'or': {
      const a = evalAst(node.a, row);
      return truthy(a) ? a : evalAst(node.b, row);
    }
    case 'bin': {
      const a = toNumber(evalAst(node.a, row));
      const b = toNumber(evalAst(node.b, row));
      if (a === null || b === null) return undefined;
      if (node.op === '+') return a + b;
      if (node.op === '-') return a - b;
      if (node.op === '*') return a * b;
      if (node.op === '/') return b === 0 ? undefined : a / b;
      return undefined;
    }
    default: return undefined;
  }
}

/** 逐行求值：结果为"真"即命中 */
function runFormula(ast, row) {
  return truthy(evalAst(ast, row));
}

/** 供界面展示的示例（保存时用来提示写法） */
const FORMULA_EXAMPLES = [
  '金额 > 1000',
  '申请状态 == \'已通过\' && 票据张数 < 3',
  '[总金额（元）] >= 5000 || 是否该提醒 == \'是\'',
];

/* =====================================================================
   二、字段比较（触发器与条件共用）
   ===================================================================== */

function isEmptyValue(v) {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
}

function sameValue(a, b, kind) {
  if (kind === 'number' || kind === 'auto') {
    const x = toNumber(a);
    const y = toNumber(b);
    if (x !== null && y !== null) return x === y;
    if (kind === 'number') return false;
  }
  if (kind === 'bool') {
    const want = /^(是|true|1|✓|yes|已勾选)$/i.test(String(b == null ? '' : b).trim());
    return truthy(a) === want;
  }
  return String(a).trim() === String(b == null ? '' : b).trim();
}

/**
 * 单字段比较。missing 值只在「为空」时命中；
 * 「不等于」遇到 missing 也判不命中，避免字段还没填就刷屏。
 */
function compareField(a, op, b, kind = 'auto') {
  if (op === 'empty') return isEmptyValue(a);
  if (op === 'notempty') return !isEmptyValue(a);
  if (isEmptyValue(a)) return false;
  if (op === 'eq') return sameValue(a, b, kind);
  if (op === 'ne') return !sameValue(a, b, kind);
  if (op === 'contains') return String(a).includes(String(b == null ? '' : b));
  if (['gt', 'gte', 'lt', 'lte'].includes(op)) {
    const x = toNumber(a);
    const y = toNumber(b);
    const numeric = x !== null && y !== null && kind !== 'text';
    const left = numeric ? x : String(a).trim();
    const right = numeric ? y : String(b == null ? '' : b).trim();
    if (op === 'gt') return left > right;
    if (op === 'gte') return left >= right;
    if (op === 'lt') return left < right;
    if (op === 'lte') return left <= right;
  }
  return false;
}

/** 字段类型 → 比较方式：数值列按数值比，文本列按字符串比，写不清就 auto */
function fieldKind(engine, tableName, fieldName) {
  const sch = (engine && engine.schema) || null;
  if (!sch || !Array.isArray(sch.tables)) return 'auto';
  const t = sch.tables.find((x) => x.name === tableName);
  if (!t) return 'auto';
  const f = (t.fields || []).find((x) => x.name === fieldName);
  if (!f) return 'auto';
  if (['number', 'formula', 'lookup'].includes(f.rawType)) return 'number';
  if (f.rawType === 'checkbox') return 'bool';
  return 'text';
}

function statusFieldOf(engine, tableName) {
  const sch = (engine && engine.schema) || null;
  const t = sch && Array.isArray(sch.tables) ? sch.tables.find((x) => x.name === tableName) : null;
  return (t && t.statusField) || STATUS_FALLBACK;
}

/** 新增判断用的"创建时间"字段：优先 发起时间，退而求其次 提交时间 / 创建时间 */
function createdFieldOf(engine, tableName) {
  const sch = (engine && engine.schema) || null;
  const t = sch && Array.isArray(sch.tables) ? sch.tables.find((x) => x.name === tableName) : null;
  if (!t) return null;
  const names = (t.fields || []).map((f) => f.name);
  return CREATED_FIELDS.find((n) => names.includes(n)) || null;
}

/* =====================================================================
   三、触发器与条件组
   ===================================================================== */

function dayOf(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600e3).toISOString().slice(0, 10);
}

/** 北京时间 HH:MM，定时触发用它比"今天到点没有" */
function shTime(now = new Date()) {
  const d = new Date(now.getTime() + 8 * 3600e3);
  return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
}

function timeReached(now, hhmm) {
  const t = String(hhmm || '').trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) return false;
  return shTime(now) >= t;
}

/** 各种日期写法都吃：ISO、2026-06-10、2026/6/10 10:00 */
function parseDate(v) {
  if (v instanceof Date) return isFinite(v.getTime()) ? v.getTime() : null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v == null ? '' : v).trim();
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

function sameDayAs(v, now) {
  const t = parseDate(v);
  if (t === null) return false;
  return dayOf(new Date(t)) === dayOf(now);
}

/** 触发器归一：旧的 field/status/formula 等价到新的 update/change */
function triggerKindOf(spec) {
  const t = (spec && spec.trigger) || {};
  return TRIGGER_ALIASES[t.type] || t.type;
}

/** 把 spec.trigger 编译成 (row) => boolean；编译期错误直接抛，调用方按工作流兜住 */
function compileTrigger(spec, engine, { now = new Date(), manual = false } = {}) {
  const t = (spec && spec.trigger) || {};
  const kind = triggerKindOf(spec);
  const table = String(t.table || '');

  if (kind === 'add') {
    const created = createdFieldOf(engine, table);
    const need = (Array.isArray(t.notEmpty) ? t.notEmpty : []).filter(Boolean);
    return (row) => {
      if (created && !sameDayAs(fieldOf(row, created), now)) return false;
      if (!need.length) return true;
      return need.some((f) => !isEmptyValue(fieldOf(row, f)));
    };
  }
  if (kind === 'update') {
    const field = t.field;
    const kindOf = fieldKind(engine, table, field);
    const op = t.op || 'eq';
    return (row) => compareField(fieldOf(row, field), op, t.value, kindOf);
  }
  if (kind === 'change') {
    /* 旧写法「状态变化」：字段等于某个状态 */
    if (t.type === 'status') {
      const field = t.field || statusFieldOf(engine, table);
      return (row) => compareField(fieldOf(row, field), 'eq', t.value, 'text');
    }
    /* 旧写法「公式」：整个触发就是一个表达式 */
    if (t.type === 'formula' || (t.formula && !t.field)) {
      const ast = parseFormula(t.formula);
      return (row) => runFormula(ast, row);
    }
    return () => true; // 条件组负责判定
  }
  if (kind === 'time') {
    const field = t.field;
    return (row) => {
      const raw = fieldOf(row, field);
      const at = parseDate(raw);
      if (at === null) return false;
      if (dayOf(new Date(at)) !== dayOf(now)) return false;
      return now.getTime() >= at;
    };
  }
  if (kind === 'schedule') {
    if (manual) return () => true;
    return () => timeReached(now, t.time);
  }
  if (kind === 'button') {
    return () => !!manual;
  }
  throw wfError('E_BAD_TRIGGER', `不认识的触发方式：${t.type}`);
}

function compileConditions(spec, engine) {
  const table = (spec && spec.trigger && spec.trigger.table) || '';
  const list = (Array.isArray(spec && spec.conditions) ? spec.conditions : [])
    .filter((c) => c && c.field)
    .map((c) => {
      const k = fieldKind(engine, table, c.field);
      return (row) => compareField(fieldOf(row, c.field), c.op, c.value, k);
    });
  if (!list.length) return () => true;
  const all = (spec.conjunction || 'and') !== 'or';
  return (row) => (all ? list.every((f) => f(row)) : list.some((f) => f(row)));
}

/* =====================================================================
   四、动作
   ===================================================================== */

/* ---------------- 隐私：模板 / 通知 / 出站文本的敏感值遮蔽 ---------------- */

const REDACTED = perm.REDACTED; // '[已保护]'
/* 与 perm.isSensitiveField 同一口径：银行卡、收款账户、收款账户N、收款码。
   收款账户在 tuikuan 里是 radio 渠道，但行是跨类型合并后的扁平列，这里统一按最严口径处理。 */
const isSensitiveKey = (k) => perm.isSensitiveField(k);
/* 最终文本兜底时忽略过短的敏感值（如渠道值“微信”“支付宝”），避免误伤正文里的普通词；
   敏感列本身在模板渲染前已整体替换为 [已保护]，不依赖这个长度阈值。 */
const SCRUB_MIN_LEN = 4;

function isPlainObject(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * 生成“只给模板 / 通知 / 出站”用的行副本：
 *   · 敏感键（银行卡 / 收款账户 / 收款账户N / 收款码，任意深度）→ '[已保护]'；
 *   · 递归处理嵌套对象与数组（fields 等，敏感键整列占位），不改入参；
 *   · 丢弃内部 `_` 键（含 _claim 整条单据、_row 等），仅保留 `_serial` 供模板 {单号} 使用。
 * 触发判定、条件组、金额聚合仍用原始 row，这里只作用于输出。
 */
function templateRow(row) {
  if (Array.isArray(row)) return row.map(templateRow);
  if (row instanceof Date) return row;
  if (!isPlainObject(row)) return row;
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (k !== '_serial' && k.startsWith('_')) continue;
    if (isSensitiveKey(k)) { out[k] = REDACTED; continue; }
    out[k] = templateRow(v);
  }
  return out;
}

/** 收集一个值里所有敏感键的原始文本（深层、去重）；只用于出口兜底擦除，绝不对外返回 */
function collectSensitiveValues(value, out = new Set(), seen = new Set()) {
  if (Array.isArray(value)) {
    for (const v of value) collectSensitiveValues(v, out, seen);
    return out;
  }
  if (!value || typeof value !== 'object' || value instanceof Date) return out;
  if (seen.has(value)) return out;
  seen.add(value);
  for (const [k, v] of Object.entries(value)) {
    if (isSensitiveKey(k)) {
      const add = (x) => {
        if (Array.isArray(x)) { x.forEach(add); return; }
        if (typeof x !== 'string' && typeof x !== 'number') return;
        const s = String(x);
        if (s.trim()) out.add(s);
      };
      add(v);
    } else if (v && typeof v === 'object') {
      collectSensitiveValues(v, out, seen);
    }
  }
  return out;
}

function secretList(secrets) {
  if (!secrets) return [];
  const arr = secrets instanceof Set ? [...secrets] : Array.isArray(secrets) ? secrets : [secrets];
  return arr.filter((x) => typeof x === 'string' && x.length >= SCRUB_MIN_LEN)
    .sort((a, b) => b.length - a.length);
}

/** 只擦除已知敏感原值（不做形态猜测） */
function scrubKnown(text, secrets) {
  let s = String(text == null ? '' : text);
  for (const sec of secretList(secrets)) s = s.split(sec).join(REDACTED);
  return s;
}

/**
 * 文本出口兜底擦除（源头已脱敏后再过一遍，防跨字段抄写 / 绕过入口直传）：
 *   1. 已知敏感原值（来自同一行的敏感列 / item 携带的 _secrets）逐字替换；
 *   2. 可识别形态：16–19 位卡号样式（可带空格或连字符分组）、/uploads/ 上传引用（收款码等）。
 * 无法识别形态的任意文本（例如用户自己在事由里手填的账号）只能靠源头模板脱敏，见文档残余。
 */
function scrubText(text, secrets) {
  let s = scrubKnown(text, secrets);
  s = s.replace(/(?<!\d)(?:\d[ -]?){15,18}\d(?!\d)/g, REDACTED);
  s = s.replace(/\/uploads\/[^\s"'<>，。；;、）)\]]+/g, REDACTED);
  return s;
}

/** 通知对象的出口兜底：只处理会展示 / 出站的文本字段，返回新对象，不改入参；丢弃 `_` 内部键 */
function sanitizeNotice(n, secrets) {
  if (!n || typeof n !== 'object') return n;
  const out = {};
  for (const [k, v] of Object.entries(n)) {
    if (k.startsWith('_')) continue;
    out[k] = v;
  }
  for (const k of ['title', 'text', 'suggest', 'person']) {
    if (out[k] != null) out[k] = scrubText(out[k], secrets);
  }
  if (Array.isArray(out.targets)) {
    out.targets = out.targets.map((t) => (typeof t === 'string' ? scrubKnown(t, secrets) : t));
  }
  return out;
}

function textOf(v) {
  if (isEmptyValue(v)) return '';
  try { return String(v); } catch { return ''; }
}

/** 文案模板：{字段名} 取这一行的值，{单号} 取对象编号；取不到替空串 */
function renderTemplate(text, row) {
  /* 原始 row 仍用于触发与条件判定；渲染前先取脱敏副本（敏感列 → [已保护]，内部 _ 键丢弃） */
  const safe = templateRow(row);
  return String(text == null ? '' : text).replace(/\{([^{}]{1,40})\}/g, (m, raw) => {
    const key = raw.trim();
    if (key === '单号') return String((safe && safe._serial) || '');
    /* 敏感字段即使行里缺键 / 为空也给出统一占位，不暴露“有没有值” */
    if (isSensitiveKey(key)) return REDACTED;
    const v = fieldOf(safe, key);
    return textOf(v);
  });
}

function personOf(row, action) {
  /* 人员字段名本身若被填成敏感列（银行卡 / 收款账户…），不取其值，回落到常规人员字段 */
  const hint = action && action.personField && !isSensitiveKey(action.personField) ? [action.personField] : [];
  const order = [...hint, ...PERSON_FIELDS];
  const secrets = collectSensitiveValues(row);
  for (const k of order) {
    if (isSensitiveKey(k)) continue;
    const v = row && row[k];
    if (!isEmptyValue(v)) return scrubText(textOf(v), secrets);
  }
  return '系统';
}

function targetOf(row) {
  if (row && row._serial) return String(row._serial);
  for (const k of TARGET_FIELDS) {
    const v = row && row[k];
    if (!isEmptyValue(v)) return String(v);
  }
  return '整表';
}

function readItems(file) {
  const db = store.readJson(file, { version: 1, items: [] }) || { version: 1, items: [] };
  return Array.isArray(db.items) ? db.items : [];
}

function noticeKeysFrom(file = store.P.notices) {
  return new Set(readItems(file).map((n) => n && n.key).filter(Boolean));
}

/**
 * 手动运行产生的站内通知要由这里自己落盘：
 * 定时扫描那条路径是 automations.scan 收集 + automations.deliver 落盘，
 * 「立即运行」不经过它们，所以按同样的 key 去重和 300 条上限写一次。
 */
function deliverNotices(notices, { file = store.P.notices, max = 300 } = {}) {
  const db = store.readJson(file, { version: 1, items: [] }) || { version: 1, items: [] };
  const items = Array.isArray(db.items) ? db.items : [];
  if (!Array.isArray(notices) || !notices.length) return { added: 0, total: items.length };
  const seen = new Set(items.map((n) => n && n.key).filter(Boolean));
  let added = 0;
  for (const raw of notices) {
    if (!raw || raw.key == null) continue;
    /* 落盘前再过一道文本兜底（正常路径的 notice 已由 buildNotice 脱敏） */
    const n = sanitizeNotice(raw, null);
    if (seen.has(n.key)) continue;
    items.push({ ...n, at: new Date().toISOString() });
    seen.add(n.key);
    added++;
  }
  const trimmed = items.slice(-max);
  if (added) store.writeJson(file, { version: 1, items: trimmed });
  return { added, total: trimmed.length };
}

/* ---------------- 外部消息：复用本机已有的 webhook 通道 ---------------- */

/**
 * 通道配置与 server.js 的 emitWebhooks 是同一份 data/webhooks.json。
 * 2026-12-14 二轮：地址判定与"连接时钉 IP"统一走 ledger/net_guard.js，
 * 不再各处手抄一份（三份实现已经漂移过一次）。口径：
 *   · 只发 https；· 目标必须是公网地址（SSRF 防护）；· 不跟随跳转；· 4 秒超时。
 */
const isPrivateAddress = NET_GUARD.isPrivateAddress;
const isPublicWebhookHost = NET_GUARD.isPublicWebhookHost;

function readWebhookEndpoints(file = webhooksFile()) {
  try {
    /* 与 server.js 同一种落盘格式（auth.js 的 AES-256-GCM），用账本层的解密器读 */
    let d = store.readJson(file, null);
    /* 新家庭（families.initializeFamily 无模板回退）可能把 webhooks.json 写成整文件密封
       {seal:'fz-auth-1',payload}；store.readJson 只认 fz-enc-1，这里按当前 ctx 密钥（FDEK/RMK）兼容读取。 */
    if (d && d.seal === 'fz-auth-1') {
      const AUTH = require('../auth.js');
      d = AUTH.readSealedJson(file, () => null);
    }
    return d && Array.isArray(d.endpoints) ? d.endpoints : [];
  } catch {
    return [];
  }
}

/** 不再把无法完整识别涉及主体的模板正文交给外部接收方。 */
function webhookEndpointCount() { return 0; }

async function flushMessages(items) {
  const count = Array.isArray(items) ? items.length : 0;
  if (count) {
    try { store.appendAudit({ actor: 'workflow', action: 'workflow.message', result: 'denied', note: 'EXTERNAL_FREE_TEXT_BLOCKED' }); } catch (_) {}
  }
  return { sent: 0, failed: count };
}

/* ---------------- 动作执行 ---------------- */

function buildNotice(w, action, row, { day, target }) {
  const level = LEVELS.includes(action.level) ? action.level : 'info';
  const secrets = collectSensitiveValues(row);
  /* 正文与标题都只允许取自脱敏后的模板结果；再擦一遍已知原值，防“敏感值被抄进事由等自由文本” */
  const fallback = scrubText(`${w.name} 命中`, secrets);
  const text = scrubText(renderTemplate(action.text, row), secrets) || fallback;
  const titleTpl = action.title ? renderTemplate(action.title, row) : '';
  return {
    key: noticeKeyOf(w.id, target, day),
    rule: `wf.${w.id}`,
    title: (scrubText(titleTpl || w.name, secrets) || w.name).slice(0, 40),
    level,
    person: personOf(row, action),
    count: 1,
    text: text.slice(0, 400),
    suggest: scrubText(action.suggest || '', secrets).slice(0, 200),
    targets: [target],
    day,
    wf: w.id,
  };
}

/** 站内通知的去重键：工作流 id + 对象 + 日期（跨天、跨工作流都不会互相顶掉） */
function noticeKeyOf(wfId, target, day) {
  return `wf:${wfId}|${target}|${day}`;
}

/**
 * 按顺序执行一组动作。
 * ctx: { w, row, target, day, now, notices, marks, runs? , outbox,
 *        seenNotice, seenMark, seenRun }
 */
function runActionList(list, ctx, results) {
  const out = results || [];
  for (const action of (Array.isArray(list) ? list : [])) {
    const type = action && action.type;
    if (type === 'notice') {
      const key = noticeKeyOf(ctx.w.id, ctx.target, ctx.day);
      if (ctx.seenNotice.has(key)) { out.push({ type, result: 'skip', message: '当天已提醒过' }); continue; }
      ctx.seenNotice.add(key);
      ctx.notices.push(buildNotice(ctx.w, action, ctx.row, { day: ctx.day, target: ctx.target }));
      out.push({ type, result: 'ok' });
      continue;
    }
    if (type === 'message') {
      if (!ctx.hasWebhook) {
        out.push({ type, result: 'skip', message: '没有启用的 webhook 地址，已跳过' });
        continue;
      }
      const secrets = collectSensitiveValues(ctx.row);
      const item = {
        wf: ctx.w.id, name: scrubText(ctx.w.name, secrets), target: ctx.target, day: ctx.day,
        title: scrubText(renderTemplate(action.title, ctx.row), secrets) || scrubText(ctx.w.name, secrets),
        text: scrubText(renderTemplate(action.text, ctx.row), secrets) || scrubText(`${ctx.w.name} 命中`, secrets),
        person: personOf(ctx.row, action),
      };
      /* 最终出站兜底用：随 item 携带本行敏感原值清单（不可枚举，不参与 JSON 序列化 / 落盘） */
      if (secrets.size) {
        Object.defineProperty(item, '_secrets', {
          value: [...secrets], enumerable: false, configurable: false, writable: false,
        });
      }
      ctx.outbox.push(item);
      out.push({ type, result: 'queued', message: '已交给 webhook 通道' });
      continue;
    }
    if (type === 'mark') {
      const markKey = `${ctx.w.id}|${ctx.target}|${action.field || ''}|${ctx.day}`;
      if (ctx.seenMark.has(markKey)) { out.push({ type, result: 'skip', message: '当天已标记过' }); continue; }
      ctx.seenMark.add(markKey);
      const markSecrets = collectSensitiveValues(ctx.row);
      ctx.marks.push({
        wf: ctx.w.id, target: ctx.target, field: String(action.field || '').slice(0, 40),
        value: scrubText(renderTemplate(action.value, ctx.row), markSecrets).slice(0, 200),
        at: ctx.now.toISOString(), day: ctx.day,
      });
      out.push({ type, result: 'ok', field: action.field || '' });
      continue;
    }
    if (type === 'if') {
      const k = fieldKind(ctx.engine, ctx.w.spec.trigger.table, action.field);
      const hit = action.field ? compareField(fieldOf(ctx.row, action.field), action.op, action.value, k) : false;
      const branch = hit ? (action.then || []) : (action.else || []);
      const inner = [];
      runActionList(branch, ctx, inner);
      out.push({ type, result: 'ok', branch: hit ? 'then' : 'else', actions: inner, message: hit ? '满足，走「就执行」' : '不满足，走「否则执行」' });
      continue;
    }
    if (type === 'delay') {
      const n = Number(action.seconds) || 0;
      out.push({ type, result: 'skip', message: `本地没有异步执行器，延迟 ${n} 秒已跳过` });
      continue;
    }
    if (type === 'record') {
      out.push({ type, result: 'ok' });
      continue;
    }
    out.push({ type: String(type || 'unknown'), result: 'error', message: '不认识的动作类型' });
  }
  return out;
}

/* =====================================================================
   五、扫描与运行日志
   ===================================================================== */

function loadWorkflows(explicit) {
  if (explicit && Array.isArray(explicit.items)) return explicit.items;
  // 延迟 require：workflows.js 校验 spec 时要反过来用本文件的解析器，避免加载期成环
  return require('./workflows.js').read().items || [];
}

/** 把一串动作结果压成"每个动作处理了几条"的汇总，运行日志用 */
function summarize(resultsList) {
  const map = new Map();
  const walk = (list) => {
    for (const a of list || []) {
      if (!a || !a.type) continue;
      if (!map.has(a.type)) map.set(a.type, { type: a.type, ok: 0, skip: 0, error: 0, queued: 0, message: '' });
      const rec = map.get(a.type);
      if (a.result === 'skip') rec.skip++;
      else if (a.result === 'error') rec.error++;
      else if (a.result === 'queued') rec.queued++;
      else rec.ok++;
      if (a.message && !rec.message) rec.message = a.message;
      if (Array.isArray(a.actions)) walk(a.actions);
    }
  };
  for (const r of resultsList || []) walk(r.actions || r);
  return [...map.values()];
}

/**
 * 跑一条工作流。返回本次的运行摘要（没有命中时 hitCount=0，不写日志）。
 * manual=true 用于「立即运行」：绕过 schedule 的时间闸与 button 的"扫描不跑"。
 */
function runOne(engine, w, bag, { manual = false } = {}) {
  const started = Date.now();
  const { now, day, notices, marks, outbox } = bag;
  const spec = w.spec || {};
  const trigger = spec.trigger || {};
  const table = String(trigger.table || '');
  if (!table) return null;

  const rows = (engine.rowsOf(table) || []).filter((r) => !r._synthetic);
  if (!rows.length) return null;

  const hit = compileTrigger(spec, engine, { now, manual });
  const pass = compileConditions(spec, engine);
  const hits = rows.filter((r) => hit(r) && pass(r));
  if (!hits.length) return null;

  const actions = Array.isArray(spec.actions) ? spec.actions : [];
  const perTarget = [];
  let ok = true;

  for (const row of hits.slice(0, EVENTS_MAX)) {
    const target = targetOf(row);
    const results = [];
    runActionList(actions, {
      w, row, target, day, now, notices, marks, outbox, engine,
      hasWebhook: bag.hasWebhook,
      seenNotice: bag.seenNotice, seenMark: bag.seenMark, seenRun: bag.seenRun,
    }, results);
    if (results.some((x) => x.result === 'error')) ok = false;
    perTarget.push({ target, actions: results });
  }

  const entry = {
    wf: w.id,
    kind: manual ? 'manual' : 'scan',
    trigger: triggerKindOf(spec),
    day,
    at: now.toISOString(),
    batch: crypto.randomBytes(4).toString('hex'),
    hitCount: Math.min(hits.length, EVENTS_MAX),
    durationMs: Date.now() - started,
    ok,
    target: perTarget[0] ? perTarget[0].target : '整表',
    targets: perTarget.slice(0, TARGETS_KEPT),
    actions: summarize(perTarget),
  };
  return entry;
}

/**
 * 扫描全部「自定义且启用」的工作流，返回与 automations.scan 同构的通知数组。
 * 标记与运行日志由这里直接落盘（最多 2000 / 500 条，超出从最早的丢）。
 */
function scan(engine, { now = new Date(), workflows = null, existingKeys = null, webhookFile = webhooksFile() } = {}) {
  const all = loadWorkflows(workflows);
  const list = all.filter((w) => w && w.custom && w.enabled && w.spec && w.spec.trigger);
  const notices = [];
  if (!list.length) return notices;

  const day = dayOf(now);
    const marks = readItems(marksFile());
  const marksBefore = marks.length;
    const runs = readItems(runsFile());
  /* existingKeys：调用方（automations.js）把已经落盘的通知 key 传进来，
     这样同一天第二次扫描连通知都不会重新生成 —— deliver 那层也按 key 兜一次。 */
  let seenNotice = new Set();
  try {
    const prev = typeof existingKeys === 'function' ? existingKeys() : existingKeys;
    if (prev) seenNotice = new Set(prev);
  } catch { seenNotice = new Set(); }
  const seenMark = new Set(marks.map((m) => (m ? `${m.wf}|${m.target}|${m.field}|${m.day}` : '')).filter(Boolean));
  /* 运行日志一天一条：同一条工作流同一天只留第一条有命中的记录，避免每 10 分钟刷屏 */
  const seenRun = new Set(runs.map((r) => (r ? `${r.wf}|${r.day}|${r.kind || 'scan'}` : '')).filter(Boolean));

  const outbox = [];
  const bag = {
    now, day, notices, marks, runs, outbox, seenNotice, seenMark, seenRun,
    hasWebhook: webhookEndpointCount(webhookFile) > 0,
  };

  let marksAdded = 0;
  let runsAdded = 0;
  lastErrors = [];
  for (const w of list) {
    try {
      const entry = runOne(engine, w, bag);
      if (!entry) continue;
      const key = `${w.id}|${day}|scan`;
      if (seenRun.has(key)) continue;
      seenRun.add(key);
      runs.push(entry);
      runsAdded++;
    } catch (e) {
      /* 单条工作流定义有问题不打断其它工作流；定义本身由 workflows.js 校验过，
         这里兜的是运行期异常（例如表被删）。 */
      /* 异常文案只保留静态提示，再擦一遍可识别敏感形态，绝不把行字段值拼进错误信息 */
      if (lastErrors.length < 20) lastErrors.push({ wf: w.id, name: scrubText(w.name, null), message: scrubText(e.message, null) });
    }
  }
    if (marks.length > marksBefore) store.writeJson(marksFile(), { version: 1, items: marks.slice(-MARKS_MAX) });
    if (runsAdded) store.writeJson(runsFile(), { version: 1, items: runs.slice(-RUNS_MAX) });
  if (outbox.length) { void flushMessages(outbox, { now, file: webhookFile }); }
  return notices;
}

/**
 * 手动运行一条工作流（「立即运行」按钮 / ButtonTrigger）。
 * 站内提醒与标记仍然按天去重（不刷屏），但运行日志每次都会留一条。
 */
function runNow(engine, w, { now = new Date(), webhookFile = webhooksFile() } = {}) {
  const day = dayOf(now);
    const marks = readItems(marksFile());
  const marksBefore = marks.length;
    const runs = readItems(runsFile());
  const seenNotice = noticeKeysFrom();
  const seenMark = new Set(marks.map((m) => (m ? `${m.wf}|${m.target}|${m.field}|${m.day}` : '')).filter(Boolean));
  const notices = [];
  const outbox = [];
  const bag = {
    now, day, notices, marks, runs, outbox,
    seenNotice, seenMark, seenRun: new Set(),
    hasWebhook: webhookEndpointCount(webhookFile) > 0,
  };
  const entry = runOne(engine, w, bag, { manual: true });
    if (marks.length > marksBefore) store.writeJson(marksFile(), { version: 1, items: marks.slice(-MARKS_MAX) });
  const delivered = deliverNotices(notices);
  if (entry) {
    runs.push(entry);
    store.writeJson(runsFile(), { version: 1, items: runs.slice(-RUNS_MAX) });
  }
  if (outbox.length) { void flushMessages(outbox, { now, file: webhookFile }); }
  return {
    ran: !!entry,
    hitCount: entry ? entry.hitCount : 0,
    notices: delivered.added,
    noticesMatched: notices.length,
    marks: marks.length - marksBefore,
    actions: entry ? entry.actions : [],
    entry,
  };
}

/* 最近一次扫描里"跑失败"的工作流，给排查用（不改扫描结果） */
let lastErrors = [];
function getLastErrors() {
  return lastErrors.slice();
}

function listRuns(id, { limit = 20, file = runsFile() } = {}) {
  if (!id) return [];
  return readItems(file).filter((r) => r && r.wf === id).slice(-limit).reverse();
}

function listMarks({ wf = null, target = null, limit = 200, file = marksFile() } = {}) {
  let items = readItems(file);
  if (wf) items = items.filter((m) => m && m.wf === wf);
  if (target) items = items.filter((m) => m && m.target === target);
  return items.slice(-limit).reverse();
}

module.exports = {
  TRIGGERS, TRIGGER_ALIASES, ALL_TRIGGER_KEYS, OPS, ACTIONS, ACTION_KEYS, NESTED_ACTION_KEYS,
  LEVELS, FORMULA_EXAMPLES,
  MARKS_MAX, RUNS_MAX, FORMULA_MAX, EVENTS_MAX,
  parseFormula, runFormula, renderTemplate, compareField, fieldKind, statusFieldOf, createdFieldOf,
  compileTrigger, compileConditions, triggerKindOf, parseDate, dayOf, shTime, timeReached,
  scan, runNow, listRuns, listMarks, readItems, getLastErrors,
  webhookEndpointCount, flushMessages, isPublicWebhookHost, isPrivateAddress, deliverNotices,
  REDACTED, templateRow, collectSensitiveValues, scrubText, sanitizeNotice, buildNotice, runActionList,
};
/* 动态路径 getter（兼容旧导出名）：每次访问按当前家庭上下文解析。 */
Object.defineProperties(module.exports, {
  MARKS_FILE: { enumerable: true, get: () => marksFile() },
  RUNS_FILE: { enumerable: true, get: () => runsFile() },
  WEBHOOKS_FILE: { enumerable: true, get: () => webhooksFile() },
});

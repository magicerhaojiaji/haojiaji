'use strict';
/**
 * ledger/dboard.js —— 把原有平台仪表盘的区块配置，在本地算成能渲染的数据
 *
 * 每个区块的 data_config 长这样：
 *   { table_name, filter:{conditions:[{field_name,operator,value}],conjunction},
 *     group_by:[{field_name,mode}], series:[{field_name,rollup}], sort, limit_size }
 *
 * 我们不另画一套图，而是照这份配置在本地记录上重算，所以口径与原有平台一致：
 *   取表 → 套筛选 → 按字段分组 → 对 series 做 SUM/COUNT/AVG → 按排序取前 N。
 *
 * 区块类型（text/statistics/line/column/bar/area/ring/pie/ranking/funnel/scatter/radar/wordCloud/view）
 * 由前端按 type 选图形，本文件只负责把数算对。
 */

const store = require('./store.js');
const F = require('./formula.js');
const P = require('./perm.js');


/* 原有平台里有些指标是 lookup（引用另一张表的汇总），dump 没带关联信息，本地算不出来。
   这里按字段名做一层显式映射，直接从业务表汇总，结果标 estimated，前端会打「估」标记。 */
const LOOKUP_MAP = [
  [/上交/, ['shangjiao']],
  [/退费|退款/, ['tuikuan']],
  [/采购/, ['caigou', 'caigouguihuan']],
  [/核销金额|备用金报销核销/, ['huankuan']],
  [/高价值/, ['gaojiazhi']],
  [/出池/, ['chuchi']],
  [/货币基金/, ['huobi']],
  [/债券/, ['zhaiquan']],
  [/进阶/, ['jinjie']],
  [/预支/, ['yuzhi']],
];

function estimateByField(field, rowsOf) {
  const T = require('./tables.js');
  const rule = LOOKUP_MAP.find((x) => x[0].test(field));
  if (!rule) return null;
  let sum = 0;
  for (const type of rule[1]) {
    const table = T.TYPE_TO_TABLE[type];
    const amountField = T.AMOUNT_FIELD[type];
    const rows = rowsOf(table) || [];
    for (const r of rows) {
      if (r._synthetic) continue;
      if (r['申请状态'] && r['申请状态'] !== '已通过') continue;
      const v = Number(r[amountField]);
      if (Number.isFinite(v)) sum += v;
    }
  }
  return Math.round(sum * 100) / 100;
}

/* ---------- 筛选 ---------- */
const num = (v) => (v == null || v === '' ? null : Number(v));
const ts = (v) => {
  if (v == null) return null;
  if (typeof v === 'number') return v;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
};
const asList = (val) => {
  if (!Array.isArray(val)) return [val];
  // 原有平台日期/人员取值会包一层 ['ExactDate', ms]
  if (val[0] === 'ExactDate') return [Number(val[1])];
  return val;
};

/* ---------- 日期记号 ----------
   原有平台的看板筛选里除了精确日期，还会写 CurrentMonth / CurrentYear 这类"相对当前"的记号。
   本地要自己把它们换算成时间区间，否则筛选永远命中 0 行。
   一律按上海时区算（原有平台那边也是本地时区口径）。 */
const SH_OFFSET = 8 * 3600 * 1000;
const shNow = () => new Date(Date.now() + SH_OFFSET);
const ymd = (d) => d.toISOString().slice(0, 10);

function tokenRange(token) {
  const now = shNow();
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  switch (token) {
    case 'CurrentMonth': {
      const s = new Date(Date.UTC(y, m, 1));
      const e = new Date(Date.UTC(y, m + 1, 0, 23, 59, 59, 999));
      return [s.getTime(), e.getTime()];
    }
    case 'LastMonth': {
      const s = new Date(Date.UTC(y, m - 1, 1));
      const e = new Date(Date.UTC(y, m, 0, 23, 59, 59, 999));
      return [s.getTime(), e.getTime()];
    }
    case 'CurrentYear': {
      const s = new Date(Date.UTC(y, 0, 1));
      const e = new Date(Date.UTC(y, 11, 31, 23, 59, 59, 999));
      return [s.getTime(), e.getTime()];
    }
    case 'LastYear': {
      const s = new Date(Date.UTC(y - 1, 0, 1));
      const e = new Date(Date.UTC(y - 1, 11, 31, 23, 59, 59, 999));
      return [s.getTime(), e.getTime()];
    }
    case 'CurrentDay': {
      const s = new Date(Date.UTC(y, m, now.getUTCDate()));
      return [s.getTime(), s.getTime() + 86399999];
    }
    case 'LastDay': {
      const s = new Date(Date.UTC(y, m, now.getUTCDate()) - 86400000);
      return [s.getTime(), s.getTime() + 86399999];
    }
    case 'CurrentWeek': {
      const wd = (now.getUTCDay() + 6) % 7; // 周一为一周之始
      const s = new Date(Date.UTC(y, m, now.getUTCDate() - wd));
      return [s.getTime(), s.getTime() + 6 * 86400000 + 86399999];
    }
    default: return null;
  }
}
const TOKEN_NAMES = new Set(['CurrentMonth', 'LastMonth', 'CurrentYear', 'LastYear', 'CurrentDay', 'LastDay', 'CurrentWeek']);
const isToken = (v) => typeof v === 'string' && TOKEN_NAMES.has(v);

/** 数值化：原有平台把数字也写成字符串（"0"、"100"），比较前要先认出来 */
function numval(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const t = v.trim();
    if (t !== '' && Number.isFinite(Number(t))) return Number(t);
  }
  return null;
}
/** 行值与阈值：能当数就当数，否则当时间比 */
function cmpVal(rowValue, threshold) {
  const n = numval(rowValue);
  if (n != null) return n;
  const t = numval(threshold);
  if (t != null && typeof rowValue === 'number') return t;
  return ts(rowValue) != null ? ts(rowValue) : (ts(threshold) != null ? ts(threshold) : null);
}

const shDayStr = (v) => {
  const t = ts(v);
  if (t == null) return null;
  return new Date(t + SH_OFFSET).toISOString().slice(0, 10);
};
const isDateLikeThreshold = (v) => {
  if (typeof v === 'number' && v > 946684800000 && v < 4102444800000) return true;
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v.trim())) return true;
  return false;
};

function testOne(rowValue, op, values) {
  const list = values.map((v) => (typeof v === 'object' && v && v.name ? v.name : v));
  const tokens = list.filter((v) => isToken(v));
  const plain = list.filter((v) => !isToken(v));

  /* 相对记号：把行里的时间换算成毫秒后与区间比 */
  if (tokens.length) {
    const rowTs = ts(rowValue);
    const hit = (tk) => {
      const [s, e] = tokenRange(tk);
      if (rowTs == null) return false;
      switch (op) {
        case 'is': return rowTs >= s && rowTs <= e;
        case 'isNot': return !(rowTs >= s && rowTs <= e);
        case 'isGreater': return rowTs > e;
        case 'isGreaterEqual': return rowTs >= s;
        case 'isLess': return rowTs < s;
        case 'isLessEqual': return rowTs <= e;
        default: return false;
      }
    };
    if (op === 'is') return tokens.some(hit);
    if (op === 'isNot') return !tokens.some(hit);
    if (op === 'isGreater' || op === 'isGreaterEqual' || op === 'isLess' || op === 'isLessEqual') return tokens.some(hit);
  }

  switch (op) {
    case 'is': return plain.some((v) => {
      if (isDateLikeThreshold(v)) {
        const dRow = shDayStr(rowValue);
        const dVal = shDayStr(typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? v.trim() + 'T00:00:00+08:00' : v);
        if (dRow && dVal) return dRow === dVal;
      }
      return typeof rowValue === 'number' && typeof v === 'number' ? rowValue === v : String(rowValue) === String(v);
    });
    case 'isNot': return !plain.some((v) => {
      if (isDateLikeThreshold(v)) {
        const dRow = shDayStr(rowValue);
        const dVal = shDayStr(typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? v.trim() + 'T00:00:00+08:00' : v);
        if (dRow && dVal) return dRow === dVal;
      }
      return String(rowValue) === String(v);
    });
    case 'isEmpty': return rowValue == null || rowValue === '' || (Array.isArray(rowValue) && !rowValue.length);
    case 'isNotEmpty': return !(rowValue == null || rowValue === '' || (Array.isArray(rowValue) && !rowValue.length));
    case 'isGreater': {
      const a = numval(rowValue) != null ? numval(rowValue) : ts(rowValue);
      const b = numval(plain[0]) != null ? numval(plain[0]) : ts(plain[0]);
      return a != null && b != null && a > b;
    }
    case 'isGreaterEqual': {
      const a = numval(rowValue) != null ? numval(rowValue) : ts(rowValue);
      const b = numval(plain[0]) != null ? numval(plain[0]) : ts(plain[0]);
      return a != null && b != null && a >= b;
    }
    case 'isLess': {
      const a = numval(rowValue) != null ? numval(rowValue) : ts(rowValue);
      const b = numval(plain[0]) != null ? numval(plain[0]) : ts(plain[0]);
      return a != null && b != null && a < b;
    }
    case 'isLessEqual': {
      const a = numval(rowValue) != null ? numval(rowValue) : ts(rowValue);
      const b = numval(plain[0]) != null ? numval(plain[0]) : ts(plain[0]);
      return a != null && b != null && a <= b;
    }
    case 'contains': return String(rowValue == null ? '' : rowValue).includes(String(plain[0]));
    case 'doesNotContain': return !String(rowValue == null ? '' : rowValue).includes(String(plain[0]));
    case 'isAnyOf': return plain.some((v) => String(rowValue) === String(v));
    default: return true; // 未支持的算子先放行，由上层统计"未支持算子"数量
  }
}


function matchFilter(row, filter) {
  if (!filter || !filter.conditions || !filter.conditions.length) return true;
  const results = filter.conditions.map((c) => testOne(row[c.field_name], c.operator, asList(c.value)));
  return filter.conjunction === 'or' ? results.some(Boolean) : results.every(Boolean);
}

/* 按低代码编辑器配置的 date_range（全部/今年/本月/近30天/自定义起止日期）过滤记录 */
function rowDateMs(row) {
  const candidates = ['完成时间', '报销日期', '交易日期', '发生日期', '提交时间', '日期', '完成日期', '创建时间'];
  for (const k of candidates) {
    const v = row[k];
    if (v != null && v !== '') {
      const t = ts(v);
      if (t != null) return t;
    }
  }
  return null;
}

function matchDateRange(row, dr) {
  if (!dr || !dr.preset || dr.preset === 'all') return true;
  const t = rowDateMs(row);
  if (t == null) return true; // 没有日期列的汇总表不误杀
  if (dr.preset === 'year') {
    const [s, e] = tokenRange('CurrentYear');
    return t >= s && t <= e;
  }
  if (dr.preset === 'month') {
    const [s, e] = tokenRange('CurrentMonth');
    return t >= s && t <= e;
  }
  if (dr.preset === 'last30') {
    const now = shNow();
    const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 23, 59, 59, 999);
    const start = end - 29 * 86400000 - 86399999;
    return t >= start && t <= end;
  }
  if (dr.preset === 'custom') {
    const s = dr.start ? ts(dr.start + 'T00:00:00+08:00') : null;
    const e = dr.end ? ts(dr.end + 'T23:59:59.999+08:00') : null;
    if (s != null && t < s) return false;
    if (e != null && t > e) return false;
    return true;
  }
  return true;
}

/* ---------- 分组 ---------- */
/* 原有平台里有「日期」「月份」这类派生列，本地记录只存完成时间，取值时做别名回退 */
const FIELD_ALIAS = {
  日期: (r) => (r['完成时间'] ? String(r['完成时间']).slice(0, 10) : null),
  完成日期: (r) => (r['完成时间'] ? String(r['完成时间']).slice(0, 10) : null),
  月份: (r) => (r['完成时间'] ? String(r['完成时间']).slice(0, 7) : null),
  提交日期: (r) => (r['完成时间'] ? String(r['完成时间']).slice(0, 10) : null),
  日期标签: (r) => (r['完成时间'] ? String(r['完成时间']).slice(0, 10) : null),
};
function valueOf(row, field) {
  const v = row[field];
  if (v != null && v !== '') return v;
  const alias = FIELD_ALIAS[field];
  return alias ? alias(row) : v;
}

function groupKey(value, mode) {
  if (value == null || value === '') return '(空)';
  if (Array.isArray(value)) return value.map((v) => (v && v.name ? v.name : v)).join('、') || '(空)';
  if (value && typeof value === 'object' && value.name) return value.name;
  if (mode === 'integrated' && typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) {
    return value.slice(0, 10); // 按日
  }
  return String(value);
}

function rollup(rows, field, how) {
  const vals = rows.map((r) => num(r[field])).filter((v) => v != null);
  switch ((how || 'SUM').toUpperCase()) {
    case 'COUNT': return rows.length;
    case 'AVG':
    case 'AVERAGE': return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
    case 'MAX': return vals.length ? Math.max(...vals) : 0;
    case 'MIN': return vals.length ? Math.min(...vals) : 0;
    default: return vals.reduce((a, b) => a + b, 0);
  }
}

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * 「表格视图」组件求值。
 *
 * 原有平台上一块表格视图引用的是「表 id + 视图 id」：
 *   data_config = { tableId, viewId, viewType }
 * 视图本身在 views.json 里（按 viewId 索引），带筛选条件和排序。
 *
 * 本地要做三步：
 *   1. tableId → 表名（schema 里每张表都带 id）
 *   2. viewId  → 视图定义（views.json）；本地没这个视图就退回整张表
 *   3. 套视图的筛选条件取记录，给前几行 + 总行数
 *
 * 视图条件用的是原有平台的简写格式（[[字段, 操作符, 值]]），跟 dboard 自己的
 * matchFilter 不是一套，所以走 filter.js 的 compileFilter。
 */
function evaluateViewBlock(block, rowsOf) {
  const cfg = block.data_config || {};
  const tableId = cfg.tableId;
  const viewId = cfg.viewId;

  // 1) 表 id → 表名
  let tableName = null;
  try {
    const sch = require('./tables.js').loadSchema();
    const t = (sch.tables || []).find((x) => x.id === tableId);
    if (t) tableName = t.name;
  } catch (e) { /* 读不到结构就当没解析出来 */ }

  // 2) 视图 id → 视图定义
  let view = null;
  try {
    const db = store.readJson(store.P.views, null);
    const items = (db && db.items) || [];
    view = items.find((v) => v.viewId === viewId) || null;
    if (view && view.table && !tableName) tableName = view.table;
  } catch (e) { /* 视图表读不到就退回整表 */ }

  if (!tableName) {
    return { ok: false, kind: 'view', reason: `解析不到表：${tableId || '(空)'}`, rows: 0 };
  }

  const rows = rowsOf(tableName);
  if (!rows) return { ok: false, kind: 'view', reason: `源表无记录：${tableName}`, rows: 0 };

  // 3) 套筛选
  let list = rows.filter((r) => !r._synthetic);
  if (view && view.filter) {
    try {
      const FL = require('./filter.js');
      const c = FL.compileFilter(view.filter);
      list = list.filter(c.predicate);
    } catch (e) {
      // 条件解析不了就取整表，别让整块空掉
      list = rows.filter((r) => !r._synthetic);
    }
  }

  const total = list.length;
  const limit = 20;
  const sample = list.slice(0, limit).map((r) => {
    const o = {};
    for (const [k, v] of Object.entries(r)) {
      if (k.startsWith('_')) continue;
      if (v == null) continue;
      o[k] = v;
    }
    o['单号'] = r._serial;
    // 表格视图样本行同样属于账本旁路：银行卡/收款账户N/收款码只给占位符
    return P.sanitizeRow(o);
  });

  return {
    ok: true, kind: 'view', table: tableName, view: view ? view.name : null,
    total, shown: sample.length, rows: total, sample,
  };
}

/**
 * 算一个区块。
 * 返回 { ok, kind, categories, series:[{name,data}], single?, unsupported? }
 */
function evaluate(block, rowsOf, containerValues) {
  const cfg = block.data_config || {};
  const type = block.type;
  /* 2026-12-15 隐私落地：分组/统计若引用银行卡、收款账户、收款码等敏感列，
     会把原值当分类名（categories）或把卡号当数字汇总下发。此类聚合一律停用。 */
  const usesSensitive = (cfg.series || []).some((s) => s && P.isSensitiveField(s.field_name))
    || (cfg.group_by || []).some((g) => g && P.isSensitiveField(g.field_name));
  if (type !== 'text' && type !== 'view' && usesSensitive) {
    return { ok: false, kind: type, reason: '该区块引用了受保护的敏感收款字段，已停用聚合' };
  }

  if (type === 'text') {
    return { ok: true, kind: 'text', text: String(cfg.text || '') };
  }

  /* 「表格视图」组件：原有平台上它引用的是另一个表的某个视图（tableId + viewId），
     不是本页表。data_config 里没有 table_name，只有表 id 和视图 id。
     这里按 id 反查表名、再按视图定义套筛选取记录 —— 缺了这段，
     这类区块在本地永远是空的。 */
  if (type === 'view') {
    return evaluateViewBlock(block, rowsOf);
  }

  const tableName = cfg.table_name;
  const rows = tableName ? rowsOf(tableName) : null;

  if (type === 'statistics') {
    const s = (cfg.series || [])[0];
    if (!s) {
      /* 原有平台里"计数卡"没有 series，只有 count_all：数满足条件的记录条数 */
      if (cfg.count_all) {
        if (!rows) return { ok: false, kind: 'stat', reason: `源表无记录：${tableName}` };
        const n = rows.filter((r) => !r._synthetic && matchFilter(r, cfg.filter) && matchDateRange(r, cfg.date_range)).length;
        return { ok: true, kind: 'stat', label: block.name, value: n, field: '记录数', countAll: true };
      }
      return { ok: false, kind: 'stat', reason: '没有配置指标' };
    }
    if (containerValues && Object.prototype.hasOwnProperty.call(containerValues, s.field_name)) {
      return { ok: true, kind: 'stat', label: block.name, value: round2(containerValues[s.field_name]), field: s.field_name };
    }
    if (!rows) {
      const est = estimateByField(s.field_name, rowsOf);
      if (est != null) return { ok: true, kind: 'stat', label: block.name, value: est, field: s.field_name, estimated: true };
      return { ok: false, kind: 'stat', reason: `源表无记录：${tableName}` };
    }
    /* 统计卡要按区块自己的筛选条件与时间范围算，不然"本月"系列会变成全年 */
    const hit = rows.filter((r) => !r._synthetic && matchFilter(r, cfg.filter) && matchDateRange(r, cfg.date_range));
    let value = round2(rollup(hit, s.field_name, s.rollup));
    let estimated = false;
    if (!value) {
      const est = estimateByField(s.field_name, rowsOf);
      if (est != null && est !== 0) { value = est; estimated = true; }
    }
    return { ok: true, kind: 'stat', label: block.name, value, field: s.field_name, estimated, rows: hit.length };
  }

  if (!rows) return { ok: false, kind: 'chart', reason: `源表无记录：${tableName}` };
  const filtered = rows.filter((r) => !r._synthetic && matchFilter(r, cfg.filter) && matchDateRange(r, cfg.date_range));

  let series = (cfg.series || []).filter((s) => s && s.field_name);
  /* 计数型图表（审批状态分布 / 热词 / 漏斗）在原有平台里只有 count_all，没有 series：
     按分组数记录条数即可 */
  if (!series.length && cfg.count_all) series = [{ field_name: '记录数', rollup: 'COUNT' }];
  const groupBy = (cfg.group_by || [])[0];
  if (groupBy && P.isSensitiveField(groupBy.field_name)) {
    return { ok: true, kind: 'chart', categories: [], series: [], rows: 0, groupField: P.REDACTED };
  }

  /* 「指标行」是指标容器表上的一个标记列：容器只有一行，图表却要横向比较多个指标
     （四类支出金额对比、全年支出科目对比…）。这里把每个 series 指标自成一组，
     组值取该指标在容器行里的数，其余组为 0 —— 与原有平台"指标行"块的语义一致。 */
  if (groupBy && groupBy.field_name === '指标行' && series.length) {
    // 容器表只有一行（合成行），取原始行而不是过滤后的行
    const row = rows[0];
    const categories = series.map((s) => s.field_name);
    const outSeries = series.map((s, j) => ({
      name: s.field_name,
      data: categories.map((name, i) => (i === j ? round2(num(valueOf(row, name))) : 0)),
    }));
    return { ok: true, kind: 'chart', categories, series: outSeries, rows: filtered.length, groupField: '指标行' };
  }

  // 没有分组：多指标并排（柱状对比）
  if (!groupBy) {
    return {
      ok: true, kind: 'chart',
      categories: series.map((s) => s.field_name),
      series: [{ name: block.name, data: series.map((s) => round2(rollup(filtered, s.field_name, s.rollup))) }],
      rows: filtered.length,
    };
  }

  const mode = groupBy.mode || 'enumerated';
  const buckets = new Map();
  for (const r of filtered) {
    const k = groupKey(valueOf(r, groupBy.field_name), mode);
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(r);
  }

  let categories = [...buckets.keys()];
  const sortCfg = cfg.sort;
  const dataOf = (key) => series.map((s) => round2(rollup(buckets.get(key), s.field_name, s.rollup)));

  if (sortCfg && sortCfg.type === 'value' && sortCfg.by && sortCfg.by.field_name) {
    const idx = Math.max(0, series.findIndex((s) => s.field_name === sortCfg.by.field_name));
    const dir = sortCfg.order === 'desc' ? -1 : 1;
    categories.sort((a, b) => (dataOf(a)[idx] - dataOf(b)[idx]) * dir);
  } else if (groupBy.sort && groupBy.sort.order === 'asc') {
    categories.sort((a, b) => (a < b ? -1 : 1));
  } else if (groupBy.sort && groupBy.sort.order === 'desc') {
    categories.sort((a, b) => (a < b ? 1 : -1));
  }

  const limit = Number(cfg.limit_size) || 0;
  if (limit > 0 && categories.length > limit) categories = categories.slice(0, limit);

  const outSeries = series.map((s, i) => ({
    name: s.field_name,
    data: categories.map((k) => dataOf(k)[i]),
  }));

  return { ok: true, kind: 'chart', categories, series: outSeries, rows: filtered.length, groupField: groupBy.field_name };
}

/* ---------- 板块切分 ---------- */
/** 把区块按坐标切成"板块"：整行宽度的文字块视为板块标题 */
function toSections(blocks) {
  const sorted = blocks.slice().sort((a, b) => (a.position.y - b.position.y) || (a.position.x - b.position.x));
  const sections = [];
  let cur = null;
  for (const b of sorted) {
    // 只有 markdown 标题（# 开头）才算板块标题；"口径：…" 这类整行文字算板块内的说明
    const isFullText = b.type === 'text' && (b.position.w || 0) >= 10 && /^#/.test(String((b.data_config || {}).text || ''));
    if (!cur || isFullText) {
      cur = { title: isFullText ? b.name : '整体', head: isFullText ? b : null, blocks: [] };
      sections.push(cur);
      if (isFullText) continue;
    }
    cur.blocks.push(b);
  }
  return sections;
}

function loadAll() {
  const db = store.readJson(store.P.dashboards, null);
  if (!db) return null;
  const overrides = store.readJson(store.P.dashboardOverrides, { version: 1, blocks: {}, order: {}, added: [], removed: [] }) || { blocks: {}, order: {}, added: [], removed: [] };
  return { db, overrides };
}

/** 列表：有哪些仪表盘 */
function listDashboards() {
  const all = loadAll();
  if (!all) return [];
  return all.db.dashboards.map((d) => ({ id: d.id, name: d.name, blocks: d.blocks.length }));
}

/** 取一张仪表盘，叠加用户改过的名字/顺序/删除/新增 */
function getDashboard(id, rowsOf, containerOf) {
  const all = loadAll();
  if (!all) return null;
  const d = all.db.dashboards.find((x) => x.id === id) || all.db.dashboards[0];
  if (!d) return null;
  const ov = all.overrides;
  const removed = new Set(ov.removed || []);
  const blocks = d.blocks
    .filter((b) => !removed.has(b.block_id))
    .map((b) => {
      const patch = ov.blocks[b.block_id] || {};
      return {
        ...b,
        name: patch.name || b.name,
        type: patch.type || b.type,
        position: { ...b.position, ...(patch.position || {}) },
        /* 基线（未叠加覆盖）的位置：前端用它判断"用户是不是自己改过宽度"，好决定要不要
           压过样式表里按类型定的默认跨度（例如折线 / 面积图默认半宽 span 6） */
        base_pos: b.position,
        data_config: patch.data_config ? { ...(b.data_config || {}), ...patch.data_config } : b.data_config,
      };
    });
  const extra = (ov.added || []).filter((b) => b.dashboard_id === d.id);
  const merged = blocks.concat(extra);

  const sections = toSections(merged).map((sec) => ({
    title: sec.title,
    head: sec.head ? { id: sec.head.block_id, name: sec.head.name, text: (sec.head.data_config || {}).text || '', position: sec.head.position } : null,
    blocks: sec.blocks.map((b) => {
      const container = containerOf ? containerOf((b.data_config || {}).table_name) : null;
      const ev = evaluate(b, rowsOf, container);
      return {
        id: b.block_id, name: b.name, type: b.type,
        pos: b.position, base_pos: b.base_pos || null, config: b.data_config || null,
        value: ev.value, label: ev.label, text: ev.text,
        categories: ev.categories, series: ev.series,
        // 表格视图块：table/view 名、总行数、样本行
        table: ev.table, view: ev.view, sample: ev.sample, shown: ev.shown,
        ok: ev.ok !== false, reason: ev.reason || null, rows: ev.rows,
      };
    }),
  }));
  return { id: d.id, name: d.name, sections };
}

function dashboardsRaw() {
  const all = loadAll();
  return all ? all.db.dashboards.map((d) => ({ id: d.id, name: d.name, blocks: d.blocks.length })) : [];
}

module.exports = { evaluate, matchFilter, toSections, listDashboards, getDashboard, rollup, groupKey, valueOf, dashboardsRaw };

'use strict';
/**
 * ledger/filter.js —— 视图筛选条件 → 本地可执行谓词（方案 2.4）
 *
 * 原有平台导出的条件形如 [字段名, 操作符, [值...]]，外层带 logic: and | or。
 * 这里把它编成 (row) => boolean，卡片与明细共用同一个谓词——
 * 这正是方案 6.4 要求的"两边对齐"，避免卡片一套过滤、明细另一套。
 *
 * 未认识的操作符不静默返回 false，而是在编译期抛 E_VIEW_OP，
 * 与"未实现函数必须显式报错"是同一条纪律（方案 5.3）。
 */

const F = require('./formula.js');

class ViewError extends Error {
  constructor(code, message, extra) {
    super(message);
    this.name = 'ViewError';
    this.code = code;
    if (extra) Object.assign(this, extra);
  }
}

const blank = (v) => v == null || v === '' || (Array.isArray(v) && v.length === 0);
const toArr = (v) => (Array.isArray(v) ? v : blank(v) ? [] : [v]);

/* 原有平台导出的操作符是原生枚举，snake_case 为准；camelCase 一并认，方便手写定义。
   实测 270 条条件里：== 147、disjoint 88、empty 10、intersects 10、non_empty 10、!= 3、> 2 */
const OP = {
  '==': { label: '等于', test: (a, vals) => vals.some((v) => looseEq(a, v)) },
  '!=': { label: '不等于', test: (a, vals) => vals.every((v) => !looseEq(a, v)) },
  '>': { label: '大于', test: (a, vals) => cmp(a, vals[0]) > 0 },
  '<': { label: '小于', test: (a, vals) => cmp(a, vals[0]) < 0 },
  '>=': { label: '大于等于', test: (a, vals) => cmp(a, vals[0]) >= 0 },
  '<=': { label: '小于等于', test: (a, vals) => cmp(a, vals[0]) <= 0 },
  contains: { label: '包含', test: (a, vals) => vals.some((v) => String(a ?? '').includes(String(v))) },
  doesNotContain: { label: '不包含', test: (a, vals) => vals.every((v) => !String(a ?? '').includes(String(v))) },
  // 空值判定：原有平台用 empty / non_empty
  empty: { label: '为空', test: (a) => blank(a) },
  isEmpty: { label: '为空', test: (a) => blank(a) },
  non_empty: { label: '不为空', test: (a) => !blank(a) },
  isNotEmpty: { label: '不为空', test: (a) => !blank(a) },
  // 集合关系：多选、人员、关联字段。disjoint 是最常用的一类（88 条）
  // 文本字段上原有平台也用 intersects/disjoint 表示"包含/不包含"，这里对文本做包含匹配，
  // 否则"详细支出说明 包含 采购单号："这类条件永远命中 0 行。
  intersects: { label: '包含任一', test: (a, vals) => toArr(a).some((x) => vals.some((v) => hit(x, v))) },
  disjoint: { label: '不含任何一个', test: (a, vals) => !toArr(a).some((x) => vals.some((v) => hit(x, v))) },
  isAnyOf: { label: '属于', test: (a, vals) => vals.some((v) => looseEq(a, v)) },
  isNoneOf: { label: '不属于', test: (a, vals) => vals.every((v) => !looseEq(a, v)) },
};

function looseEq(a, b) {
  if (blank(a) && blank(b)) return true;
  if (a instanceof Date || b instanceof Date) {
    const x = a instanceof Date ? a.getTime() : Date.parse(a);
    const y = b instanceof Date ? b.getTime() : Date.parse(b);
    return Number.isFinite(x) && Number.isFinite(y) && x === y;
  }
  if (typeof a === 'number' || typeof b === 'number') return F.num(a) === F.num(b);
  return String(a) === String(b);
}

/** 多选/关联字段用精确匹配；文本字段再补一层"包含"（原有平台在文本上的 intersects 就是包含） */
function hit(x, v) {
  if (looseEq(x, v)) return true;
  if (typeof x === 'string' && typeof v === 'string' && v !== '' && x.includes(v)) return true;
  return false;
}

function cmp(a, b) {
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
  return F.num(a) - F.num(b);
}

/** 单条条件编译成谓词；操作符不认识就抛错，不猜 */
function compileCondition(cond) {
  if (!Array.isArray(cond) || cond.length < 2) {
    throw new ViewError('E_VIEW_COND', `条件格式不对：${JSON.stringify(cond)}`);
  }
  const [field, opRaw] = cond;
  const vals = Array.isArray(cond[2]) ? cond[2] : cond[2] === undefined ? [] : [cond[2]];
  const spec = OP[opRaw];
  if (!spec) {
    throw new ViewError('E_VIEW_OP', `未支持的筛选操作符：${opRaw}`, { field, op: opRaw });
  }
  return {
    field,
    op: opRaw,
    label: spec.label,
    values: vals,
    test: (row) => spec.test(row[field], vals),
  };
}

/**
 * 编译一个视图的 filter。
 * filter = { logic: 'and'|'or', conditions: [[field,op,[values]], ...] }
 * 返回 { predicate, conditions, logic, describe() }
 */
function compileFilter(filter) {
  if (!filter || !Array.isArray(filter.conditions) || filter.conditions.length === 0) {
    return { predicate: () => true, conditions: [], logic: 'and', describe: () => '全部记录' };
  }
  const logic = String(filter.logic || 'and').toLowerCase() === 'or' ? 'or' : 'and';
  const conds = filter.conditions.map(compileCondition);
  const predicate = logic === 'or'
    ? (row) => conds.some((c) => c.test(row))
    : (row) => conds.every((c) => c.test(row));
  const describe = () => conds
    .map((c) => `${c.field} ${c.label}${c.values.length ? ' ' + c.values.join('/') : ''}`)
    .join(logic === 'or' ? ' 或 ' : ' 且 ');
  return { predicate, conditions: conds, logic, describe };
}

/** 把视图定义 + 记录集变成可渲染的一页（筛选 → 排序 → 分组 → 分页） */
function applyView(view, rows, { page = 1, size = 20 } = {}) {
  let out = rows;
  let where = null;
  if (view && view.filter) {
    const c = compileFilter(view.filter);
    where = c.describe();
    out = out.filter(c.predicate);
  }
  const sort = (view && view.sort) || [];
  for (const s of [...sort].reverse()) {
    const field = Array.isArray(s) ? s[0] : s.field;
    const desc = Array.isArray(s) ? s[1] === 'desc' : s.desc === true;
    if (!field) continue;
    out = [...out].sort((a, b) => (desc ? -cmp(a[field], b[field]) : cmp(a[field], b[field])));
  }
  const total = out.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const p = Math.min(Math.max(1, page), pages);
  return {
    total, page: p, pages, size,
    where,
    rows: out.slice((p - 1) * size, p * size),
  };
}

module.exports = { ViewError, OP, compileCondition, compileFilter, applyView, looseEq, cmp };

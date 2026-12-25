'use strict';
/**
 * ledger/formula.js —— 公式引擎骨架（v0.1）
 *
 * 覆盖方案 5.1 的三条计算路径中的前两条：
 *   行内公式 → 词法 / 语法 / AST / 逐行求值（本文件完整实现）
 *   跨表聚合 → 表达式里 "[表].FILTER(...).[字段].LISTCOMBINE().SUM()" 这种链式写法
 *              不在本文件求值，而是在编译期拆成 aggregate 节点，交给 metrics.js 物化。
 *              行内公式里出现 aggregate 节点直接报 E_NEEDS_METRIC —— 这就是方案
 *              2.3 里"照搬会变成一千次全表扫描"的那道闸。
 *
 * 两条不可退让的规则：
 *   1. 未实现的函数必须显式抛错（E_UNSUPPORTED_FN），禁止静默返回 0（方案 5.3）；
 *   2. 金额一律整数分运算（方案 5.4），本文件只做数值计算，单位换算在展示层。
 *
 * 时间语义：Date 对象的 UTC 字段即 Asia/Shanghai 墙上时间，避免跨时区二次转换
 * （方案 3.3 第一条）。12 月 31 日 23:30 与 1 月 1 日 00:30 靠 offset 区分。
 */

const SH_OFFSET_MS = 8 * 3600 * 1000;

class FormulaError extends Error {
  constructor(code, message, extra) {
    super(message);
    this.name = 'FormulaError';
    this.code = code;
    if (extra) Object.assign(this, extra);
  }
}

/* ---------------- 时间小工具 ---------------- */

/** ISO 时间戳 → Shanghai 墙上时间 Date（UTC 字段可直读年/月/日/时） */
function wallDate(iso) {
  if (iso == null || iso === '') return null;
  if (iso instanceof Date) return iso;
  const t = typeof iso === 'number' ? iso : Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return new Date(t + SH_OFFSET_MS);
}

/** 墙上时间 → 可存盘的 ISO（真实 UTC 时刻） */
function toISO(wall) {
  if (!wall) return null;
  return new Date(wall.getTime() - SH_OFFSET_MS).toISOString();
}

const mkDate = (y, m, d) => new Date(Date.UTC(y, m - 1, d));
/* 注入时钟：把"今天"临时挪到某一天，用来按任意年月重算"本月"口径的指标。
   计算是同步的，调用方用 try/finally 复位即可，不做并发共享。 */
let CLOCK = null;
const setClock = (at) => { CLOCK = at ? new Date(at) : null; };
const today = () => {
  const base = CLOCK ? CLOCK.getTime() : Date.now();
  const n = new Date(base + SH_OFFSET_MS);
  return mkDate(n.getUTCFullYear(), n.getUTCMonth() + 1, n.getUTCDate());
};

/* ---------------- 聚合链提取 ---------------- */
/*
   [表名].FILTER(条件).[字段].LISTCOMBINE().SUM()
   → placeholder "AGG_0"，定义进 aggs[]
   条件里出现 CurrentValue.[x] 指候选行，[x] 指本行（外层）。 */

const AGG_FNS = new Set(['SUM', 'AVERAGE', 'MAX', 'MIN', 'COUNTA']);

function matchParen(src, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    const c = src[i];
    if (c === '"') { // 跳过字符串
      i++;
      while (i < src.length && src[i] !== '"') i++;
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  throw new FormulaError('E_PAREN', '括号不匹配');
}

function extractAggregates(src) {
  const aggs = [];
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"') {
      const start = i;
      i++;
      while (i < src.length && src[i] !== '"') i++;
      i++;
      out += src.slice(start, i);
      continue;
    }
    if (ch === '[') {
      const close = src.indexOf(']', i);
      if (close < 0) throw new FormulaError('E_BRACKET', '字段引用未闭合');
      const tableName = src.slice(i + 1, close);
      const after = close + 1;
      if (!src.startsWith('.FILTER(', after)) {
        out += src.slice(i, after); // 普通字段引用，原样留给词法分析
        i = after;
        continue;
      }
      const pOpen = after + 7; // '.FILTER' 长度为 7，pOpen 指向 '('
      const pClose = matchParen(src, pOpen);
      const filterSrc = src.slice(pOpen + 1, pClose);

      let j = pClose + 1;
      let field = null;
      let fn = null;
      while (j < src.length) {
        if (src.startsWith('.[', j)) {
          const e = src.indexOf(']', j + 2);
          if (e < 0) throw new FormulaError('E_BRACKET', '聚合字段未闭合');
          field = src.slice(j + 2, e);
          j = e + 1;
          continue;
        }
        const m = /^\.([A-Z]+)\(\)/.exec(src.slice(j));
        if (!m) break;
        if (AGG_FNS.has(m[1])) fn = m[1];
        j += m[0].length;
      }
      if (!fn) {
        throw new FormulaError('E_AGG_NO_FN', `聚合链缺少聚合函数：${tableName}`);
      }
      const idx = aggs.length;
      aggs.push({ table: tableName, filter: filterSrc, field, fn, raw: src.slice(i, j) });
      out += `AGG_${idx}`;
      i = j;
      continue;
    }
    out += ch;
    i++;
  }
  return { src: out, aggs };
}

/* ---------------- 词法 ---------------- */

const FUNC_STOP = new Set(['(', ')', ',']);

function tokenize(src) {
  const toks = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '"' || c === "'") {
      const q = c;
      let s = '';
      i++;
      while (i < src.length && src[i] !== q) {
        if (src[i] === '\\' && i + 1 < src.length) { s += src[i + 1]; i += 2; continue; }
        s += src[i++];
      }
      if (i >= src.length) throw new FormulaError('E_STRING', '字符串未闭合');
      i++;
      toks.push({ t: 'str', v: s });
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      let j = i;
      while (j < src.length && /[0-9.]/.test(src[j])) j++;
      toks.push({ t: 'num', v: Number(src.slice(i, j)) });
      i = j;
      continue;
    }
    if (c === '[') {
      const e = src.indexOf(']', i);
      if (e < 0) throw new FormulaError('E_BRACKET', '字段引用未闭合');
      toks.push({ t: 'ref', scope: 'outer', v: src.slice(i + 1, e) });
      i = e + 1;
      continue;
    }
    // CurrentValue.[字段] —— 聚合过滤条件里的候选行
    const cv = /^CurrentValue\s*\.\s*\[/.exec(src.slice(i));
    if (cv) {
      const e = src.indexOf(']', i + cv[0].length);
      if (e < 0) throw new FormulaError('E_BRACKET', 'CurrentValue 引用未闭合');
      toks.push({ t: 'ref', scope: 'current', v: src.slice(i + cv[0].length, e) });
      i = e + 1;
      continue;
    }
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
    if (id) { toks.push({ t: 'id', v: id[0] }); i += id[0].length; continue; }
    const op = ['&&', '||', '>=', '<=', '!=', '<>', '=='].find((o) => src.startsWith(o, i));
    if (op) { toks.push({ t: 'op', v: op === '<>' ? '!=' : op === '==' ? '=' : op }); i += op.length; continue; }
    if ('+-*/=<>!&'.includes(c)) { toks.push({ t: 'op', v: c }); i++; continue; }
    if ('(),.'.includes(c)) { toks.push({ t: 'punc', v: c }); i++; continue; }
    throw new FormulaError('E_TOKEN', `无法识别的字符：${c}`);
  }
  return toks;
}

/* ---------------- 语法（优先级爬升） ---------------- */

function parse(src) {
  const toks = tokenize(src);
  let pos = 0;
  const peek = () => toks[pos];
  const eat = (t, v) => {
    const x = peek();
    if (!x || x.t !== t || (v !== undefined && x.v !== v)) {
      throw new FormulaError('E_SYNTAX', `期望 ${v || t}，实际 ${x ? x.v : '末尾'}`);
    }
    pos++;
    return x;
  };
  const isOp = (v) => peek() && peek().t === 'op' && peek().v === v;

  /* 关联取值链：[关联字段].[子字段]、[字段].ARRAYJOIN(",")、[关联].[金额].SUM()
     这是"沿关联关系取值"，与 [表].FILTER(...) 的整表扫描是两条不同的路径。 */
  function postfix(node) {
    for (;;) {
      const x = peek();
      if (!(x && x.t === 'punc' && x.v === '.')) return node;
      pos++;
      const n = peek();
      if (n && n.t === 'ref') {
        pos++;
        node = { k: 'member', a: node, name: n.v };
        continue;
      }
      if (n && n.t === 'id') {
        pos++;
        const args = [];
        if (peek() && peek().t === 'punc' && peek().v === '(') {
          pos++;
          if (!(peek() && peek().t === 'punc' && peek().v === ')')) {
            for (;;) {
              args.push(orExpr());
              if (peek() && peek().t === 'punc' && peek().v === ',') { pos++; continue; }
              break;
            }
          }
          eat('punc', ')');
        }
        node = { k: 'chain', a: node, name: n.v.toUpperCase(), args };
        continue;
      }
      throw new FormulaError('E_SYNTAX', '点号后应当是字段或函数');
    }
  }

  function primary() {
    const x = peek();
    if (!x) throw new FormulaError('E_SYNTAX', '表达式不完整');
    if (x.t === 'num') { pos++; return { k: 'num', v: x.v }; }
    if (x.t === 'str') { pos++; return { k: 'str', v: x.v }; }
    if (x.t === 'ref') { pos++; return postfix({ k: 'ref', scope: x.scope, name: x.v }); }
    if (x.t === 'id') {
      pos++;
      if (peek() && peek().t === 'punc' && peek().v === '(') {
        pos++;
        const args = [];
        if (!(peek() && peek().t === 'punc' && peek().v === ')')) {
          for (;;) {
            args.push(orExpr());
            if (peek() && peek().t === 'punc' && peek().v === ',') { pos++; continue; }
            break;
          }
        }
        eat('punc', ')');
        return { k: 'call', name: x.v.toUpperCase(), args };
      }
      // 裸标识符：常量字面量与 AGG_n 占位符
      if (x.v === 'TRUE') return { k: 'num', v: 1 };
      if (x.v === 'FALSE') return { k: 'num', v: 0 };
      if (x.v === 'NULL') return { k: 'str', v: '' };
      const m = /^AGG_(\d+)$/.exec(x.v);
      if (m) return { k: 'agg', idx: Number(m[1]) };
      throw new FormulaError('E_SYNTAX', `未知标识符：${x.v}`);
    }
    if (x.t === 'punc' && x.v === '(') { pos++; const e = orExpr(); eat('punc', ')'); return e; }
    throw new FormulaError('E_SYNTAX', `意外的记号：${x.v}`);
  }

  function unary() {
    if (isOp('-')) { pos++; return { k: 'un', op: '-', a: unary() }; }
    if (isOp('!')) { pos++; return { k: 'un', op: '!', a: unary() }; }
    if (isOp('+')) { pos++; return unary(); }
    return primary();
  }

  function mul() {
    let a = unary();
    while (isOp('*') || isOp('/')) { const op = peek().v; pos++; a = { k: 'bin', op, a, b: unary() }; }
    return a;
  }
  function add() {
    let a = mul();
    // 原有平台里 & 是文本拼接，与 + - 同级
    while (isOp('+') || isOp('-') || isOp('&')) { const op = peek().v; pos++; a = { k: 'bin', op, a, b: mul() }; }
    return a;
  }
  function cmp() {
    let a = add();
    if (peek() && peek().t === 'op' && ['=', '!=', '>', '<', '>=', '<='].includes(peek().v)) {
      const op = peek().v; pos++; a = { k: 'bin', op, a, b: add() };
    }
    return a;
  }
  function andExpr() {
    let a = cmp();
    while (isOp('&&')) { pos++; a = { k: 'bin', op: '&&', a, b: cmp() }; }
    return a;
  }
  function orExpr() {
    let a = andExpr();
    while (isOp('||')) { pos++; a = { k: 'bin', op: '||', a, b: andExpr() }; }
    return a;
  }

  const ast = orExpr();
  if (pos < toks.length) throw new FormulaError('E_SYNTAX', `多余内容：${toks[pos].v}`);
  return ast;
}

/* ---------------- 求值 ---------------- */

const truthy = (v) => {
  if (v == null || v === '' || v === false || v === 0) return false;
  if (Array.isArray(v)) return v.length > 0;
  return true;
};
const num = (v) => {
  if (v == null || v === '') return 0;
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const n = Number(v);
  return Number.isNaN(n) ? 0 : n;
};
const flat = (args) => args.reduce((acc, x) => acc.concat(Array.isArray(x) ? flat(x) : [x]), []);
const pad = (n, w = 2) => String(n).padStart(w, '0');
/** 日期函数统一入口：本地 datetime 可能是 ISO 字符串，也可能是 Date */
const asDate = (v) => (v instanceof Date ? v : typeof v === 'string' ? wallDate(v) : null);

function fmtDate(d, f) {
  return f
    .replace(/YYYY/g, d.getUTCFullYear())
    .replace(/MM/g, pad(d.getUTCMonth() + 1))
    .replace(/DD/g, pad(d.getUTCDate()))
    .replace(/HH/g, pad(d.getUTCHours()))
    .replace(/mm/g, pad(d.getUTCMinutes()))
    .replace(/ss/g, pad(d.getUTCSeconds()));
}

/* 函数约定：实参一律是 AST 节点，函数内部用 ev() 取用时才求值。
   这样 IF / IFS / IFERROR / AND / OR 只算命中的分支，死分支里的错误不会冒出来。 */

const FN = {
  IF: (a, ctx) => (truthy(ev(a[0], ctx)) ? ev(a[1], ctx) : ev(a[2], ctx)),
  IFS: (a, ctx) => {
    for (let i = 0; i + 1 < a.length; i += 2) if (truthy(ev(a[i], ctx))) return ev(a[i + 1], ctx);
    throw new FormulaError('E_IFS_NO_MATCH', 'IFS 没有任何条件成立');
  },
  IFERROR: (a, ctx) => { try { return ev(a[0], ctx); } catch (e) { if (e.code === 'E_UNSUPPORTED_FN') throw e; return ev(a[1], ctx); } },
  AND: (a, ctx) => a.every((x) => truthy(ev(x, ctx))),
  OR: (a, ctx) => a.some((x) => truthy(ev(x, ctx))),
  IFBLANK: (a, ctx) => { const v = ev(a[0], ctx); return v == null || v === '' ? ev(a[1], ctx) : v; },
  ISBLANK: (a, ctx) => { const v = ev(a[0], ctx); return v == null || v === '' || (Array.isArray(v) && v.length === 0); },
  NOT: (a, ctx) => !truthy(ev(a[0], ctx)),
  LEFT: (a, ctx) => String(ev(a[0], ctx) ?? '').slice(0, num(ev(a[1], ctx))),
  RIGHT: (a, ctx) => { const s = String(ev(a[0], ctx) ?? ''); const n = num(ev(a[1], ctx)); return n ? s.slice(-n) : ''; },
  MID: (a, ctx) => { const s = String(ev(a[0], ctx) ?? ''); const st = num(ev(a[1], ctx)); return s.slice(st - 1, st - 1 + num(ev(a[2], ctx))); },
  FIND: (a, ctx) => { const i = String(ev(a[1], ctx) ?? '').indexOf(String(ev(a[0], ctx) ?? '')); return i < 0 ? 0 : i + 1; },
  SUBSTITUTE: (a, ctx) => String(ev(a[0], ctx) ?? '').split(String(ev(a[1], ctx) ?? '')).join(String(ev(a[2], ctx) ?? '')),
  CONTAINTEXT: (a, ctx) => String(ev(a[0], ctx) ?? '').includes(String(ev(a[1], ctx) ?? '')),
  ARRAYJOIN: (a, ctx) => flat([ev(a[0], ctx)]).join(ev(a[1], ctx) == null ? ',' : String(ev(a[1], ctx))),
  FIRST: (a, ctx) => { const f = flat([ev(a[0], ctx)]); return f.length ? f[0] : null; },
  TEXT: (a, ctx) => {
    let v = ev(a[0], ctx);
    const f = a[1] ? String(ev(a[1], ctx)) : '';
    // 本地 datetime 字段存的是 ISO 字符串，格式化前先转成墙上时间
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}([T ]|$)/.test(v)) v = wallDate(v);
    if (v instanceof Date) return f ? fmtDate(v, f) : fmtDate(v, 'YYYY-MM-DD');
    if (typeof v === 'number') return f.includes('.') ? v.toFixed((f.split('.')[1] || '').length) : String(v);
    return v == null ? '' : String(v);
  },
  VALUE: (a, ctx) => num(ev(a[0], ctx)),
  ROUND: (a, ctx) => { const d = a[1] ? num(ev(a[1], ctx)) : 0; const p = 10 ** d; return Math.round(num(ev(a[0], ctx)) * p) / p; },
  MOD: (a, ctx) => num(ev(a[0], ctx)) % num(ev(a[1], ctx)),
  SUM: (a, ctx) => flat(a.map((x) => ev(x, ctx))).reduce((s, x) => s + num(x), 0),
  MAX: (a, ctx) => Math.max(...flat(a.map((x) => ev(x, ctx))).map(num), 0),
  MIN: (a, ctx) => Math.min(...flat(a.map((x) => ev(x, ctx))).map(num)),
  COUNTA: (a, ctx) => flat(a.map((x) => ev(x, ctx))).filter((x) => x != null && x !== '').length,
  TODAY: () => today(),
  DATE: (a, ctx) => mkDate(num(ev(a[0], ctx)), num(ev(a[1], ctx)) || 1, num(ev(a[2], ctx)) || 1),
  TODATE: (a, ctx) => wallDate(ev(a[0], ctx)),
  YEAR: (a, ctx) => { const d = asDate(ev(a[0], ctx)); return d ? d.getUTCFullYear() : 0; },
  MONTH: (a, ctx) => { const d = asDate(ev(a[0], ctx)); return d ? d.getUTCMonth() + 1 : 0; },
  DAY: (a, ctx) => { const d = asDate(ev(a[0], ctx)); return d ? d.getUTCDate() : 0; },
  DATEDIF: (a, ctx) => {
    const x = asDate(ev(a[0], ctx)); const y = asDate(ev(a[1], ctx));
    if (!(x instanceof Date) || !(y instanceof Date)) return 0;
    const unit = String(ev(a[2], ctx) || 'D').toUpperCase();
    const days = Math.floor((y - x) / 86400000);
    if (unit === 'D') return days;
    if (unit === 'M') return (y.getUTCFullYear() - x.getUTCFullYear()) * 12 + (y.getUTCMonth() - x.getUTCMonth());
    if (unit === 'Y') return y.getUTCFullYear() - x.getUTCFullYear();
    return days;
  },
};

function ev(n, ctx) {
  switch (n.k) {
    case 'num': return n.v;
    case 'str': return n.v;
    case 'ref': {
      const row = n.scope === 'current' ? (ctx.cur || ctx.row) : ctx.row;
      return row ? row[n.name] : null;
    }
    case 'agg': {
      if (!ctx.allowAggregate) {
        const e = new FormulaError('E_NEEDS_METRIC', '行内公式里出现了跨表聚合，必须改写成指标定义', { agg: ctx.aggDefs && ctx.aggDefs[n.idx] });
        throw e;
      }
      return ctx.aggs[n.idx];
    }
    case 'member': {
      const v = ev(n.a, ctx);
      if (Array.isArray(v)) return v.map((r) => (r && typeof r === 'object' ? r[n.name] : null)).filter((x) => x != null);
      return v && typeof v === 'object' ? v[n.name] ?? null : null;
    }
    case 'chain': {
      // 沿关联关系取值后的聚合：SUM / AVERAGE / MAX / MIN / COUNTA / ARRAYJOIN / FIRST / DISTINCT
      const v = ev(n.a, ctx);
      const arr = Array.isArray(v) ? v : [v];
      const sep = () => (n.args.length ? String(ev(n.args[0], ctx) ?? '') : ',');
      switch (n.name) {
        case 'SUM': return arr.reduce((s, x) => s + num(x), 0);
        case 'AVERAGE': return arr.length ? arr.reduce((s, x) => s + num(x), 0) / arr.length : 0;
        case 'MAX': return arr.length ? Math.max(...arr.map(num)) : 0;
        case 'MIN': return arr.length ? Math.min(...arr.map(num)) : 0;
        case 'COUNTA': return arr.filter((x) => !blank(x)).length;
        case 'ARRAYJOIN': return arr.filter((x) => !blank(x)).map((x) => String(x)).join(sep());
        case 'FIRST': return arr.length ? arr[0] ?? null : null;
        case 'DISTINCT': return [...new Set(arr.filter((x) => !blank(x)))];
        default:
          throw new FormulaError('E_UNSUPPORTED_FN', `未实现的关联取值：.${n.name}()`, { fn: n.name });
      }
    }
    case 'un': {
      const v = ev(n.a, ctx);
      return n.op === '-' ? -num(v) : !truthy(v);
    }
    case 'bin': {
      const { op } = n;
      if (op === '&&') return truthy(ev(n.a, ctx)) && truthy(ev(n.b, ctx));
      if (op === '||') return truthy(ev(n.a, ctx)) || truthy(ev(n.b, ctx));
      const a = ev(n.a, ctx);
      const b = ev(n.b, ctx);
      if (op === '&') return String(a ?? '') + String(b ?? '');
      if (op === '=') return eq(a, b);
      if (op === '!=') return !eq(a, b);
      if (op === '>') return cmpv(a, b) > 0;
      if (op === '<') return cmpv(a, b) < 0;
      if (op === '>=') return cmpv(a, b) >= 0;
      if (op === '<=') return cmpv(a, b) <= 0;
      if (op === '+') {
        if (typeof a === 'string' || typeof b === 'string') return String(a ?? '') + String(b ?? '');
        if (a instanceof Date && typeof b !== 'object') return new Date(a.getTime() + num(b) * 86400000);
        return num(a) + num(b);
      }
      if (op === '-') {
        // 日期减天数仍是日期：原有平台里 DATE(...)+[日序]-1 这种写法很常见
        if (a instanceof Date && !(b instanceof Date)) return new Date(a.getTime() - num(b) * 86400000);
        return num(a) - num(b);
      }
      if (op === '*') return num(a) * num(b);
      if (op === '/') { const d = num(b); return d === 0 ? null : num(a) / d; }
      throw new FormulaError('E_OP', `未知运算符：${op}`);
    }
    case 'call': {
      const fnName = n.name;
      const impl = FN[fnName];
      if (!impl) {
        // 方案 5.3：未实现的函数显式报错，绝不静默返回 0
        throw new FormulaError('E_UNSUPPORTED_FN', `未实现的函数：${fnName}`, { fn: fnName });
      }
      // 所有函数都拿到原始 AST 实参，自己决定求值时机（IF 这类只算命中分支）
      return impl(n.args, ctx);
    }
    default:
      throw new FormulaError('E_AST', `未知节点：${n.k}`);
  }
}

const blank = (v) => v == null || v === '';
function eq(a, b) {
  if (blank(a) && blank(b)) return true;
  if (a instanceof Date || b instanceof Date) {
    const x = a instanceof Date ? a.getTime() : null;
    const y = b instanceof Date ? b.getTime() : null;
    return x !== null && y !== null && x === y;
  }
  if (typeof a === 'number' || typeof b === 'number') return num(a) === num(b);
  return String(a) === String(b);
}
function cmpv(a, b) {
  // 日期与 ISO 串混着比：原有平台里 [完成时间]>DATE("2025-12-31") 很常见，
  // 本地完成时间存的是 ISO 串，不换算就会算出 NaN，比较恒为 false
  if (a instanceof Date || b instanceof Date) {
    const x = a instanceof Date ? a.getTime() : (typeof a === 'string' ? Date.parse(a) : num(a));
    const y = b instanceof Date ? b.getTime() : (typeof b === 'string' ? Date.parse(b) : num(b));
    if (Number.isFinite(x) && Number.isFinite(y)) return x - y;
  }
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
  return num(a) - num(b);
}

/* ---------------- 对外接口 ---------------- */

/**
 * 编译表达式。返回 { ast, aggs, refs, needMetric, src }
 * needMetric=true 表示里面有跨表聚合，必须走 metrics.js 物化。
 */
function compile(src) {
  const raw = String(src || '');
  const { src: reduced, aggs } = extractAggregates(raw);
  const ast = parse(reduced);
  const filterAsts = aggs.map((a) => (a.filter ? parse(a.filter) : null));
  const refs = new Set();
  const walk = (n) => {
    if (!n) return;
    if (n.k === 'ref') refs.add(n.name);
    if (n.a) walk(n.a);
    if (n.b) walk(n.b);
    if (n.args) n.args.forEach(walk);
  };
  walk(ast);
  filterAsts.forEach(walk);
  return { src: raw, ast, aggs, filterAsts, refs: [...refs], needMetric: aggs.length > 0 };
}

/** 行内求值：row 是当前行的字段字典（字段名 → 值） */
function evaluate(compiled, row, opts = {}) {
  return ev(compiled.ast, { row, cur: row, ...opts });
}

/** 求一个聚合节点的值。rowsOf(表名) 由调用方提供，通常是 year.js 的按年记录集 */
function evalAggregate(agg, filterAst, outerRow, rowsOf) {
  const rows = rowsOf(agg.table);
  if (!Array.isArray(rows)) {
    throw new FormulaError('E_NO_TABLE', `聚合源表不可用：${agg.table}`);
  }
  const hit = filterAst
    ? rows.filter((r) => truthy(ev(filterAst, { row: outerRow, cur: r, allowAggregate: false })))
    : rows;
  const vals = agg.field ? hit.map((r) => r[agg.field]) : hit;
  switch (agg.fn) {
    case 'SUM': return vals.reduce((s, v) => s + num(v), 0);
    case 'AVERAGE': return vals.length ? vals.reduce((s, v) => s + num(v), 0) / vals.length : 0;
    case 'MAX': return vals.length ? Math.max(...vals.map(num)) : 0;
    case 'MIN': return vals.length ? Math.min(...vals.map(num)) : 0;
    case 'COUNTA': return vals.filter((v) => !blank(v)).length;
    default: throw new FormulaError('E_AGG_FN', `未实现的聚合：${agg.fn}`);
  }
}

/** 给指标用：编译结果 + 记录集解析器 → 数值 */
function evaluateMetric(compiled, rowsOf, outerRow = {}) {
  const aggs = compiled.aggs.map((a, i) => evalAggregate(a, compiled.filterAsts[i], outerRow, rowsOf));
  return ev(compiled.ast, { row: outerRow, cur: outerRow, aggs, allowAggregate: true });
}

module.exports = {
  FormulaError, SH_OFFSET_MS,
  wallDate, toISO, mkDate, today, setClock,
  extractAggregates, tokenize, parse, compile, evaluate, evalAggregate, evaluateMetric,
  FN, truthy, num,
  shYear: (iso) => { const d = wallDate(iso); return d ? d.getUTCFullYear() : null; },
  shMonth: (iso) => { const d = wallDate(iso); return d ? `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}` : null; },
  shDay: (iso) => { const d = wallDate(iso); return d ? `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` : null; },
};

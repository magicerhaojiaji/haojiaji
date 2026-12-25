/* Shared formula engine for the approval designer, runtime renderer and server. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ApprovalFormula = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const FUNCTIONS = new Set(['SUM', 'AVERAGE', 'AVG', 'MAX', 'MIN', 'ROUND', 'ABS', 'CEIL', 'FLOOR']);
  const IDENT = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)?$/;
  function fail(message) { const error = new Error(message); error.code = 'FORMULA_INVALID'; throw error; }
  function tokenize(source) {
    if (typeof source !== 'string' || !source.trim() || source.length > 300) fail('计算公式不能为空，且不能超过 300 个字符');
    const tokens = []; let i = 0;
    while (i < source.length) {
      const ch = source[i];
      if (/\s/.test(ch)) { i++; continue; }
      if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(source[i + 1] || ''))) {
        const m = /^[0-9]+(?:\.[0-9]+)?/.exec(source.slice(i));
        if (!m) fail('计算公式中的数字格式不正确');
        tokens.push({ type: 'number', value: Number(m[0]) }); i += m[0].length; continue;
      }
      if (/[A-Za-z_]/.test(ch)) {
        const m = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?/.exec(source.slice(i));
        const word = m[0];
        if (word.includes('.')) { tokens.push({ type: 'ref', value: word }); }
        else if (FUNCTIONS.has(word.toUpperCase())) { tokens.push({ type: 'func', value: word.toUpperCase() }); }
        else { tokens.push({ type: 'ref', value: word }); }
        i += word.length; continue;
      }
      if (ch === '[') {
        const close = source.indexOf(']', i + 1);
        if (close < 0) fail('计算公式中的字段引用缺少 ]');
        const inner = source.slice(i + 1, close);
        const dot = inner.indexOf('.');
        const base = dot < 0 ? inner : inner.slice(0, dot);
        const column = dot < 0 ? '' : inner.slice(dot + 1);
        if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(base) || (dot >= 0 && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(column))) fail('计算公式中的字段标识不合法');
        let end = close + 1;
        let suffix = column;
        if (!suffix) {
          const after = /^\.([A-Za-z_][A-Za-z0-9_]*)/.exec(source.slice(end));
          if (after) { suffix = after[1]; end += after[0].length; }
        }
        tokens.push({ type: 'ref', value: base + (suffix ? '.' + suffix : '') });
        i = end; continue;
      }
      if ('+-*/(),'.includes(ch)) {
        // Keep hyphen inside a field id from being read as subtraction: ids use underscores here.
        tokens.push({ type: ch, value: ch }); i++; continue;
      }
      fail(`计算公式含有不支持的字符：${ch}`);
    }
    return tokens;
  }
  function parse(source) {
    const tokens = tokenize(source); let at = 0;
    const peek = () => tokens[at], take = type => {
      const token = tokens[at];
      if (!token || (type && token.type !== type)) fail('计算公式不完整或括号、逗号未配对');
      at++; return token;
    };
    function primary() {
      const token = peek();
      if (!token) fail('计算公式不完整');
      if (token.type === 'number') { take(); return { kind: 'number', value: token.value }; }
      if (token.type === 'ref') { take(); return { kind: 'ref', name: token.value }; }
      if (token.type === 'func') {
        take(); take('('); const args = [];
        if (peek()?.type !== ')') {
          args.push(expr());
          while (peek()?.type === ',') { take(','); args.push(expr()); }
        }
        take(')');
        if (!args.length) fail(`函数 ${token.value} 至少需要一个参数`);
        return { kind: 'call', name: token.value, args };
      }
      if (token.type === '(') { take('('); const inner = expr(); take(')'); return inner; }
      if (token.type === '-') { take('-'); return { kind: 'neg', arg: primary() }; }
      if (token.type === '+') { take('+'); return primary(); }
      fail('计算公式语法不正确');
    }
    function term() {
      let left = primary();
      while (['*', '/'].includes(peek()?.type)) {
        const op = take().type; const right = primary(); left = { kind: 'binary', op, left, right };
      }
      return left;
    }
    function expr() {
      let left = term();
      while (['+', '-'].includes(peek()?.type)) {
        const op = take().type; const right = term(); left = { kind: 'binary', op, left, right };
      }
      return left;
    }
    const tree = expr();
    if (at !== tokens.length) fail('计算公式含有无法识别的内容');
    return tree;
  }
  function refsOf(tree, out = new Set()) {
    if (tree.kind === 'ref') out.add(tree.name);
    else if (tree.kind === 'neg') refsOf(tree.arg, out);
    else if (tree.kind === 'binary') { refsOf(tree.left, out); refsOf(tree.right, out); }
    else if (tree.kind === 'call') tree.args.forEach(arg => refsOf(arg, out));
    return out;
  }
  function references(source) { return [...refsOf(parse(source))]; }
  function flatten(value, out) {
    if (Array.isArray(value)) value.forEach(item => flatten(item, out));
    else if (typeof value === 'number' && Number.isFinite(value)) out.push(value);
    else if (value === undefined || value === null || value === '') { /* missing numeric cell ignored */ }
    else fail('计算公式只能引用数值字段或数值列');
    return out;
  }
  function num(value, op) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (Array.isArray(value)) { const flat = flatten(value, []).filter(Number.isFinite); return flat.reduce((a, b) => a + b, 0); }
    if (value === undefined || value === null || value === '') return 0;
    fail(`计算公式的 ${op || '运算'} 数不是有效数字`);
  }
  function roundHalfUp(value, digits) {
    if (!Number.isInteger(digits) || digits < 0 || digits > 10) fail('ROUND 的位数需为 0–10 的整数');
    const factor = 10 ** digits; const sign = value < 0 ? -1 : 1;
    return sign * Math.round((Math.abs(value) + Number.EPSILON) * factor) / factor;
  }
  function evaluate(source, values) {
    const tree = typeof source === 'string' ? parse(source) : source;
    const ctx = values || {};
    function run(node) {
      if (node.kind === 'number') return node.value;
      if (node.kind === 'ref') {
        if (!Object.prototype.hasOwnProperty.call(ctx, node.name.split('.')[0])) return 0;
        const base = ctx[node.name.split('.')[0]];
        if (!node.name.includes('.')) return base;
        const column = node.name.split('.')[1];
        if (!Array.isArray(base)) return [];
        return base.map(row => row && typeof row === 'object' ? row[column] : undefined);
      }
      if (node.kind === 'neg') return -num(run(node.arg));
      if (node.kind === 'binary') {
        const a = num(run(node.left), node.op), b = num(run(node.right), node.op);
        if (node.op === '+') return a + b;
        if (node.op === '-') return a - b;
        if (node.op === '*') return a * b;
        if (b === 0) fail('计算公式无法计算：除数不能为 0');
        return a / b;
      }
      if (node.kind === 'call') {
        const raw = node.args.map(run);
        if (node.name === 'ROUND') {
          if (raw.length !== 2) fail('ROUND 需要两个参数：数值与小数位数');
          return roundHalfUp(num(raw[0], 'ROUND'), num(raw[1], 'ROUND'));
        }
        const nums = raw.flatMap(arg => flatten(arg, []));
        if (!nums.length) return 0;
        if (node.name === 'SUM') return nums.reduce((a, b) => a + b, 0);
        if (node.name === 'AVERAGE' || node.name === 'AVG') return nums.reduce((a, b) => a + b, 0) / nums.length;
        if (node.name === 'MAX') return Math.max(...nums);
        if (node.name === 'MIN') return Math.min(...nums);
        if (node.name === 'ABS') { if (raw.length !== 1) fail('ABS 需要一个参数'); return Math.abs(num(raw[0], 'ABS')); }
        if (node.name === 'CEIL') { if (raw.length !== 1) fail('CEIL 需要一个参数'); return Math.ceil(num(raw[0], 'CEIL')); }
        if (node.name === 'FLOOR') { if (raw.length !== 1) fail('FLOOR 需要一个参数'); return Math.floor(num(raw[0], 'FLOOR')); }
        fail(`不支持的函数：${node.name}`);
      }
      fail('计算公式语法不正确');
    }
    const result = run(tree);
    if (typeof result !== 'number' || !Number.isFinite(result)) fail('计算公式结果不是有效数字');
    return Math.round(result * 100) / 100;
  }
  return { parse, references, evaluate, IDENT };
});

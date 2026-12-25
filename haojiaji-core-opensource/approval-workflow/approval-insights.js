'use strict';

// Pure read-only projections over claims the caller is already allowed to see.
// Privacy filtering happens in the caller (CLAIM_ACCESS participants only).
const DAY = 864e5;
const CLOSED = ['已通过', '待付款', '已付款', '已驳回', '已撤回', '已作废'];
const APPROVED = ['已通过', '待付款', '已付款'];
const OPEN = ['待审批', '转人工'];
const BUILTIN_COLUMNS = new Map();

const pad = n => String(n).padStart(2, '0');
function dayOf(value) {
  if (!value) return '';
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : '';
  return new Date(d.getTime() + 8 * 3600e3).toISOString().slice(0, 10);
}
function validDay(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return '';
  const d = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().startsWith(value) ? value : '';
}
function addDays(day, delta) { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + delta); return d.toISOString().slice(0, 10); }
function mondayOf(day) { const d = new Date(`${day}T00:00:00Z`); const dow = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - dow); return d.toISOString().slice(0, 10); }
function bucketOf(day, granularity) {
  if (granularity === 'month') return day.slice(0, 7);
  if (granularity === 'week') return mondayOf(day);
  return day;
}
function nextBucket(label, granularity) {
  if (granularity === 'month') { const [y, m] = label.split('-').map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${pad(m + 1)}`; }
  return addDays(label, granularity === 'week' ? 7 : 1);
}
function rangeDays(from, to) {
  const out = []; let cur = from; let guard = 0;
  while (cur <= to && guard++ < 3700) { out.push(cur); cur = addDays(cur, 1); }
  return out;
}
function valueText(value) {
  if (value == null) return '';
  if (Array.isArray(value)) return value.map(valueText).join(' ');
  if (typeof value === 'object') return Object.values(value).map(valueText).join(' ');
  return String(value);
}
function matchesText(value, needle) {
  if (!needle) return true;
  return valueText(value).toLocaleLowerCase().includes(needle);
}
function fieldsOf(claim, defsMap, builtinsMap) {
  if (claim.fieldDefinitions && claim.fieldDefinitions.length) return claim.fieldDefinitions;
  if (claim.type && defsMap.has(claim.type)) return defsMap.get(claim.type).config.fields || [];
  const builtin = builtinsMap.get(claim.type);
  if (builtin && Array.isArray(builtin.fields)) return builtin.fields.map(field => ({ id: field.k, title: field.n || field.k, type: field.t }));
  return Object.keys(claim.fields || {}).map(key => ({ id: key, title: key, type: 'text' }));
}
function templateMeta(claim, defsMap, builtinsMap) {
  const def = defsMap.get(claim.type); const builtin = builtinsMap.get(claim.type);
  return {
    id: claim.type,
    name: claim.typeName || def?.name || builtin?.short || '审批',
    category: def ? (def.folder || '未分类') : builtin ? (builtin.group || builtin.folder || '其他') : '其他',
    custom: !!def || !!claim.customRun,
  };
}
function publicColumns(claim, defsMap, builtinsMap) {
  return fieldsOf(claim, defsMap, builtinsMap).map(field => {
    const column = { id: field.id || field.k, title: field.title || field.n || field.k, type: field.type || field.t || 'text', source: 'field' };
    if (Array.isArray(field.columns)) column.columns = field.columns.map(item => ({ id: item.id, title: item.title, type: item.type }));
    return column;
  });
}
function rowOf(claim, defsMap, builtinsMap) {
  const meta = templateMeta(claim, defsMap, builtinsMap);
  return {
    serial: claim.serial, type: claim.type, typeName: meta.name, category: meta.category,
    person: claim.person, amount: Number(claim.amount) || 0, status: claim.status, statusText: claim.statusText || claim.status,
    createdAt: claim.createdAt || '', updatedAt: claim.updatedAt || '', definitionRevision: claim.definitionRevision ?? null,
    fields: claim.fields || {},
  };
}
function sortRows(rows, columns, sort, order) {
  const dir = order === 'asc' ? 1 : -1;
  const column = columns.find(item => item.id === sort);
  const source = column?.source || (['createdAt', 'amount', 'serial', 'person', 'status'].includes(sort) ? 'base' : 'field');
  const fieldId = source === 'field' ? sort : null;
  const keyOf = row => {
    if (!fieldId) return row[sort] ?? '';
    return row.fields[fieldId] ?? '';
  };
  return rows.sort((a, b) => {
    let x = keyOf(a), y = keyOf(b);
    if (typeof x === 'number' && typeof y === 'number') return (x - y) * dir;
    x = valueText(x); y = valueText(y);
    if (x === y) return String(b.serial).localeCompare(String(a.serial));
    return x.localeCompare(y, 'zh-CN') * dir;
  });
}
function listData(claims, indexes, query = {}) {
  const { defsMap, builtinsMap } = indexes;
  const type = typeof query.type === 'string' ? query.type : '';
  const status = typeof query.status === 'string' ? query.status : '';
  const person = typeof query.person === 'string' ? query.person : '';
  const from = validDay(query.from), to = validDay(query.to);
  const keyword = typeof query.keyword === 'string' ? query.keyword.trim().toLocaleLowerCase() : '';
  const fieldKey = typeof query.fieldKey === 'string' ? query.fieldKey : '';
  const fieldValue = typeof query.fieldValue === 'string' ? query.fieldValue.trim().toLocaleLowerCase() : '';
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const pageSize = Math.min(100, Math.max(1, Number.parseInt(query.pageSize, 10) || 20));
  const types = new Map(); const persons = new Set(); const statuses = new Set();
  for (const claim of claims) {
    const meta = templateMeta(claim, defsMap, builtinsMap);
    if (meta.id) types.set(meta.id, meta.name);
    if (claim.person) persons.add(claim.person);
    if (claim.statusText || claim.status) statuses.add(claim.statusText || claim.status);
  }
  const filtered = claims.filter(claim => {
    const meta = templateMeta(claim, defsMap, builtinsMap);
    if (type && meta.id !== type) return false;
    if (status && (claim.statusText || claim.status) !== status) return false;
    if (person && claim.person !== person) return false;
    const created = dayOf(claim.createdAt);
    if (from && created < from) return false;
    if (to && created > to) return false;
    if (keyword && !matchesText([claim.serial, meta.name, claim.person, claim.statusText || claim.status, claim.fields], keyword)) return false;
    if (fieldKey) {
      if (fieldValue && !matchesText((claim.fields || {})[fieldKey], fieldValue)) return false;
      if (!fieldValue && !Object.prototype.hasOwnProperty.call(claim.fields || {}, fieldKey)) return false;
    }
    return true;
  });
  let columns;
  if (type) {
    const sample = filtered[0] || claims.find(claim => templateMeta(claim, defsMap, builtinsMap).id === type);
    const def = defsMap.get(type); const builtin = builtinsMap.get(type);
    columns = sample ? publicColumns(sample, defsMap, builtinsMap)
      : def ? (def.config.fields || []).map(f => ({ id: f.id, title: f.title, type: f.type, source: 'field', ...(Array.isArray(f.columns) ? { columns: f.columns.map(item => ({ id: item.id, title: item.title, type: item.type })) } : {}) }))
        : builtin ? (builtin.fields || []).map(f => ({ id: f.k, title: f.n || f.k, type: f.t, source: 'field' })) : [];
  } else {
    columns = [{ id: 'typeName', title: '审批模板', source: 'base' }, { id: 'person', title: '发起人', source: 'base' }, { id: 'amount', title: '金额（元）', source: 'base' }, { id: 'statusText', title: '状态', source: 'base' }, { id: 'createdAt', title: '提交时间', source: 'base' }];
  }
  const rows = sortRows(filtered.map(claim => rowOf(claim, defsMap, builtinsMap)), columns, typeof query.sort === 'string' && query.sort ? query.sort : 'createdAt', query.order === 'asc' ? 'asc' : 'desc');
  const total = rows.length;
  const start = (page - 1) * pageSize;
  return {
    ok: true, columns, rows: rows.slice(start, start + pageSize), total, page, pageSize,
    filters: { types: [...types].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')),
      persons: [...persons].sort((a, b) => a.localeCompare(b, 'zh-CN')), statuses: [...statuses].sort() },
  };
}

function currentNodeOf(claim) {
  if (claim.customRun) {
    const run = claim.customRun;
    if (run.status === 'approved') return '已完成';
    if (run.status === 'rejected') return '已驳回';
    if (run.status === 'withdrawn') return '已撤回';
    const active = (run.stages || []).filter(stage => ['pending', 'blocked'].includes(stage.status));
    if (!active.length) return '等待前序节点';
    return active.map(stage => stage.status === 'blocked' ? `${stage.title}（待改派）` : stage.title).join('、');
  }
  if (!OPEN.includes(claim.status)) {
    if (claim.status === '已通过') return claim.statusText === '待付款' ? '待付款' : claim.paidAt ? '已完成' : '已完成';
    return claim.status || '已结束';
  }
  const rounds = claim.flowRun?.rounds;
  if (Array.isArray(rounds) && rounds.length) {
    const active = rounds.find(round => round.state === 'pending') || rounds.find(round => round.state === 'now');
    if (active) {
      const names = (active.approvers || []).filter(a => a && typeof a === 'object' && a.state === 'pending' && !a.skipped).map(a => a.actor).filter(Boolean);
      return `第 ${active.no} 轮审批${names.length ? '（' + names.join('、') + '）' : ''}`;
    }
  }
  return claim.status === '转人工' ? '人工复核' : '审批';
}
function terminalAt(claim) {
  if (APPROVED.includes(claim.status) || claim.status === '已驳回' || claim.status === '已撤回' || claim.status === '已作废') {
    const value = claim.approvedAt || claim.rejectedAt || claim.updatedAt || claim.createdAt;
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : Date.parse(claim.createdAt) || 0;
  }
  return Date.now();
}
function listInstances(claims, indexes, query = {}) {
  const type = typeof query.type === 'string' ? query.type : '';
  const status = typeof query.status === 'string' ? query.status : '';
  const person = typeof query.person === 'string' ? query.person : '';
  const from = validDay(query.from), to = validDay(query.to);
  const keyword = typeof query.keyword === 'string' ? query.keyword.trim().toLocaleLowerCase() : '';
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const pageSize = Math.min(100, Math.max(1, Number.parseInt(query.pageSize, 10) || 20));
  const types = new Map(); const persons = new Set(); const statuses = new Set();
  for (const claim of claims) {
    const meta = templateMeta(claim, indexes.defsMap, indexes.builtinsMap);
    types.set(meta.id, meta.name); if (claim.person) persons.add(claim.person); statuses.add(claim.statusText || claim.status);
  }
  const rows = claims.filter(claim => {
    const meta = templateMeta(claim, indexes.defsMap, indexes.builtinsMap);
    if (type && meta.id !== type) return false;
    if (status && (claim.statusText || claim.status) !== status) return false;
    if (person && claim.person !== person) return false;
    const created = dayOf(claim.createdAt);
    if (from && created < from) return false;
    if (to && created > to) return false;
    if (keyword && !matchesText([claim.serial, meta.name, claim.person, claim.statusText || claim.status, claim.fields], keyword)) return false;
    return true;
  }).map(claim => {
    const meta = templateMeta(claim, indexes.defsMap, indexes.builtinsMap);
    const created = Date.parse(claim.createdAt) || 0;
    const current = currentNodeOf(claim);
    if (claim.status === '已通过') { if (claim.paidAt && !String(current).includes('完成')) { /* keep derived current node */ } }
    return {
      serial: claim.serial, type: claim.type, typeName: meta.name, category: meta.category, person: claim.person,
      createdAt: claim.createdAt || '', status: claim.status, statusText: claim.statusText || claim.status,
      amount: Number(claim.amount) || 0, currentNode: current, elapsedMs: Math.max(0, terminalAt(claim) - created),
      open: OPEN.includes(claim.status), paidAt: claim.paidAt || '', approvedAt: claim.approvedAt || '', rejectedAt: claim.rejectedAt || '',
    };
  }).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const total = rows.length; const start = (page - 1) * pageSize;
  return { ok: true, rows: rows.slice(start, start + pageSize), total, page, pageSize,
    filters: { types: [...types].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')),
      persons: [...persons].sort((a, b) => a.localeCompare(b, 'zh-CN')), statuses: [...statuses].sort() } };
}

function computeStats(claims, indexes, query = {}) {
  const today = dayOf(new Date().toISOString());
  const to = validDay(query.to) || today;
  let from = validDay(query.from) || addDays(to, -6);
  if (from > to) from = to;
  let granularity = ['day', 'week', 'month'].includes(query.granularity) ? query.granularity : '';
  if (!granularity) granularity = rangeDays(from, to).length > 92 ? 'month' : rangeDays(from, to).length > 31 ? 'week' : 'day';
  const inRange = claims.filter(claim => { const d = dayOf(claim.createdAt); return d && d >= from && d <= to; });
  const metaOf = claim => templateMeta(claim, indexes.defsMap, indexes.builtinsMap);
  const summary = { initiated: inRange.length, completed: 0, approved: 0, rejected: 0, pending: 0, passRate: 0, rejectRate: 0, avgMs: 0 };
  let durationTotal = 0;
  const templates = new Map(); const categories = new Map(); const nodes = new Map();
  const bucketMap = new Map(); const buckets = [];
  for (const day of rangeDays(from, to)) { const label = bucketOf(day, granularity); if (!bucketMap.has(label)) { bucketMap.set(label, 0); buckets.push(label); } }
  buckets.sort();
  const bucketCounts = new Map(buckets.map(label => [label, 0]));
  const ensure = (map, key, extra) => { if (!map.has(key)) map.set(key, { count: 0, completed: 0, approved: 0, rejected: 0, pending: 0, durationTotal: 0, ...extra() }); return map.get(key); };
  for (const claim of inRange) {
    const meta = metaOf(claim);
    const status = claim.statusText || claim.status;
    const created = Date.parse(claim.createdAt) || 0;
    const end = terminalAt(claim);
    const duration = status && (CLOSED.includes(status)) ? Math.max(0, end - created) : 0;
    if (OPEN.includes(status) || status === '待付款') summary.pending++;
    if (CLOSED.includes(status)) { summary.completed++; durationTotal += duration; }
    if (APPROVED.includes(status)) summary.approved++;
    if (status === '已驳回') summary.rejected++;
    const bucket = bucketOf(dayOf(claim.createdAt), granularity); if (bucketCounts.has(bucket)) bucketCounts.set(bucket, bucketCounts.get(bucket) + 1);
    for (const [map, key, extra] of [
      [templates, meta.id, () => ({ id: meta.id, name: meta.name, category: meta.category })],
      [categories, meta.category, () => ({ name: meta.category })],
    ]) {
      const item = ensure(map, key, extra);
      item.count++; item.durationTotal += 0;
      if (OPEN.includes(status) || status === '待付款') item.pending++;
      if (CLOSED.includes(status)) { item.completed++; item.durationTotal += duration; }
      if (APPROVED.includes(status)) item.approved++;
      if (status === '已驳回') item.rejected++;
    }
    let previous = created;
    const events = (claim.events || []).filter(e => e && ['approve', 'reject', 'handle'].includes(e.type))
      .slice().sort((a, b) => String(a.at).localeCompare(String(b.at)));
    for (const event of events) {
      const at = Date.parse(event.at) || previous;
      let title = event.node || '';
      if (claim.customRun) {
        const stage = (claim.customRun.stages || []).find(item => item.id === event.stageId);
        if (stage?.title) title = stage.title;
      }
      title = title || (event.type === 'reject' ? '驳回' : '审批');
      const item = ensure(nodes, title, () => ({ name: title }));
      item.count++; item.durationTotal += Math.max(0, at - previous); previous = at;
    }
  }
  const finish = item => ({ ...item, passRate: item.completed ? item.approved / item.completed : 0, rejectRate: item.completed ? item.rejected / item.completed : 0,
    avgMs: item.completed ? item.durationTotal / item.completed : 0 });
  summary.passRate = summary.completed ? summary.approved / summary.completed : 0;
  summary.rejectRate = summary.completed ? summary.rejected / summary.completed : 0;
  summary.avgMs = summary.completed ? durationTotal / summary.completed : 0;
  const templateList = [...templates.values()].map(finish).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));
  const categoryList = [...categories.values()].map(finish).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));
  const nodeList = [...nodes.values()].filter(item => item.count > 0).map(item => ({ name: item.name, count: item.count, avgMs: item.durationTotal / item.count })).sort((a, b) => b.avgMs - a.avgMs || a.name.localeCompare(b.name, 'zh-CN'));
  // Pending backlog is a snapshot of claims still awaiting action right now.
  const backlogActor = new Map(); const backlogNode = new Map();
  const bump = (map, name) => map.set(name, (map.get(name) || 0) + 1);
  for (const claim of claims.filter(item => OPEN.includes(item.statusText || item.status))) {
    if (claim.customRun) {
      const run = claim.customRun;
      if (run.status !== 'pending') continue;
      for (const stage of run.stages || []) {
        if (!['pending', 'blocked'].includes(stage.status)) continue;
        let actors = (stage.memberIds || []).filter(name => !(stage.completedActorIds || []).includes(name) && !(stage.rejectedActorIds || []).includes(name));
        if (stage.approvalMode === 'sequential') actors = actors.slice(0, 1);
        for (const actor of new Set(actors)) bump(backlogActor, actor);
        bump(backlogNode, stage.title || '审批');
      }
    } else {
      const rounds = claim.flowRun?.rounds;
      let counted = false;
      if (Array.isArray(rounds)) for (const round of rounds) {
        if (round.state !== 'pending' && round.state !== 'now') continue;
        for (const approver of (round.approvers || [])) {
          if (approver && typeof approver === 'object' && approver.state === 'pending' && !approver.skipped && approver.actor) { bump(backlogActor, approver.actor); counted = true; }
        }
        if (counted) { bump(backlogNode, `第 ${round.no} 轮审批`); break; }
      }
      if (!counted) { bump(backlogActor, '待人工复核'); bump(backlogNode, '待人工复核'); }
    }
  }
  const sortedBacklog = map => [...map].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));
  return {
    ok: true, range: { from, to, granularity }, summary,
    trend: buckets.map(label => ({ label, count: bucketCounts.get(label) || 0 })),
    byTemplate: templateList, byCategory: categoryList,
    ratesByTemplate: templateList.map(item => ({ id: item.id, name: item.name, passRate: item.passRate, rejectRate: item.rejectRate, completed: item.completed })),
    avgByTemplate: templateList.map(item => ({ name: item.name, avgMs: item.avgMs, completed: item.completed })),
    avgByNode: nodeList, backlogByActor: sortedBacklog(backlogActor), backlogByNode: sortedBacklog(backlogNode),
  };
}
function buildIndexes(defs, builtins) {
  return {
    defsMap: new Map(defs.map(def => [def.id, def])),
    builtinsMap: new Map(builtins.map(item => [item.id || item.key, item])),
  };
}
module.exports = { dayOf, validDay, rangeDays, fieldsOf, listData, listInstances, currentNodeOf, computeStats, buildIndexes };

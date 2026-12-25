'use strict';

/*
 * 预置单据（原“系统内置”固定单据）的审批后台目录与可编辑表单/流程初稿。
 *
 * 预置单据在家庭账本里仍是原有 SCHEMA 类型；当家庭初始管理员第一次在审批后台
 * 修改/停用它们时，审批定义层会把它们物化为普通自定义审批（custom-*）并隐藏
 * 原预置条目。
 *
 * 这里完整读取 public/schema.js：字段、选项、显示条件来自 types[].fields，
 * 原审批条件、逐轮审批人（会签）、办理人、固定抄送来自 schema.flows。
 * 这样编辑任何预置单据时，看到的是原来的整套设计，而不是只有空白流程。
 */

const FIELD_MAP = {
  text: 'text',
  longtext: 'textarea',
  amount: 'amount',
  number: 'number',
  date: 'date',
  radio: 'select',
  select: 'select',
  person: 'member',
  ref: 'claimRef',
  files: 'attachments',
  media: 'media',
  items: 'table',
  range: 'dateRange',
  fixed: 'description',
  consent: 'description',
};

const FLOW_NODE_TYPES = ['approval', 'handler'];
const OPS = {
  is: 'eq', isNot: 'ne', neq: 'ne', notin: 'notIn',
  eq: 'eq', ne: 'ne', in: 'in', gt: 'gt', gte: 'gte', lt: 'lt', lte: 'lte',
};

function list(value) { return Array.isArray(value) ? value : []; }

function uniqueNames(value) {
  return [...new Set(list(value).map(item => {
    if (typeof item === 'string') return item.trim();
    if (item && typeof item === 'object') return String(item.person || item.name || '').trim();
    return '';
  }).filter(Boolean))];
}

function optionsOf(field) {
  const raw = Array.isArray(field?.o) ? field.o : [];
  return [...new Set(raw.map(item => typeof item === 'string' ? item : (item && (item.v ?? item.t))).map(value => String(value ?? '').trim()).filter(Boolean))];
}

function idFor(index) { return `f_${index + 1}`; }

function convertColumns(field) {
  const source = Array.isArray(field?.c) ? field.c : [];
  const columns = [];
  for (let i = 0; i < source.length && columns.length < 12; i++) {
    const col = source[i] || {};
    const options = optionsOf(col);
    let type = 'text';
    if (col.t === 'number') type = 'number';
    else if (col.t === 'amount') type = 'amount';
    else if (col.t === 'date') type = 'date';
    else if ((col.t === 'radio' || col.t === 'select') && options.length && options.length <= 50) type = 'select';
    const column = { id: `c_${columns.length + 1}`, title: String(col.n || col.k || `第${columns.length + 1}列`).slice(0, 100), type };
    if (type === 'select') column.options = options.map(value => value.slice(0, 100));
    columns.push(column);
  }
  return columns;
}

function convertFields(type) {
  const source = Array.isArray(type?.fields) ? type.fields : [];
  const fields = [];
  const keyToId = new Map();
  const convertedRefs = [];
  for (let i = 0; i < source.length && fields.length < 40; i++) {
    const field = source[i] || {};
    const rawKey = String(field.k || `field_${i + 1}`);
    const sourceType = String(field.t || 'text');
    const options = optionsOf(field);
    let mapped = FIELD_MAP[sourceType] || 'text';
    const title = String(field.n || field.k || `字段${fields.length + 1}`).slice(0, 100);
    const next = { id: idFor(fields.length), title, type: mapped, required: Boolean(field.r) };
    if (mapped === 'select') {
      if (options.length >= 1 && options.length <= 50) next.options = options.map(value => value.slice(0, 100));
      else next.type = 'text';
    } else if (mapped === 'table') {
      const columns = convertColumns(field);
      if (columns.length) next.columns = columns; else next.type = 'textarea';
    }
    let noticeRest = '';
    if (next.type === 'description') {
      next.required = false;
      next.title = title.slice(0, 100);
      const notice = options.join(' / ');
      if (notice) next.help = notice.slice(0, 300);
      noticeRest = notice.slice(300);
    }
    if (['description', 'formula', 'serial'].includes(next.type)) next.required = false;
    keyToId.set(rawKey, next);
    convertedRefs.push(next);
    fields.push(next);
    // 旧版本的超长风险告知在自定义审批里用多段说明承载，避免 help 被 300 字截断。
    while (noticeRest && fields.length < 40) {
      const chunk = noticeRest.slice(0, 100);
      noticeRest = noticeRest.slice(100);
      fields.push({ id: idFor(fields.length), title: chunk, type: 'description', required: false });
    }
  }
  const byTitle = new Map(fields.map(field => [field.title, field.id]));
  for (let i = 0; i < source.length; i++) {
    const raw = source[i];
    const target = convertedRefs[i];
    if (!raw || !target || !raw.w || Array.isArray(raw.w)) continue;
    const rule = raw.w;
    if (!rule.k) continue;
    const refId = byTitle.get(String(rule.k)) || keyToId.get(String(rule.k))?.id;
    const ref = fields.find(field => field.id === refId);
    if (!ref || ref.id === target.id) continue;
    if (['description', 'formula', 'serial', 'attachments', 'media', 'table', 'multiSelect', 'dateRange', 'bankAccount'].includes(ref.type)) continue;
    const op = OPS[rule.op] || rule.op;
    if (!['eq', 'ne', 'gt', 'gte', 'lt', 'lte'].includes(op)) continue;
    if (!['number', 'amount', 'date', 'formula'].includes(ref.type) && !['eq', 'ne'].includes(op)) continue;
    let value = rule.v;
    if (ref.type === 'select') {
      if (!Array.isArray(ref.options) || !ref.options.includes(String(value))) continue;
      value = String(value);
    } else if (['number', 'amount'].includes(ref.type)) {
      value = Number(value);
      if (!Number.isFinite(value)) continue;
    } else value = String(value);
    target.visibleWhen = { field: ref.id, op, value };
  }
  return fields;
}

function memberResolver(roster) {
  const members = uniqueNames(Array.isArray(roster) ? roster : roster?.members);
  const rawAssignees = Array.isArray(roster) ? roster : roster?.assigneeIds;
  const assignees = uniqueNames(rawAssignees).filter(name => !members.length || members.includes(name));
  if (!members.length) {
    return { members: null, assignees: null, map: name => name, keep: name => name };
  }
  const allowed = new Set(members);
  const fallback = assignees[0] || members[0];
  return {
    members: allowed,
    assignees: new Set(assignees.length ? assignees : members),
    fallback,
    map: name => allowed.has(name) ? name : fallback,
    keep: name => allowed.has(name) ? name : '',
  };
}

function safeId(value, prefix, index) {
  const raw = String(value || `${index + 1}`).replace(/[^A-Za-z0-9_-]/g, '_').replace(/^[-_]+/, '').slice(0, 24) || String(index + 1);
  return `${prefix}${raw}`;
}

function flowNodePlan(type, fields, flowCfg, resolver) {
  const fieldByTitle = new Map(fields.map(field => [field.title, field]));
  for (const field of fields) fieldByTitle.set(field.id, field);
  const fieldById = new Map(fields.map(field => [field.id, field]));
  const convertRule = raw => {
    if (!raw || typeof raw !== 'object' || !raw.field) return null;
    let fieldId;
    if (raw.field === '__amount') fieldId = 'amount';
    else if (raw.field === '__person') fieldId = 'submitter';
    else {
      const ref = fieldByTitle.get(String(raw.field));
      fieldId = ref?.id;
    }
    if (!fieldId) return null;
    let op = OPS[raw.op] || raw.op;
    if (fieldId === 'submitter') {
      if (!['eq', 'ne', 'in', 'notIn'].includes(op)) return null;
      let value = Array.isArray(raw.value) ? [...new Set(raw.value.map(resolver.map))] : resolver.map(raw.value);
      if (!value || (Array.isArray(value) && !value.length)) return null;
      return { field: fieldId, op, value };
    }
    if (fieldId === 'amount') {
      if (!['eq', 'ne', 'gt', 'gte', 'lt', 'lte'].includes(op)) return null;
      const value = Number(raw.value);
      if (!Number.isFinite(value)) return null;
      return { field: fieldId, op, value };
    }
    const descriptor = fieldById.get(fieldId);
    if (!descriptor) return null;
    const numeric = ['number', 'amount', 'formula'].includes(descriptor.type);
    if (!numeric && !['date', 'select', 'member', 'department', 'claimRef', 'phone', 'address', 'location'].includes(descriptor.type)) return null;
    if (!['eq', 'ne', 'in', 'notIn', 'gt', 'gte', 'lt', 'lte'].includes(op)) return null;
    if (!numeric && !['date'].includes(descriptor.type) && !['eq', 'ne', 'in', 'notIn'].includes(op)) return null;
    if (descriptor.type === 'member') {
      const value = Array.isArray(raw.value) ? [...new Set(raw.value.map(resolver.map))] : resolver.map(raw.value);
      if (!value || (Array.isArray(value) && !value.length)) return null;
      return { field: fieldId, op, value };
    }
    if (numeric) {
      const value = Number(raw.value);
      if (!Number.isFinite(value)) return null;
      return { field: fieldId, op, value };
    }
    if (descriptor.type === 'select' || descriptor.type === 'department') {
      if (!Array.isArray(descriptor.options) || !descriptor.options.includes(String(raw.value))) return null;
      return { field: fieldId, op, value: String(raw.value) };
    }
    return { field: fieldId, op, value: String(raw.value ?? '') };
  };

  const buildBranchNodes = (branch, branchIndex) => {
    const nodes = [];
    const rounds = list(branch.rounds).map(round => uniqueNames(round)).filter(round => round.length);
    const handles = list(branch.handles).map(handle => typeof handle === 'string'
      ? { after: rounds.length, people: uniqueNames([handle]) }
      : { after: Math.max(0, Math.min(Number(handle?.after) || 0, rounds.length)), people: uniqueNames(handle?.people) }
    ).filter(handle => handle.people.length);
    const branchKey = safeId(branch.id, '', branchIndex).replace(/^[-_]+/, '') || String(branchIndex + 1);
    // branchKey 用于节点 id 的一部分，保证不同分支内同名轮次不会冲突。
    const addHandles = (after, roundLabel) => {
      handles.filter(handle => handle.after === after).forEach((handle, handleIndex) => {
        nodes.push({
          id: `handle_${branchKey}_${after}_${handleIndex + 1}`,
          type: 'handler',
          title: after ? `第 ${roundLabel} 轮审批后办理` : '审批前办理',
          assigneeMode: 'fixed',
          memberIds: [...new Set(handle.people.map(resolver.map))],
        });
      });
    };
    addHandles(0, 0);
    rounds.forEach((people, roundIndex) => {
      const number = roundIndex + 1;
      nodes.push({
        id: `approve_${branchKey}_${number}`,
        type: 'approval',
        title: people.length > 1 ? `第 ${number} 轮会签` : `第 ${number} 轮审批`,
        assigneeMode: 'fixed',
        memberIds: [...new Set(people.map(resolver.map))],
        approvalMode: 'all',
      });
      addHandles(number, number);
    });
    return nodes;
  };

  void type;
  const branches = list(flowCfg?.branches).filter(branch => branch && typeof branch === 'object');
  if (!branches.length) return { nodes: [], allowAutomaticApproval: true };
  const planned = branches.map((branch, index) => {
    const conditions = list(branch.when).map(convertRule).filter(Boolean);
    return { branch, index, conditions, nodes: buildBranchNodes(branch, index) };
  });
  const conditional = planned.filter(entry => entry.conditions.length);
  if (!conditional.length) {
    const nodes = planned[0].nodes;
    return { nodes, allowAutomaticApproval: nodes.length === 0 };
  }
  // 旧引擎按顺序匹配，全部不命中时落到最后一条分支（即使它也写了条件）。
  // 自定义审批的条件分流只支持无条件兜底，因此把最后一条分支原样作为兜底，
  // 前面的分支仍保留各自条件；这样金额边界与旧引擎完全一致。
  let fallbackEntry = planned.find(entry => !entry.conditions.length) || null;
  let routeEntries = conditional;
  if (!fallbackEntry) {
    fallbackEntry = planned[planned.length - 1];
    routeEntries = planned.filter(entry => entry !== fallbackEntry);
  }
  if (!routeEntries.length) {
    const nodes = fallbackEntry.nodes;
    return { nodes, allowAutomaticApproval: nodes.length === 0 };
  }
  const routeBranches = routeEntries.map(entry => ({
    id: safeId(entry.branch.id, 'branch_', entry.index),
    title: String(entry.branch.label || `条件分支 ${entry.index + 1}`).slice(0, 100),
    conditions: entry.conditions,
    nodes: entry.nodes,
  }));
  const fallback = {
    id: safeId(fallbackEntry.branch.id, 'branch_', fallbackEntry.index),
    title: String(fallbackEntry.branch.label || '其他情况').slice(0, 100),
    conditions: [],
    nodes: fallbackEntry.nodes,
  };
  return {
    nodes: [{
      id: 'route_conditions',
      type: 'condition',
      title: `按${String(flowCfg.dimension || '原审批条件')}分流`.slice(0, 100),
      branches: routeBranches,
      fallback,
    }],
    allowAutomaticApproval: fallback.nodes.length === 0,
  };
}

function customConfigOf(type, schema, roster) {
  const fields = convertFields(type);
  const resolver = memberResolver(roster);
  const flowCfg = schema && typeof schema === 'object' ? schema.flows?.[type?.key] : null;
  const plan = flowNodePlan(type, fields, flowCfg, resolver);
  const cc = uniqueNames(flowCfg?.cc).map(resolver.keep).filter(Boolean);
  return {
    fields,
    nodes: plan.nodes,
    submitMemberIds: [],
    submitCcIds: [],
    completeCcIds: [...new Set(cc)],
    allowAutomaticApproval: Boolean(plan.allowAutomaticApproval),
  };
}

function catalog(schema, roster) {
  const types = Array.isArray(schema?.types) ? schema.types : [];
  return types.map(t => ({
    id: t.key,
    name: t.full || t.name || t.short,
    short: t.short || t.name || t.full,
    description: String(t.desc || ''),
    folder: '财务',
    subcategory: t.group === '资金池' ? '资金池' : (['备用金', '收入'].includes(t.group) ? '资金往来' : '支出报销'),
    enabled: true,
    revision: 0,
    config: customConfigOf(t, schema, roster),
  }));
}

module.exports = { catalog, customConfigOf, convertFields, convertFlow: flowNodePlan, FLOW_NODE_TYPES };

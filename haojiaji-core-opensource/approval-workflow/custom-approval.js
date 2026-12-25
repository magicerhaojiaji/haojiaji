'use strict';

// Definitions, submitted values, and running instances are plain JSON. The
// caller owns persistent storage, member authentication and file ownership.
const formulaLib = require('../public/approval-formula.js');
const FIELD_TYPES = ['text', 'textarea', 'description', 'number', 'amount', 'formula', 'select', 'multiSelect', 'date',
  'dateRange', 'table', 'attachments', 'media', 'member', 'department', 'phone', 'address', 'location', 'bankAccount',
  'serial', 'claimRef', 'invoiceGroup'];
const TASK_TYPES = ['approval', 'handler'];
const SPLIT_TYPES = ['condition', 'parallel'];
const EQUALITY_OPS = ['eq', 'ne', 'in', 'notIn'];
const ORDER_OPS = ['gt', 'gte', 'lt', 'lte'];
const ALL_OPS = [...EQUALITY_OPS, ...ORDER_OPS];
const NAMED_TYPES = ['member', 'submitter'];
const COLUMN_TYPES = ['text', 'number', 'amount', 'date', 'select'];
const OPTION_TYPES = ['select', 'multiSelect', 'department'];
const NON_VALUE_TYPES = ['description', 'formula', 'serial'];
const NON_REQUIRED_TYPES = ['description', 'formula', 'serial'];
const NO_CONDITION_TYPES = ['description', 'invoiceGroup', 'attachments', 'media', 'table', 'multiSelect', 'dateRange', 'bankAccount'];
const DEFAULTABLE_TYPES = ['text', 'textarea', 'number', 'amount', 'date', 'select', 'multiSelect', 'member', 'department', 'phone', 'address', 'location'];
const VALIDATION_KEYS = ['minLength', 'maxLength', 'min', 'max', 'pattern'];
const VISIBLE_OPS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in', 'notIn', 'notEmpty', 'empty'];
const FIELD_KEYS = ['id', 'title', 'type', 'required', 'options', 'placeholder', 'defaultValue', 'help', 'validation',
  'formula', 'columns', 'serialRule', 'visibleWhen', 'visibleNodes', 'editableNodes'];
const FILE_BYTES = 8 * 1024 * 1024;
const TOTAL_FILE_BYTES = 27 * 1024 * 1024;
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

function fail(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  error.statusCode = status;
  error.code = status === 403 ? 'CUSTOM_APPROVAL_FORBIDDEN' : status === 409 ? 'CUSTOM_APPROVAL_CONFLICT' : 'CUSTOM_APPROVAL_INVALID';
  throw error;
}
function object(value, where, keys) {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail(`${where}必须是对象`);
  if (keys && Object.keys(value).some(key => !keys.includes(key))) fail(`${where}含有不支持的属性`);
  return value;
}
function array(value, where, max, min = 0) {
  if (!Array.isArray(value) || value.length < min || value.length > max) fail(`${where}数量应为 ${min}–${max}`);
  return Array.from(value); // Visit sparse entries too.
}
function text(value, where, max, allowEmpty = false) {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value) || (!allowEmpty && !value.trim())) fail(`${where}必须是${allowEmpty ? '' : '非空'}文本（最多 ${max} 字）`);
  return value.trim();
}
function option(value, choices, where) {
  if (!choices.includes(value)) fail(`${where}不受支持`);
  return value;
}
function id(value, where) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value) || ['constructor', 'prototype'].includes(value)) fail(`${where}标识不合法`);
  return value;
}
function distinct(values, where) {
  if (new Set(values).size !== values.length) fail(`${where}不能重复`);
  return values;
}
function member(value, where, allowed) {
  const name = text(value, where, 100);
  if (name !== value || /[\r\n\t]/.test(name) || (allowed && !allowed.has(name))) fail(`${where}不是有效家庭成员`);
  return name;
}
function members(values, where, allowed, min = 0) {
  return distinct(array(values, where, 100, min).map(value => member(value, where, allowed)), where);
}
function roster(memberIds) {
  if (memberIds === undefined) return undefined;
  if (!(memberIds instanceof Set) && !Array.isArray(memberIds)) fail('家庭成员名单必须是数组或集合');
  return new Set(members(Array.from(memberIds), '家庭成员'));
}
function amount(value, where) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1e9 || Number(value.toFixed(2)) !== value) fail(`${where}必须是 0–1000000000 的金额，最多两位小数`);
  return value;
}
function date(value, where) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) fail(`${where}必须是 YYYY-MM-DD 格式的有效日期`);
  const parsed = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || !parsed.toISOString().startsWith(value)) fail(`${where}必须是有效日期`);
  return value;
}
function finite(value, where) {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${where}必须是有效数字`);
  return value;
}
function scalar(value, descriptor, allowed, where) {
  switch (descriptor.type) {
    case 'text': return text(value, where, 300);
    case 'textarea': return text(value, where, 2000);
    case 'number': return finite(value, where);
    case 'formula': return finite(value, where);
    case 'amount': return amount(value, where);
    case 'date': return date(value, where);
    case 'select': return option(value, descriptor.options, where);
    case 'department': return option(value, descriptor.options, where);
    case 'member':
    case 'submitter': return member(value, where, allowed);
    case 'phone': case 'address': case 'location': case 'serial': case 'claimRef': return text(value, where, 300);
    default: fail(`${where}不支持比较`);
  }
}

function validationRules(raw, field) {
  if (raw === undefined) return undefined;
  object(raw, '校验规则', VALIDATION_KEYS);
  const out = {};
  if (own(raw, 'minLength')) {
    if (!Number.isInteger(raw.minLength) || raw.minLength < 0 || raw.minLength > 2000) fail('最小长度需为 0–2000 的整数');
    out.minLength = raw.minLength;
  }
  if (own(raw, 'maxLength')) {
    if (!Number.isInteger(raw.maxLength) || raw.maxLength < 1 || raw.maxLength > 2000) fail('最大长度需为 1–2000 的整数');
    out.maxLength = raw.maxLength;
  }
  if (out.minLength !== undefined && out.maxLength !== undefined && out.minLength > out.maxLength) fail('最小长度不能大于最大长度');
  if (own(raw, 'min')) { finite(raw.min, '最小值'); out.min = raw.min; }
  if (own(raw, 'max')) { finite(raw.max, '最大值'); out.max = raw.max; }
  if (out.min !== undefined && out.max !== undefined && out.min > out.max) fail('最小值不能大于最大值');
  if (own(raw, 'pattern')) {
    if (typeof raw.pattern !== 'string' || !raw.pattern.trim() || raw.pattern.length > 200) fail('正则表达式不能为空，且不能超过 200 个字符');
    try { new RegExp(raw.pattern, 'u'); } catch (_) { fail('正则表达式格式不正确'); }
    out.pattern = raw.pattern;
  }
  return Object.keys(out).length ? out : undefined;
}

function normalizeDefault(raw, field, allowed) {
  const where = '默认值';
  switch (field.type) {
    case 'text': case 'textarea': case 'phone': case 'address': case 'location': return text(raw, where, field.type === 'textarea' ? 2000 : 300, true);
    case 'number': return finite(raw, where);
    case 'amount': return amount(raw, where);
    case 'date': return date(raw, where);
    case 'select': case 'department': return option(raw, field.options, where);
    case 'member': return member(raw, where, allowed);
    case 'multiSelect': return distinct(array(raw, where, field.options.length).map(item => option(item, field.options, where)), where);
    default: fail('该控件不支持默认值');
  }
}

function validateCustomApproval(config, { memberIds, assigneeIds, publishing = false } = {}) {
  object(config, '自定义审批', ['fields', 'submitMemberIds', 'submitCcIds', 'completeCcIds', 'nodes', 'allowAutomaticApproval']);
  const allowed = roster(memberIds);
  const assignable = roster(assigneeIds) ?? allowed;
  if (own(config, 'allowAutomaticApproval') && typeof config.allowAutomaticApproval !== 'boolean') fail('自动通过设置必须是布尔值');
  const seenFields = new Set();
  const pendingDefaults = [];
  const normalizedFields = array(config.fields ?? [], '表单字段', 40).map(field => {
    object(field, '表单字段', FIELD_KEYS);
    const key = id(field.id, '表单字段');
    const type = option(field.type, FIELD_TYPES, '字段控件');
    if (seenFields.has(key) || key === 'submitter' || (key === 'amount' && type !== 'amount')) fail(`字段标识不能重复或使用保留字：${key}`);
    seenFields.add(key);
    if (own(field, 'required') && typeof field.required !== 'boolean') fail('字段是否必填必须是布尔值');
    const required = field.required ?? false;
    if (required && NON_REQUIRED_TYPES.includes(type)) fail('说明、计算公式与流水号不适用必填');
    const normalized = { id: key, title: text(field.title, '字段名称', 100), type, required };
    if (own(field, 'placeholder')) normalized.placeholder = text(field.placeholder, '占位提示', 100, true);
    if (own(field, 'help')) normalized.help = text(field.help, '说明文案', 300, true);
    if (own(field, 'visibleWhen')) normalized.rawVisibleWhen = field.visibleWhen;
    if (own(field, 'validation')) {
      if (['description', 'attachments', 'media', 'invoiceGroup', 'table', 'formula', 'serial', 'bankAccount', 'dateRange'].includes(type)) fail('该控件不支持自定义校验规则');
      const rules = validationRules(field.validation, normalized);
      if (rules) normalized.validation = rules;
    }
    if (own(field, 'defaultValue')) {
      if (!DEFAULTABLE_TYPES.includes(type)) fail('该控件不支持默认值');
      pendingDefaults.push([normalized, field.defaultValue]);
    }
    if (OPTION_TYPES.includes(type)) {
      normalized.options = distinct(array(field.options, '选项', 50, 1).map(value => text(value, '选项', 100)), '选项');
    } else if (own(field, 'options')) fail('只有单选、多选或部门字段可配置选项');
    if (type === 'formula') {
      if (own(field, 'formula') === false) fail('计算公式不能为空');
      normalized.formula = text(field.formula, '计算公式', 300);
      try { formulaLib.parse(normalized.formula); }
      catch (err) { fail(`字段「${normalized.title}」的${err.message}`); }
    } else if (own(field, 'formula')) fail('只有计算公式控件可配置公式');
    if (type === 'table') {
      if (!own(field, 'columns')) fail('明细/表格至少需要一列');
      const seenColumns = new Set();
      normalized.columns = array(field.columns, '表格列', 12, 1).map(column => {
        object(column, '表格列', ['id', 'title', 'type', 'options']);
        const columnId = id(column.id, '表格列');
        if (seenColumns.has(columnId)) fail(`表格列标识不能重复：${columnId}`);
        seenColumns.add(columnId);
        const columnType = option(column.type, COLUMN_TYPES, '表格列类型');
        const item = { id: columnId, title: text(column.title, '表格列名称', 100), type: columnType };
        if (columnType === 'select') item.options = distinct(array(column.options, '表格列选项', 50, 1).map(value => text(value, '表格列选项', 100)), '表格列选项');
        else if (own(column, 'options')) fail('只有选择类表格列可配置选项');
        return item;
      });
    } else if (own(field, 'columns')) fail('只有明细/表格控件可配置列');
    if (type === 'serial') {
      const raw = field.serialRule ?? {};
      object(raw, '流水号规则', ['prefix', 'digits', 'includeDate']);
      const prefix = raw.prefix === undefined ? 'SN' : String(raw.prefix);
      if (!/^[A-Za-z0-9_-]{0,12}$/.test(prefix)) fail('流水号前缀最多 12 位，只能包含字母、数字、下划线或短横线');
      const digits = raw.digits ?? 4;
      if (!Number.isInteger(digits) || digits < 2 || digits > 8) fail('流水号序号位数需为 2–8 的整数');
      const includeDate = raw.includeDate ?? true;
      if (typeof includeDate !== 'boolean') fail('流水号日期设置必须是布尔值');
      normalized.serialRule = { prefix, digits, includeDate };
    } else if (own(field, 'serialRule')) fail('只有流水号控件可配置编号规则');
    if (own(field, 'visibleNodes')) normalized.visibleNodes = distinct(array(field.visibleNodes, '字段可见节点', 100).map(value => id(value, '可见节点')), '字段可见节点');
    if (own(field, 'editableNodes')) normalized.editableNodes = distinct(array(field.editableNodes, '字段可编辑节点', 100).map(value => id(value, '可编辑节点')), '字段可编辑节点');
    return normalized;
  });
  const fields = normalizedFields;
  for (const [field, raw] of pendingDefaults) {
    const value = normalizeDefault(raw, field, allowed);
    if (value !== '' && !(Array.isArray(value) && !value.length)) field.defaultValue = value;
  }
  const fieldMap = new Map(fields.map(field => [field.id, field]));
  fieldMap.set('amount', { type: 'amount' });
  fieldMap.set('submitter', { type: 'submitter' });
  // Formulas may reference numeric fields, other formulas, or numeric columns of a table.
  const formulaFields = fields.filter(field => field.type === 'formula');
  for (const field of formulaFields) {
    let refs;
    try { refs = formulaLib.references(field.formula); }
    catch (err) { fail(`字段「${field.title}」的${err.message}`); }
    for (const ref of refs) {
      const [base, column] = ref.split('.');
      const descriptor = fieldMap.get(base);
      if (!descriptor) fail(`字段「${field.title}」的公式引用了未知字段：${base}`);
      if (base === field.id) fail(`字段「${field.title}」的公式不能引用自身`);
      if (column) {
        if (descriptor.type !== 'table') fail(`字段「${field.title}」的公式只能引用表格列，例如 [明细.amount]`);
        const target = descriptor.columns.find(item => item.id === column);
        if (!target) fail(`字段「${field.title}」的公式引用了不存在的表格列：${column}`);
        if (!['number', 'amount'].includes(target.type)) fail(`字段「${field.title}」的公式只能汇总数值列：${column}`);
      } else if (descriptor.type === 'table') {
        fail(`字段「${field.title}」的公式引用表格时需写出数值列，例如 [${base}.amount]`);
      } else if (!['number', 'amount', 'formula'].includes(descriptor.type)) {
        fail(`字段「${field.title}」的公式只能引用数字、金额、计算公式或数值表格列`);
      }
    }
  }
  const state = new Map();
  function visitFormula(field, trail) {
    if (state.get(field.id) === 2) return;
    if (state.get(field.id) === 1) fail(`计算公式存在循环引用：${[...trail, field.id].join(' → ')}`);
    state.set(field.id, 1);
    for (const ref of formulaLib.references(field.formula)) {
      const target = fieldMap.get(ref.split('.')[0]);
      if (target?.type === 'formula') visitFormula(target, [...trail, field.id]);
    }
    state.set(field.id, 2);
  }
  for (const field of formulaFields) visitFormula(field, []);

  const seenNodes = new Set();
  let taskCount = 0;
  const useId = (value, where) => {
    const key = id(value, where);
    if (seenNodes.has(key)) fail(`流程节点或分支标识不能重复：${key}`);
    seenNodes.add(key);
    if (seenNodes.size > 100) fail('流程节点和分支合计不能超过 100 个');
    return key;
  };
  const conditionValue = (value, descriptor, op, where) => {
    if (descriptor.type === 'multiSelect') {
      if (!Array.isArray(value)) fail(`${where}必须是选项数组`);
      return distinct(value.map(item => option(item, descriptor.options, where)), where);
    }
    if (op === 'in' || op === 'notIn') return distinct(array(value, '比较值', 50, 1).map(item => scalar(item, descriptor, NAMED_TYPES.includes(descriptor.type) ? allowed : undefined, where)), '比较值');
    return scalar(value, descriptor, NAMED_TYPES.includes(descriptor.type) ? allowed : undefined, where);
  };
  const condition = (value, where = '分支规则') => {
    object(value, where, ['field', 'op', 'value']);
    const field = id(value.field, '比较字段');
    const descriptor = fieldMap.get(field);
    if (!descriptor || NO_CONDITION_TYPES.includes(descriptor.type)) fail(`该字段不支持比较：${field}`);
    const op = option(value.op, ['amount', 'number', 'date', 'formula'].includes(descriptor.type) ? ALL_OPS : EQUALITY_OPS, '比较方式');
    return { field, op, value: conditionValue(value.value, descriptor, op, '比较值') };
  };
  for (const field of fields) {
    if (!own(field, 'rawVisibleWhen')) continue;
    const raw = field.rawVisibleWhen;
    delete field.rawVisibleWhen;
    if (raw == null) continue;
    object(raw, '条件显示规则', ['field', 'op', 'value']);
    const ref = id(raw.field, '条件显示字段');
    if (ref === field.id) fail(`字段「${field.title}」的显示条件不能引用自身`);
    const descriptor = fieldMap.get(ref);
    if (!descriptor || (NO_CONDITION_TYPES.includes(descriptor.type) && descriptor.type !== 'multiSelect')) fail(`字段「${field.title}」的条件显示字段不支持比较：${ref}`);
    const op = option(raw.op, VISIBLE_OPS, '条件显示比较方式');
    const out = { field: ref, op };
    if (op !== 'notEmpty' && op !== 'empty') {
      if (['in', 'notIn'].includes(op) && descriptor.type !== 'multiSelect') out.value = conditionValue(raw.value, descriptor, op, '条件显示值');
      else if (descriptor.type === 'multiSelect') {
        if (op === 'in' || op === 'notIn') out.value = conditionValue(raw.value, descriptor, op, '条件显示值');
        else if (op === 'eq' || op === 'ne') out.value = conditionValue(raw.value, descriptor, 'eq', '条件显示值');
        else fail('多选字段的条件显示只支持等于、不等于、属于任一、不属于任何');
      } else out.value = conditionValue(raw.value, descriptor, op, '条件显示值');
    }
    field.visibleWhen = out;
  }
  // visibleWhen references are collected before nodes are known; attach raw value first.
  const visibleMap = new Map(fields.map(field => [field.id, field.visibleWhen]));
  for (const field of fields) {
    if (!field.visibleWhen) continue;
    const stack = new Set([field.id]); let cursor = field.visibleWhen.field;
    while (visibleMap.get(cursor)) {
      if (stack.has(cursor)) fail(`字段「${field.title}」的条件显示存在循环引用`);
      stack.add(cursor); cursor = visibleMap.get(cursor).field;
    }
  }

  const branch = (value, depth) => {
    object(value, '分支', ['id', 'title', 'conditions', 'nodes']);
    return {
      id: useId(value.id, '分支'), title: text(value.title, '分支名称', 100),
      conditions: array(value.conditions ?? [], '分支规则', 12).map(item => condition(item)), nodes: sequence(value.nodes, depth + 1),
    };
  };
  const sequence = (value, depth) => {
    const nodes = array(value, '流程节点', 100);
    if (nodes.length && depth > 8) fail('流程嵌套不能超过 8 层');
    return nodes.map(node => {
      object(node, '流程节点');
      const type = option(node.type, [...TASK_TYPES, ...SPLIT_TYPES], '节点类型');
      const entry = { id: useId(node.id, '节点'), type, title: text(node.title, '节点名称', 100) };
      if (TASK_TYPES.includes(type)) {
        object(node, '任务节点', ['id', 'type', 'title', 'assigneeMode', 'memberIds', ...(type === 'approval' ? ['approvalMode'] : [])]);
        taskCount++;
        entry.assigneeMode = option(node.assigneeMode, ['fixed', 'submitter'], '办理人配置');
        entry.memberIds = members(node.memberIds ?? [], '节点办理人', assignable, entry.assigneeMode === 'fixed' ? 1 : 0);
        if (own(node, 'approvalMode')) entry.approvalMode = option(node.approvalMode, ['all', 'any', 'sequential'], '审批方式');
      } else {
        object(node, '分流节点', ['id', 'type', 'title', 'branches', 'fallback', ...(type === 'parallel' ? ['parallelMode'] : [])]);
        if (own(node, 'parallelMode')) entry.parallelMode = option(node.parallelMode, ['all', 'matched'], '并行方式');
        entry.branches = array(node.branches, '分支', 16, 1).map(item => branch(item, depth));
        if (type === 'condition') {
          if (own(node, 'fallback')) entry.fallback = branch(node.fallback, depth);
          else if (!entry.branches[entry.branches.length - 1].conditions.length) entry.fallback = entry.branches.pop();
          if (!entry.fallback || entry.fallback.conditions.length || !entry.branches.length || entry.branches.some(item => !item.conditions.length)) fail('条件分流必须包含至少一条有条件分支及一条无条件兜底');
        } else if (entry.parallelMode === 'matched') {
          if (entry.branches.some(item => !item.conditions.length)) fail('按条件并行的每条普通分支都必须配置条件');
          if (own(node, 'fallback')) {
            entry.fallback = branch(node.fallback, depth);
            if (entry.fallback.conditions.length) fail('其他情况不能配置条件');
          }
        } else if (own(node, 'fallback') || (entry.parallelMode === 'all' && entry.branches.some(item => item.conditions.length))) {
          fail('只有按条件并行支持其他情况；并行执行不能配置规则');
        }
      }
      return entry;
    });
  };
  const nodes = sequence(config.nodes, 1);
  // 原来的「收入入账」等单据提交即结束，没有人工节点；只有显式允许自动通过时才接受空流程。
  if (!taskCount && config.allowAutomaticApproval !== true) fail('流程至少需要一个审批或办理节点');
  const taskIds = new Set(['submit']);
  (function collectTaskIds(list) {
    for (const node of list) {
      if (TASK_TYPES.includes(node.type)) taskIds.add(node.id);
      for (const item of node.branches ?? []) collectTaskIds(item.nodes);
      if (node.fallback) collectTaskIds(node.fallback.nodes);
    }
  })(nodes);
  for (const field of fields) {
    for (const prop of ['visibleNodes', 'editableNodes']) {
      if (field[prop]?.some(value => !taskIds.has(value))) fail(`字段「${field.title}」的${prop === 'visibleNodes' ? '可见' : '可编辑'}节点不在流程中`);
    }
    if (field.editableNodes?.length && field.visibleNodes?.length && field.editableNodes.some(node => !field.visibleNodes.includes(node))) fail(`字段「${field.title}」的可编辑节点必须同时可见`);
  }
  // Conservative structural proof: do not assume user-authored rules cover all input values.
  const hasRequiredTask = seq => seq.some(node => TASK_TYPES.includes(node.type) ||
    (node.type === 'condition' ? [...node.branches, node.fallback].every(b => hasRequiredTask(b.nodes))
      : node.parallelMode === 'all' ? node.branches.some(b => hasRequiredTask(b.nodes))
        : node.parallelMode === 'matched' ? !!node.fallback && [node.fallback, ...node.branches].every(b => hasRequiredTask(b.nodes))
          : node.branches.some(b => !b.conditions.length && hasRequiredTask(b.nodes))));
  if (publishing && !config.allowAutomaticApproval && !hasRequiredTask(nodes)) fail('可能存在没有审批或办理节点的路径；请补充节点或明确允许自动通过');
  return {
    fields, nodes,
    ...(publishing || own(config, 'allowAutomaticApproval') ? { allowAutomaticApproval: config.allowAutomaticApproval ?? false } : {}),
    submitMemberIds: members(config.submitMemberIds ?? [], '可提交成员', allowed),
    submitCcIds: members(config.submitCcIds ?? [], '提交抄送成员', allowed),
    completeCcIds: members(config.completeCcIds ?? [], '完成抄送成员', allowed),
  };
}

function uploadedFiles(value, where, budget, required) {
  return array(value, where, 10, required ? 1 : 0).map(filename => {
    if (typeof filename !== 'string' || filename.length > 4 * Math.ceil(FILE_BYTES / 3) + 40) fail(`${where}中的图片过大或路径不合法`);
    if (/^\/uploads\/[A-Za-z0-9](?:[A-Za-z0-9._-]{0,179}[A-Za-z0-9])?$/.test(filename)) return filename;
    // Check the prefix and base64 alphabet in separate passes to keep large
    // images out of the regex matcher’s repeated-group backtracking stack.
    const prefix = /^data:image\/(?:png|jpeg|webp);base64,/.exec(filename);
    if (!prefix) fail(`${where}只支持 PNG、JPEG 或 WebP 图片`);
    const payload = filename.slice(prefix[0].length);
    if (!payload.length || payload.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) fail(`${where}中的图片编码不合法`);
    const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
    const bytes = (payload.length / 4) * 3 - padding;
    budget.total += bytes;
    if (bytes > FILE_BYTES || budget.total > TOTAL_FILE_BYTES) fail('单张图片不能超过 8 MiB，整份表单的图片合计不能超过 27 MiB');
    return filename;
  });
}
function invoiceRows(value, where, budget, required) {
  return array(value, where, 20, required ? 1 : 0).map((row, index) => {
    const label = `${where}第 ${index + 1} 行`;
    object(row, label, ['category', 'amount', 'date', 'invoice', 'attachments', 'note']);
    return {
      category: text(row.category, `${label}类别`, 100), amount: amount(row.amount, `${label}金额`),
      date: date(row.date, `${label}日期`), invoice: uploadedFiles(row.invoice, `${label}发票`, budget, true),
      attachments: uploadedFiles(row.attachments ?? [], `${label}附件`, budget, false), note: text(row.note ?? '', `${label}备注`, 2000, true),
    };
  });
}
function checkRules(field, value, label) {
  const rules = field.validation;
  if (!rules) return;
  if (rules.minLength !== undefined && String(value).length < rules.minLength) fail(`${label}至少需要 ${rules.minLength} 个字符`);
  if (rules.maxLength !== undefined && String(value).length > rules.maxLength) fail(`${label}不能超过 ${rules.maxLength} 个字符`);
  if (rules.min !== undefined && value < rules.min) fail(`${label}不能小于 ${rules.min}`);
  if (rules.max !== undefined && value > rules.max) fail(`${label}不能大于 ${rules.max}`);
  if (rules.pattern !== undefined) {
    let pattern;
    try { pattern = new RegExp(rules.pattern, 'u'); } catch (_) { fail(`${label}的格式校验规则无效`); }
    if (!pattern.test(String(value))) fail(`${label}格式不正确`);
  }
}
function tableRows(field, value, budget) {
  const label = field.title;
  const rows = array(value, label, 50, field.required ? 1 : 0);
  return rows.map((raw, index) => {
    const rowLabel = `${label}第 ${index + 1} 行`;
    object(raw, rowLabel, field.columns.map(column => column.id));
    const row = {};
    for (const column of field.columns) {
      const cell = own(raw, column.id) ? raw[column.id] : undefined;
      if (cell === undefined || cell === null || (typeof cell === 'string' && !cell.trim())) continue;
      if (column.type === 'text') row[column.id] = text(cell, `${rowLabel}${column.title}`, 300);
      else if (column.type === 'number') row[column.id] = finite(cell, `${rowLabel}${column.title}`);
      else if (column.type === 'amount') row[column.id] = amount(cell, `${rowLabel}${column.title}`);
      else if (column.type === 'date') row[column.id] = date(cell, `${rowLabel}${column.title}`);
      else if (column.type === 'select') row[column.id] = option(cell, column.options, `${rowLabel}${column.title}`);
    }
    if (!Object.keys(row).length) fail(`${rowLabel}不能为空`);
    return row;
  });
}
function visibleForSubmission(rule, values) {
  if (!rule || !rule.field || !rule.op) return true;
  const actual = values[rule.field];
  const empty = actual === undefined || actual === null || (typeof actual === 'string' && !actual.trim()) || (Array.isArray(actual) && !actual.length);
  if (rule.op === 'empty') return empty;
  if (rule.op === 'notEmpty') return !empty;
  if (empty) return false;
  if (Array.isArray(actual)) {
    if (rule.op === 'eq') return Array.isArray(rule.value) && [...actual].sort().join('\u0001') === [...rule.value].sort().join('\u0001');
    if (rule.op === 'ne') return !(Array.isArray(rule.value) && [...actual].sort().join('\u0001') === [...rule.value].sort().join('\u0001'));
    if (rule.op === 'in') return Array.isArray(rule.value) && actual.some(item => rule.value.includes(item));
    if (rule.op === 'notIn') return Array.isArray(rule.value) && !actual.some(item => rule.value.includes(item));
    return false;
  }
  switch (rule.op) {
    case 'eq': return actual === rule.value;
    case 'ne': return actual !== rule.value;
    case 'gt': return actual > rule.value;
    case 'gte': return actual >= rule.value;
    case 'lt': return actual < rule.value;
    case 'lte': return actual <= rule.value;
    case 'in': return Array.isArray(rule.value) && rule.value.includes(actual);
    case 'notIn': return Array.isArray(rule.value) && !rule.value.includes(actual);
    default: return true;
  }
}
function validateCustomApprovalFields(config, values, { memberIds, nodeId = 'submit' } = {}) {
  object(values, '表单内容', config.fields.map(field => field.id));
  const allowed = roster(memberIds);
  const entries = [];
  const budget = { total: 0 };
  const result = {};
  for (const field of config.fields) {
    if (NON_VALUE_TYPES.includes(field.type)) continue;
    if (field.visibleNodes?.length && !field.visibleNodes.includes(nodeId)) continue;
    if (field.editableNodes?.length && !field.editableNodes.includes(nodeId)) continue;
    if (!visibleForSubmission(field.visibleWhen, values)) continue;
    const value = own(values, field.id) ? values[field.id] : undefined;
    const blank = value === undefined || value === null || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length);
    if (blank) {
      if (field.required) fail(`请填写：${field.title}`);
      continue;
    }
    let valid;
    switch (field.type) {
      case 'text': case 'textarea': case 'phone': case 'address': case 'location':
        valid = text(value, field.title, field.type === 'textarea' ? 2000 : 300);
        if (field.type === 'phone') {
          if (!/^[0-9+\-\s()]{5,30}$/.test(valid) || (valid.match(/\d/g) || []).length < 5) fail(`${field.title}必须是有效电话号码`);
        }
        checkRules(field, valid, field.title);
        break;
      case 'number': valid = finite(value, field.title); checkRules(field, valid, field.title); break;
      case 'amount': valid = amount(value, field.title); checkRules(field, valid, field.title); break;
      case 'select': case 'department': valid = option(value, field.options, field.title); break;
      case 'multiSelect': valid = distinct(array(value, field.title, field.options.length).map(item => option(item, field.options, field.title)), field.title); break;
      case 'date': valid = date(value, field.title); break;
      case 'dateRange':
        valid = array(value, field.title, 2, 2).map(item => date(item, field.title));
        if (valid[0] > valid[1]) fail(`${field.title}的开始日期不能晚于结束日期`);
        break;
      case 'table': valid = tableRows(field, value, budget); break;
      case 'attachments': case 'media': valid = uploadedFiles(value, field.title, budget, field.required); break;
      case 'member': valid = member(value, field.title, allowed); break;
      case 'bankAccount': {
        object(value, field.title, ['holder', 'bank', 'account']);
        const account = text(value.account, `${field.title}账号`, 40);
        if (!/^[0-9A-Za-z -]{5,40}$/.test(account)) fail(`${field.title}账号格式不正确`);
        valid = { holder: text(value.holder, `${field.title}开户名`, 100), bank: text(value.bank, `${field.title}开户行`, 100), account };
        break;
      }
      case 'claimRef': {
        valid = text(value, field.title, 64);
        if (!/^[A-Za-z0-9_-]{3,64}$/.test(valid)) fail(`${field.title}必须是有效的审批单号`);
        break;
      }
      case 'invoiceGroup': valid = invoiceRows(value, field.title, budget, field.required); break;
      default: fail(`${field.title}暂不支持提交`);
    }
    result[field.id] = valid;
  }
  const map = new Map(config.fields.map(field => [field.id, field]));
  const memo = new Map();
  function compute(field) {
    if (memo.has(field.id)) return memo.get(field.id);
    let tree;
    try { tree = formulaLib.parse(field.formula); } catch (err) { fail(`字段「${field.title}」的${err.message}`); }
    const context = {};
    for (const ref of formulaLib.references(field.formula)) {
      const [base, column] = ref.split('.');
      const target = map.get(base);
      if (target?.type === 'formula') context[base] = compute(target);
      else if (column) context[base] = result[base] ?? [];
      else context[base] = result[base] ?? 0;
    }
    let value;
    try { value = formulaLib.evaluate(tree, context); } catch (err) { fail(`字段「${field.title}」的${err.message}`); }
    memo.set(field.id, value);
    return value;
  }
  for (const field of config.fields) if (field.type === 'formula') {
    const value = compute(field);
    result[field.id] = value;
    memo.set(field.id, value);
  }
  return result;
}

function matches(rule, context) {
  const actual = rule.field === 'submitter' ? context.submitterId : rule.field === 'amount' ? context.amount
    : own(context.fields, rule.field) ? context.fields[rule.field] : undefined;
  // Missing optional values do not match even a negative condition.
  if (actual === undefined) return false;
  switch (rule.op) {
    case 'eq': return actual === rule.value;
    case 'ne': return actual !== rule.value;
    case 'gt': return actual > rule.value;
    case 'gte': return actual >= rule.value;
    case 'lt': return actual < rule.value;
    case 'lte': return actual <= rule.value;
    case 'in': return rule.value.includes(actual);
    case 'notIn': return !rule.value.includes(actual);
    default: return false;
  }
}

// Materialize selected branches using predecessor lists as join barriers.
function startCustomApproval(config, input) {
  const definition = validateCustomApproval(config);
  object(input, '提交上下文', ['submitterId', 'amount', 'fields', 'assignees', 'memberIds', 'assigneeIds']);
  const allowed = roster(input.memberIds);
  const assignable = roster(input.assigneeIds) ?? allowed;
  const submitterId = member(input.submitterId, '提交人');
  if ((allowed && !allowed.has(submitterId)) || (definition.submitMemberIds.length && !definition.submitMemberIds.includes(submitterId))) fail('该成员不能提交此审批', 403);
  const context = {
    submitterId, amount: amount(input.amount, '审批金额'),
    fields: validateCustomApprovalFields(definition, input.fields ?? {}, { memberIds: allowed }),
  };
  const chosen = object(input.assignees ?? {}, '提交人选择的办理人');
  const eligible = new Map();
  const stages = [];
  const filtered = values => allowed ? values.filter(value => allowed.has(value)) : values.slice();
  const gather = nodes => {
    for (const node of nodes) {
      if (node.assigneeMode === 'submitter') eligible.set(node.id, node);
      for (const branch of node.branches ?? []) gather(branch.nodes);
      if (node.fallback) gather(node.fallback.nodes);
    }
  };
  gather(definition.nodes);
  const selections = new Map();
  for (const [key, values] of Object.entries(chosen)) {
    const node = eligible.get(key);
    if (!node) fail('不能指定此节点的办理人');
    const list = typeof values === 'string' ? [values] : values;
    const pool = node.memberIds.length ? new Set(node.memberIds.filter(name => !assignable || assignable.has(name))) : assignable;
    if (!pool) fail('验证提交人选择的办理人时需要当前家庭成员名单');
    selections.set(key, members(list, `请选择有效办理人：${node.title}`, pool, 1));
  }
  function compile(nodes, predecessors, branchPath) {
    let barrier = predecessors;
    for (const node of nodes) {
      if (TASK_TYPES.includes(node.type)) {
        const memberIds = node.assigneeMode === 'fixed' ? node.memberIds.slice() : selections.get(node.id);
        if (!memberIds?.length) fail(`请选择办理人：${node.title}`);
        if (assignable && memberIds.some(name => !assignable.has(name))) fail(`请管理员更新不可办理的节点人员：${node.title}`);
        stages.push({ id: node.id, type: node.type, title: node.title, memberIds,
          ...(node.approvalMode ? { approvalMode: node.approvalMode } : {}),
          status: 'waiting', completedActorIds: [], dependsOn: barrier.slice(), branchPath: branchPath.slice() });
        barrier = [node.id];
      } else {
        const test = branch => branch.conditions.every(rule => matches(rule, context));
        const selected = node.type === 'condition' ? [node.branches.find(test) ?? node.fallback]
          : node.parallelMode === 'all' ? node.branches : node.branches.filter(test);
        if (!selected.length && node.fallback) selected.push(node.fallback);
        if (selected.length) {
          const incoming = barrier;
          const exits = selected.flatMap(branch => compile(branch.nodes, incoming,
            [...branchPath, { nodeId: node.id, branchId: branch.id, title: branch.title }]));
          barrier = [...new Set(exits)];
        }
      }
    }
    return barrier;
  }
  compile(definition.nodes, [], []);
  if (!stages.length && definition.allowAutomaticApproval === false) fail('当前路径没有审批或办理节点');
  const runtime = {
    version: own(definition, 'allowAutomaticApproval') || stages.some(s => s.approvalMode) ? 2 : 1, status: 'pending', submitterId,
    submitCcIds: filtered(definition.submitCcIds), completeCcIds: filtered(definition.completeCcIds), stages,
  };
  advance(runtime);
  return runtime;
}

function advance(runtime) {
  const done = new Set(runtime.stages.filter(stage => ['approved', 'completed'].includes(stage.status)).map(stage => stage.id));
  for (const stage of runtime.stages) if (stage.status === 'waiting' && stage.dependsOn.every(key => done.has(key))) stage.status = 'pending';
  if (done.size === runtime.stages.length) runtime.status = 'approved';
}
function getCustomApprovalStages(runtime) {
  return runtime.stages.map(stage => ({ ...stage, memberIds: stage.memberIds.slice(), completedActorIds: stage.completedActorIds.slice(),
    ...(stage.rejectedActorIds ? { rejectedActorIds: stage.rejectedActorIds.slice() } : {}),
    dependsOn: stage.dependsOn.slice(), branchPath: stage.branchPath.map(step => ({ ...step })) }));
}
function getCustomPendingActors(stage) {
  if (stage.status !== 'pending') return [];
  const remaining = stage.memberIds.filter(name => !stage.completedActorIds.includes(name) && !stage.rejectedActorIds?.includes(name));
  return stage.approvalMode === 'sequential' ? remaining.slice(0, 1) : remaining;
}
function copyRuntime(runtime) {
  return { ...runtime, submitCcIds: runtime.submitCcIds.slice(), completeCcIds: runtime.completeCcIds.slice(), stages: getCustomApprovalStages(runtime) };
}
function requirePending(runtime) {
  if (![1, 2].includes(runtime.version) || runtime.status !== 'pending') fail('审批不在进行中', 409);
}
function reconcileCustomApproval(runtime, { assigneeIds } = {}) {
  const eligible = roster(assigneeIds);
  if (!eligible || runtime.status !== 'pending') return runtime;
  const next = copyRuntime(runtime);
  for (const stage of next.stages) {
    if (!['pending', 'blocked'].includes(stage.status)) continue;
    stage.status = 'pending';
    const actors = getCustomPendingActors(stage);
    if (!actors.length || (stage.approvalMode === 'any' ? actors.every(name => !eligible.has(name)) : actors.some(name => !eligible.has(name)))) stage.status = 'blocked';
  }
  return next;
}
function cancelCustomApproval(runtime) {
  requirePending(runtime);
  const next = copyRuntime(runtime);
  next.status = 'withdrawn';
  for (const stage of next.stages) if (['waiting', 'pending', 'blocked'].includes(stage.status)) stage.status = 'cancelled';
  return next;
}
function transferCustomApproval(runtime, { stageId, actorId, targetId, fromId = actorId, assigneeIds, admin = false }) {
  requirePending(runtime);
  const eligible = roster(assigneeIds);
  if (!eligible || !eligible.has(targetId)) fail('接手人必须是可办理的家庭成员');
  const next = copyRuntime(reconcileCustomApproval(runtime, { assigneeIds }));
  const stage = next.stages.find(item => item.id === stageId);
  if (!stage || !['pending', 'blocked'].includes(stage.status)) fail('该节点不能转交', 409);
  if (!admin && (actorId !== fromId || !eligible.has(actorId) || !getCustomPendingActors(stage).includes(actorId))) fail('仅当前办理人可转交自己的任务', 403);
  if (admin && eligible.has(fromId) && actorId !== fromId) fail('管理员只能改派已失去办理资格的任务', 403);
  const index = stage.memberIds.indexOf(fromId);
  if (index < 0 || stage.completedActorIds.includes(fromId) || stage.rejectedActorIds?.includes(fromId) || stage.memberIds.includes(targetId)) fail('该人员不能替换或已在同一节点中', 409);
  stage.memberIds[index] = targetId;
  return reconcileCustomApproval(next, { assigneeIds });
}
function actCustomApproval(runtime, { stageId, actorId, action, assigneeIds }) {
  requirePending(runtime);
  const eligible = roster(assigneeIds);
  if (eligible && !eligible.has(actorId)) fail('该成员没有办理资格', 403);
  const next = copyRuntime(reconcileCustomApproval(runtime, { assigneeIds }));
  const stages = next.stages;
  const stage = stages.find(item => item.id === stageId);
  if (!stage || stage.status !== 'pending') fail('该节点不是当前可办理任务', 409);
  if (!stage.memberIds.includes(actorId)) fail('你不是该节点的办理人', 403);
  if (stage.completedActorIds.includes(actorId)) fail('你已处理过该节点', 409);
  if (!getCustomPendingActors(stage).includes(actorId)) fail('尚未轮到你处理此节点', 409);
  const expected = stage.type === 'approval' ? 'approve' : 'complete';
  if (action !== expected && !(action === 'reject' && stage.type === 'approval')) fail('该节点不支持此操作');
  if (action === 'reject') {
    if (stage.approvalMode === 'any') {
      (stage.rejectedActorIds ??= []).push(actorId);
      if (getCustomPendingActors(stage).length) return reconcileCustomApproval(next, { assigneeIds });
    }
    stage.status = 'rejected';
    stage.rejectedBy = actorId;
    next.status = 'rejected';
    for (const item of stages) if (['pending', 'waiting', 'blocked'].includes(item.status)) item.status = 'cancelled';
  } else {
    stage.completedActorIds.push(actorId);
    if (stage.approvalMode === 'any' || stage.completedActorIds.length === stage.memberIds.length) stage.status = stage.type === 'approval' ? 'approved' : 'completed';
    advance(next);
  }
  return reconcileCustomApproval(next, { assigneeIds });
}

function formatCustomSerial(rule, datePart, sequence) {
  const options = { prefix: 'SN', digits: 4, includeDate: true, ...(rule || {}) };
  const prefix = options.prefix || '';
  const date = options.includeDate ? `-${datePart}` : '';
  const parts = [prefix, date.slice(1)].filter(Boolean);
  return [...parts, String(sequence).padStart(options.digits, '0')].join('-');
}

module.exports = { validateCustomApproval, validateCustomApprovalFields, startCustomApproval, actCustomApproval, getCustomApprovalStages,
  getCustomPendingActors, cancelCustomApproval, reconcileCustomApproval, transferCustomApproval, formatCustomSerial, FIELD_TYPES };

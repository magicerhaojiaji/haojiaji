'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const auth = require('../auth');
const engine = require('./custom-approval');
const ID = /^custom-[a-f0-9-]{36}$/;
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const DEFAULT_CATEGORY = '未分类';
const DEFAULT_SUB = '未分类';
const SEED_CATEGORIES = () => [{ name: '财务', children: ['资金池', '支出报销', '资金往来', '其他单据'] }];
function file() {
  const family = auth.currentFamily();
  if (!family) fail(403, '请先进入家庭');
  return path.join(family.dir, 'approval-definitions.json');
}
function cleanList(value) { return Array.isArray(value) ? value.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim()) : []; }
function groupKey(folder, sub) { return JSON.stringify([folder || DEFAULT_CATEGORY, sub || DEFAULT_SUB]); }
function locOf(item) {
  return {
    folder: String(item?.folder || '').trim() || DEFAULT_CATEGORY,
    sub: String(item?.subcategory || '').trim() || DEFAULT_SUB,
  };
}
function normalizeCategories(raw, items, seedDefault) {
  const out = [];
  const pushCategory = name => {
    let cat = out.find(x => x.name === name);
    if (!cat) { cat = { name, children: [] }; out.push(cat); }
    return cat;
  };
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      const name = typeof entry === 'string' ? entry.trim() : (entry && typeof entry === 'object' && typeof entry.name === 'string' ? entry.name.trim() : '');
      if (!name || out.some(x => x.name === name)) continue;
      const children = [];
      const rawChildren = entry && typeof entry === 'object' && Array.isArray(entry.children) ? entry.children : [];
      for (const child of rawChildren) {
        const childName = typeof child === 'string' ? child.trim() : (child && typeof child === 'object' && typeof child.name === 'string' ? child.name.trim() : '');
        if (childName && !children.includes(childName)) children.push(childName);
      }
      out.push({ name, children });
    }
  }
  for (const item of items) {
    const folder = String(item.folder || '').trim() || DEFAULT_CATEGORY;
    const sub = String(item.subcategory || '').trim();
    const cat = pushCategory(folder);
    if (sub && !cat.children.includes(sub)) cat.children.push(sub);
  }
  if (!out.length && seedDefault) return SEED_CATEGORIES();
  return out;
}
/* 只读缓存：审批定义在每次 /forms、/admin 等请求里会被读取多次；按文件指纹缓存解析结果，
   write() 后清空，命中时返回深拷贝防止调用方修改缓存。 */
let storedCache = { key: '', data: null };
function storedFileKey(f) {
  try { const st = fs.statSync(f); return f + '|' + st.size + ':' + st.mtimeMs + ':' + st.ctimeMs; } catch (_) { return ''; }
}
function clearStoredCache() { storedCache = { key: '', data: null }; }
function stored() {
  const f = file();
  const cacheKey = storedFileKey(f);
  if (cacheKey && storedCache.data && storedCache.key === cacheKey) return structuredClone(storedCache.data);
  let raw = null;
  try { fs.statSync(f); } catch (err) { if (err.code === 'ENOENT') return { items: [], categories: SEED_CATEGORIES(), builtinPlacements: {}, builtinConversions: {}, orders: {} }; throw err; }
  raw = auth.readSealedJson(f, () => null);
  if (!raw || !Array.isArray(raw.items)) fail(503, '审批定义暂不可读取');
  const items = raw.items;
  const hasTree = Array.isArray(raw.categories);
  const legacy = Array.isArray(raw.folders) ? raw.folders.map(name => ({ name: String(name || '').trim(), children: [] })).filter(x => x.name) : [];
  const categories = normalizeCategories(hasTree ? raw.categories : legacy, items, !hasTree && !legacy.length);
  const placements = raw.builtinPlacements && typeof raw.builtinPlacements === 'object' && !Array.isArray(raw.builtinPlacements) ? raw.builtinPlacements : {};
  const builtinPlacements = {};
  for (const [key, value] of Object.entries(placements)) {
    if (!value || typeof value !== 'object') continue;
    const folder = typeof value.folder === 'string' ? value.folder.trim() : '';
    const subcategory = typeof value.subcategory === 'string' ? value.subcategory.trim() : '';
    if (folder) builtinPlacements[key] = { folder, ...(subcategory ? { subcategory } : {}) };
  }
  const rawConversions = raw.builtinConversions && typeof raw.builtinConversions === 'object' && !Array.isArray(raw.builtinConversions) ? raw.builtinConversions : {};
  const builtinConversions = {};
  for (const [key, value] of Object.entries(rawConversions)) {
    if (typeof value === 'string' && value.trim()) builtinConversions[key] = value.trim();
  }
  const rawOrders = raw.orders && typeof raw.orders === 'object' && !Array.isArray(raw.orders) ? raw.orders : {};
  const orders = {};
  for (const [key, value] of Object.entries(rawOrders)) {
    if (!Array.isArray(value)) continue;
    const ids = [...new Set(value.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim()))];
    if (ids.length) orders[key] = ids;
  }
  const out = { items, categories, builtinPlacements, builtinConversions, orders };
  if (cacheKey) storedCache = { key: cacheKey, data: structuredClone(out) };
  return out;
}
function items() { return stored().items; }
function folderNames(data = stored()) { return normalizeCategories(data.categories, data.items, false).map(x => x.name); }
function cleanCategories(categories) {
  return categories.map(cat => ({ name: cat.name, children: [...cat.children] }));
}
function ensurePath(categories, folder, sub) {
  let cat = categories.find(x => x.name === folder);
  if (!cat) { cat = { name: folder, children: [] }; categories.push(cat); }
  if (sub && !cat.children.includes(sub)) cat.children.push(sub);
  return cat;
}
function placedBuiltins(builtins, data) {
  const list = Array.isArray(builtins) ? builtins : [];
  return list.filter(x => x && typeof x === 'object' && x.id).map(b => {
    const override = data.builtinPlacements[b.id];
    const folder = override?.folder || String(b.folder || '').trim() || '财务';
    const sub = (override && Object.prototype.hasOwnProperty.call(override, 'subcategory') ? override.subcategory : b.subcategory) || '';
    return { ...b, folder, subcategory: sub };
  });
}
function activeBuiltinCatalog(builtins, data) {
  const converted = data?.builtinConversions || {};
  return (Array.isArray(builtins) ? builtins : []).filter(b => b && typeof b === 'object' && b.id && !converted[b.id]);
}
function activePlaced(builtins, data) { return placedBuiltins(activeBuiltinCatalog(builtins, data), data); }
function effectiveOrder(data, builtins, folder, sub) {
  const members = [];
  for (const item of data.items || []) {
    const loc = locOf(item);
    if (loc.folder === folder && loc.sub === sub) members.push(item.id);
  }
  for (const b of activePlaced(builtins, data)) {
    if ((b.folder || DEFAULT_CATEGORY) === folder && (b.subcategory || DEFAULT_SUB) === sub) members.push(b.id);
  }
  const allowed = new Set(members);
  const out = [];
  const seen = new Set();
  for (const id of (data.orders?.[groupKey(folder, sub)] || [])) {
    if (allowed.has(id) && !seen.has(id)) { seen.add(id); out.push(id); }
  }
  for (const id of members) if (!seen.has(id)) { seen.add(id); out.push(id); }
  return out;
}
function removeFromOrders(data, id) {
  data.orders = data.orders || {};
  for (const key of Object.keys(data.orders)) {
    const next = data.orders[key].filter(x => x !== id);
    if (next.length) data.orders[key] = next; else delete data.orders[key];
  }
}
function insertIntoOrder(data, builtins, folder, sub, id, index) {
  removeFromOrders(data, id);
  const list = effectiveOrder(data, builtins, folder, sub).filter(x => x !== id);
  const at = Number.isInteger(index) ? Math.max(0, Math.min(index, list.length)) : list.length;
  list.splice(at, 0, id);
  data.orders[groupKey(folder, sub)] = list;
}
function remapOrderKeys(data, mapper) {
  const next = {};
  for (const [key, list] of Object.entries(data.orders || {})) {
    let pair = null;
    try { pair = JSON.parse(key); } catch (_) { pair = null; }
    if (!Array.isArray(pair) || pair.length !== 2) { next[key] = list; continue; }
    const mapped = mapper(pair[0], pair[1]);
    if (!mapped) continue;
    const nextKey = groupKey(mapped.folder, mapped.sub);
    next[nextKey] = [...new Set([...(next[nextKey] || []), ...list])];
  }
  data.orders = next;
}
function arrange(builtins = [], data = stored()) {
  const placed = placedBuiltins(activeBuiltinCatalog(builtins, data), data);
  const categories = normalizeCategories(data.categories, [], false);
  for (const item of data.items) {
    const folder = String(item.folder || '').trim() || DEFAULT_CATEGORY;
    const sub = String(item.subcategory || '').trim();
    ensurePath(categories, folder, sub);
  }
  for (const b of placed) ensurePath(categories, b.folder, b.subcategory);
  return { builtins: placed, categories, folders: categories.map(x => x.name), orders: data.orders || {} };
}
function layout(builtins = []) { return arrange(builtins); }
function text(raw, limit, fallback = '') {
  if (raw == null || raw === '') return fallback;
  if (typeof raw !== 'string' || !raw.trim() || raw.trim().length > limit) fail(400, '审批名称、说明或分类格式不正确');
  return raw.trim();
}
function nameOf(raw, message) {
  if (typeof raw !== 'string' || !raw.trim() || raw.trim().length > 50) fail(400, message);
  return raw.trim();
}
function write(data) {
  auth.writeSealedJson(file(), { items: data.items, categories: cleanCategories(data.categories), builtinPlacements: data.builtinPlacements, builtinConversions: data.builtinConversions || {}, orders: data.orders || {} });
  clearStoredCache();
}

function mutate(input, members, assigneeIds, builtinCatalog = []) {
  const { op, revision } = input ?? {};
  if (!input || typeof input !== 'object') fail(400, '无效的审批管理操作');
  const data = stored();
  data.orders = data.orders || {};
  const all = data.items;
  data.builtinConversions = data.builtinConversions || {};
  const placed = placedBuiltins(activeBuiltinCatalog(builtinCatalog, data), data);
  let orderPlan = null;
  const catOf = name => data.categories.find(c => c.name === name);
  const hasCustomInCategory = name => all.some(item => (String(item.folder || '').trim() || DEFAULT_CATEGORY) === name);
  const hasBuiltinInCategory = name => placed.some(b => b.folder === name);
  const hasCustomInSub = (category, name) => all.some(item => (String(item.folder || '').trim() || DEFAULT_CATEGORY) === category && String(item.subcategory || '').trim() === name);
  const hasBuiltinInSub = (category, name) => placed.some(b => b.folder === category && String(b.subcategory || '').trim() === name);
  const mapPlacements = fn => {
    for (const [key, value] of Object.entries(data.builtinPlacements)) {
      const next = fn({ folder: value.folder, subcategory: value.subcategory || '' });
      if (next) data.builtinPlacements[key] = next; else delete data.builtinPlacements[key];
    }
    // 没有显式覆盖的内置单据也要跟随分类改名/移动
    for (const b of placed) {
      const next = fn({ folder: b.folder, subcategory: b.subcategory || '' });
      if (next && (next.folder !== b.folder || (next.subcategory || '') !== (b.subcategory || ''))) data.builtinPlacements[b.id] = next;
    }
  };
  const finish = (payload) => { write(data); return payload; };

  // ---------- 两级分类：大分类与子分类 ----------
  if (op === 'folder-create') {
    // 兼容旧前端：新建大分类，可同时创建第一个子分类
    const name = nameOf(input.name, '请输入大分类名称');
    if (data.categories.some(c => c.name === name)) fail(409, '该大分类已存在');
    const cat = { name, children: [] };
    const sub = input.subcategory == null ? '' : String(input.subcategory).trim();
    if (sub) cat.children.push(nameOf(sub, '请输入子分类名称'));
    data.categories.push(cat);
    return finish({ categories: cleanCategories(data.categories), folders: data.categories.map(x => x.name) });
  }
  if (op === 'category-create') {
    const name = nameOf(input.name, '请输入大分类名称');
    if (data.categories.some(c => c.name === name)) fail(409, '该大分类已存在');
    data.categories.push({ name, children: [] });
    return finish({ categories: cleanCategories(data.categories), folders: data.categories.map(x => x.name) });
  }
  if (op === 'category-rename' || op === 'folder-rename') {
    const old = op === 'folder-rename' ? nameOf(input.folder, '请选择要改名的大分类') : nameOf(input.name, '请选择要改名的大分类');
    const name = nameOf(op === 'folder-rename' ? input.name : input.newName, '请输入新的大分类名称');
    const cat = catOf(old);
    if (!cat) fail(404, '大分类不存在');
    if (old !== name && data.categories.some(c => c.name === name)) fail(409, '该大分类名称已存在');
    if (old === name) return finish({ categories: cleanCategories(data.categories), folders: data.categories.map(x => x.name) });
    cat.name = name;
    for (const item of all) if ((String(item.folder || '').trim() || DEFAULT_CATEGORY) === old) {
      item.folder = name; item.revision = (item.revision || 0) + 1; item.updatedAt = new Date().toISOString();
    }
    // 位置覆盖与默认位置一起迁移
    data.builtinPlacements = data.builtinPlacements || {};
    const nextPlacements = {};
    for (const [key, value] of Object.entries(data.builtinPlacements)) nextPlacements[key] = { ...value, folder: value.folder === old ? name : value.folder };
    data.builtinPlacements = nextPlacements;
    for (const b of placed) if (b.folder === old) data.builtinPlacements[b.id] = { folder: name, subcategory: b.subcategory || '' };
    remapOrderKeys(data, (folder, sub) => ({ folder: folder === old ? name : folder, sub }));
    return finish({ categories: cleanCategories(data.categories), folders: data.categories.map(x => x.name) });
  }
  if (op === 'folder-delete' || op === 'category-delete') {
    const name = nameOf(op === 'folder-delete' ? input.name : input.name, '请选择要删除的大分类');
    const idx = data.categories.findIndex(c => c.name === name);
    if (idx < 0) fail(404, '大分类不存在');
    if (hasCustomInCategory(name) || hasBuiltinInCategory(name)) fail(409, '该大分类下还有审批，请先移动或删除其中的审批');
    data.categories.splice(idx, 1);
    for (const key of Object.keys(data.orders)) {
      let pair = null; try { pair = JSON.parse(key); } catch (_) { pair = null; }
      if (!Array.isArray(pair) || pair[0] === name) delete data.orders[key];
    }
    return finish({ categories: cleanCategories(data.categories), folders: data.categories.map(x => x.name) });
  }
  if (op === 'folder-order' || op === 'category-order') {
    const order = cleanList(input.folders || input.order);
    const existing = data.categories.map(c => c.name);
    if (!order.length || new Set(order).size !== order.length || order.length !== existing.length || order.some(x => !existing.includes(x))) fail(400, '大分类排序列表与当前分类不一致，请重新加载');
    data.categories.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
    return finish({ categories: cleanCategories(data.categories), folders: data.categories.map(x => x.name) });
  }
  if (op === 'layout-order') {
    const incoming = Array.isArray(input.categories) ? input.categories : null;
    if (!incoming || incoming.length !== data.categories.length) fail(400, '分类排序列表与当前分类不一致，请重新加载');
    const next = [];
    for (const entry of incoming) {
      const name = typeof entry?.name === 'string' ? entry.name.trim() : '';
      const current = data.categories.find(c => c.name === name);
      if (!current || next.some(c => c.name === name)) fail(400, '分类排序列表与当前分类不一致，请重新加载');
      const kids = cleanList(entry.children);
      if (kids.length !== current.children.length || new Set(kids).size !== kids.length || kids.some(x => !current.children.includes(x))) fail(400, '子分类排序列表与当前分类不一致，请重新加载');
      next.push({ name, children: kids });
    }
    data.categories = next;
    return finish({ categories: cleanCategories(data.categories), folders: data.categories.map(x => x.name) });
  }
  if (op === 'subcategory-create') {
    const category = nameOf(input.category, '请选择大分类');
    const name = nameOf(input.name, '请输入子分类名称');
    const cat = catOf(category);
    if (!cat) fail(404, '大分类不存在');
    if (cat.children.includes(name)) fail(409, '该子分类已存在');
    cat.children.push(name);
    return finish({ categories: cleanCategories(data.categories), folders: data.categories.map(x => x.name) });
  }
  if (op === 'subcategory-rename') {
    const category = nameOf(input.category, '请选择大分类');
    const old = nameOf(input.name, '请选择要改名的子分类');
    const name = nameOf(input.newName, '请输入新的子分类名称');
    const cat = catOf(category);
    if (!cat) fail(404, '大分类不存在');
    const idx = cat.children.indexOf(old);
    if (idx < 0) fail(404, '子分类不存在');
    if (old !== name && cat.children.includes(name)) fail(409, '该子分类名称已存在');
    if (old === name) return finish({ categories: cleanCategories(data.categories), folders: data.categories.map(x => x.name) });
    cat.children[idx] = name;
    for (const item of all) {
      if ((String(item.folder || '').trim() || DEFAULT_CATEGORY) === category && String(item.subcategory || '').trim() === old) {
        item.subcategory = name; item.revision = (item.revision || 0) + 1; item.updatedAt = new Date().toISOString();
      }
    }
    const nextPlacements = {};
    for (const [key, value] of Object.entries(data.builtinPlacements || {})) {
      nextPlacements[key] = value.folder === category && (value.subcategory || '') === old ? { ...value, subcategory: name } : value;
    }
    data.builtinPlacements = nextPlacements;
    for (const b of placed) if (b.folder === category && (b.subcategory || '') === old) data.builtinPlacements[b.id] = { folder: category, subcategory: name };
    remapOrderKeys(data, (folder, sub) => ({ folder, sub: folder === category && sub === old ? name : sub }));
    return finish({ categories: cleanCategories(data.categories), folders: data.categories.map(x => x.name) });
  }
  if (op === 'subcategory-delete') {
    const category = nameOf(input.category, '请选择大分类');
    const name = nameOf(input.name, '请选择要删除的子分类');
    const cat = catOf(category);
    if (!cat) fail(404, '大分类不存在');
    const idx = cat.children.indexOf(name);
    if (idx < 0) fail(404, '子分类不存在');
    if (hasCustomInSub(category, name) || hasBuiltinInSub(category, name)) fail(409, '该子分类下还有审批，请先移动或删除其中的审批');
    cat.children.splice(idx, 1);
    delete data.orders[groupKey(category, name)];
    return finish({ categories: cleanCategories(data.categories), folders: data.categories.map(x => x.name) });
  }
  if (op === 'reorder') {
    const folder = text(input.folder, 50, DEFAULT_CATEGORY);
    const subcategory = text(input.subcategory, 50, DEFAULT_SUB);
    const incoming = Array.isArray(input.ids) ? input.ids : null;
    if (!incoming || incoming.some(x => typeof x !== 'string' || !x.trim())) fail(400, '审批顺序列表格式不正确');
    const ids = incoming.map(x => x.trim());
    if (new Set(ids).size !== ids.length) fail(400, '审批顺序列表中有重复项');
    ensurePath(data.categories, folder, subcategory);
    const current = effectiveOrder(data, builtinCatalog, folder, subcategory);
    if (ids.length !== current.length || ids.some(x => !current.includes(x))) fail(409, '审批顺序已变化，请重新加载后再拖动');
    data.orders[groupKey(folder, subcategory)] = ids;
    return finish({ folder, subcategory, ids });
  }

  // ---------- 审批单操作 ----------
  const id = op === 'save' ? input.item?.id : input.id;
  const sourceBuiltin = id && !String(id).startsWith('custom-') ? placed.find(b => b.id === id) : null;
  if (op === 'move' && sourceBuiltin) {
    const folder = text(input.folder, 50, DEFAULT_CATEGORY);
    const subcategory = text(input.subcategory, 50, DEFAULT_SUB);
    const before = locOf(sourceBuiltin);
    ensurePath(data.categories, folder, subcategory);
    data.builtinPlacements[id] = { folder, subcategory };
    if (before.folder !== folder || before.sub !== subcategory || Number.isInteger(input.index)) {
      insertIntoOrder(data, builtinCatalog, folder, subcategory, id, input.index);
    }
    return finish({ id, folder, subcategory, builtin: true });
  }
  const idx = id ? all.findIndex(x => x.id === id) : -1;
  const old = all[idx];
  const oldLoc = old ? locOf(old) : null;
  if (id && !old && !sourceBuiltin) fail(404, '审批定义不存在');
  if (old && revision !== old.revision) fail(409, '定义已被更新，请重新加载');
  let item;
  const config = (raw, publishing) => {
    try { return engine.validateCustomApproval(raw, { memberIds: members, assigneeIds, publishing }); }
    catch (err) { fail(400, err.message); }
  };
  const builtinConfig = builtin => {
    if (!builtin.config || typeof builtin.config !== 'object') fail(500, '预置单据表单配置不可用');
    return builtin.config;
  };
  const adoptBuiltin = (builtin, custom) => {
    data.builtinConversions[builtin.id] = custom.id;
    if (data.builtinPlacements) delete data.builtinPlacements[builtin.id];
  };
  if (op === 'save' && input.item && typeof input.item === 'object') {
    const raw = input.item;
    if (!old && sourceBuiltin) {
      // 第一次修改预置单据：保存为同内容的普通自定义审批，并隐藏原固定条目；历史单据不受影响。
      const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : true;
      const nextRevision = 1;
      const folder = text(raw.folder, 50, sourceBuiltin.folder || DEFAULT_CATEGORY);
      const subcategory = text(raw.subcategory, 50, sourceBuiltin.subcategory || DEFAULT_SUB);
      item = { id: 'custom-' + randomUUID(), revision: nextRevision,
        enabled, name: text(raw.name, 80), description: text(raw.description, 500),
        folder, subcategory, config: config(raw.config ?? builtinConfig(sourceBuiltin), enabled),
        ...(enabled ? { publishedRevision: nextRevision } : {}), convertedFromBuiltin: sourceBuiltin.id,
        formSchemaVersion: 2, flowSchemaVersion: 2, updatedAt: new Date().toISOString() };
      if (!item.name) fail(400, '请输入审批名称');
      ensurePath(data.categories, item.folder, item.subcategory);
      const sourceLoc = locOf(sourceBuiltin);
      const sourceIndex = effectiveOrder(data, builtinCatalog, sourceLoc.folder, sourceLoc.sub).indexOf(sourceBuiltin.id);
      adoptBuiltin(sourceBuiltin, item);
      orderPlan = { id: item.id, folder: item.folder, subcategory: item.subcategory,
        index: sourceLoc.folder === item.folder && sourceLoc.sub === item.subcategory ? sourceIndex : undefined,
        removeId: sourceBuiltin.id };
    } else {
    const nextRevision = (old?.revision || 0) + 1;
    const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : (old?.enabled || false);
    const folder = text(raw.folder, 50, DEFAULT_CATEGORY);
    const subcategory = text(raw.subcategory, 50, DEFAULT_SUB);
    item = { id: old?.id || 'custom-' + randomUUID(), revision: nextRevision,
      enabled, name: text(raw.name, 80), description: text(raw.description, 500),
      folder, subcategory, config: config(raw.config, enabled),
      ...(enabled ? { publishedRevision: nextRevision } : {}), formSchemaVersion: 2, flowSchemaVersion: 2, updatedAt: new Date().toISOString() };
    if (!item.name) fail(400, '请输入审批名称');
    ensurePath(data.categories, item.folder, item.subcategory);
    if (!old) orderPlan = { id: item.id, folder: item.folder, subcategory: item.subcategory };
    else if (oldLoc.folder !== item.folder || oldLoc.sub !== item.subcategory) orderPlan = { id: item.id, folder: item.folder, subcategory: item.subcategory };
    }
  } else if (op === 'copy' && old) {
    item = { ...old, id: 'custom-' + randomUUID(), revision: 1, name: old.name.slice(0, 75) + '（副本）', enabled: false, updatedAt: new Date().toISOString() };
    delete item.publishedRevision;
    ensurePath(data.categories, String(item.folder || '').trim() || DEFAULT_CATEGORY, String(item.subcategory || '').trim() || DEFAULT_SUB);
    orderPlan = { id: item.id, folder: locOf(item).folder, subcategory: locOf(item).sub };
  } else if (op === 'copy' && sourceBuiltin) {
    const folder = String(sourceBuiltin.folder || '').trim() || DEFAULT_CATEGORY;
    const subcategory = String(sourceBuiltin.subcategory || '').trim() || DEFAULT_SUB;
    item = { id: 'custom-' + randomUUID(), revision: 1, name: sourceBuiltin.name.slice(0, 75) + '（副本）', enabled: false,
      description: sourceBuiltin.description || '', folder, subcategory, config: config(builtinConfig(sourceBuiltin), false),
      convertedFromBuiltin: sourceBuiltin.id, formSchemaVersion: 2, flowSchemaVersion: 2, updatedAt: new Date().toISOString() };
    ensurePath(data.categories, folder, subcategory);
    orderPlan = { id: item.id, folder, subcategory };
  } else if (op === 'toggle' && old && typeof input.enabled === 'boolean') {
    item = { ...old, enabled: input.enabled, revision: old.revision + 1,
      ...(input.enabled ? { config: config(old.config, true), publishedRevision: old.revision + 1, formSchemaVersion: 2, flowSchemaVersion: 2 } : {}), updatedAt: new Date().toISOString() };
  } else if (op === 'toggle' && sourceBuiltin && typeof input.enabled === 'boolean') {
    // 停用预置单据：物化为已停用的自定义审批并隐藏原固定条目；之后可再次发布或删除。
    const enabled = input.enabled;
    item = { id: 'custom-' + randomUUID(), revision: 1, enabled, name: sourceBuiltin.name, description: sourceBuiltin.description || '',
      folder: sourceBuiltin.folder || DEFAULT_CATEGORY, subcategory: sourceBuiltin.subcategory || DEFAULT_SUB,
      config: config(builtinConfig(sourceBuiltin), enabled), ...(enabled ? { publishedRevision: 1 } : {}),
      convertedFromBuiltin: sourceBuiltin.id, formSchemaVersion: 2, flowSchemaVersion: 2, updatedAt: new Date().toISOString() };
    ensurePath(data.categories, item.folder, item.subcategory);
    const sourceLoc = locOf(sourceBuiltin);
    const sourceIndex = effectiveOrder(data, builtinCatalog, sourceLoc.folder, sourceLoc.sub).indexOf(sourceBuiltin.id);
    adoptBuiltin(sourceBuiltin, item);
    orderPlan = { id: item.id, folder: item.folder, subcategory: item.subcategory, index: sourceIndex, removeId: sourceBuiltin.id };
  } else if (op === 'move' && old) {
    const folder = text(input.folder, 50, DEFAULT_CATEGORY);
    const subcategory = text(input.subcategory, 50, DEFAULT_SUB);
    ensurePath(data.categories, folder, subcategory);
    item = { ...old, folder, subcategory, revision: old.revision + 1, updatedAt: new Date().toISOString() };
    if (oldLoc.folder !== folder || oldLoc.sub !== subcategory || Number.isInteger(input.index)) {
      orderPlan = { id: item.id, folder, subcategory, index: input.index };
    }
  } else if (op === 'delete' && old) {
    if (old.enabled) fail(409, '请先停用再删除；历史单据不受影响');
    all.splice(idx, 1);
    orderPlan = { removeOnly: old.id };
  } else if (op === 'delete' && sourceBuiltin) {
    fail(409, '请先停用再删除；历史单据不受影响');
  } else fail(400, '无效的审批管理操作');
  if (item) {
    if (old && op !== 'copy') all[idx] = item;
    else { if (all.length >= 100) fail(400, '自定义审批最多 100 项'); all.push(item); }
  }
  if (orderPlan) {
    if (orderPlan.removeOnly) removeFromOrders(data, orderPlan.removeOnly);
    else {
      if (orderPlan.removeId) removeFromOrders(data, orderPlan.removeId);
      insertIntoOrder(data, builtinCatalog, orderPlan.folder, orderPlan.subcategory, orderPlan.id, orderPlan.index);
    }
  }
  return finish(item);
}
function canSubmit(item, person) {
  return !!(item && item.enabled && person && (!item.config.submitMemberIds.length || item.config.submitMemberIds.includes(person)));
}
function submitCatalog(builtins = [], person = '') {
  const data = stored();
  const catalog = Array.isArray(builtins) ? builtins : [];
  const arranged = arrange(catalog, data);
  const submittable = data.items.filter(item => canSubmit(item, person));
  const submittableIds = new Set(submittable.map(item => item.id));
  const builtinIds = new Set(arranged.builtins.map(b => b.id));
  const folderOf = item => String(item.folder || '').trim() || DEFAULT_CATEGORY;
  const groups = [];
  for (const cat of arranged.categories) {
    const subs = [...cat.children];
    for (const item of [...submittable, ...arranged.builtins]) {
      if (folderOf(item) !== cat.name) continue;
      const sub = locOf(item).sub;
      if (!subs.includes(sub)) subs.push(sub);
    }
    for (const subcategory of subs) {
      const entries = [];
      for (const id of effectiveOrder(data, catalog, cat.name, subcategory)) {
        if (submittableIds.has(id)) entries.push({ id, builtin: false });
        else if (builtinIds.has(id)) entries.push({ id, builtin: true });
      }
      if (entries.length) groups.push({ folder: cat.name, subcategory, entries });
    }
  }
  return {
    items: submittable.map(({ id, revision, publishedRevision, name, description, folder, subcategory, config }) => ({
      id, revision, publishedRevision: publishedRevision ?? null, name, description,
      folder: folderOf({ folder }), subcategory: locOf({ subcategory }).sub,
      config: { fields: config.fields, nodes: config.nodes },
    })),
    groups,
    hiddenBuiltinIds: Object.keys(data.builtinConversions || {}),
  };
}
function mobile(req) {
  return req.headers['sec-ch-ua-mobile'] === '?1' || /Android|iPhone|iPad|iPod|Mobile|Windows Phone/i.test(req.headers['user-agent'] || '');
}
function builtinConversions() { return Object.keys(stored().builtinConversions || {}); }
module.exports = { items, mutate, canSubmit, submitCatalog, mobile, ID, layout, arrange, folderNames, stored, builtinConversions };

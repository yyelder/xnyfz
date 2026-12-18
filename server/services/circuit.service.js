const { query } = require('../db/pool');
const { Errors } = require('../errors');

function toDoc(row, syncRow) {
  const doc = JSON.parse(row.data || '{}');
  return {
    ...doc,
    id: row.id,
    title: row.title,
    category: row.category || doc.category || '',
    order: row.order_no,
    // 前端契约：工作台 = 'work'，课程 = 'course'；domain 保留数据库原始域供管理端分组
    kind: row.kind === 'course' ? 'course' : 'work',
    domain: row.kind,
    official: !!row.official,
    ownerId: row.owner_id || null,
    version: row.version,
    builtin: !!row.official,
    updatedAt: row.updated_at,
    syncStatus: syncRow?.sync_status || null,
    hasUpdate: syncRow ? Number(syncRow.last_version || 0) < Number(row.version) : false,
  };
}

async function syncRowsForUser(userId) {
  const rows = await query('SELECT circuit_id, last_version, sync_status FROM official_sync WHERE user_id = ?', [userId]);
  return new Map(rows.map((r) => [r.circuit_id, r]));
}

/** 用户可见电路：全部官方电路 + 本人的非官方电路（官方在前） */
async function listForUser(user) {
  const rows = await query(
    `SELECT * FROM circuits WHERE deleted = 0 AND (official = 1 OR owner_id = ?)
     ORDER BY official DESC, kind, order_no, updated_at DESC`,
    [user.id]
  );
  const sync = await syncRowsForUser(user.id);
  return rows.map((r) => toDoc(r, r.official ? sync.get(r.id) : null));
}

/** 归属人信息表（id → 用户行），管理后台需要据此区分「管理员电路」与「普通用户电路」 */
async function ownerMap() {
  const rows = await query('SELECT id, username, role, display_name, college FROM users');
  return new Map(rows.map((r) => [r.id, r]));
}

/** 给电路文档补上归属人账号 / 角色 / 姓名 / 学院（官方电路无归属人） */
function withOwner(doc, owners) {
  const o = doc.ownerId ? owners.get(doc.ownerId) : null;
  return {
    ...doc,
    ownerName: o?.username || null,
    ownerRole: o?.role || null,
    ownerDisplayName: o?.display_name || '',
    ownerCollege: o?.college || '',
  };
}

async function listOfficial() {
  const rows = await query('SELECT * FROM circuits WHERE deleted = 0 AND official = 1 ORDER BY kind, order_no');
  return rows.map((r) => toDoc(r, null));
}

async function listAll() {
  const rows = await query('SELECT * FROM circuits WHERE deleted = 0 ORDER BY official DESC, kind, order_no');
  const owners = await ownerMap();
  return rows.map((r) => withOwner(toDoc(r, null), owners));
}

/** 回收站：已软删除（deleted = 1）的电路，管理员可见，可导出 / 恢复 / 彻底删除 */
async function listTrash() {
  const rows = await query('SELECT * FROM circuits WHERE deleted = 1 ORDER BY updated_at DESC');
  const owners = await ownerMap();
  return rows.map((r) => ({ ...withOwner(toDoc(r, null), owners), deletedAt: r.updated_at }));
}

/** 从回收站恢复：恢复后重新出现在所属域（课程 / 工作台）的列表里 */
async function restoreCircuit(actor, id) {
  if (actor.role !== 'admin') throw Errors.forbidden('仅管理员可恢复电路');
  const rows = await query('SELECT * FROM circuits WHERE id = ? AND deleted = 1', [id]);
  if (!rows.length) throw Errors.notFound('回收站中没有这条电路');
  const row = rows[0];
  await query('UPDATE circuits SET deleted = 0, updated_by = ? WHERE id = ?', [actor.id, id]);
  // 官方电路恢复后要重新通知所有用户同步
  if (row.official) await markPendingForAll(id, row.version);
  return getForUser(actor, id);
}

/** 彻底删除：物理删除记录，不可恢复（导出后再执行更安全） */
async function purgeCircuit(actor, id) {
  if (actor.role !== 'admin') throw Errors.forbidden('仅管理员可彻底删除电路');
  const rows = await query('SELECT id FROM circuits WHERE id = ? AND deleted = 1', [id]);
  if (!rows.length) throw Errors.notFound('回收站中没有这条电路');
  await query('DELETE FROM official_sync WHERE circuit_id = ?', [id]);
  await query('DELETE FROM circuits WHERE id = ?', [id]);
  return { purged: true };
}

async function getForUser(user, id) {
  const rows = await query('SELECT * FROM circuits WHERE id = ? AND deleted = 0', [id]);
  if (!rows.length) throw Errors.notFound('电路不存在');
  const row = rows[0];
  if (!row.official && row.owner_id !== user.id && user.role !== 'admin') throw Errors.forbidden('只能访问自己的电路');
  const sync = await syncRowsForUser(user.id);
  return toDoc(row, row.official ? sync.get(row.id) : null);
}

async function markPendingForAll(circuitId, version) {
  await query(
    `INSERT INTO official_sync (circuit_id, user_id, last_version, sync_status)
     SELECT ?, id, ?, 'pending' FROM users WHERE user_status = 'active'
     ON DUPLICATE KEY UPDATE sync_status = 'pending'`,
    [circuitId, Math.max(0, Number(version) - 1)]
  );
}

function ensureDoc(input) {
  if (!input || typeof input !== 'object') throw Errors.badRequest('电路数据不合法');
  const id = String(input.id || '').trim();
  if (!id) throw Errors.badRequest('电路缺少 id');
  // 工作台与课程是两个独立域；只有显式 course / domain=course 才写入课程域
  const kind = input.kind === 'course' || input.domain === 'course' ? 'course' : 'workbench';
  const official = !!input.official;
  return {
    id,
    kind,
    official,
    title: String(input.title || id).slice(0, 200),
    category: String(input.category || '').slice(0, 32),
    order: Number(input.order) || 0,
    data: JSON.stringify(input),
  };
}

/** 保存电路：管理员可写官方电路；普通用户只能写自己的电路 */
async function saveCircuit(user, input) {
  const doc = ensureDoc(input);
  const rows = await query('SELECT * FROM circuits WHERE id = ?', [doc.id]);
  const existing = rows[0];

  if (doc.official && user.role !== 'admin') throw Errors.forbidden('普通用户不能创建或修改官方电路');
  if (existing?.official && user.role !== 'admin') throw Errors.forbidden('官方电路不可修改');
  if (!existing && !doc.official) doc.ownerId = user.id;
  if (!doc.official && existing && existing.owner_id !== user.id && user.role !== 'admin') {
    throw Errors.forbidden('只能修改自己的电路');
  }
  if (existing?.official && !doc.official && user.role !== 'admin') throw Errors.forbidden('不能取消官方标记');

  const official = doc.official || (existing?.official && user.role === 'admin' ? true : false);
  const ownerId = official ? null : existing?.owner_id || user.id;
  const version = official ? Number(existing?.version || 0) + 1 : Number(existing?.version || 0) + 1;
  const title = doc.title;

  if (existing) {
    await query(
      `UPDATE circuits SET title = ?, category = ?, order_no = ?, data = ?, version = ?, official = ?, owner_id = ?,
       updated_by = ?, deleted = 0 WHERE id = ?`,
      [title, doc.category, doc.order, doc.data, version, official ? 1 : 0, ownerId, user.id, doc.id]
    );
  } else {
    await query(
      `INSERT INTO circuits (id, owner_id, kind, official, title, category, order_no, data, version, deleted, created_by, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      [doc.id, ownerId, doc.kind, official ? 1 : 0, title, doc.category, doc.order, doc.data, version, user.id, user.id]
    );
  }
  if (official) await markPendingForAll(doc.id, version);
  return getForUser(user, doc.id);
}

async function deleteCircuit(user, id) {
  const rows = await query('SELECT * FROM circuits WHERE id = ?', [id]);
  if (!rows.length || rows[0].deleted) throw Errors.notFound('电路不存在');
  const row = rows[0];
  if (row.official && user.role !== 'admin') throw Errors.forbidden('官方电路不可删除');
  if (!row.official && row.owner_id !== user.id && user.role !== 'admin') throw Errors.forbidden('只能删除自己的电路');
  await query('UPDATE circuits SET deleted = 1, updated_by = ? WHERE id = ?', [user.id, id]);
  await query('DELETE FROM official_sync WHERE circuit_id = ?', [id]);
  return { deleted: true };
}

/** 管理员标记/取消官方电路 */
async function setOfficial(actor, id, flag) {
  if (actor.role !== 'admin') throw Errors.forbidden('仅管理员可标记官方电路');
  const rows = await query('SELECT * FROM circuits WHERE id = ? AND deleted = 0', [id]);
  if (!rows.length) throw Errors.notFound('电路不存在');
  const next = !!flag;
  const version = Number(rows[0].version || 0) + 1;
  await query('UPDATE circuits SET official = ?, owner_id = NULL, version = ?, updated_by = ? WHERE id = ?', [next ? 1 : 0, version, actor.id, id]);
  if (next) await markPendingForAll(id, version);
  else await query('DELETE FROM official_sync WHERE circuit_id = ?', [id]);
  return getForUser(actor, id);
}

/** 分类归一：照明 / 电力拖动（用于分组排序的分组键），与 shared/ordering.js 等价 */
function normalizeCategory(circuit) {
  const raw = circuit || {};
  const k = String(raw.category || '').toLowerCase();
  if (k === 'drive' || k === 'industrial') return 'drive';
  if (k === 'lighting' || k === 'home') return 'lighting';
  let supply = String(raw.supply?.system || '');
  if (!supply) {
    try {
      supply = String(JSON.parse(raw.data || '{}')?.supply?.system || '');
    } catch {
      supply = '';
    }
  }
  return supply === '3ph' ? 'drive' : 'lighting';
}

/** 分组键：同一「域 + 分类」内的电路共享一个排序序列 */
function groupKeyOf(circuit) {
  const kind = circuit.kind === 'course' ? 'course' : 'workbench';
  return `${kind}::${normalizeCategory(circuit)}`;
}

/**
 * 分组内重新排序：
 *  - 管理员：官方电路与普通电路都可排序；官方电路顺序变化后版本 +1 并通知所有用户同步。
 *  - 普通用户：只能排自己的非官方电路；官方电路一律跳过（顺序保持不变）。
 * order_no 按「梯队内」编号（官方梯队 1..k，我的梯队 1..m），
 * 显示顺序由「官方在前 + 梯队内 order 升序」决定，因此两套编号不会互相打架。
 * 所有 id 必须属于同一分组，避免跨域/跨分类写入导致顺序错乱。
 */
async function reorderCircuits(user, ids) {
  const list = (Array.isArray(ids) ? ids : []).map((x) => String(x || '')).filter(Boolean);
  if (!list.length) throw Errors.badRequest('缺少排序数据');
  const rows = await query(`SELECT * FROM circuits WHERE id IN (${list.map(() => '?').join(',')}) AND deleted = 0`, list);
  if (rows.length !== list.length) throw Errors.notFound('部分电路不存在');
  const byId = new Map(rows.map((r) => [r.id, r]));
  const isAdmin = user.role === 'admin';

  const firstKey = groupKeyOf(byId.get(list[0]));
  for (const id of list) {
    if (groupKeyOf(byId.get(id)) !== firstKey) throw Errors.badRequest('只能在同一分组内排序');
  }

  // 可移动集合：管理员可排任意电路；普通用户只能排自己的非官方电路
  const movable = [];
  for (const id of list) {
    const row = byId.get(id);
    if (!isAdmin) {
      if (row.official) continue; // 官方电路对普通用户只读，顺序保持不变
      if (row.owner_id !== user.id) throw Errors.forbidden('只能排序自己的电路');
    }
    movable.push(row);
  }
  if (!movable.length) throw Errors.forbidden('官方电路不可排序');

  const changed = [];
  for (let i = 0; i < movable.length; i += 1) {
    const row = movable[i];
    const next = i + 1;
    // 顺序没变就不写库：避免无谓的版本号自增与「官方电路有更新」提示
    if (Number(row.order_no || 0) === next) continue;
    const version = row.official ? Number(row.version || 0) + 1 : Number(row.version || 0);
    await query('UPDATE circuits SET order_no = ?, version = ?, updated_by = ? WHERE id = ?', [
      next,
      version,
      user.id,
      row.id,
    ]);
    if (row.official) await markPendingForAll(row.id, version);
    changed.push(row.id);
  }

  const sync = await syncRowsForUser(user.id);
  if (!changed.length) {
    return list.map((id) => toDoc(byId.get(id), byId.get(id).official ? sync.get(id) : null));
  }
  const updated = await query(`SELECT * FROM circuits WHERE id IN (${changed.map(() => '?').join(',')})`, changed);
  const order = new Map(changed.map((id, i) => [id, i + 1]));
  return updated
    .map((r) => toDoc(r, r.official ? sync.get(r.id) : null))
    .sort((a, b) => (order.get(a.id) || 0) - (order.get(b.id) || 0));
}

/** 电路列表拉取时，把已读取的官方电路标记为已同步 */
async function ackSync(userId, circuitIds) {
  const ids = (circuitIds || []).filter(Boolean);
  if (!ids.length) return;
  for (const id of ids) {
    await query(
      `UPDATE official_sync SET last_version = (SELECT version FROM circuits WHERE id = ?),
        sync_status = 'synced', synced_at = NOW() WHERE user_id = ? AND circuit_id = ?`,
      [id, userId, id]
    );
  }
}

module.exports = {
  listForUser,
  listOfficial,
  listAll,
  listTrash,
  getForUser,
  saveCircuit,
  deleteCircuit,
  restoreCircuit,
  purgeCircuit,
  setOfficial,
  reorderCircuits,
  ackSync,
  // 分组规则对外暴露，便于 parity 测试核对前端 shared/ordering.js 的同名实现
  normalizeCategory,
  groupKeyOf,
};

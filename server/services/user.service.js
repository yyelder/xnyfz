const bcrypt = require('bcryptjs');
const { query } = require('../db/pool');
const { Errors } = require('../errors');
const { publicUser } = require('../middleware');

function normalizeRole(role) {
  return role === 'admin' ? 'admin' : 'user';
}

async function listUsers() {
  const rows = await query('SELECT * FROM users ORDER BY role, username');
  return rows.map(publicUser);
}

async function createUser(input) {
  const username = String(input.username || '').trim();
  if (!username) throw Errors.badRequest('账号不能为空');
  const exists = await query('SELECT id FROM users WHERE username = ?', [username]);
  if (exists.length) throw Errors.conflict('账号已存在');
  const id = `user-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const hash = await bcrypt.hash(String(input.password || '123456'), 10);
  await query(
    `INSERT INTO users (id, username, password_hash, role, display_name, phone, college, user_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      username,
      hash,
      normalizeRole(input.role),
      String(input.displayName || ''),
      String(input.phone || ''),
      String(input.college || ''),
      input.status === 'disabled' ? 'disabled' : 'active',
    ]
  );
  // 新建用户同步已有官方电路状态
  await query(
    `INSERT INTO official_sync (circuit_id, user_id, last_version, sync_status)
     SELECT id, ?, version, 'synced' FROM circuits WHERE official = 1 AND deleted = 0`,
    [id]
  );
  return publicUser((await query('SELECT * FROM users WHERE id = ?', [id]))[0]);
}

async function updateUser(id, input) {
  const rows = await query('SELECT * FROM users WHERE id = ?', [id]);
  if (!rows.length) throw Errors.notFound('用户不存在');
  const current = rows[0];
  const role = input.role === undefined ? current.role : normalizeRole(input.role);
  const status = input.status === undefined ? current.user_status : input.status === 'disabled' ? 'disabled' : 'active';
  if (current.role === 'admin' && role !== 'admin' && status === 'active') {
    const admins = await query("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND user_status = 'active'");
    if (admins[0].n <= 1) throw Errors.badRequest('至少需要保留一名启用状态的管理员');
  }
  await query(
    `UPDATE users SET username = ?, role = ?, display_name = ?, phone = ?, college = ?, user_status = ? WHERE id = ?`,
    [
      input.username === undefined ? current.username : String(input.username).trim() || current.username,
      role,
      input.displayName === undefined ? current.display_name : String(input.displayName),
      input.phone === undefined ? current.phone : String(input.phone),
      input.college === undefined ? current.college : String(input.college),
      status,
      id,
    ]
  );
  if (input.password) {
    await query('UPDATE users SET password_hash = ? WHERE id = ?', [await bcrypt.hash(String(input.password), 10), id]);
  }
  return publicUser((await query('SELECT * FROM users WHERE id = ?', [id]))[0]);
}

async function deleteUser(id) {
  const rows = await query('SELECT role FROM users WHERE id = ?', [id]);
  if (!rows.length) throw Errors.notFound('用户不存在');
  if (rows[0].role === 'admin') {
    const admins = await query("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND user_status = 'active'");
    if (admins[0].n <= 1) throw Errors.badRequest('不能删除最后一名管理员');
  }
  await query('DELETE FROM sessions WHERE user_id = ?', [id]);
  await query('DELETE FROM official_sync WHERE user_id = ?', [id]);
  await query('DELETE FROM users WHERE id = ?', [id]);
  await query('UPDATE circuits SET deleted = 1 WHERE owner_id = ?', [id]);
  return { deleted: true };
}

/** 所有用户均可修改自己的资料（不含角色/状态） */
async function updateProfile(userId, input) {
  const rows = await query('SELECT * FROM users WHERE id = ?', [userId]);
  if (!rows.length) throw Errors.notFound('用户不存在');
  const cur = rows[0];
  await query(
    'UPDATE users SET display_name = ?, avatar = ?, phone = ?, college = ? WHERE id = ?',
    [
      input.displayName === undefined ? cur.display_name : String(input.displayName),
      input.avatar === undefined ? cur.avatar : String(input.avatar),
      input.phone === undefined ? cur.phone : String(input.phone),
      input.college === undefined ? cur.college : String(input.college),
      userId,
    ]
  );
  return publicUser((await query('SELECT * FROM users WHERE id = ?', [userId]))[0]);
}

async function listAdmins() {
  const rows = await query("SELECT * FROM users WHERE role = 'admin' ORDER BY username");
  return rows.map(publicUser);
}

/** 管理员重置任意账号密码：新密码至少 4 位，重置后该用户的所有会话立即失效 */
async function resetPassword(id, input) {
  const rows = await query('SELECT id, username FROM users WHERE id = ?', [id]);
  if (!rows.length) throw Errors.notFound('用户不存在');
  const password = String(input?.password || '');
  if (password.length < 4) throw Errors.badRequest('新密码至少 4 位');
  await query('UPDATE users SET password_hash = ? WHERE id = ?', [await bcrypt.hash(password, 10), id]);
  await query('DELETE FROM sessions WHERE user_id = ?', [id]);
  return { reset: true, username: rows[0].username };
}

module.exports = { listUsers, createUser, updateUser, deleteUser, updateProfile, listAdmins, resetPassword };

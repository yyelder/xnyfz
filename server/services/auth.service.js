const bcrypt = require('bcryptjs');
const { query } = require('../db/pool');
const { getConfig } = require('../config/store');
const { Errors } = require('../errors');
const { publicUser, newToken } = require('../middleware');

/** 登录：system=simulation 任意活跃用户；system=admin 仅管理员 */
async function login(username, password, system) {
  if (!username || !password) throw Errors.badRequest('请输入账号和密码');
  if (!['simulation', 'admin'].includes(system)) throw Errors.badRequest('登录系统类型不合法');
  const rows = await query('SELECT * FROM users WHERE username = ? AND user_status = ?', [String(username), 'active']);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(String(password), user.password_hash))) {
    throw Errors.unauthorized('账号或密码错误');
  }
  if (system === 'admin' && user.role !== 'admin') {
    throw Errors.forbidden('该账号无权登录管理员系统');
  }
  const token = newToken();
  const hours = Number(getConfig().security.sessionHours) || 720;
  await query(
    'INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ? HOUR))',
    [token, user.id, hours]
  );
  return { token, user: publicUser(user) };
}

async function logout(token) {
  if (token) await query('DELETE FROM sessions WHERE token = ?', [token]);
}

async function changePassword(userId, oldPassword, newPassword) {
  const rows = await query('SELECT password_hash FROM users WHERE id = ?', [userId]);
  if (!rows.length) throw Errors.notFound('用户不存在');
  if (!(await bcrypt.compare(String(oldPassword || ''), rows[0].password_hash))) {
    throw Errors.badRequest('原密码不正确');
  }
  if (!newPassword || String(newPassword).length < 4) throw Errors.badRequest('新密码至少 4 位');
  const hash = await bcrypt.hash(String(newPassword), 10);
  await query('UPDATE users SET password_hash = ? WHERE id = ?', [hash, userId]);
  await query('DELETE FROM sessions WHERE user_id = ?', [userId]);
  return { changed: true, relogin: true };
}

module.exports = { login, logout, changePassword };

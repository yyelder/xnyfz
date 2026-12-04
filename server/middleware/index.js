const crypto = require('node:crypto');
const { query } = require('../db/pool');
const { getConfig } = require('../config/store');
const { Errors } = require('../errors');

const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    displayName: row.display_name || '',
    avatar: row.avatar || '',
    phone: row.phone || '',
    college: row.college || '',
    status: row.user_status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function loadUser(req) {
  const auth = String(req.headers.authorization || '');
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : null;
  const token = bearer || req.cookies?.[getConfig().security.cookieName];
  if (!token) return null;
  const rows = await query(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = ? AND s.expires_at > NOW() AND u.user_status = 'active'`,
    [token]
  );
  return rows[0] || null;
}

function requireAuth(asyncRoute) {
  return asyncHandler(async (req, res, next) => {
    const user = await loadUser(req);
    if (!user) throw Errors.unauthorized();
    req.user = user;
    if (asyncRoute) await asyncRoute(req, res, next);
    else next();
  });
}

function requireAdmin(asyncRoute) {
  return requireAuth(async (req, res, next) => {
    if (req.user.role !== 'admin') throw Errors.forbidden('仅管理员可执行该操作');
    if (asyncRoute) await asyncRoute(req, res, next);
    else next();
  });
}

function newToken() {
  return crypto.randomBytes(32).toString('hex');
}

function errorHandler(err, _req, res, _next) {
  const status = Number(err?.status) || 500;
  const code = err?.code || 'INTERNAL';
  const message = status === 500 ? '服务暂时不可用，请稍后重试' : err.message || '请求失败';
  if (status === 500) console.error('[server error]', err);
  res.status(status).json({ ok: false, error: { code, message } });
}

module.exports = { asyncHandler, publicUser, loadUser, requireAuth, requireAdmin, newToken, errorHandler };

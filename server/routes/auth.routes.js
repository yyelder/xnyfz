const { Router } = require('express');
const authService = require('../services/auth.service');
const { asyncHandler, requireAuth, publicUser, loadUser } = require('../middleware');
const { getConfig } = require('../config/store');
const { query } = require('../db/pool');

const router = Router();

function cookieOptions() {
  const cfg = getConfig();
  const secure = String(cfg.server.apiBase || '').startsWith('https://');
  return {
    httpOnly: true,
    sameSite: secure ? 'none' : 'lax',
    secure,
    path: '/',
    maxAge: (Number(cfg.security.sessionHours) || 720) * 3600 * 1000,
  };
}

router.post(
  '/login',
  asyncHandler(async (req, res) => {
    const { username, password, system } = req.body || {};
    const result = await authService.login(username, password, system);
    res.cookie(getConfig().security.cookieName, result.token, cookieOptions());
    res.json({ ok: true, token: result.token, user: result.user });
  })
);

router.post(
  '/logout',
  asyncHandler(async (req, res) => {
    await authService.logout(req.cookies?.[getConfig().security.cookieName]);
    res.clearCookie(getConfig().security.cookieName, { path: '/' });
    res.json({ ok: true });
  })
);

/** 无副作用的会话探测：未登录返回 user:null，不产生 401 控制台噪声 */
router.get(
  '/session',
  asyncHandler(async (req, res) => {
    const user = await loadUser(req);
    res.json({ ok: true, user: publicUser(user) });
  })
);

router.get(
  '/me',
  requireAuth(async (req, res) => {
    const pending = await query(
      `SELECT COUNT(*) AS n FROM official_sync s
       JOIN circuits c ON c.id = s.circuit_id AND c.deleted = 0
       WHERE s.user_id = ? AND s.sync_status = 'pending'`,
      [req.user.id]
    );
    res.json({ ok: true, user: publicUser(req.user), pendingSync: pending[0]?.n || 0 });
  })
);

router.post(
  '/password',
  requireAuth(async (req, res) => {
    const result = await authService.changePassword(req.user.id, req.body?.oldPassword, req.body?.newPassword);
    res.clearCookie(getConfig().security.cookieName, { path: '/' });
    res.json({ ok: true, ...result });
  })
);

module.exports = router;

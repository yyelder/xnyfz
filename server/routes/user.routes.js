const { Router } = require('express');
const userService = require('../services/user.service');
const { requireAuth, requireAdmin } = require('../middleware');

const router = Router();

router.get('/admins', requireAdmin(async (_req, res) => {
  res.json({ ok: true, users: await userService.listAdmins() });
}));

router.get('/', requireAdmin(async (_req, res) => {
  res.json({ ok: true, users: await userService.listUsers() });
}));

router.post('/', requireAdmin(async (req, res) => {
  res.json({ ok: true, user: await userService.createUser(req.body || {}) });
}));

router.put('/:id', requireAdmin(async (req, res) => {
  res.json({ ok: true, user: await userService.updateUser(req.params.id, req.body || {}) });
}));

router.delete('/:id', requireAdmin(async (req, res) => {
  res.json({ ok: true, ...(await userService.deleteUser(req.params.id)) });
}));

router.post('/:id/reset-password', requireAdmin(async (req, res) => {
  res.json({ ok: true, ...(await userService.resetPassword(req.params.id, req.body || {})) });
}));

router.put('/profile/me', requireAuth(async (req, res) => {
  res.json({ ok: true, user: await userService.updateProfile(req.user.id, req.body || {}) });
}));

module.exports = router;

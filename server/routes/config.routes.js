const { Router } = require('express');
const configService = require('../services/config.service');
const { requireAdmin } = require('../middleware');

const router = Router();

router.get('/', requireAdmin(async (_req, res) => {
  res.json({ ok: true, config: configService.get() });
}));

router.put('/', requireAdmin(async (req, res) => {
  const config = await configService.update(req.body || {});
  res.json({ ok: true, config });
}));

module.exports = router;

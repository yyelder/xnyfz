const { Router } = require('express');
const circuitService = require('../services/circuit.service');
const { requireAuth, requireAdmin } = require('../middleware');

const router = Router();

router.get('/official', requireAdmin(async (_req, res) => {
  res.json({ ok: true, circuits: await circuitService.listOfficial() });
}));

router.get('/all', requireAdmin(async (_req, res) => {
  res.json({ ok: true, circuits: await circuitService.listAll() });
}));

/* 回收站：只列出已删除的电路，支持导出文件、恢复、彻底删除（仅管理员） */
router.get('/trash', requireAdmin(async (_req, res) => {
  res.json({ ok: true, circuits: await circuitService.listTrash() });
}));

router.post('/:id/restore', requireAdmin(async (req, res) => {
  res.json({ ok: true, circuit: await circuitService.restoreCircuit(req.user, req.params.id) });
}));

router.delete('/:id/purge', requireAdmin(async (req, res) => {
  res.json({ ok: true, ...(await circuitService.purgeCircuit(req.user, req.params.id)) });
}));

router.post('/sync/ack', requireAuth(async (req, res) => {
  await circuitService.ackSync(req.user.id, req.body?.ids);
  res.json({ ok: true });
}));

/**
 * 分组内重新排序：普通用户只能排自己的非官方电路，官方电路一律拒绝；
 * 管理员可排任意电路，官方电路排序后版本 +1 并通知所有用户同步。
 */
router.post('/reorder', requireAuth(async (req, res) => {
  const circuits = await circuitService.reorderCircuits(req.user, req.body?.ids);
  res.json({ ok: true, circuits });
}));

router.get('/', requireAuth(async (req, res) => {
  res.json({ ok: true, circuits: await circuitService.listForUser(req.user) });
}));

router.get('/:id', requireAuth(async (req, res) => {
  res.json({ ok: true, circuit: await circuitService.getForUser(req.user, req.params.id) });
}));

router.post('/', requireAuth(async (req, res) => {
  res.json({ ok: true, circuit: await circuitService.saveCircuit(req.user, req.body || {}) });
}));

router.delete('/:id', requireAuth(async (req, res) => {
  res.json({ ok: true, ...(await circuitService.deleteCircuit(req.user, req.params.id)) });
}));

router.post('/:id/official', requireAdmin(async (req, res) => {
  res.json({ ok: true, circuit: await circuitService.setOfficial(req.user, req.params.id, req.body?.official) });
}));

module.exports = router;

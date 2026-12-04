const { getConfig, updateConfig } = require('../config/store');
const { recreatePool, initDb } = require('../db/pool');
const { Errors } = require('../errors');

function get() {
  return getConfig();
}

/** 管理员修改集中配置；数据库参数变化后重建连接池并重新执行幂等迁移 */
async function update(patch) {
  if (!patch || typeof patch !== 'object') throw Errors.badRequest('配置内容不合法');
  const next = getConfig();
  if (patch.db) {
    const db = patch.db;
    if (db.port !== undefined && (!Number.isFinite(Number(db.port)) || Number(db.port) < 1 || Number(db.port) > 65535)) {
      throw Errors.badRequest('数据库端口不合法');
    }
    next.db = { ...next.db, ...db };
  }
  if (patch.server) {
    const s = patch.server;
    if (s.port !== undefined && (!Number.isFinite(Number(s.port)) || Number(s.port) < 1 || Number(s.port) > 65535)) {
      throw Errors.badRequest('服务端口不合法');
    }
    next.server = { ...next.server, ...s };
  }
  if (patch.phpMyAdmin) next.phpMyAdmin = { ...next.phpMyAdmin, ...patch.phpMyAdmin };
  if (patch.security) next.security = { ...next.security, ...patch.security };

  const saved = updateConfig(next);
  const dbChanged = JSON.stringify(patch.db || {}) !== '{}';
  if (dbChanged) {
    await recreatePool();
    await initDb();
  }
  return saved;
}

module.exports = { get, update };

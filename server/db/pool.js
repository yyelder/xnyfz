/**
 * 数据访问层：MySQL 连接池 + 幂等迁移 + 默认数据种子
 * 服务层只依赖 query()，不接触 HTTP 请求/响应对象。
 */
const fs = require('node:fs');
const path = require('node:path');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const { getConfig } = require('../config/store');

let pool = null;

function dbConfig(withDatabase = true) {
  const cfg = getConfig().db;
  const out = {
    host: cfg.host,
    port: Number(cfg.port) || 3306,
    user: cfg.user,
    password: cfg.password,
    charset: cfg.charset || 'utf8mb4',
    connectTimeout: Number(cfg.connectTimeout) || 10000,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
  };
  if (withDatabase) out.database = cfg.database;
  return out;
}

function getPool() {
  if (!pool) pool = mysql.createPool(dbConfig(true));
  return pool;
}

async function recreatePool() {
  if (pool) await pool.end().catch(() => {});
  pool = null;
  return getPool();
}

async function query(sql, params = []) {
  // 该远程 MySQL 对二进制预编译协议响应异常，统一走文本查询协议（仍使用参数转义）。
  const [rows] = await getPool().query(sql, params);
  return rows;
}

function safeIdent(name) {
  return String(name).replace(/[^A-Za-z0-9_]/g, '');
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(32) NOT NULL PRIMARY KEY,
  username VARCHAR(64) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('admin','user') NOT NULL DEFAULT 'user',
  display_name VARCHAR(64) NOT NULL DEFAULT '',
  avatar TEXT NULL,
  phone VARCHAR(32) NOT NULL DEFAULT '',
  college VARCHAR(128) NOT NULL DEFAULT '',
  user_status ENUM('active','disabled') NOT NULL DEFAULT 'active',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sessions (
  token VARCHAR(64) NOT NULL PRIMARY KEY,
  user_id VARCHAR(32) NOT NULL,
  expires_at DATETIME NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_sessions_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS circuits (
  id VARCHAR(80) NOT NULL PRIMARY KEY,
  owner_id VARCHAR(32) NULL,
  kind ENUM('course','workbench') NOT NULL DEFAULT 'workbench',
  official TINYINT(1) NOT NULL DEFAULT 0,
  title VARCHAR(200) NOT NULL,
  category VARCHAR(32) NOT NULL DEFAULT '',
  order_no INT NOT NULL DEFAULT 0,
  data LONGTEXT NOT NULL,
  version INT NOT NULL DEFAULT 1,
  deleted TINYINT(1) NOT NULL DEFAULT 0,
  created_by VARCHAR(32) NULL,
  updated_by VARCHAR(32) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_circuits_owner (owner_id, kind, deleted),
  INDEX idx_circuits_official (official, kind, deleted)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS official_sync (
  circuit_id VARCHAR(80) NOT NULL,
  user_id VARCHAR(32) NOT NULL,
  last_version INT NOT NULL DEFAULT 0,
  sync_status ENUM('pending','synced') NOT NULL DEFAULT 'synced',
  synced_at DATETIME NULL,
  PRIMARY KEY (circuit_id, user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  actor_id VARCHAR(32) NOT NULL,
  action VARCHAR(64) NOT NULL,
  target_type VARCHAR(32) NOT NULL DEFAULT '',
  target_id VARCHAR(80) NOT NULL DEFAULT '',
  detail TEXT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_audit_actor (actor_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
`;

async function initDb() {
  // 先不指定库名连接，确保目标数据库存在
  console.log('[db] boot connection...');
  const boot = await mysql.createConnection(dbConfig(false));
  const dbName = safeIdent(getConfig().db.database || 'simulation');
  await boot.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await boot.end();
  console.log('[db] database ready');

  await recreatePool();
  console.log('[db] pool ready');
  for (const statement of SCHEMA.split(';').map((s) => s.trim()).filter(Boolean)) {
    await getPool().query(statement);
  }
  console.log('[db] schema ready');

  await seedAdmin();
  console.log('[db] admin ready');
  await seedOfficialCourses();
  console.log('[db] seeds ready');
}

async function seedAdmin() {
  const rows = await query('SELECT id FROM users WHERE username = ?', ['00852']);
  if (rows.length) return;
  const hash = await bcrypt.hash('00852', 10);
  await query(
    `INSERT INTO users (id, username, password_hash, role, display_name, user_status)
     VALUES (?, ?, ?, 'admin', ?, 'active')`,
    ['admin-00852', '00852', hash, '管理员 00852']
  );
}

async function seedOfficialCourses() {
  const packDir = path.join(__dirname, '..', '..', 'resources', 'packs', 'circuits');
  let files = [];
  try {
    files = fs.readdirSync(packDir).filter((f) => f.endsWith('.json')).sort();
  } catch {
    return;
  }
  for (const file of files) {
    const doc = JSON.parse(fs.readFileSync(path.join(packDir, file), 'utf8'));
    const exists = await query('SELECT id FROM circuits WHERE id = ?', [doc.id]);
    if (exists.length) continue;
    await query(
      `INSERT INTO circuits (id, owner_id, kind, official, title, category, order_no, data, version, deleted, created_by, updated_by)
       VALUES (?, NULL, 'course', 1, ?, ?, ?, ?, 1, 0, 'system', 'system')`,
      [doc.id, doc.title || doc.id, doc.category || 'lighting', Number(doc.order) || 0, JSON.stringify(doc)]
    );
    await query(
      `INSERT INTO official_sync (circuit_id, user_id, last_version, sync_status)
       SELECT ?, id, 1, 'synced' FROM users WHERE user_status = 'active'
       ON DUPLICATE KEY UPDATE last_version = 1, sync_status = 'synced'`,
      [doc.id]
    );
  }
}

module.exports = { getPool, recreatePool, query, initDb };

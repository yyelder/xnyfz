/**
 * 集中配置存储
 * ------------------------------------------------------------------
 * 所有数据库连接、phpMyAdmin 地址、服务监听参数、服务器账户信息都集中在此，
 * 只允许管理员通过 /api/config 修改，避免后期逐处调整代码。
 * 配置文件本身不入库（鸡生蛋问题），但对外提供统一读写入口。
 */
const fs = require('node:fs');
const path = require('node:path');

const CONFIG_DIR = process.env.SCJ_CONFIG_DIR || path.join(__dirname, '..', 'config');
const CONFIG_FILE = path.join(CONFIG_DIR, 'runtime.json');

const DEFAULTS = {
  db: {
    host: '124.220.55.6',
    port: 3306,
    user: 'simulation',
    password: 'simulation',
    database: 'simulation',
    charset: 'utf8mb4',
    connectTimeout: 10000,
  },
  phpMyAdmin: {
    url: 'https://124.220.55.6:8899/phpmyadmin/index.php',
    remark: '远程数据库管理入口（当前地址若返回 404 请在此修改）',
  },
  server: {
    port: 3001,
    apiBase: 'http://127.0.0.1:3001',
    accountLabel: '服务器账户',
    account: '',
    remark: '用于登记服务器运维账户等信息，仅作配置展示',
  },
  security: {
    cookieName: 'scj_session',
    sessionHours: 720,
  },
};

let current = load();

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    return merge(JSON.parse(JSON.stringify(DEFAULTS)), raw);
  } catch {
    return JSON.parse(JSON.stringify(DEFAULTS));
  }
}

function merge(base, patch) {
  if (!patch || typeof patch !== 'object') return base;
  for (const key of Object.keys(base)) {
    if (patch[key] === undefined || patch[key] === null) continue;
    if (typeof base[key] === 'object' && !Array.isArray(base[key])) merge(base[key], patch[key]);
    else base[key] = patch[key];
  }
  // 保留配置文件中的新增顶层字段，避免升级后丢失自定义项
  for (const key of Object.keys(patch)) {
    if (!(key in base)) base[key] = patch[key];
  }
  return base;
}

function getConfig() {
  return JSON.parse(JSON.stringify(current));
}

function updateConfig(patch) {
  current = merge(getConfig(), patch);
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(current, null, 2) + '\n', 'utf8');
  return getConfig();
}

function configPath() {
  return CONFIG_FILE;
}

module.exports = { getConfig, updateConfig, configPath, DEFAULTS };

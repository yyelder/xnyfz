/**
 * 桌面端资源库一致性测试（以网页端行为为准）
 * ------------------------------------------------------------------
 *  1) meta 契约两端对齐：source / seedVersion / updatedAt / counts 都存在；
 *  2) 内置电路只读：saveCircuit 不能覆盖、deleteCircuit 不能物理删除（对齐网页端只读资源包）；
 *  3) resetResources 语义：只返回当前 bundle，不删任何数据（对齐网页端 loadBundle）；
 *  4) 用户电路保存强制 builtin=false，删除正常生效。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { ResourceDb } = require('../electron/service/resource-db.js');

const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`);
};

/** 在临时目录创建一个隔离的资源库实例 */
function makeDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scj-db-'));
  const file = path.join(dir, 'db.json');
  const db = new ResourceDb({
    file,
    seeds: {
      seedVersion: '1.0#2',
      deviceTypes: [{ id: 'el_lamp', name: '照明灯' }],
      circuits: [
        { id: 'builtin-a', title: '内置照明', kind: 'course', order: 1 },
        { id: 'builtin-b', title: '内置电拖', kind: 'course', order: 2 },
      ],
    },
  });
  db.init();
  return { db, dir, file };
}

/* ---------- 1. meta 契约 ---------- */
{
  const { db, dir } = makeDb();
  const bundle = db.getBundle();
  check('meta 含 source=desktop', bundle.meta.source === 'desktop', JSON.stringify(bundle.meta));
  check('meta 含 seedVersion', typeof bundle.meta.seedVersion === 'string');
  check('meta 含 updatedAt', typeof bundle.meta.updatedAt === 'number');
  check(
    'meta 含 counts 且数量正确',
    bundle.meta.counts?.circuits === 2 && bundle.meta.counts?.deviceTypes === 1,
    JSON.stringify(bundle.meta.counts)
  );
  fs.rmSync(dir, { recursive: true, force: true });
}

/* ---------- 2. 内置电路只读 ---------- */
{
  const { db, dir } = makeDb();
  let threw = false;
  try {
    db.saveCircuit({ id: 'builtin-a', title: '被篡改的内置课程', kind: 'course' });
  } catch (_) {
    threw = true;
  }
  check('saveCircuit 覆盖内置电路被拒绝', threw);
  const titles = db.getBundle().circuits.map((c) => c.title);
  check('内置电路内容未被改写', titles.includes('内置照明') && !titles.includes('被篡改的内置课程'), JSON.stringify(titles));

  const deleted = db.deleteCircuit('builtin-b');
  check('deleteCircuit 删除内置电路返回 false', deleted === false);
  check('内置电路仍在 bundle 中', db.getBundle().circuits.some((c) => c.id === 'builtin-b'));
  fs.rmSync(dir, { recursive: true, force: true });
}

/* ---------- 3. reset 不删数据 ---------- */
{
  const { db, dir } = makeDb();
  db.saveCircuit({ id: 'user-1', title: '我的作品', kind: 'work', builtin: true });
  const before = db.getBundle().circuits.length;
  const after = db.reset();
  check('reset 后电路数量不变', after.circuits.length === before, `${before} → ${after.circuits.length}`);
  check('reset 后用户作品仍在', after.circuits.some((c) => c.id === 'user-1'));
  check('reset 返回的仍是最新 bundle', after.meta.source === 'desktop');
  fs.rmSync(dir, { recursive: true, force: true });
}

/* ---------- 4. 用户电路正常增删 ---------- */
{
  const { db, dir } = makeDb();
  const saved = db.saveCircuit({ id: 'user-2', title: '低压照明', kind: 'work', builtin: true });
  check('用户电路保存强制 builtin=false', saved.builtin === false);
  check('用户电路已写入 bundle', db.getBundle().circuits.some((c) => c.id === 'user-2'));
  const ok = db.deleteCircuit('user-2');
  check('用户电路删除生效', ok === true && !db.getBundle().circuits.some((c) => c.id === 'user-2'));
  fs.rmSync(dir, { recursive: true, force: true });
}

/* ---------- 5. 旧库自愈：内置元件类型增量补齐（双击端子在桌面端可用的前提） ---------- */
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scj-db-legacy-'));
  const file = path.join(dir, 'db.json');
  // 模拟真实故障：seedVersion 与种子完全相同（不会触发 importBuiltin），
  // 但库里没有 terminal_node 定义 —— 这正是桌面端双击端子失效的根因。
  fs.writeFileSync(
    file,
    JSON.stringify({
      schemaVersion: 1,
      seedVersion: '1.0#2',
      device_types: [{ id: 'el_lamp', name: '照明灯' }],
      circuits: [{ id: 'user-legacy', title: '旧作品', kind: 'work', builtin: false }],
      createdAt: 1,
      updatedAt: 1,
    })
  );
  const seeds = {
    seedVersion: '1.0#2',
    deviceTypes: [
      { id: 'el_lamp', name: '照明灯' },
      { id: 'terminal_node', name: '接线端子（空心）', symbol: 'terminal_node' },
    ],
    circuits: [{ id: 'builtin-a', title: '内置照明', kind: 'course' }],
  };
  const db = new ResourceDb({ file, seeds });
  db.init();
  const bundle = db.getBundle();
  check('旧库自愈：补齐 terminal_node 类型', bundle.deviceTypes.some((t) => t.id === 'terminal_node'));
  check('自愈不覆盖用户已有类型定义', bundle.deviceTypes.find((t) => t.id === 'el_lamp')?.name === '照明灯');
  check('自愈不影响已有用户电路', bundle.circuits.some((c) => c.id === 'user-legacy'));

  // 重启后仍然保留（已经写盘，而非仅内存态）
  const reopened = new ResourceDb({ file, seeds });
  reopened.init();
  check('自愈结果持久化，重启后仍在', reopened.getBundle().deviceTypes.some((t) => t.id === 'terminal_node'));
  fs.rmSync(dir, { recursive: true, force: true });
}

/* ---------- 6. 真实资源包：旧库缺端子类型时能被补齐 ---------- */
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scj-db-real-'));
  const file = path.join(dir, 'db.json');
  const pack = JSON.parse(
    fs.readFileSync(new URL('../resources/packs/device-types.json', import.meta.url), 'utf8')
  );
  const legacyTypes = pack.types.filter((t) => t.id !== 'terminal_node');
  fs.writeFileSync(
    file,
    JSON.stringify({
      schemaVersion: 1,
      seedVersion: `${pack.version}#10`,
      device_types: legacyTypes,
      circuits: [],
      createdAt: 1,
      updatedAt: 1,
    })
  );
  const db = new ResourceDb({
    file,
    seeds: { seedVersion: `${pack.version}#10`, deviceTypes: pack.types, circuits: [] },
  });
  db.init();
  const types = db.getBundle().deviceTypes;
  check('真实资源包：自愈后类型数与内置包一致', types.length === pack.types.length, `${legacyTypes.length} → ${types.length}`);
  check('真实资源包：terminal_node 定义完整', !!types.find((t) => t.id === 'terminal_node' && t.symbol === 'terminal_node'));
  fs.rmSync(dir, { recursive: true, force: true });
}

const pass = results.filter((r) => r.ok).length;
console.log(`\n${pass}/${results.length} passed`);
process.exit(pass === results.length ? 0 : 1);

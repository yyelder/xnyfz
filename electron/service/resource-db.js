/**
 * 资源数据库（独立于业务代码的数据层）
 * ------------------------------------------------------------------
 * 设计：
 * 1. 全部「资源」——元件类型库、电路课程——保存在独立的数据文件中，
 *    不参与打包进前端代码，可随包内置资源包（resources/packs）热升级；
 * 2. 内置资源按 seedVersion 版本导入：升级程序后自动刷新内置课程，
 *    而用户自建的电路（id 以 user- 开头）始终保留；
 * 3. 写入采用「临时文件 + 原子替换」，避免断电/崩溃导致库损坏；
 * 4. 本文件为 JSON 文档库驱动（零原生依赖、跨平台可靠）。
 *    如需切换为 SQLite，仅需按相同接口实现 SqliteDriver 并注入（见 README）。
 */
const fs = require('fs');
const path = require('path');

const SCHEMA_VERSION = 1;

class ResourceDb {
  /**
   * @param {{file: string, seeds: {seedVersion: string, deviceTypes: object[], circuits: object[]}}} options
   */
  constructor({ file, seeds }) {
    this.file = file;
    this.seeds = seeds;
    this.data = null;
  }

  init() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    this.data = this.load();
    const needsSeed =
      !this.data ||
      this.data.schemaVersion !== SCHEMA_VERSION ||
      this.data.seedVersion !== this.seeds.seedVersion;

    if (needsSeed) {
      this.importBuiltin();
    } else {
      // 版本未变也要保证内置元件类型齐全：新增类型（如 terminal_node）时
      // 若忘记提升版本，旧库不会重新 seed，桌面端就会缺符号/双击端子失效。
      this.syncBuiltinTypes();
    }
  }

  /**
   * 增量补齐内置元件类型（不覆盖用户已有定义）。
   * 只按 id 追加缺失项，避免升级时丢失用户在资源库里的自定义内容。
   */
  syncBuiltinTypes() {
    const current = Array.isArray(this.data.device_types) ? this.data.device_types : [];
    const known = new Set(current.map((t) => t.id));
    const missing = (this.seeds.deviceTypes || []).filter((t) => !known.has(t.id));
    if (!missing.length) return false;
    this.data.device_types = [...current, ...missing];
    this.persist();
    return true;
  }

  load() {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return null;
    }
  }

  persist() {
    this.data.updatedAt = Date.now();
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }

  /** 导入内置资源包（保留用户电路） */
  importBuiltin() {
    const previous = this.data || {};
    const userCircuits = (previous.circuits || []).filter((c) => !c.builtin);
    this.data = {
      schemaVersion: SCHEMA_VERSION,
      seedVersion: this.seeds.seedVersion,
      device_types: this.seeds.deviceTypes,
      circuits: [...this.seeds.circuits.map((c) => ({ ...c, builtin: true })), ...userCircuits],
      createdAt: previous.createdAt || Date.now(),
      updatedAt: Date.now(),
    };
    this.persist();
  }

  getBundle() {
    return {
      deviceTypes: this.data.device_types,
      circuits: this.data.circuits,
      // 与网页端 api.js 的 meta 契约保持一致：source 标明数据来源的两端语义，
      // seedVersion / updatedAt / counts 两端都提供，网页端不再输出 __debug 调试字段。
      meta: {
        source: 'desktop',
        seedVersion: this.data.seedVersion,
        updatedAt: this.data.updatedAt,
        counts: { circuits: this.data.circuits.length, deviceTypes: this.data.device_types.length },
      },
    };
  }

  saveCircuit(doc) {
    if (!doc || !doc.id) throw new Error('电路数据缺少 id');
    const idx = this.data.circuits.findIndex((c) => c.id === doc.id);
    // 与网页端一致：内置课程来自只读资源包，永不被用户数据覆盖。
    // 网页端 saveCircuit 只改写 localStorage 里的用户电路，内置电路刷新后仍是打包版本。
    if (idx >= 0 && this.data.circuits[idx].builtin && !doc.builtin) {
      throw new Error('内置课程为只读资源，不能覆盖');
    }
    const next = { ...doc, builtin: false };
    if (idx >= 0) this.data.circuits[idx] = next;
    else this.data.circuits.push(next);
    this.persist();
    return next;
  }

  /**
   * 删除电路。与网页端一致：内置课程不可被真正删除（网页端删除只写入 catalog.hidden
   * 隐藏表，打包资源本身仍在，刷新后仍存在于 bundle）。这里拒绝物理删除内置课程，
   * 由渲染层的覆盖表负责「从目录隐藏」。
   */
  deleteCircuit(id) {
    const target = this.data.circuits.find((c) => c.id === id);
    if (target && target.builtin) return false;
    const before = this.data.circuits.length;
    this.data.circuits = this.data.circuits.filter((c) => c.id !== id);
    this.persist();
    return before !== this.data.circuits.length;
  }

  /** 与网页端 resetResources 语义对齐：只重新返回当前 bundle，不改动任何持久化数据。 */
  reset() {
    return this.getBundle();
  }
}

module.exports = { ResourceDb };

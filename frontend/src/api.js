/**
 * 资源数据访问层
 * - 桌面模式：通过 Electron 预加载桥（window.scjApi）访问主进程的独立资源库；
 * - 网页模式：加载打包内置的资源包（构建时由 resources/packs 生成），用户电路存 localStorage。
 * 两端接口一致，页面代码无需感知运行环境。
 */

const bridge = typeof window !== 'undefined' ? window.scjApi : null;

/**
 * Electron 桥只接受结构化可克隆的普通对象；组件传来的 circuit 常是 Vue 响应式代理，
 * 直接 invoke 会抛 "An object could not be cloned."。所有跨桥参数先做纯对象化。
 */
function toPlain(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

/**
 * 桌面端桥缺失保护：若确实运行在 Electron 里（UA 带 Electron）却没有注入 scjApi，
 * 说明 preload 加载失败。此时若静默走网页端 localStorage，作品会写进 file:// 的隔离存储
 * 导致用户找不到数据，因此这里主动给出明确错误，避免"看起来能用、数据却丢在别处"。
 */
const runningInElectron = typeof navigator !== 'undefined' && /Electron/i.test(navigator.userAgent || '');
function assertBridge() {
  if (runningInElectron && !bridge) {
    throw new Error('桌面端资源桥未加载，请重启应用后再操作（否则数据可能保存在临时位置）');
  }
}

import deviceTypesPack from '../../resources/packs/device-types.json';
const builtinCircuitModules = import.meta.glob('../../resources/packs/circuits/*.json', { eager: true });
import { isLoggedIn, api as dbApi } from './auth.js';

const LS_KEY = 'scj.user-circuits.v1';

function readLocalUserCircuits() {
  try {
    return JSON.parse(localStorage.getItem(LS_KEY) || '[]');
  } catch {
    return [];
  }
}

function writeLocalUserCircuits(list) {
  localStorage.setItem(LS_KEY, JSON.stringify(list));
}

export const isDesktop = !!bridge;

export async function loadBundle() {
  if (isLoggedIn()) {
    const circuits = await dbApi.listCircuits();
    const updating = circuits.filter((c) => c.hasUpdate).map((c) => c.id);
    if (updating.length) await dbApi.ackSync(updating).catch(() => {});
    return {
      deviceTypes: deviceTypesPack.types,
      circuits,
      meta: {
        source: 'database',
        seedVersion: deviceTypesPack.version,
        updatedAt: Date.now(),
        counts: { circuits: circuits.length, deviceTypes: deviceTypesPack.types.length },
        updatedOfficial: updating.length,
      },
    };
  }
  if (bridge) {
    const bundle = await bridge.getBundle();
    return bundle;
  }
  assertBridge();
  const builtin = Object.values(builtinCircuitModules).map((m) => ({ ...(m.default || m), builtin: true }));
  const userCircuits = readLocalUserCircuits();
  return {
    deviceTypes: deviceTypesPack.types,
    circuits: [...builtin, ...userCircuits],
    // 与桌面端 getBundle 的 meta 契约保持一致，两端字段集合相同。
    meta: {
      source: 'web',
      seedVersion: deviceTypesPack.version,
      updatedAt: Date.now(),
      counts: { circuits: builtin.length + userCircuits.length, deviceTypes: deviceTypesPack.types.length },
    },
  };
}

export async function saveCircuit(circuit) {
  const doc = { ...circuit, updatedAt: Date.now() };
  if (isLoggedIn()) {
    const saved = await dbApi.saveCircuit(doc);
    return saved;
  }
  doc.builtin = false;
  if (bridge) {
    await bridge.saveCircuit(toPlain(doc));
    return doc;
  }
  assertBridge();
  const list = readLocalUserCircuits().filter((c) => c.id !== doc.id);
  list.push(doc);
  writeLocalUserCircuits(list);
  return doc;
}

export async function deleteCircuit(id) {
  if (isLoggedIn()) {
    await dbApi.deleteCircuit(id);
    return;
  }
  if (bridge) {
    await bridge.deleteCircuit(id);
    return;
  }
  assertBridge();
  writeLocalUserCircuits(readLocalUserCircuits().filter((c) => c.id !== id));
}

export async function resetResources() {
  if (bridge) {
    // 桌面端 reset() 现在与网页端语义一致（只返回当前 bundle，不删数据），
    // 主进程返回值即为最新 bundle，无需再额外发起一次 getBundle IPC。
    return bridge.resetResources();
  }
  assertBridge();
  return loadBundle();
}

/* ------------------------------------------------------------ 作品文件导出 / 导入 */

/** 文件名安全化：去掉系统不允许的字符 */
function safeFileName(name, fallback = 'circuit') {
  const cleaned = String(name || '').replace(/[\\/:*?"<>|\r\n]+/g, '_').trim();
  return cleaned || fallback;
}

/**
 * 把一组电路转成待写盘的文件列表：每条一个 JSON，文件名取电路名。
 * 同名电路自动追加序号，避免互相覆盖。
 */
export function buildCircuitFiles(circuits) {
  const used = new Set();
  return (Array.isArray(circuits) ? circuits : []).map((circuit) => {
    const doc = toPlain(circuit) || {};
    const base = safeFileName(doc.title || doc.id);
    let name = `${base}.json`;
    let n = 2;
    while (used.has(name.toLowerCase())) name = `${base} (${n++}).json`;
    used.add(name.toLowerCase());
    return { name, content: JSON.stringify(doc, null, 2) };
  });
}

/**
 * 导出单条电路为 JSON 文件（回收站 / 任意电路通用）。
 * 桌面端走主进程对话框选择保存目录；网页端直接触发浏览器下载。
 */
export async function exportCircuitFile(circuit) {
  const [file] = buildCircuitFiles([circuit]);
  if (!file) return { canceled: true, count: 0, fallback: false, dir: null, failed: [] };
  if (bridge && typeof bridge.exportWorkFolder === 'function') {
    return bridge.exportWorkFolder([file]);
  }
  downloadFiles([file]);
  return { canceled: false, count: 1, fallback: true, dir: null, name: file.name };
}

/**
 * 批量导出：只弹一次目录选择，把所有电路一次性写进同一个文件夹。
 * 桌面端走主进程目录对话框；网页端用 File System Access API，不支持时降级为逐个下载。
 */
export async function exportCircuitFiles(circuits) {
  const files = buildCircuitFiles(circuits);
  if (!files.length) return { canceled: true, count: 0, fallback: false, dir: null, failed: [] };
  return exportWorkFolder(files);
}

/** 不支持目录 API 时的降级：逐个下载 JSON（浏览器可能要求允许多个文件下载） */
function downloadFiles(files) {
  files.forEach((file, i) => {
    window.setTimeout(() => {
      const blob = new Blob([file.content], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    }, i * 120);
  });
  return { canceled: false, count: files.length, fallback: true, dir: null, failed: [] };
}

/** 降级导入：让用户选择多个 JSON 文件 */
function pickFiles() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = '.json,application/json';
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    input.onchange = async () => {
      const circuits = [];
      for (const file of Array.from(input.files || [])) {
        try {
          circuits.push(JSON.parse(await file.text()));
        } catch (_) {
          /* 跳过非电路 JSON */
        }
      }
      finish({ canceled: false, circuits, dir: null, mode: 'files' });
    };
    input.oncancel = () => finish({ canceled: true, circuits: [], dir: null, mode: 'files' });
    input.click();
  });
}

/**
 * 选择文件夹并把每个电路写成一个独立 JSON 文件。
 * 桌面端走主进程目录对话框；网页端优先用 File System Access API 直接写入所选文件夹。
 */
export async function exportWorkFolder(files) {
  if (bridge && typeof bridge.exportWorkFolder === 'function') return bridge.exportWorkFolder(toPlain(files || []));
  assertBridge();
  const list = files || [];
  if (typeof window.showDirectoryPicker !== 'function') return downloadFiles(list);
  let dir;
  try {
    dir = await window.showDirectoryPicker({ id: 'scj-work-files', mode: 'readwrite' });
  } catch (err) {
    if (err && err.name === 'AbortError') return { canceled: true, count: 0, fallback: false, dir: null };
    return downloadFiles(list);
  }
  try {
    for (const file of list) {
      const handle = await dir.getFileHandle(file.name, { create: true });
      const writable = await handle.createWritable();
      await writable.write(file.content);
      await writable.close();
    }
    return { canceled: false, count: list.length, fallback: false, dir: dir.name || null };
  } catch (_) {
    return downloadFiles(list);
  }
}

/**
 * 选择文件夹读取其中所有 JSON 电路文件；不支持目录 API 时让用户多选文件。
 * mode='files' 时直接走多选文件（与桌面端 importWorkFolder 的 mode 参数语义一致）。
 */
export async function importWorkFolder(mode) {
  if (bridge && typeof bridge.importWorkFolder === 'function') return bridge.importWorkFolder(mode);
  assertBridge();
  if (mode === 'files' || typeof window.showDirectoryPicker !== 'function') return pickFiles();
  let dir;
  try {
    dir = await window.showDirectoryPicker({ id: 'scj-work-files', mode: 'read' });
  } catch (err) {
    if (err && err.name === 'AbortError') return { canceled: true, circuits: [], dir: null, mode };
    return pickFiles();
  }
  try {
    const circuits = [];
    for await (const [name, handle] of dir.entries()) {
      if (handle.kind !== 'file' || !name.toLowerCase().endsWith('.json')) continue;
      try {
        circuits.push(JSON.parse(await (await handle.getFile()).text()));
      } catch (_) {
        /* 跳过非电路 JSON */
      }
    }
    return { canceled: false, circuits, dir: dir.name || null, mode };
  } catch (_) {
    return pickFiles();
  }
}

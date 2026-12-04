/**
 * 资源数据访问层
 * - 桌面模式：通过 Electron 预加载桥（window.scjApi）访问主进程的独立资源库；
 * - 网页模式：加载打包内置的资源包（构建时由 resources/packs 生成），用户电路存 localStorage。
 * 两端接口一致，页面代码无需感知运行环境。
 */

const bridge = typeof window !== 'undefined' ? window.scjApi : null;

import deviceTypesPack from '../../resources/packs/device-types.json';
const builtinCircuitModules = import.meta.glob('../../resources/packs/circuits/*.json', { eager: true });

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
  if (bridge) {
    const bundle = await bridge.getBundle();
    return bundle;
  }
  const builtin = Object.values(builtinCircuitModules).map((m) => ({ ...(m.default || m), builtin: true }));
  return {
    deviceTypes: deviceTypesPack.types,
    circuits: [...builtin, ...readLocalUserCircuits()],
    meta: { source: 'web', seedVersion: deviceTypesPack.version },
    __debug: builtin.slice(0,2).map(c=>({id:c.id, builtin:c.builtin, keys:Object.keys(c).slice(0,8)})),
  };
}

export async function saveCircuit(circuit) {
  const doc = { ...circuit, builtin: false, updatedAt: Date.now() };
  if (bridge) {
    await bridge.saveCircuit(doc);
    return doc;
  }
  const list = readLocalUserCircuits().filter((c) => c.id !== doc.id);
  list.push(doc);
  writeLocalUserCircuits(list);
  return doc;
}

export async function deleteCircuit(id) {
  if (bridge) {
    await bridge.deleteCircuit(id);
    return;
  }
  writeLocalUserCircuits(readLocalUserCircuits().filter((c) => c.id !== id));
}

export async function resetResources() {
  if (bridge) {
    await bridge.resetResources();
    return loadBundle();
  }
  return loadBundle();
}

/* ------------------------------------------------------------ 作品文件导出 / 导入 */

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
  return { canceled: false, count: files.length, fallback: true };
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
      finish({ canceled: false, circuits });
    };
    input.oncancel = () => finish({ canceled: true, circuits: [] });
    input.click();
  });
}

/**
 * 选择文件夹并把每个电路写成一个独立 JSON 文件。
 * 桌面端走主进程目录对话框；网页端优先用 File System Access API 直接写入所选文件夹。
 */
export async function exportWorkFolder(files) {
  if (bridge && typeof bridge.exportWorkFolder === 'function') return bridge.exportWorkFolder(files || []);
  const list = files || [];
  if (typeof window.showDirectoryPicker !== 'function') return downloadFiles(list);
  let dir;
  try {
    dir = await window.showDirectoryPicker({ id: 'scj-work-files', mode: 'readwrite' });
  } catch (err) {
    if (err && err.name === 'AbortError') return { canceled: true };
    return downloadFiles(list);
  }
  try {
    for (const file of list) {
      const handle = await dir.getFileHandle(file.name, { create: true });
      const writable = await handle.createWritable();
      await writable.write(file.content);
      await writable.close();
    }
    return { canceled: false, count: list.length };
  } catch (_) {
    return downloadFiles(list);
  }
}

/** 选择文件夹读取其中所有 JSON 电路文件；不支持目录 API 时让用户多选文件 */
export async function importWorkFolder() {
  if (bridge && typeof bridge.importWorkFolder === 'function') return bridge.importWorkFolder();
  if (typeof window.showDirectoryPicker !== 'function') return pickFiles();
  let dir;
  try {
    dir = await window.showDirectoryPicker({ id: 'scj-work-files', mode: 'read' });
  } catch (err) {
    if (err && err.name === 'AbortError') return { canceled: true, circuits: [] };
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
    return { canceled: false, circuits };
  } catch (_) {
    return pickFiles();
  }
}

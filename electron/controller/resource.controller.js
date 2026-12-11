/**
 * 资源控制器：将渲染进程的 IPC 请求转发给资源数据库服务。
 * 保持 controller 薄、service 厚的分层（对齐 electron-egg 的目录约定）。
 */
const { ipcMain, dialog } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

/**
 * 选择文件夹（导出目标 / 导入来源）。
 * @param {string} title 对话框标题
 * @returns {Promise<string|null>} 取消时返回 null
 */
async function pickFolder(title = '选择作品文件夹') {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (canceled || !filePaths.length) return null;
  return filePaths[0];
}

/**
 * 选择导入来源。与网页端对齐：默认选文件夹；mode='files' 时允许多选分散的 JSON 文件，
 * 对应网页端在不支持目录 API 时的 <input type=file multiple> 降级路径。
 * @param {string} [mode] 'files' 走多选文件，其余走目录
 * @returns {Promise<{dir: string|null, files: string[], canceled: boolean}>}
 */
async function pickImportSource(mode) {
  if (mode === 'files') {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: '选择电路 JSON 文件（可多选）',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '电路 JSON', extensions: ['json'] }],
    });
    if (canceled || !filePaths.length) return { dir: null, files: [], canceled: true };
    return { dir: null, files: filePaths, canceled: false };
  }
  const dir = await pickFolder('选择作品文件夹');
  return dir ? { dir, files: [], canceled: false } : { dir: null, files: [], canceled: true };
}

/** 与 shared/workbench.js safeFileName 一致的文件名清理（长度上限 80） */
function safeFileName(name) {
  return String(name || 'circuit.json')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .slice(0, 80) || 'circuit.json';
}

/** 把单个 JSON 文件解析成电路，损坏或非电路文件直接跳过 */
function readCircuitFile(filePath, circuits) {
  if (!String(filePath).toLowerCase().endsWith('.json')) return;
  try {
    if (!fs.statSync(filePath).isFile()) return;
    circuits.push(JSON.parse(fs.readFileSync(filePath, 'utf8')));
  } catch (_) {
    /* 跳过无法读取 / 非电路 JSON */
  }
}

function registerResourceController(db) {
  ipcMain.handle('resource:getBundle', () => db.getBundle());
  ipcMain.handle('resource:saveCircuit', (_e, doc) => db.saveCircuit(doc));
  ipcMain.handle('resource:deleteCircuit', (_e, id) => db.deleteCircuit(id));
  ipcMain.handle('resource:reset', () => db.reset());

  /** 导出：每个电路写一个独立 JSON 到用户所选文件夹 */
  ipcMain.handle('workfiles:export', async (_e, files) => {
    const dir = await pickFolder('选择导出文件夹');
    if (!dir) return { canceled: true, count: 0, fallback: false, dir: null, failed: [] };
    const failed = [];
    let count = 0;
    for (const file of files || []) {
      let name = safeFileName(path.basename(String(file.name || 'circuit.json')));
      if (!name.toLowerCase().endsWith('.json')) name += '.json';
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, name), String(file.content ?? ''), 'utf8');
        count += 1;
      } catch (err) {
        failed.push({ name, message: err?.message || String(err) });
      }
    }
    return { canceled: false, dir, count, fallback: false, failed };
  });

  /**
   * 导入：默认读取所选文件夹内所有 JSON 电路文件；
   * mode='files' 时读取用户多选的 JSON 文件，与网页端降级路径一致。
   */
  ipcMain.handle('workfiles:import', async (_e, mode) => {
    const source = await pickImportSource(mode);
    const resultMode = mode === 'files' ? 'files' : 'folder';
    if (source.canceled) return { canceled: true, circuits: [], dir: null, mode: resultMode };
    const circuits = [];
    if (source.dir) {
      for (const name of fs.readdirSync(source.dir)) {
        readCircuitFile(path.join(source.dir, name), circuits);
      }
    } else {
      for (const filePath of source.files) readCircuitFile(filePath, circuits);
    }
    return { canceled: false, dir: source.dir, circuits, mode: resultMode };
  });
}

module.exports = { registerResourceController };

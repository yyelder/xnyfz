/**
 * 资源控制器：将渲染进程的 IPC 请求转发给资源数据库服务。
 * 保持 controller 薄、service 厚的分层（对齐 electron-egg 的目录约定）。
 */
const { ipcMain, dialog } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

async function pickFolder() {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: '选择作品文件夹',
    properties: ['openDirectory'],
  });
  return canceled || !filePaths.length ? null : filePaths[0];
}

function registerResourceController(db) {
  ipcMain.handle('resource:getBundle', () => db.getBundle());
  ipcMain.handle('resource:saveCircuit', (_e, doc) => db.saveCircuit(doc));
  ipcMain.handle('resource:deleteCircuit', (_e, id) => db.deleteCircuit(id));
  ipcMain.handle('resource:reset', () => db.reset());

  /** 导出：每个电路写一个独立 JSON 到用户所选文件夹 */
  ipcMain.handle('workfiles:export', async (_e, files) => {
    const dir = await pickFolder();
    if (!dir) return { canceled: true };
    let count = 0;
    for (const file of files || []) {
      const name = path.basename(String(file.name || 'circuit.json')).replace(/[\\/:*?"<>|]/g, '_') || 'circuit.json';
      fs.writeFileSync(path.join(dir, name), String(file.content || ''), 'utf8');
      count += 1;
    }
    return { canceled: false, dir, count };
  });

  /** 导入：读取所选文件夹内所有 JSON 电路文件 */
  ipcMain.handle('workfiles:import', async () => {
    const dir = await pickFolder();
    if (!dir) return { canceled: true, circuits: [] };
    const circuits = [];
    for (const name of fs.readdirSync(dir)) {
      if (!name.toLowerCase().endsWith('.json')) continue;
      try {
        circuits.push(JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')));
      } catch (_) {
        /* 跳过非电路 JSON */
      }
    }
    return { canceled: false, dir, circuits };
  });
}

module.exports = { registerResourceController };

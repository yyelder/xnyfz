/**
 * 桌面端作品导入/导出 IPC 回归测试
 * ------------------------------------------------------------------
 * 不启动真实 Electron：拦截 require('electron')，注入 mock 的 ipcMain / dialog，
 * 直接注册 resource.controller 并调用 workfiles:export / workfiles:import。
 *
 * 回归重点：曾经控制器里 pickFolder() 未定义，导致
 * `Error invoking remote method 'workfiles:import': ReferenceError: pickFolder is not defined`。
 */
import { createRequire } from 'node:module';
import Module from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
};

/* ------------------------------------------------------------ mock electron */
const handlers = new Map();
const dialogCalls = [];
let nextDialog = { canceled: true, filePaths: [] };

const electronMock = {
  ipcMain: {
    handle: (name, fn) => handlers.set(name, fn),
  },
  dialog: {
    showOpenDialog: async (opts) => {
      dialogCalls.push(opts);
      return nextDialog;
    },
  },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electronMock;
  return originalLoad.call(this, request, parent, isMain);
};
let controller;
try {
  controller = require('../electron/controller/resource.controller.js');
} finally {
  Module._load = originalLoad;
}

controller.registerResourceController({
  getBundle: () => ({}),
  saveCircuit: (doc) => doc,
  deleteCircuit: () => true,
  reset: () => ({}),
});

const exportHandler = handlers.get('workfiles:export');
const importHandler = handlers.get('workfiles:import');

check('注册 workfiles:export / workfiles:import 两个 IPC handler',
  typeof exportHandler === 'function' && typeof importHandler === 'function');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scj-workfiles-ipc-'));
const exportDir = path.join(tmp, 'export');
const importDir = path.join(tmp, 'import');
fs.mkdirSync(exportDir, { recursive: true });
fs.mkdirSync(importDir, { recursive: true });

const c1 = { id: 'c1', title: '单控照明', kind: 'work' };
const c2 = { id: 'c2', title: '电机正反转', kind: 'work' };
fs.writeFileSync(path.join(importDir, 'a.json'), JSON.stringify(c1), 'utf8');
fs.writeFileSync(path.join(importDir, 'b.json'), JSON.stringify(c2), 'utf8');
fs.writeFileSync(path.join(importDir, 'broken.json'), '{ not json', 'utf8');
fs.writeFileSync(path.join(importDir, 'readme.txt'), 'ignore me', 'utf8');
fs.mkdirSync(path.join(importDir, 'fake.json')); // 同名目录，应被跳过

const noThrow = async (fn, label) => {
  try {
    return { value: await fn(), error: null };
  } catch (err) {
    return { value: null, error: `${label}: ${err?.message || err}` };
  }
};

/* ------------------------------------------------------------ 导出 */
nextDialog = { canceled: false, filePaths: [exportDir] };
const exp = await noThrow(
  () => exportHandler(null, [
    { name: '单控照明.json', content: JSON.stringify(c1) },
    { name: '电机:正反转?.json', content: JSON.stringify(c2) },
  ]),
  'export'
);
check('导出不再抛 ReferenceError（pickFolder 已定义）', exp.error === null, exp.error || '');
const exported = exp.value || {};
check('导出返回 canceled=false / count=2 / fallback=false',
  exported.canceled === false && exported.count === 2 && exported.fallback === false,
  JSON.stringify(exported));
check('导出返回所选目录与 failed 数组',
  exported.dir === exportDir && Array.isArray(exported.failed) && exported.failed.length === 0);
check('导出对话框使用 openDirectory', /openDirectory/.test(dialogCalls.at(-1)?.properties?.join(',') || ''),
  JSON.stringify(dialogCalls.at(-1)?.properties));
const written = fs.readdirSync(exportDir).sort();
check('每个电路写成独立 JSON 文件', written.length === 2, written.join(','));
check('非法文件名字符被清理', written.some((n) => n.includes('_') && !n.includes(':')) && written.every((n) => n.endsWith('.json')),
  written.join(','));
check('导出文件内容与传入内容一致',
  written.some((n) => fs.readFileSync(path.join(exportDir, n), 'utf8') === JSON.stringify(c1)));

nextDialog = { canceled: true, filePaths: [] };
const expCancel = await noThrow(() => exportHandler(null, [{ name: 'x.json', content: '{}' }]), 'export-cancel');
check('导出取消返回 canceled=true 且不写文件',
  expCancel.error === null && expCancel.value?.canceled === true && expCancel.value?.count === 0,
  expCancel.error || JSON.stringify(expCancel.value));

/* ------------------------------------------------------------ 导入（目录） */
nextDialog = { canceled: false, filePaths: [importDir] };
const impDir = await noThrow(() => importHandler(null), 'import-folder');
check('目录导入不再抛 ReferenceError', impDir.error === null, impDir.error || '');
const dirResult = impDir.value || {};
check('目录导入返回 mode=folder / dir / canceled=false',
  dirResult.mode === 'folder' && dirResult.dir === importDir && dirResult.canceled === false,
  JSON.stringify({ mode: dirResult.mode, dir: dirResult.dir, canceled: dirResult.canceled }));
check('目录导入只收有效 JSON（跳过损坏 / 非 JSON / 同名目录）',
  Array.isArray(dirResult.circuits) && dirResult.circuits.length === 2,
  JSON.stringify(dirResult.circuits?.map((c) => c.id)));
check('目录导入解析出正确电路数据',
  dirResult.circuits?.some((c) => c.id === 'c1' && c.title === '单控照明') === true);
check('目录导入对话框使用 openDirectory', /openDirectory/.test(dialogCalls.at(-1)?.properties?.join(',') || ''));

/* ------------------------------------------------------------ 导入（多选文件） */
const multiFiles = [path.join(importDir, 'a.json'), path.join(importDir, 'b.json'), path.join(importDir, 'readme.txt')];
nextDialog = { canceled: false, filePaths: multiFiles };
const impFiles = await noThrow(() => importHandler(null, 'files'), 'import-files');
check('多选文件导入不抛错且 mode=files / dir=null',
  impFiles.error === null && impFiles.value?.mode === 'files' && impFiles.value?.dir === null,
  impFiles.error || JSON.stringify({ mode: impFiles.value?.mode, dir: impFiles.value?.dir }));
check('多选文件导入解析 2 个电路并忽略 txt',
  impFiles.value?.circuits?.length === 2, JSON.stringify(impFiles.value?.circuits?.map((c) => c.id)));
check('多选文件对话框使用 openFile + multiSelections',
  /openFile/.test(dialogCalls.at(-1)?.properties?.join(',') || '') &&
  /multiSelections/.test(dialogCalls.at(-1)?.properties?.join(',') || ''),
  JSON.stringify(dialogCalls.at(-1)?.properties));

nextDialog = { canceled: true, filePaths: [] };
const impCancel = await noThrow(() => importHandler(null), 'import-cancel');
check('导入取消返回 canceled=true / circuits=[]',
  impCancel.error === null && impCancel.value?.canceled === true && impCancel.value?.circuits?.length === 0,
  impCancel.error || JSON.stringify(impCancel.value));

/* ------------------------------------------------------------ 契约对齐 */
check('导出结果与网页端契约字段一致（canceled/count/fallback/dir/failed）',
  ['canceled', 'count', 'fallback', 'dir', 'failed'].every((k) => k in (exp.value || {})));
check('导入结果与网页端契约字段一致（canceled/circuits/dir/mode）',
  ['canceled', 'circuits', 'dir', 'mode'].every((k) => k in (dirResult || {})));

fs.rmSync(tmp, { recursive: true, force: true });

const pass = results.filter((r) => r.ok).length;
console.log(`\n${pass}/${results.length} passed`);
if (pass !== results.length) process.exit(1);

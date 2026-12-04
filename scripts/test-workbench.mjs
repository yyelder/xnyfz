/**
 * 工作台改造单元测试：
 *  1) 家庭 / 工业分类（含旧数据兼容）
 *  2) 作品顺序覆盖表排序与组内拖动重排
 *  3) 复制作品（深拷贝 / 新 id / 强制改名 / 清课程关联）
 *  4) 复制命名校验（空名、同名拒绝）
 *  5) 真实缩略图取景与 SVG id 唯一化
 */
import {
  categoryOfWork,
  sortWorksByOrder,
  reorderWorksInCategory,
  makeWorkCopy,
  validateCopyTitle,
  thumbViewBox,
  prepareThumbSvg,
  safeFileName,
  buildExportFiles,
  parseImportedCircuit,
} from '../shared/workbench.js';

const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`);
};

/* 1. 分类 */
{
  check('industrial 归工业', categoryOfWork({ category: 'industrial' }) === 'industrial');
  check('drive 旧数据归工业', categoryOfWork({ category: 'drive' }) === 'industrial');
  check('home 归家庭', categoryOfWork({ category: 'home' }) === 'home');
  check('lighting 旧数据归家庭', categoryOfWork({ category: 'lighting' }) === 'home');
  check('无 category 时按供电制式兜底', categoryOfWork({ supply: { system: '3ph' } }) === 'industrial');
}

/* 2. 排序 */
{
  const works = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
  const sorted = sortWorksByOrder(works, ['c', 'a']);
  check('按覆盖表排序', sorted.map((w) => w.id).join(',') === 'c,a,b,d', sorted.map((w) => w.id).join(','));
  check('空覆盖表保持原顺序', sortWorksByOrder(works, []).map((w) => w.id).join(',') === 'a,b,c,d');
  check('排序不修改原数组', works.map((w) => w.id).join(',') === 'a,b,c,d');

  const items = [
    { id: 'h1', category: 'home' },
    { id: 'i1', category: 'industrial' },
    { id: 'h2', category: 'home' },
    { id: 'i2', category: 'industrial' },
  ];
  const order = ['h1', 'i1', 'h2', 'i2'];
  const next = reorderWorksInCategory(items, order, 'home', ['h2', 'h1']);
  check('组内拖动重排（家庭）', next.join(',') === 'h2,i1,h1,i2', next.join(','));
  const next2 = reorderWorksInCategory(items, next, 'industrial', ['i2', 'i1']);
  check('另一组重排不影响已排好的组', next2.join(',') === 'h2,i2,h1,i1', next2.join(','));
  const added = reorderWorksInCategory(items, ['h1', 'i1'], 'home', ['h2', 'h1']);
  const homeInOrder = added.filter((id) => id.startsWith('h'));
  check('未登记作品重排后组内顺序正确', homeInOrder.join(',') === 'h2,h1', added.join(','));
}

/* 3. 复制 */
{
  const src = {
    id: 'work-1', kind: 'work', title: '照明电路', builtin: false,
    sourceWorkId: 'course-9',
    devices: [{ id: 'EL1', type: 'el_lamp', x: 100, y: 200 }],
    nets: [{ id: 'n1', geometry: [[[1, 2], [3, 4]]] }],
  };
  const copy = makeWorkCopy(src, '照明电路 副本');
  check('副本换新 id', copy.id !== src.id, copy.id);
  check('副本使用新名称', copy.title === '照明电路 副本');
  check('副本深拷贝设备数据', copy.devices[0] !== src.devices[0] && copy.devices[0].x === 100);
  check('副本清除课程关联', !('sourceWorkId' in copy));
  check('副本标记为用户作品', copy.builtin === false && copy.kind === 'work');
  check('副本有更新时间', Number.isFinite(copy.updatedAt));
}

/* 3b. 复制官方电路：必须清掉官方标记与原归属，否则普通用户保存会被服务端拒绝 */
{
  const officialSrc = {
    id: 'official-1', kind: 'work', title: '官方工作台电路', builtin: true,
    official: true, ownerId: null, category: 'home',
    devices: [], nets: [],
  };
  const copy = makeWorkCopy(officialSrc, '官方电路副本');
  check('复制官方电路后清掉官方标记', copy.official === false, String(copy.official));
  check('复制官方电路后清掉原归属', !('ownerId' in copy));
  check('复制官方电路后仍是用户作品', copy.builtin === false && copy.kind === 'work');
}

/* 4. 命名校验 */
{
  check('空名称被拒绝', validateCopyTitle('   ', '原名').ok === false);
  check('同名被拒绝', validateCopyTitle('同名', '同名').ok === false);
  const ok = validateCopyTitle('  新名字  ', '原名');
  check('不同名称通过并去空格', ok.ok === true && ok.title === '新名字');
}

/* 5. 缩略图取景 */
{
  const circuit = {
    canvas: { width: 2400, height: 1500 },
    devices: [{ id: 'A', x: 100, y: 120 }, { id: 'B', x: 300, y: 220 }],
    nets: [{ id: 'n', geometry: [[[100, 180], [360, 180]]] }],
  };
  const vb = thumbViewBox(circuit);
  check('取景裁到内容而非整张画布', vb.w < 2400 && vb.h < 1500, JSON.stringify(vb));
  check('取景包含全部元件', vb.x <= 40 && vb.x + vb.w >= 360 && vb.y <= 60 && vb.y + vb.h >= 280);
  check('取景为 4:3', Math.abs(vb.w / vb.h - 4 / 3) < 0.02, (vb.w / vb.h).toFixed(3));

  const svg = '<svg viewBox="0 0 2400 1500"><defs><pattern id="gridMinor"></pattern><filter id="soft"></filter></defs><rect fill="url(#gridMinor)"/></svg>';
  const out = prepareThumbSvg(svg, circuit, 'work-1');
  check('缩略图替换 viewBox', out.includes(`viewBox="${vb.x} ${vb.y} ${vb.w} ${vb.h}"`));
  check('缩略图 defs id 唯一化', out.includes('id="gridMinor_work-1"') && out.includes('url(#gridMinor_work-1)'));
  check('缩略图 soft 滤镜 id 唯一化', out.includes('id="soft_work-1"'));
}

/* 6. 导出 / 导入 */
{
  check('文件名清理非法字符', safeFileName('照明/电路:测试?') === '照明_电路_测试_', safeFileName('照明/电路:测试?'));
  check('空文件名使用兜底名', safeFileName('   ') === '未命名电路');

  const works = [
    { id: 'w1', kind: 'work', title: '客厅照明', devices: [{ id: 'EL1' }], nets: [{ id: 'n1' }] },
    { id: 'w2', kind: 'work', title: '电机控制', devices: [{ id: 'M1' }], nets: [] },
  ];
  const files = buildExportFiles(works);
  check('每个电路单独生成一个文件', files.length === 2);
  check('文件名取作品名', files[0].name === '客厅照明.json' && files[1].name === '电机控制.json', files.map((f) => f.name).join(','));
  const parsed = JSON.parse(files[0].content);
  check('文件内容为该电路的完整 JSON', parsed.id === 'w1' && parsed.devices[0].id === 'EL1');

  const raw = {
    id: 'course-old', kind: 'course', builtin: true, sourceWorkId: 'c9', order: 3,
    title: '外部电路', category: 'home', devices: [], nets: [],
  };
  const imported = parseImportedCircuit(raw, 'industrial');
  check('导入生成新 id（不覆盖已有作品）', imported && imported.id !== 'course-old');
  check('导入强制归入目标分区', imported.category === 'industrial' && imported.kind === 'work' && imported.builtin === false);
  check('导入清除课程关联字段', !('sourceWorkId' in imported) && !('order' in imported));
  check('导入补齐作品标准字段', Array.isArray(imported.steps) && imported.canvas.width === 2400 && imported.supply.system === '3ph');
  check('无 devices/nets 的 JSON 被拒绝', parseImportedCircuit({ foo: 1 }, 'home') === null);
}

const pass = results.filter((r) => r.ok).length;
console.log(`\n${pass}/${results.length} passed`);
process.exit(pass === results.length ? 0 : 1);

/**
 * 走线双击生成的空心接线端子 —— 回归测试
 * ------------------------------------------------------------------
 * 1. 元件定义：单引脚位于圆心、无极对（电气中立）、无编号、无可见引脚点
 * 2. 纯构造函数：编号递增、默认无标签、坐标保持（网格吸附在画布层完成）
 * 3. 渲染：单个空心圆点、透明接线命中圈、不绘制编号文字
 * 4. 仿真：悬空端子与接入网络的端子都不改变原有电路的通断判定
 */
import fs from 'fs';
import { SimulationEngine } from '../shared/engine/index.js';
import { renderCircuit } from '../shared/render/index.js';
import { makeWireTerminal, projectPointOnNet, attachWireTerminal } from '../shared/render/layout.js';

const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
};

const types = JSON.parse(fs.readFileSync('resources/packs/device-types.json', 'utf8')).types;
const tt = types.find((t) => t.id === 'terminal_node');

/* ---------------------------------------------------------- 1. 元件定义 */
check('存在 terminal_node 类型', !!tt);
if (tt) {
  check('只有一个位于圆心的引脚', tt.pins?.length === 1 && tt.pins[0].x === 0 && tt.pins[0].y === 0);
  check('无极对：不参与电气导通计算', Array.isArray(tt.poles) && tt.poles.length === 0 && tt.role === 'passive');
  check('隐藏编号与可见引脚点', tt.hideLabel === true && tt.hidePinMark === true);
  check('包围盒覆盖圆点', tt.bbox?.minX < 0 && tt.bbox?.maxX > 0 && tt.bbox?.minY < 0 && tt.bbox?.maxY > 0);
}

/* ---------------------------------------------------------- 2. 数据构造 */
const devices = [];
const d1 = makeWireTerminal(devices, { x: 355, y: 207 });
devices.push(d1);
const d2 = makeWireTerminal(devices, { x: 600, y: 300 });
devices.push(d2);
check('生成端子带唯一编号前缀 XN', /^XN1_/.test(d1.id) && /^XN2_/.test(d2.id) && d1.id !== d2.id);
check('端子默认无编号文字', d1.label === '' && d2.label === '');
check('端子坐标保留（吸附由画布层处理）', d1.x === 355 && d1.y === 207 && d2.x === 600 && d2.y === 300);
check('端子无额外属性', JSON.stringify(d1.props) === '{}' && d1.rot === 0);
const bad = makeWireTerminal([], { x: 'x', y: null });
check('非法坐标兜底为 0', bad.x === 0 && bad.y === 0);

/* ---------------------------------------------------------- 3. 渲染 */
const svg = renderCircuit({
  circuit: { canvas: { width: 900, height: 600 }, devices, nets: [] },
  deviceTypes: types,
  options: { interactive: true, showPins: true },
});
check('渲染空心圆点（r=6，白色填充、深色描边）', /<circle cx="0" cy="0" r="6" fill="[^"]+" stroke="[^"]+" stroke-width="2"\/><\/g>/.test(svg) || svg.includes('r="6" fill='));
check('不渲染编号文字', !svg.includes('data-dev-label'));
check('保留透明接线命中圈', svg.includes(`data-pin="${d1.id}:1"`) && svg.includes('fill="transparent" stroke="none"'));
check('两个端子均渲染', svg.includes(`data-dev="${d1.id}"`) && svg.includes(`data-dev="${d2.id}"`));

/* ---------------------------------------------------------- 4. 仿真中立性 */
const base = JSON.parse(fs.readFileSync('resources/packs/circuits/01-lighting-single-switch.json', 'utf8'));
const run = (circuit) => {
  const eng = new SimulationEngine({ circuit, deviceTypes: types });
  eng.setState('QF1', 'closed');
  eng.setState('SA1', 'closed');
  return eng.compute(Date.now());
};
const baseline = run(JSON.parse(JSON.stringify(base)));
check('基准电路灯点亮', baseline.devices.EL1.lit === true);

const withFloating = JSON.parse(JSON.stringify(base));
withFloating.devices.push({ ...d1 });
check('悬空端子不影响原有电路', run(withFloating).devices.EL1.lit === true);

const withConnected = JSON.parse(JSON.stringify(base));
withConnected.devices.push({ ...d1 });
withConnected.nets.find((n) => n.id === 'n-el1').pins.push([d1.id, '1']);
const snapConnected = run(withConnected);
check('端子接入网络后灯仍点亮', snapConnected.devices.EL1.lit === true);
check('端子所在网络带电', snapConnected.nets['n-el1']?.live === true);

const withIsolatedNet = JSON.parse(JSON.stringify(base));
withIsolatedNet.devices.push({ ...d1 });
withIsolatedNet.nets.push({ id: 'isolated', pins: [[d1.id, '1']] });
check('端子接孤立网络不引入短路', run(withIsolatedNet).devices.EL1.lit === true);

/* ---------------------------------------------------------- 5. 线段吸附与并网 */
{
  const wire = {
    canvas: { width: 800, height: 500 },
    devices: [],
    nets: [{ id: 'w1', pins: [], geometry: [[[100, 100], [500, 100]], [[300, 100], [300, 260]]] }],
  };
  const h = projectPointOnNet(wire, 'w1', { x: 250, y: 107 });
  check('水平线投影：偏差 7px 吸附到线段', h?.x === 250 && h?.y === 100 && h?.netId === 'w1', JSON.stringify(h));
  const v = projectPointOnNet(wire, 'w1', { x: 307, y: 200 });
  check('垂直线投影：偏差 7px 吸附到线段', v?.x === 300 && v?.y === 200, JSON.stringify(v));
  check('离导线过远不误吸附', projectPointOnNet(wire, 'w1', { x: 700, y: 400 }) === null);

  const term = makeWireTerminal(wire.devices, { x: 252, y: 103 });
  check('端子可并入导线网络', attachWireTerminal(wire, term, 'w1', { x: 252, y: 103 }) === true);
  check('端子吸附后精确落在线段上', term.x === 250 && term.y === 100, `(${term.x},${term.y})`);
  check('端子引脚挂到网络', wire.nets[0].pins.some(([d, p]) => d === term.id && p === '1'));
  check('接点已登记 junction', wire.nets[0].junctions.some((j) => Math.abs(j.x - 250) < 2 && Math.abs(j.y - 100) < 2));
  const svg2 = renderCircuit({ circuit: wire, deviceTypes: types, options: {} });
  check('渲染出实心连接点', svg2.includes('class="junction"') && svg2.includes('cx="250" cy="100"'));

  // 重复并网不应产生重复引脚
  check('重复并网不重复挂引脚', attachWireTerminal(wire, term, 'w1', { x: 252, y: 103 }) === true && wire.nets[0].pins.filter(([d]) => d === term.id).length === 1);
}

const pass = results.filter((r) => r.ok).length;
console.log(`\n${pass}/${results.length} passed`);
process.exit(pass === results.length ? 0 : 1);

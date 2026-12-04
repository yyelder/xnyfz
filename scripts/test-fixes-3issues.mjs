/**
 * 三项修复回归测试：
 *  1) 负载双向得电（灯/插座引脚接反仍通电）
 *  2) 电源端子默认标签在符号上方（bbox 修正）
 *  3) 导线接点容差（偏差 2px 显示实心节点）+ 段级删除（单段/多段/索引塌陷）
 */
import fs from 'fs';
import { SimulationEngine } from '../shared/engine/index.js';
import { renderCircuit } from '../shared/render/index.js';
import { buildNetGeometry, removeWireSegments } from '../shared/render/layout.js';

const results=[];
const check=(name,ok,extra='')=>{results.push({name,ok});console.log(`${ok?'✓':'✗'} ${name}${extra?' — '+extra:''}`);};
const types = JSON.parse(fs.readFileSync('resources/packs/device-types.json','utf8')).types;
const tmap = new Map(types.map(t=>[t.id,t]));
const circuit = JSON.parse(fs.readFileSync('resources/packs/circuits/01-lighting-single-switch.json','utf8'));

/* --- 1. 双向得电 --- */
{
  const c = JSON.parse(JSON.stringify(circuit));
  // 把 EL1 两脚对调：pin1→N，pin2→开关
  c.nets.find(n=>n.id==='n-el1').pins = c.nets.find(n=>n.id==='n-el1').pins.map(p=>p[0]==='EL1'?['EL1','2']:p);
  c.nets.find(n=>n.id==='N').pins = c.nets.find(n=>n.id==='N').pins.map(p=>p[0]==='EL1'?['EL1','1']:p);
  const eng = new SimulationEngine({circuit:c,deviceTypes:types});
  eng.setState('QF1','closed'); eng.setState('SA1','closed');
  const s = eng.compute(Date.now());
  check('灯引脚接反仍通电 lit=true', s.devices.EL1.lit===true && s.devices.EL1.energized===true);
  // 断电后应灭
  eng.setState('SA1','open');
  const s2 = eng.compute(Date.now());
  check('断开开关后灯灭 lit=false', s2.devices.EL1.lit===false);
}

/* --- 2. 电源端子标签在上方 --- */
{
  const pt = types.find(t=>t.id==='pwr_terminal');
  check('电源端子 labelPos=top', pt.labelPos==='top');
  check('电源端子 bbox 覆盖符号本体', pt.bbox && pt.bbox.minY<0 && pt.bbox.maxY>=20);
  const c={canvas:{width:400,height:300},devices:[{id:'XT1',type:'pwr_terminal',label:'U',x:100,y:150,props:{phase:'U'}}],nets:[]};
  const svg=renderCircuit({circuit:c,deviceTypes:types,options:{}});
  const m=svg.match(/data-dev-label="XT1"[^>]*>/);
  const yMatch=svg.match(/<text x="100" y="(-?\d+)"[^>]*data-dev-label="XT1"/);
  const ly=yMatch?Number(yMatch[1]):null;
  check('端子标签绘制在元件中心上方', ly!==null && ly<150, `labelY=${ly} < 150`);
}

/* --- 3a. 接点容差 --- */
{
  const mk=(g)=>buildNetGeometry({geometry:g,pins:[],junctions:[]},{devices:new Map(),types:tmap});
  const off=mk([[[100,100],[300,100]],[[302,100],[302,250]]]);
  check('偏差2px 的 T 接显示实心节点', off.junctions.length===1, JSON.stringify(off.junctions));
  const exact=mk([[[100,100],[300,100]],[[300,100],[300,250]]]);
  check('精确端点相接显示节点', exact.junctions.length===1);
  const cross=mk([[[100,100],[400,100]],[[250,100],[250,250]]]);
  check('线段中段 T 接显示节点', cross.junctions.length===1);
}

/* --- 3b. 段级删除 --- */
{
  const c={nets:[{id:'n1',geometry:[[[0,0],[100,0]],[[100,0],[200,0]],[[200,0],[300,0]]],pins:[],junctions:[{x:100,y:0},{x:200,y:0}]}]};
  let n=removeWireSegments(c,[{netId:'n1',segIndex:1}]);
  check('删除单段返回删除数=1', n===1);
  check('删中间段后剩2段', c.nets[0].geometry.length===2, JSON.stringify(c.nets[0].geometry));
  // 位于剩余线段上的接点应保留；(150,0) 只属于被删段，应被清理
  const keepOnLine = c.nets[0].junctions.every(j => Math.abs(j.x-100)<0.1 || Math.abs(j.x-200)<0.1);
  check('删除后保留仍在导线上的接点', keepOnLine, JSON.stringify(c.nets[0].junctions));
  const cOwn={nets:[{id:'nx',geometry:[[[0,0],[100,0]],[[100,0],[200,0]]],pins:[],junctions:[{x:50,y:50}]}]};
  removeWireSegments(cOwn,[{netId:'nx',segIndex:0}]);
  check('清理脱离导线的孤立接点', cOwn.nets[0].junctions.length===0, JSON.stringify(cOwn.nets[0].junctions));
  // 多段删除（索引塌陷测试）：删索引 0 和 2
  const c2={nets:[{id:'n2',geometry:[[[0,0],[1,0]],[[1,0],[2,0]],[[2,0],[3,0]],[[3,0],[4,0]]],pins:[]}]};
  let n2=removeWireSegments(c2,[{netId:'n2',segIndex:0},{netId:'n2',segIndex:2}]);
  check('一次删除多段返回=2', n2===2);
  check('多段删除后剩2段且正确', c2.nets[0].geometry.length===2);
  // 删光几何且无引脚 → 回收网络
  const c3={nets:[{id:'n3',geometry:[[[0,0],[1,0]]],pins:[]}]};
  removeWireSegments(c3,[{netId:'n3',segIndex:0}]);
  check('空网回收', c3.nets.length===0);
  // 有引脚则保留网络
  const c4={nets:[{id:'n4',geometry:[[[0,0],[1,0]]],pins:[['D','1']]}]};
  removeWireSegments(c4,[{netId:'n4',segIndex:0}]);
  check('带引脚网络删段后保留', c4.nets.length===1 && c4.nets[0].geometry.length===0);
}

const pass=results.filter(r=>r.ok).length;
console.log(`\n${pass}/${results.length} passed`);
process.exit(pass===results.length?0:1);

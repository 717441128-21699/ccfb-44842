// 调式库:为演出编配的六种调式。degrees 为主音起算的半音数,所有音都吸附到
// 调式音级上,从机制上保证"不跑调"。

import type { ModeDef } from '../types';

export const MODES: ModeDef[] = [
  { id: 'gong',   name: '宫灯 · 宫调式',   desc: '五声宫调,明亮喜庆,如宫灯高挂', degrees: [0, 2, 4, 7, 9] },
  { id: 'shang',  name: '商铃 · 商调式',   desc: '五声商调,清脆跳荡,如檐下铜铃', degrees: [0, 2, 5, 7, 10] },
  { id: 'jue',    name: '角韵 · 角调式',   desc: '五声角调,婉转含蓄,余韵绵长',   degrees: [0, 3, 5, 8, 10] },
  { id: 'zhi',    name: '徵火 · 徵调式',   desc: '五声徵调,热烈开阔,如灶上糖火', degrees: [0, 2, 5, 7, 9] },
  { id: 'yu',     name: '羽衣 · 羽调式',   desc: '五声羽调,柔婉抒情,如羽衣轻扬', degrees: [0, 3, 5, 7, 10] },
  { id: 'yanyou', name: '燕游 · 燕乐七声', desc: '七声燕乐,带清角与闰,游走多姿', degrees: [0, 2, 4, 5, 7, 9, 10] },
];

export function modeById(id: string): ModeDef {
  return MODES.find(m => m.id === id) ?? MODES[0];
}

/** 整数音级 -> midi。音级可超出一个八度,自动折算。 */
export function degreeToMidi(degree: number, rootMidi: number, mode: ModeDef): number {
  const n = mode.degrees.length;
  const oct = Math.floor(degree / n);
  const idx = ((degree % n) + n) % n;
  return rootMidi + oct * 12 + mode.degrees[idx];
}

/** 把任意 midi 吸附到调式内最近的音(等距取低)。 */
export function snapToMode(midi: number, rootMidi: number, mode: ModeDef): number {
  let best = rootMidi, bestD = Infinity;
  for (let d = -24; d <= 24; d++) {
    const m = degreeToMidi(d, rootMidi, mode);
    const dist = Math.abs(m - midi);
    if (dist < bestD) { bestD = dist; best = m; }
  }
  return best;
}

/** 判断 midi 是否落在调式内(供测试与自检)。 */
export function inMode(midi: number, rootMidi: number, mode: ModeDef): boolean {
  const rel = ((Math.round(midi) - rootMidi) % 12 + 12) % 12;
  return mode.degrees.includes(rel);
}

/** 可选主音(唱名参照:C=60) */
export const ROOTS = [
  { label: 'C', midi: 60 }, { label: 'D', midi: 62 }, { label: 'E', midi: 64 },
  { label: 'F', midi: 65 }, { label: 'G', midi: 67 }, { label: 'A', midi: 69 },
];

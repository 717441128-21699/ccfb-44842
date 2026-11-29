// 音乐映射页:调式/主音/音色/映射参数 + 钢琴卷帘 + 一致性与调式自检。

import { app } from '../app';
import { h, slider, midiName } from './common';
import { MODES, ROOTS, modeById, inMode } from '../music/scales';
import { mapTrace } from '../music/mapper';
import { bakeTrace } from '../sim/simulator';
import { TIMBRE_NAMES, type MusicEvent, type TimbreId } from '../types';

export function mountMusic(root: HTMLElement): () => void {
  const cfg = app.mapper.cfg;

  // —— 调式卡片 ——
  const cards = new Map<string, HTMLElement>();
  const modeCards = h('div', { class: 'mode-cards' });
  const selectMode = (id: string) => {
    cfg.mode = modeById(id);
    for (const [mid, el] of cards) el.classList.toggle('sel', mid === id);
    app.resetMapper();
  };
  for (const m of MODES) {
    const card = h('div', { class: 'mode-card' + (m.id === cfg.mode.id ? ' sel' : ''), onclick: () => selectMode(m.id) },
      h('div', { class: 'name' }, m.name),
      h('div', { class: 'desc' }, m.desc),
      h('div', { class: 'desc' }, `音级 ${m.degrees.join(' ')}`),
    );
    cards.set(m.id, card);
    modeCards.append(card);
  }

  // —— 主音 / 音色 / 参数 ——
  const rootSel = h('select', {},
    ...ROOTS.map(r => h('option', { value: r.midi, selected: r.midi === cfg.rootMidi }, `${r.label} 调`)),
  ) as HTMLSelectElement;
  rootSel.addEventListener('change', () => { cfg.rootMidi = parseInt(rootSel.value); app.resetMapper(); });

  const timbreSel = h('select', {},
    ...(Object.keys(TIMBRE_NAMES) as TimbreId[]).map(t =>
      h('option', { value: t, selected: t === app.timbre }, TIMBRE_NAMES[t])),
  ) as HTMLSelectElement;
  timbreSel.addEventListener('change', () => { app.timbre = timbreSel.value as TimbreId; });

  const sliders = h('div', { class: 'col' },
    slider('速度 (BPM)', 48, 160, 1, cfg.bpm, v => { cfg.bpm = v; }, 0),
    slider('音符密度', 0.4, 2.2, 0.05, cfg.density, v => { cfg.density = v; }),
    slider('音区半宽', 2, 12, 1, cfg.pitchSpan, v => { cfg.pitchSpan = v; }, 0),
    slider('颤音生长', 0, 2, 0.05, cfg.vibGrowth, v => { cfg.vibGrowth = v; }),
    slider('停顿阈值', 0.06, 0.4, 0.01, cfg.minPause, v => { cfg.minPause = v; }),
  );

  // —— 钢琴卷帘 ——
  const roll = h('canvas', { width: 900, height: 220 }) as HTMLCanvasElement;
  const rollCtx = roll.getContext('2d')!;
  const drawRoll = () => {
    rollCtx.fillStyle = '#0d0a08';
    rollCtx.fillRect(0, 0, 900, 220);
    const now = performance.now() / 1000;
    const span = 12; // 显示最近 12 秒
    const x0 = now - span;
    // 音高范围
    let lo = 127, hi = 0;
    for (const { e } of app.recentEvents) {
      if (e.kind === 'noteOn') { lo = Math.min(lo, e.midi); hi = Math.max(hi, e.midi); }
    }
    if (lo > hi) { lo = cfg.rootMidi - 5; hi = cfg.rootMidi + 12; }
    lo -= 2; hi += 2;
    const yOf = (midi: number) => 210 - ((midi - lo) / (hi - lo)) * 200;
    // 网格:调式音级
    rollCtx.font = '10px sans-serif';
    for (let m = lo; m <= hi; m++) {
      if (inMode(m, cfg.rootMidi, cfg.mode)) {
        rollCtx.strokeStyle = '#241c14';
        rollCtx.beginPath(); rollCtx.moveTo(0, yOf(m)); rollCtx.lineTo(900, yOf(m)); rollCtx.stroke();
        rollCtx.fillStyle = '#5a4c3a';
        rollCtx.fillText(midiName(m), 4, yOf(m) - 2);
      }
    }
    // 音符块
    const ons = new Map<number, { t: number; midi: number }>();
    for (const { e } of app.recentEvents) {
      if (e.kind === 'noteOn') ons.set(e.id, { t: e.t, midi: e.midi });
      else if (e.kind === 'noteOff') {
        const on = ons.get(e.id);
        if (on) {
          const x = ((on.t - x0) / span) * 900;
          const w = Math.max(2, ((e.t - on.t) / span) * 900);
          rollCtx.fillStyle = '#e8873a';
          rollCtx.fillRect(x, yOf(on.midi) - 4, w, 8);
          ons.delete(e.id);
        }
      }
    }
    for (const on of ons.values()) { // 未收尾的音画到当前
      const x = ((on.t - x0) / span) * 900;
      const w = Math.max(2, ((now - on.t) / span) * 900);
      rollCtx.fillStyle = '#d9a441';
      rollCtx.fillRect(x, yOf(on.midi) - 4, w, 8);
    }
  };

  // —— 自检 ——
  const checkResult = h('div', { class: 'hint' }, '');
  const consistencyBtn = h('button', {}, '一致性自检(同一走线画两遍)');
  consistencyBtn.addEventListener('click', () => {
    const trace = bakeTrace('loong');
    const a = mapTrace(trace, cfg);
    const b = mapTrace(trace, cfg);
    const same = JSON.stringify(a) === JSON.stringify(b);
    const allInMode = a.every(e => e.kind !== 'noteOn' || inMode(e.midi, cfg.rootMidi, cfg.mode));
    const notes = a.filter(e => e.kind === 'noteOn').length;
    checkResult.textContent =
      `走线 ${trace.length} 点 → 乐句 ${notes} 音;` +
      `两次映射${same ? '完全一致 ✓' : '存在差异 ✗'};` +
      `调式检查:${allInMode ? '全部音落在调式内 ✓' : '有跑调音 ✗'}`;
  });

  const scaleBtn = h('button', {}, '试听音阶');
  scaleBtn.addEventListener('click', () => {
    if (!app.engine.ready) { checkResult.textContent = '请先点顶部「启用音频」'; return; }
    cfg.mode.degrees.forEach((d, i) => {
      setTimeout(() => app.engine.audition(cfg.rootMidi + d, app.timbre, 0.4), i * 260);
    });
    setTimeout(() => app.engine.audition(cfg.rootMidi + 12, app.timbre, 0.6), cfg.mode.degrees.length * 260);
  });

  const demoBtn = h('button', {}, '试听「祥龙」走线');
  demoBtn.addEventListener('click', () => {
    if (!app.engine.ready) { checkResult.textContent = '请先点顶部「启用音频」'; return; }
    const trace = bakeTrace('loong');
    const events = mapTrace(trace, cfg);
    const t0 = performance.now() / 1000 + 0.2;
    // 把整条走线按真实节奏重放(事件时间平移到未来)
    const offset = t0 - trace[0].t;
    const shifted: MusicEvent[] = events.map(e => ({ ...e, t: e.t + offset }) as MusicEvent);
    // 逐事件按时间差投递(映射是确定的,重放即原曲)
    for (const e of shifted) {
      const delay = Math.max(0, (e.t - performance.now() / 1000) * 1000);
      setTimeout(() => app.engine.sendEvents([e], app.timbre), delay);
    }
    checkResult.textContent = `重放「祥龙」:${shifted.filter(e => e.kind === 'noteOn').length} 个音,约 ${fmt2(trace[trace.length - 1].t)} 秒`;
  });
  const fmt2 = (n: number) => n.toFixed(1);

  app.hook = () => drawRoll();

  root.append(
    h('div', { class: 'page-title' }, '音乐映射 —— 勺走成线,线走成曲'),
    h('div', { class: 'panel' }, h('h3', {}, '调式(所有音都吸附在调式里,不会跑调)'), modeCards),
    h('div', { class: 'row' },
      h('div', { class: 'panel', style: 'flex:1;min-width:280px' },
        h('h3', {}, '主音与音色'),
        h('div', { class: 'row' },
          h('label', { class: 'slider-row' }, h('span', {}, '主音'), rootSel),
          h('label', { class: 'slider-row' }, h('span', {}, '音色'), timbreSel),
        ),
        h('div', { class: 'row', style: 'margin-top:8px' }, scaleBtn, demoBtn),
      ),
      h('div', { class: 'panel', style: 'flex:1;min-width:280px' },
        h('h3', {}, '映射参数'), sliders,
      ),
    ),
    h('div', { class: 'panel' },
      h('h3', {}, '钢琴卷帘(最近 12 秒)'),
      roll,
      h('div', { class: 'hint' }, '速度→音符密度 · 方向变化→音高起伏 · 停顿积糖→拉长音+颤音 · 抬勺→乐句收尾'),
    ),
    h('div', { class: 'panel' },
      h('h3', {}, '确定性自检'),
      h('div', { class: 'row' }, consistencyBtn),
      checkResult,
    ),
  );

  return () => { app.hook = null; };
}

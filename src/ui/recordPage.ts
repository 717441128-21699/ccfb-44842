// 演出录制页:舞台画面 + 锣鼓伴奏 + 录制导出(录像 webm / 音频 wav)。

import { app } from '../app';
import { h, slider, fmt } from './common';
import { DRUM_PATTERNS } from '../audio/engine';
import { ShowRecorder, encodeWav, download } from '../audio/recorder';
import { PATTERNS } from '../sim/patterns';

export function mountRecord(root: HTMLElement): () => void {
  const stage = h('canvas', { width: 960, height: 600 }) as HTMLCanvasElement;
  const sctx = stage.getContext('2d')!;

  // —— 演出控制 ——
  const beginBtn = h('button', { class: 'primary' }, '开演');
  const endBtn = h('button', { disabled: true }, '收演') as HTMLButtonElement;
  const timerEl = h('span', { class: 'badge' }, '00:00');
  let showStart = -1;
  let timerInt = 0;

  const patternSel = h('select', {},
    ...PATTERNS.map(p => h('option', { value: p.id }, p.name)),
  ) as HTMLSelectElement;

  beginBtn.addEventListener('click', () => {
    app.clearStage();
    if (app.source === 'demo') {
      app.sim.load(patternSel.value);
      app.sim.loop = true;
      app.sim.reset();
      app.sim.start(performance.now() / 1000);
    }
    showStart = performance.now();
    beginBtn.setAttribute('disabled', '');
    endBtn.removeAttribute('disabled');
    timerInt = window.setInterval(() => {
      const s = Math.floor((performance.now() - showStart) / 1000);
      timerEl.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    }, 500);
  });

  endBtn.addEventListener('click', () => {
    app.sim.stop();
    app.engine.allOff();
    app.engine.stopDrums();
    drumBtn.textContent = '锣鼓:关';
    drumBtn.classList.remove('on');
    clearInterval(timerInt);
    beginBtn.removeAttribute('disabled');
    endBtn.setAttribute('disabled', '');
  });

  // —— 锣鼓 ——
  const drumBtn = h('button', {}, '锣鼓:关');
  const drumSel = h('select', {},
    ...DRUM_PATTERNS.map(p => h('option', { value: p.id }, p.name)),
  ) as HTMLSelectElement;
  drumBtn.addEventListener('click', () => {
    if (!app.engine.ready) { alertHint('请先点顶部「启用音频」'); return; }
    if (app.engine.drumsOn) {
      app.engine.stopDrums();
      drumBtn.textContent = '锣鼓:关';
      drumBtn.classList.remove('on');
    } else {
      app.engine.startDrums(drumSel.value, app.mapper.cfg.bpm);
      drumBtn.textContent = '锣鼓:开';
      drumBtn.classList.add('on');
    }
  });
  drumSel.addEventListener('change', () => {
    if (app.engine.drumsOn) app.engine.startDrums(drumSel.value, app.mapper.cfg.bpm);
  });

  const melMeter = h('div', {}) as HTMLDivElement;
  const drumMeter = h('div', {}) as HTMLDivElement;

  // —— 录制 ——
  const recorder = new ShowRecorder();
  const recBtn = h('button', { class: 'primary' }, '● 开始录制');
  const wavBtn = h('button', {}, '● 录 WAV');
  const exportHint = h('span', { class: 'hint' }, '录像含舞台画面与合成音乐');
  let wavChunks: Float32Array[] = [];

  recBtn.addEventListener('click', async () => {
    if (!recorder.recording) {
      if (!app.engine.ready || !app.engine.recordStream) { alertHint('请先点顶部「启用音频」'); return; }
      recorder.start(stage, app.engine.recordStream);
      recBtn.textContent = '■ 停止并导出录像';
    } else {
      const blob = await recorder.stop();
      recBtn.textContent = '● 开始录制';
      download(blob, `糖画声台-${stamp()}.webm`);
      exportHint.textContent = `已导出 ${(blob.size / 1e6).toFixed(1)} MB`;
    }
  });

  wavBtn.addEventListener('click', () => {
    if (!app.engine.ready) { alertHint('请先点顶部「启用音频」'); return; }
    if (!app.engine.wavActive) {
      app.engine.startWav();
      wavBtn.textContent = '■ 停止并导出 WAV';
      wavBtn.classList.add('on');
    } else {
      const { chunks, sampleRate } = app.engine.stopWav();
      wavChunks = chunks;
      const blob = encodeWav(wavChunks, sampleRate);
      download(blob, `糖画声台-${stamp()}.wav`);
      wavBtn.textContent = '● 录 WAV';
      wavBtn.classList.remove('on');
      exportHint.textContent = `WAV 已导出 ${(blob.size / 1e6).toFixed(1)} MB`;
    }
  });

  const hintEl = h('div', { class: 'hint' }, '');
  const alertHint = (s: string) => { hintEl.textContent = s; };

  // —— 统计 ——
  const statUnderrun = h('div', { class: 'v' }, '0');
  const statVoices = h('div', { class: 'v' }, '0');
  const statLat = h('div', { class: 'v' }, '—');
  const statInt = window.setInterval(() => {
    statUnderrun.textContent = String(app.engine.stats.underruns);
    statUnderrun.className = 'v ' + (app.engine.stats.underruns === 0 ? 'good' : 'bad');
    statVoices.textContent = String(app.engine.stats.voices);
    if (app.engine.ready) {
      const total = (app.source === 'camera' ? app.lastDetectMs : 0.5) + 17 + app.engine.outputLatencyMs();
      statLat.textContent = `${fmt(total, 0)} ms`;
      statLat.className = 'v ' + (total <= 50 ? 'good' : 'bad');
    }
  }, 500);

  // —— 舞台渲染 ——
  const render = () => {
    // 深色石板底
    sctx.fillStyle = '#100d0a';
    sctx.fillRect(0, 0, 960, 600);
    sctx.strokeStyle = '#1d1712';
    sctx.lineWidth = 1;
    for (let i = 0; i < 8; i++) {
      sctx.beginPath();
      sctx.moveTo(0, i * 86 + 14);
      sctx.bezierCurveTo(300, i * 86 + 30, 660, i * 86 - 6, 960, i * 86 + 18);
      sctx.stroke();
    }
    // 糖线:发光琥珀,慢处更粗(积糖)
    const trail = app.trail;
    sctx.lineCap = 'round';
    sctx.lineJoin = 'round';
    let prev: { x: number; y: number; t: number } | null = null;
    for (const p of trail) {
      if (p.state === 'pour' && prev) {
        const dt = Math.max(1 / 240, p.t - prev.t);
        const v = Math.hypot(p.x - prev.x, p.y - prev.y) / dt;
        const w = Math.min(9, 2.2 + Math.max(0, 0.25 - v) * 26);
        sctx.strokeStyle = 'rgba(255,170,60,0.28)';
        sctx.lineWidth = w + 5;
        sctx.beginPath(); sctx.moveTo(prev.x * 960, prev.y * 600); sctx.lineTo(p.x * 960, p.y * 600); sctx.stroke();
        sctx.strokeStyle = '#f5a83c';
        sctx.lineWidth = w;
        sctx.beginPath(); sctx.moveTo(prev.x * 960, prev.y * 600); sctx.lineTo(p.x * 960, p.y * 600); sctx.stroke();
      }
      prev = p.state === 'pour' ? p : null;
    }
    // 勺尖光点
    const tip = trail[trail.length - 1];
    if (tip && performance.now() / 1000 - tip.t < 0.4) {
      const x = tip.x * 960, y = tip.y * 600;
      const g = sctx.createRadialGradient(x, y, 0, x, y, 26);
      g.addColorStop(0, tip.state === 'pour' ? 'rgba(255,220,140,0.95)' : 'rgba(140,180,230,0.8)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      sctx.fillStyle = g;
      sctx.beginPath(); sctx.arc(x, y, 26, 0, Math.PI * 2); sctx.fill();
    }
    // 电平表
    const lv = app.engine.levels();
    melMeter.style.width = `${Math.min(100, lv.mel * 130)}%`;
    drumMeter.style.width = `${Math.min(100, lv.drum * 130)}%`;
  };
  app.hook = render;

  root.append(
    h('div', { class: 'page-title' }, '演出录制 —— 一条糖龙,一段曲子'),
    h('div', { class: 'row' },
      h('div', { class: 'col', style: 'flex:2;min-width:480px' },
        h('div', { class: 'panel' },
          h('div', { class: 'row' },
            beginBtn, endBtn, timerEl,
            h('label', { class: 'slider-row' }, h('span', {}, '图案'), patternSel),
          ),
          h('div', { class: 'canvas-wrap', style: 'margin-top:10px' }, stage),
        ),
      ),
      h('div', { class: 'col', style: 'flex:1;min-width:280px' },
        h('div', { class: 'panel' },
          h('h3', {}, '锣鼓伴奏(自动避让主旋律)'),
          h('div', { class: 'row' }, drumBtn, drumSel),
          slider('锣鼓音量', 0, 1.5, 0.05, 0.8, v => app.engine.setParams({ drumGain: v })),
          slider('避让深度', 0, 1, 0.05, 0.65, v => app.engine.setParams({ duck: v })),
          h('div', { class: 'hint' }, '旋律'), h('div', { class: 'meter' }, melMeter),
          h('div', { class: 'hint' }, '锣鼓'), h('div', { class: 'meter drum' }, drumMeter),
        ),
        h('div', { class: 'panel' },
          h('h3', {}, '录制导出'),
          h('div', { class: 'row' }, recBtn, wavBtn),
          h('div', {}, exportHint, hintEl),
        ),
        h('div', { class: 'panel' },
          h('h3', {}, '演出状态'),
          h('div', { class: 'stat-grid' },
            h('div', { class: 'stat' }, h('div', { class: 'k' }, '音频欠载'), statUnderrun),
            h('div', { class: 'stat' }, h('div', { class: 'k' }, '发声数'), statVoices),
            h('div', { class: 'stat' }, h('div', { class: 'k' }, '端到端延迟'), statLat),
          ),
        ),
      ),
    ),
  );

  const stamp = () => {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  };

  return () => {
    app.hook = null;
    clearInterval(statInt);
    clearInterval(timerInt);
  };
}

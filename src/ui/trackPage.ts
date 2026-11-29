// 勺尖跟踪页:校正画面 + 跟踪叠加 + 实时状态读数 + 演示模式(模拟走线)。

import { app } from '../app';
import { h, fmt } from './common';
import { PATTERNS } from '../sim/patterns';

export function mountTrack(root: HTMLElement): () => void {
  const view = h('canvas', { width: 640, height: 480 }) as HTMLCanvasElement;
  const ctx = view.getContext('2d')!;

  // 数据源切换
  const srcCamera = h('button', {}, '📷 摄像头');
  const srcDemo = h('button', {}, '🎭 演示走线');
  const patternSel = h('select', {},
    ...PATTERNS.map(p => h('option', { value: p.id }, `${p.name} · ${p.desc}`)),
  ) as HTMLSelectElement;
  const playBtn = h('button', { class: 'primary' }, '▶ 开始走线');
  const loopChk = h('input', { type: 'checkbox' }) as HTMLInputElement;

  const setSource = (s: 'camera' | 'demo') => {
    app.source = s;
    srcCamera.classList.toggle('on', s === 'camera');
    srcDemo.classList.toggle('on', s === 'demo');
    if (s === 'camera' && !app.video) {
      app.startCamera().then(() => { app.source = 'camera'; }).catch(() => {
        sState.v.textContent = '摄像头不可用';
      });
    }
  };
  srcCamera.addEventListener('click', () => setSource('camera'));
  srcDemo.addEventListener('click', () => setSource('demo'));

  playBtn.addEventListener('click', () => {
    if (app.sim.playing) {
      app.sim.stop();
      playBtn.textContent = '▶ 开始走线';
    } else {
      app.sim.load(patternSel.value);
      app.sim.loop = loopChk.checked;
      app.sim.reset();
      app.sim.start(performance.now() / 1000);
      playBtn.textContent = '⏸ 暂停';
    }
  });
  patternSel.addEventListener('change', () => {
    app.sim.load(patternSel.value);
    app.sim.reset();
  });

  // 状态读数
  const stat = (k: string) => {
    const v = h('div', { class: 'v' }, '—');
    return { wrap: h('div', { class: 'stat' }, h('div', { class: 'k' }, k), v), v };
  };
  const sState = stat('状态');
  const sSpeed = stat('速度 (石板/秒)');
  const sHead = stat('方向');
  const sDep = stat('积糖特征');
  const sConf = stat('置信度');
  const sDetect = stat('视觉耗时');
  const sLat = stat('端到端延迟');
  const sFps = stat('跟踪帧率');

  // 事件日志
  const log = h('div', { class: 'log' });
  let lastLogState = '';
  const addLog = (cls: string, text: string) => {
    log.append(h('div', { class: cls }, text));
    while (log.childElementCount > 120) log.firstChild?.remove();
    log.scrollTop = log.scrollHeight;
  };

  // 演示模式的画面:把模拟点画成糖线
  const drawDemo = (now: number) => {
    ctx.fillStyle = '#171310';
    ctx.fillRect(0, 0, 640, 480);
    // 石板纹理
    ctx.strokeStyle = '#241c14';
    for (let i = 0; i < 6; i++) {
      ctx.beginPath();
      ctx.moveTo(0, i * 96 + 20);
      ctx.lineTo(640, i * 96 + 40);
      ctx.stroke();
    }
    // 糖线
    let prev: { x: number; y: number } | null = null;
    for (const p of app.trail) {
      if (p.state === 'pour' && prev) {
        ctx.strokeStyle = '#e8873a';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(prev.x * 640, prev.y * 480);
        ctx.lineTo(p.x * 640, p.y * 480);
        ctx.stroke();
      }
      prev = p.state === 'pour' ? p : null;
    }
    const tip = app.trail[app.trail.length - 1];
    if (tip && now - tip.t < 0.5) {
      ctx.fillStyle = tip.state === 'pour' ? '#ffd27a' : '#7a9cc6';
      ctx.beginPath();
      ctx.arc(tip.x * 640, tip.y * 480, 6, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  const tmp = document.createElement('canvas');
  tmp.width = 320; tmp.height = 240;
  const tmpCtx = tmp.getContext('2d')!;

  let frames = 0, fpsT = performance.now(), fps = 0;
  let lastPoint: import('../types').TrackPoint | null = null;

  app.hook = ({ frame, points, now }) => {
    frames++;
    const t = performance.now();
    if (t - fpsT > 1000) { fps = frames; frames = 0; fpsT = t; }
    if (points.length) lastPoint = points[points.length - 1];

    // 画面
    if (app.source === 'camera' && frame) {
      const img = tmpCtx.createImageData(320, 240);
      img.data.set(frame.rgba);
      tmpCtx.putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tmp, 0, 0, 640, 480);
      // 轨迹叠加
      let prev: { x: number; y: number } | null = null;
      for (const p of app.trail.slice(-600)) {
        if (p.state === 'pour' && prev) {
          ctx.strokeStyle = 'rgba(232,135,58,0.85)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(prev.x * 640, prev.y * 480);
          ctx.lineTo(p.x * 640, p.y * 480);
          ctx.stroke();
        }
        prev = p.state === 'pour' ? p : null;
      }
      if (frame.point && frame.point.state !== 'lost') {
        const x = frame.point.x * 640, y = frame.point.y * 480;
        ctx.strokeStyle = frame.point.state === 'pour' ? '#e8873a' : '#7a9cc6';
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y, 10, 0, Math.PI * 2); ctx.stroke();
      }
    } else {
      drawDemo(now);
    }

    // 读数
    const p = lastPoint;
    if (p) {
      const stateText = p.state === 'pour' ? '🟠 浇糖' : p.state === 'hover' ? '🔵 悬空' : '⚫ 丢失';
      if (sState.v.textContent !== stateText) {
        sState.v.textContent = stateText;
        if (p.state !== lastLogState) {
          addLog(p.state, `${p.t.toFixed(2)}s  ${p.state === 'pour' ? '落勺浇糖' : p.state === 'hover' ? '抬勺换笔' : '勺尖丢失'}`);
          lastLogState = p.state;
        }
      }
      sSpeed.v.textContent = fmt(p.speed, 3);
      sHead.v.textContent = `${fmt((p.heading * 180) / Math.PI, 0)}°`;
      sConf.v.textContent = fmt(p.confidence, 2);
    }
    sDep.v.textContent = frame ? fmt(frame.dep, 2) : '—';
    sDetect.v.textContent = app.source === 'camera' ? `${fmt(app.lastDetectMs, 1)} ms` : '模拟';
    const audioMs = app.engine.ready ? app.engine.outputLatencyMs() : 0;
    const total = (app.source === 'camera' ? app.lastDetectMs : 0.5) + 17 + audioMs;
    sLat.v.textContent = app.engine.ready ? `${fmt(total, 0)} ms` : '音频未启用';
    sLat.v.className = 'v ' + (app.engine.ready && total <= 50 ? 'good' : 'bad');
    sFps.v.textContent = String(fps);
  };

  setSource(app.source);

  root.append(
    h('div', { class: 'page-title' }, '勺尖跟踪 —— 稳稳跟住那一点铜光'),
    h('div', { class: 'row' },
      h('div', { class: 'col' },
        h('div', { class: 'panel' },
          h('div', { class: 'row' },
            srcCamera, srcDemo, patternSel, playBtn,
            h('label', { class: 'hint' }, loopChk, ' 循环'),
          ),
          h('div', { class: 'canvas-wrap', style: 'margin-top:10px' }, view),
        ),
      ),
      h('div', { class: 'col', style: 'min-width:300px;flex:1' },
        h('div', { class: 'panel' },
          h('h3', {}, '实时状态'),
          h('div', { class: 'stat-grid' },
            sState.wrap, sSpeed.wrap, sHead.wrap, sDep.wrap,
            sConf.wrap, sDetect.wrap, sLat.wrap, sFps.wrap,
          ),
        ),
        h('div', { class: 'panel' }, h('h3', {}, '状态日志'), log),
      ),
    ),
  );

  return () => { app.hook = null; };
}

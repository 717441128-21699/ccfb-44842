// 摄像头校准页:选摄像头 -> 点石板四角 -> 取背景 -> 取铜色 -> 分类校准 -> 保存。

import { app } from '../app';
import { h, fmt } from './common';
import { f32ToB64 } from '../vision/calibration';
import { PourClassifier, type ClfFeatures } from '../vision/classifier';

export function mountCalibrate(root: HTMLElement): () => void {
  const prevSource = app.source;
  app.ensureTracker();

  // —— 视图 ——
  const view = h('canvas', { width: 640, height: 480 }) as HTMLCanvasElement;
  const ctx = view.getContext('2d')!;
  const hint = h('div', { class: 'hint' }, '请先开启摄像头');
  const camSelect = h('select', {}) as HTMLSelectElement;
  const startBtn = h('button', {}, '开启摄像头');

  // 步骤状态
  const steps: { label: string; el: HTMLElement; done: (d: boolean) => void }[] = [];
  const stepList = h('div', { class: 'step-list' });
  const addStep = (label: string) => {
    const num = h('span', { class: 'num' }, String(steps.length + 1));
    const el = h('div', { class: 'step' }, num, h('span', { class: 'label' }, label));
    stepList.append(el);
    const s = { label, el, done: (d: boolean) => el.classList.toggle('done', d) };
    steps.push(s);
    return s;
  };
  const s1 = addStep('开启摄像头,俯拍整块石板');
  const s2 = addStep('按 左上→右上→右下→左下 点石板四角');
  const s3 = addStep('清空石板,点「取背景」');
  const s4 = addStep('把铜勺放进画面,在图上点勺尖');
  const s5 = addStep('分类校准:各录 3 秒浇糖与悬空');
  const s6 = addStep('保存校准');

  // 四角点选
  let corners: [number, number][] = [...(app.calib.corners ?? [])];
  const cornerNames = ['左上', '右上', '右下', '左下'];
  const bgBtn = h('button', {}, '取背景(空石板)');
  const clfPourBtn = h('button', {}, '● 录浇糖 3 秒');
  const clfHoverBtn = h('button', {}, '● 录悬空 3 秒');
  const clfResult = h('span', { class: 'hint' }, '');
  const saveBtn = h('button', { class: 'primary' }, '保存校准');
  const resetCornersBtn = h('button', {}, '重选四角');

  // 分类采样
  let pourSamples: ClfFeatures[] = [];
  let hoverSamples: ClfFeatures[] = [];
  let sampling: 'pour' | 'hover' | null = null;
  let sampleEnd = 0;

  const refreshSteps = () => {
    s1.done(!!app.video);
    s2.done(corners.length === 4);
    s3.done(!!app.calib.bgLuma);
    s4.done(app.calib.copperHue !== 0.07 || pickedColor);
    s5.done(pourSamples.length > 20 && hoverSamples.length > 20);
  };

  let pickedColor = false;

  startBtn.addEventListener('click', async () => {
    try {
      await app.startCamera(camSelect.value || undefined);
      app.source = 'camera';
      hint.textContent = corners.length < 4
        ? `点击石板角:${cornerNames[corners.length]}`
        : '在校正后的画面上操作';
      refreshSteps();
    } catch (e) {
      hint.textContent = '摄像头打开失败:' + (e as Error).message;
    }
  });

  navigator.mediaDevices?.enumerateDevices().then(devs => {
    for (const d of devs) {
      if (d.kind === 'videoinput') {
        camSelect.append(h('option', { value: d.deviceId }, d.label || `摄像头 ${camSelect.length + 1}`));
      }
    }
  });

  view.addEventListener('click', (e) => {
    if (!app.video) return;
    const rect = view.getBoundingClientRect();
    const cx = ((e.clientX - rect.left) / rect.width) * 640;
    const cy = ((e.clientY - rect.top) / rect.height) * 480;
    if (corners.length < 4) {
      // 原始视频坐标
      const vx = (cx / 640) * app.video.videoWidth;
      const vy = (cy / 480) * app.video.videoHeight;
      corners.push([vx, vy]);
      if (corners.length === 4) {
        app.calib.corners = [...corners];
        app.rebuildTracker();
        hint.textContent = '四角已选,画面已校正。清空石板后点「取背景」';
      } else {
        hint.textContent = `点击石板角:${cornerNames[corners.length]}`;
      }
    } else if (app.lastFrame) {
      // 校正图坐标 -> 取色
      const u = Math.min(319, Math.max(0, Math.round((cx / 640) * 320)));
      const v = Math.min(239, Math.max(0, Math.round((cy / 480) * 240)));
      const i = (v * 320 + u) * 4;
      const r = app.lastFrame.rgba[i] / 255, g = app.lastFrame.rgba[i + 1] / 255, b = app.lastFrame.rgba[i + 2] / 255;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      if (mx !== mn) {
        const d = mx - mn;
        let hue = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
        app.calib.copperHue = hue / 6;
        pickedColor = true;
        hint.textContent = `已取铜色 hue=${fmt(app.calib.copperHue * 360, 0)}°`;
        refreshSteps();
      }
    }
    refreshSteps();
  });

  resetCornersBtn.addEventListener('click', () => {
    corners = [];
    app.calib.corners = [];
    hint.textContent = `点击石板角:${cornerNames[0]}`;
    refreshSteps();
  });

  bgBtn.addEventListener('click', () => {
    if (!app.video || !app.tracker) return;
    app.tracker.captureBackground(app.video);
    if (app.tracker.background && app.tracker.backgroundSat) {
      app.calib.bgLuma = f32ToB64(app.tracker.background);
      app.calib.bgSat = f32ToB64(app.tracker.backgroundSat);
      hint.textContent = '背景已记录(空石板)';
    }
    refreshSteps();
  });

  const startSampling = (kind: 'pour' | 'hover') => {
    sampling = kind;
    sampleEnd = performance.now() / 1000 + 3;
    (kind === 'pour' ? clfPourBtn : clfHoverBtn).textContent = '录制中…';
  };
  clfPourBtn.addEventListener('click', () => startSampling('pour'));
  clfHoverBtn.addEventListener('click', () => startSampling('hover'));

  saveBtn.addEventListener('click', () => {
    app.saveCalib();
    hint.textContent = '校准已保存,可前往「勺尖跟踪」';
  });

  // —— 每帧渲染 ——
  const tmp = document.createElement('canvas');
  tmp.width = 320; tmp.height = 240;
  const tmpCtx = tmp.getContext('2d')!;
  const onFrame = () => {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, 640, 480);
    if (!app.video) return;
    if (corners.length < 4) {
      // 原始画面 + 已选角点
      ctx.drawImage(app.video, 0, 0, 640, 480);
      corners.forEach((c, i) => {
        const x = (c[0] / app.video!.videoWidth) * 640;
        const y = (c[1] / app.video!.videoHeight) * 480;
        ctx.fillStyle = '#d9a441';
        ctx.beginPath(); ctx.arc(x, y, 6, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#000';
        ctx.font = '10px sans-serif';
        ctx.fillText(String(i + 1), x - 3, y + 3);
      });
    } else if (app.lastFrame) {
      const f = app.lastFrame;
      const img = tmpCtx.createImageData(320, 240);
      img.data.set(f.rgba);
      tmpCtx.putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tmp, 0, 0, 640, 480);
      // 勺尖标记
      if (f.point && f.point.state !== 'lost') {
        const x = f.point.x * 640, y = f.point.y * 480;
        ctx.strokeStyle = f.point.state === 'pour' ? '#e8873a' : '#7a9cc6';
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y, 10, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x - 14, y); ctx.lineTo(x + 14, y);
        ctx.moveTo(x, y - 14); ctx.lineTo(x, y + 14);
        ctx.stroke();
      }
    }
    // 分类采样收集
    if (sampling && app.lastFrame?.point) {
      const now = performance.now() / 1000;
      if (now < sampleEnd) {
        const f = { dep: app.lastFrame.dep, speed: app.lastFrame.point.speed };
        (sampling === 'pour' ? pourSamples : hoverSamples).push(f);
      } else {
        (sampling === 'pour' ? clfPourBtn : clfHoverBtn).textContent =
          sampling === 'pour' ? '● 录浇糖 3 秒' : '● 录悬空 3 秒';
        sampling = null;
        if (pourSamples.length > 20 && hoverSamples.length > 20) {
          const clf = new PourClassifier();
          clf.calibrate(pourSamples, hoverSamples);
          const acc = PourClassifier.selfTest(pourSamples, hoverSamples);
          app.calib.clf = {
            wDep: clf.wDep, wSpeed: clf.wSpeed, lo: clf.lo, hi: clf.hi,
            speedRef: clf.speedRef,
          };
          app.tracker?.applyCalibration(app.calib);
          clfResult.textContent =
            `样本 浇糖${pourSamples.length}/悬空${hoverSamples.length},` +
            `留一自检正确率 ${fmt(acc * 100, 1)}%` + (acc >= 0.95 ? ' ✓ 达标' : ' ⚠ 建议重录(动作差异拉大些)');
          clfResult.className = 'hint ' + (acc >= 0.95 ? '' : '');
        }
        refreshSteps();
      }
    }
  };
  app.hook = onFrame;

  root.append(
    h('div', { class: 'page-title' }, '摄像头校准 —— 让机器认清石板、铜勺和糖'),
    h('div', { class: 'row' },
      h('div', { class: 'col' },
        h('div', { class: 'panel' },
          h('div', { class: 'row' }, camSelect, startBtn, resetCornersBtn),
          h('div', { class: 'canvas-wrap', style: 'margin-top:10px' }, view),
          hint,
        ),
      ),
      h('div', { class: 'col', style: 'min-width:300px;flex:1' },
        h('div', { class: 'panel' }, h('h3', {}, '校准步骤'), stepList),
        h('div', { class: 'panel' },
          h('h3', {}, '背景与颜色'),
          h('div', { class: 'row' }, bgBtn),
          h('div', { class: 'hint' }, '取背景后,油反光会被建模扣除;点勺尖取铜色用于识别亮晶晶的勺。'),
        ),
        h('div', { class: 'panel' },
          h('h3', {}, '浇糖 / 悬空 分类校准'),
          h('div', { class: 'row' }, clfPourBtn, clfHoverBtn),
          h('div', {}, clfResult),
          h('div', { class: 'hint' }, '录浇糖时正常走线并停顿积糖;录悬空时抬勺在空中移动。'),
        ),
        h('div', { class: 'panel' }, saveBtn),
      ),
    ),
  );
  refreshSteps();

  return () => {
    app.hook = null;
    app.source = prevSource;
  };
}

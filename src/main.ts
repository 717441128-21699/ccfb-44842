// 应用外壳:顶栏 + 四个页面的哈希路由。

import { app } from './app';
import { h, fmt } from './ui/common';
import { mountCalibrate } from './ui/calibratePage';
import { mountTrack } from './ui/trackPage';
import { mountMusic } from './ui/musicPage';
import { mountRecord } from './ui/recordPage';

const PAGES: { id: string; name: string; mount: (root: HTMLElement) => () => void }[] = [
  { id: 'calibrate', name: '摄像头校准', mount: mountCalibrate },
  { id: 'track', name: '勺尖跟踪', mount: mountTrack },
  { id: 'music', name: '音乐映射', mount: mountMusic },
  { id: 'record', name: '演出录制', mount: mountRecord },
];

const rootEl = document.getElementById('app')!;
const audioBtn = h('button', {}, '🔊 启用音频');
const latencyBadge = h('span', { class: 'badge' }, '延迟 —');
const audioBadge = h('span', { class: 'badge' }, '音频未启用');

audioBtn.addEventListener('click', async () => {
  try {
    await app.engine.init();
    audioBadge.textContent = `音频 ${app.engine.ctx?.sampleRate ?? 0}Hz`;
    audioBadge.className = 'badge ok';
    audioBtn.setAttribute('disabled', '');
    audioBtn.textContent = '🔊 音频已启用';
  } catch (err) {
    audioBadge.textContent = '音频初始化失败';
    audioBadge.className = 'badge warn';
    console.error(err);
  }
});

const nav = h('nav', { class: 'tabs' });
const header = h('header', { class: 'topbar' },
  h('h1', {}, '糖画声台'),
  h('span', { class: 'sub' }, '非遗糖画 · 勺尖即乐器'),
  nav,
  h('div', { class: 'topbar-right' }, latencyBadge, audioBadge, audioBtn),
);
const main = h('main', {});
rootEl.append(header, main);

const links = new Map<string, HTMLAnchorElement>();
for (const p of PAGES) {
  const a = h('a', { href: `#/${p.id}` }, p.name);
  links.set(p.id, a);
  nav.append(a);
}

let unmount: (() => void) | null = null;

function route() {
  const id = location.hash.replace(/^#\//, '') || 'calibrate';
  const page = PAGES.find(p => p.id === id) ?? PAGES[0];
  unmount?.();
  main.textContent = '';
  unmount = page.mount(main);
  for (const [pid, a] of links) a.classList.toggle('active', pid === page.id);
}

window.addEventListener('hashchange', route);
route();
app.start();

// 延迟指示:视觉耗时 + 帧间隔 + 音频输出延迟
setInterval(() => {
  const visionMs = app.source === 'camera' ? app.lastDetectMs : 0.5;
  const audioMs = app.engine.ready ? app.engine.outputLatencyMs() : 0;
  const total = visionMs + 17 + audioMs;
  latencyBadge.textContent = app.engine.ready
    ? `端到端 ≈ ${fmt(total, 0)}ms (视觉 ${fmt(visionMs, 1)} + 音频 ${fmt(audioMs, 1)})`
    : '延迟 —';
  latencyBadge.className = 'badge ' + (app.engine.ready && total <= 50 ? 'ok' : total > 50 && app.engine.ready ? 'warn' : '');
}, 500);

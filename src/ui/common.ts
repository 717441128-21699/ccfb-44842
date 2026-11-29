// UI 小工具

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number | boolean | ((e: any) => void)> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on') && typeof v === 'function') {
      el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    } else if (k === 'class') {
      el.className = String(v);
    } else if (typeof v === 'boolean') {
      if (v) el.setAttribute(k, '');
    } else {
      el.setAttribute(k, String(v));
    }
  }
  for (const c of children) el.append(c);
  return el;
}

export function fmt(n: number, digits = 1): string {
  return Number.isFinite(n) ? n.toFixed(digits) : '—';
}

export function midiName(midi: number): string {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const m = Math.round(midi);
  return names[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
}

/** 带数值显示的滑杆 */
export function slider(
  label: string, min: number, max: number, step: number, value: number,
  onInput: (v: number) => void, digits = 2,
): HTMLElement {
  const val = h('span', { class: 'slider-val' }, value.toFixed(digits));
  const input = h('input', {
    type: 'range', min, max, step, value,
    oninput: (e: Event) => {
      const v = parseFloat((e.target as HTMLInputElement).value);
      val.textContent = v.toFixed(digits);
      onInput(v);
    },
  });
  return h('label', { class: 'slider-row' }, h('span', {}, label), input, val);
}

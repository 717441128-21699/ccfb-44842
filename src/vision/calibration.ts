// 校准数据:石板四角、背景模型、铜勺颜色、分类器参数。持久化到 localStorage。

export interface Calibration {
  /** 石板四角(视频像素坐标,顺序:左上、右上、右下、左下) */
  corners: [number, number][];
  /** 背景模型(空石板):分析分辨率下的亮度/饱和度,base64 编码 */
  bgLuma: string | null;
  bgSat: string | null;
  /** 铜勺颜色模型 */
  copperHue: number;  // 0..1
  specV: number;      // 镜面高光亮度阈值 0..1
  /** 分类器参数 */
  clf: { wDep: number; wSpeed: number; lo: number; hi: number; speedRef: number };
  /** 分析分辨率 */
  analysisW: number;
  analysisH: number;
}

const KEY = 'tanghua.calibration.v1';

export function defaultCalibration(): Calibration {
  return {
    corners: [],
    bgLuma: null,
    bgSat: null,
    copperHue: 0.07, // 铜色 ~25°
    specV: 0.82,
    clf: { wDep: 0.7, wSpeed: 0.3, lo: 0.32, hi: 0.55, speedRef: 0.45 },
    analysisW: 320,
    analysisH: 240,
  };
}

export function saveCalibration(c: Calibration) {
  try { localStorage.setItem(KEY, JSON.stringify(c)); } catch { /* 隐私模式等 */ }
}

export function loadCalibration(): Calibration {
  try {
    const s = localStorage.getItem(KEY);
    if (s) return { ...defaultCalibration(), ...JSON.parse(s) };
  } catch { /* ignore */ }
  return defaultCalibration();
}

export function f32ToB64(a: Float32Array): string {
  const u8 = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  let s = '';
  for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode(...u8.subarray(i, i + 8192));
  return btoa(s);
}

export function b64ToF32(s: string): Float32Array {
  const bin = atob(s);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return new Float32Array(u8.buffer);
}

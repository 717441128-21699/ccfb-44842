// 3x3 单应矩阵:四点透视变换,用于把摄像头画面里的石板校正为归一化平面。

export type Pt = [number, number];
export type Mat3 = [number, number, number, number, number, number, number, number, number];

/** 由 4 对对应点求单应矩阵 src -> dst(8 自由度,高斯消元)。 */
export function computeHomography(src: Pt[], dst: Pt[]): Mat3 {
  // 方程:对每对点 (x,y)->(u,v)
  // [x y 1 0 0 0 -ux -uy] h = u
  // [0 0 0 x y 1 -vx -vy] h = v
  const n = 8;
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i];
    const [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  // 高斯消元(部分主元)
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    if (Math.abs(A[piv][col]) < 1e-12) throw new Error('homography: 退化点集');
    [A[col], A[piv]] = [A[piv], A[col]];
    [b[col], b[piv]] = [b[piv], b[col]];
    for (let r = col + 1; r < n; r++) {
      const f = A[r][col] / A[col][col];
      for (let c = col; c < n; c++) A[r][c] -= f * A[col][c];
      b[r] -= f * b[col];
    }
  }
  const h = new Array<number>(n);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let c = r + 1; c < n; c++) s -= A[r][c] * h[c];
    h[r] = s / A[r][r];
  }
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

export function applyH(H: Mat3, x: number, y: number): Pt {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

/** 3x3 求逆(伴随矩阵法)。 */
export function invertH(H: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = H;
  const A = e * i - f * h, B = c * h - b * i, C = b * f - c * e;
  const D = f * g - d * i, E = a * i - c * g, F = c * d - a * f;
  const G = d * h - e * g, K = b * g - a * h, L = a * e - b * d;
  const det = a * A + b * D + c * G;
  if (Math.abs(det) < 1e-15) throw new Error('homography: 矩阵奇异');
  const s = 1 / det;
  return [A * s, B * s, C * s, D * s, E * s, F * s, G * s, K * s, L * s];
}

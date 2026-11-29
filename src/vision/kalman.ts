// 一维匀速卡尔曼滤波:x、y 各用一个。确定性、低延迟,专为勺尖跟踪调参。
// 坐标单位:石板归一化坐标;时间单位:秒。

export class KF1D {
  x = 0;      // 位置
  v = 0;      // 速度
  p00 = 1; p01 = 0; p11 = 1; // 协方差
  qPos = 0.02;   // 过程噪声(位置)
  qVel = 6.0;    // 过程噪声(速度):勺尖可以急停急起,给大些
  r = 4e-4;      // 观测噪声:约 0.02 石板单位
  private initialized = false;

  /** 直接以观测值初始化。 */
  reset(z: number) {
    this.x = z; this.v = 0;
    this.p00 = 1; this.p01 = 0; this.p11 = 1;
    this.initialized = true;
  }

  get ready() { return this.initialized; }

  predict(dt: number) {
    if (!this.initialized) return;
    this.x += this.v * dt;
    const p00 = this.p00 + dt * (this.p01 + this.p01 + dt * this.p11) + this.qPos * dt;
    const p01 = this.p01 + dt * this.p11;
    const p11 = this.p11 + this.qVel * dt;
    this.p00 = p00; this.p01 = p01; this.p11 = p11;
  }

  update(z: number) {
    if (!this.initialized) { this.reset(z); return; }
    const y = z - this.x;
    const s = this.p00 + this.r;
    const k0 = this.p00 / s;
    const k1 = this.p01 / s;
    this.x += k0 * y;
    this.v += k1 * y;
    const p00 = (1 - k0) * this.p00;
    const p01 = (1 - k0) * this.p01;
    const p11 = -k1 * this.p00 + this.p11;
    this.p00 = p00; this.p01 = p01; this.p11 = p11;
  }

  /** 残差,用于野值门限。 */
  residual(z: number) { return Math.abs(z - this.x); }
}

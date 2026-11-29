import { describe, it, expect } from 'vitest';
import { MODES, degreeToMidi, snapToMode, inMode, modeById } from '../src/music/scales';

describe('调式', () => {
  it('音级折算跨八度正确', () => {
    const gong = modeById('gong'); // [0,2,4,7,9]
    expect(degreeToMidi(0, 62, gong)).toBe(62);
    expect(degreeToMidi(4, 62, gong)).toBe(71);
    expect(degreeToMidi(5, 62, gong)).toBe(74);  // 下一个八度的宫
    expect(degreeToMidi(-1, 62, gong)).toBe(59); // 低八度的羽(62-12+9)
  });

  it('任意 midi 吸附后必在调式内', () => {
    for (const mode of MODES) {
      for (let m = 40; m < 96; m++) {
        const s = snapToMode(m + 0.3, 62, mode);
        expect(inMode(s, 62, mode)).toBe(true);
      }
    }
  });

  it('六种调式均已定义且音级递增', () => {
    expect(MODES.length).toBe(6);
    for (const m of MODES) {
      for (let i = 1; i < m.degrees.length; i++) {
        expect(m.degrees[i]).toBeGreaterThan(m.degrees[i - 1]);
      }
    }
  });
});

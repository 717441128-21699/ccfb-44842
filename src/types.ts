// 全局共享类型:视觉跟踪结果、音乐事件、音色标识。

/** 勺尖状态:浇糖(贴着石板出糖)/ 悬空(抬勺换笔)/ 丢失 */
export type TipState = 'pour' | 'hover' | 'lost';

/** 一帧的勺尖跟踪结果。坐标为石板归一化坐标(0..1),t 为 performance.now() 秒。 */
export interface TrackPoint {
  t: number;        // 秒,performance.now()/1000 时基
  x: number;        // 石板归一化坐标
  y: number;
  vx: number;       // 速度(石板单位/秒)
  vy: number;
  speed: number;    // 合速度
  heading: number;  // 运动方向,弧度,0=右,逆时针为正
  state: TipState;
  confidence: number; // 0..1 检测置信度
}

/** 音色标识 */
export type TimbreId = 'erhu' | 'dizi' | 'yangqin';

export const TIMBRE_NAMES: Record<TimbreId, string> = {
  erhu: '二胡',
  dizi: '笛子',
  yangqin: '扬琴',
};

/**
 * 音乐事件:映射器的输出,纯数据、可比较、可重放。
 * t 与 TrackPoint 同一时基,送入音频引擎时换算成 AudioContext 时间。
 */
export type MusicEvent =
  | { kind: 'noteOn';  id: number; t: number; midi: number; vel: number; legato: boolean }
  | { kind: 'noteOff'; id: number; t: number; release: number }
  | { kind: 'vibrato'; id: number; t: number; depth: number; rate: number }
  | { kind: 'phraseEnd'; t: number };

/** 调式定义:degrees 为主音起算的半音数 */
export interface ModeDef {
  id: string;
  name: string;
  desc: string;
  degrees: number[];
}

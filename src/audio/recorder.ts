// 录制:MediaRecorder 合成录像(画面 canvas 流 + 音频流),WAV 编码导出。

export class ShowRecorder {
  private rec: MediaRecorder | null = null;
  private chunks: Blob[] = [];

  get recording() { return this.rec !== null; }

  start(canvas: HTMLCanvasElement, audio: MediaStream) {
    const stream = new MediaStream([
      ...canvas.captureStream(30).getVideoTracks(),
      ...audio.getAudioTracks(),
    ]);
    const mime = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
      .find(m => MediaRecorder.isTypeSupported(m)) ?? '';
    this.chunks = [];
    this.rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 4_000_000 });
    this.rec.ondataavailable = (e) => { if (e.data.size) this.chunks.push(e.data); };
    this.rec.start(1000);
  }

  stop(): Promise<Blob> {
    return new Promise((resolve) => {
      const rec = this.rec;
      if (!rec) { resolve(new Blob([])); return; }
      rec.onstop = () => {
        this.rec = null;
        resolve(new Blob(this.chunks, { type: rec.mimeType || 'video/webm' }));
      };
      rec.stop();
    });
  }
}

/** 把 worklet 回推的 PCM 块(交错立体声 f32)编码成 16bit WAV。 */
export function encodeWav(chunks: Float32Array[], sampleRate: number): Blob {
  const total = chunks.reduce((a, c) => a + c.length, 0);
  const data = new DataView(new ArrayBuffer(44 + total * 2));
  const wstr = (off: number, s: string) => { for (let i = 0; i < s.length; i++) data.setUint8(off + i, s.charCodeAt(i)); };
  wstr(0, 'RIFF');
  data.setUint32(4, 36 + total * 2, true);
  wstr(8, 'WAVE'); wstr(12, 'fmt ');
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);            // PCM
  data.setUint16(22, 2, true);            // 立体声
  data.setUint32(24, sampleRate, true);
  data.setUint32(28, sampleRate * 4, true);
  data.setUint16(32, 4, true);
  data.setUint16(34, 16, true);
  wstr(36, 'data');
  data.setUint32(40, total * 2, true);
  let off = 44;
  for (const c of chunks) {
    for (let i = 0; i < c.length; i++) {
      const s = Math.max(-1, Math.min(1, c[i]));
      data.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      off += 2;
    }
  }
  return new Blob([data.buffer], { type: 'audio/wav' });
}

/** 触发浏览器下载。 */
export function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

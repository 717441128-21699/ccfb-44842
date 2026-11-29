"use strict";
(() => {
  // src/audio/synth-worklet.ts
  var midi2freq = (m) => 440 * Math.pow(2, (m - 69) / 12);
  var MAX_VOICES = 12;
  var KS_MAX = 2048;
  function makeVoice() {
    return {
      active: false,
      id: 0,
      timbre: 0,
      freq: 440,
      targetFreq: 440,
      porta: 0.06,
      phase: 0,
      phase2: 0,
      env: 0,
      envState: 0,
      atk: 0.05,
      rel: 0.18,
      vel: 0.8,
      vibDepth: 0,
      vibRate: 5.5,
      vibPhase: 0,
      vibOnset: 0,
      lp: 0,
      sv1L: 0,
      sv1B: 0,
      sv2L: 0,
      sv2B: 0,
      ks: new Float32Array(KS_MAX),
      ks2: new Float32Array(KS_MAX),
      ksLen: 0,
      ksIdx: 0,
      ksPrev: 0,
      ks2Prev: 0,
      age: 0
    };
  }
  function polyblep(t, dt) {
    if (t < dt) {
      const x = t / dt;
      return 2 * x - x * x - 1;
    }
    if (t > 1 - dt) {
      const x = (t - 1) / dt;
      return x * x + 2 * x + 1;
    }
    return 0;
  }
  var noiseSeed = 22222;
  function noise() {
    noiseSeed = noiseSeed * 1103515245 + 12345 & 2147483647;
    return noiseSeed / 1073741824 - 1;
  }
  var MAX_DRUMS = 8;
  var GONG_PARTIALS = [1, 1.483, 2.09, 2.61, 3.39, 4.16, 5.08];
  var GONG_DECAYS = [3.2, 2.8, 2.3, 1.9, 1.5, 1.1, 0.8];
  var GONG_AMPS = [1, 0.62, 0.5, 0.36, 0.26, 0.18, 0.12];
  var CYMB_PARTIALS = [1, 1.34, 1.67, 2.19, 2.74];
  var CYMB_DECAYS = [0.5, 0.42, 0.36, 0.28, 0.22];
  var CYMB_AMPS = [1, 0.7, 0.55, 0.4, 0.3];
  function makeDrum() {
    return {
      type: 0,
      at: 0,
      gain: 1,
      active: false,
      phase: 0,
      pf: new Float32Array(8),
      pd: new Float32Array(8),
      pa: new Float32Array(8),
      pp: new Float32Array(8),
      hp: 0,
      n: 0
    };
  }
  var StageSynth = class extends AudioWorkletProcessor {
    constructor() {
      super();
      this.voices = [];
      this.drums = [];
      this.sampleIdx = 0;
      this.ageCounter = 0;
      // 事件队列(带音频时间的未来事件,主要是锣鼓点)
      this.queue = [];
      // 电平与避让
      this.melEnv = 0;
      this.duckAmt = 0.65;
      this.melGain = 1;
      this.drumGain = 0.8;
      // 录制
      this.recOn = false;
      this.recPool = [];
      this.recDrops = 0;
      // 统计
      this.statCount = 0;
      this.underruns = 0;
      this.lastBlockTime = -1;
      for (let i = 0; i < MAX_VOICES; i++) this.voices.push(makeVoice());
      for (let i = 0; i < MAX_DRUMS; i++) this.drums.push(makeDrum());
      for (let i = 0; i < 48; i++) this.recPool.push(new Float32Array(256));
      this.port.onmessage = (e) => this.onMsg(e.data);
    }
    onMsg(m) {
      if (m.t !== void 0 && (m.type === "noteOn" || m.type === "noteOff" || m.type === "vibrato" || m.type === "drum")) {
        const at = Math.round(m.t * sampleRate);
        if (at > this.sampleIdx + 128) {
          let i = this.queue.length;
          while (i > 0 && this.queue[i - 1].at > at) i--;
          this.queue.splice(i, 0, { at, msg: m });
          return;
        }
      }
      this.applyMsg(m);
    }
    applyMsg(m) {
      switch (m.type) {
        case "noteOn":
          this.noteOn(m);
          break;
        case "noteOff":
          this.noteOff(m.id, m.release ?? 0.18);
          break;
        case "vibrato": {
          const v = this.voices.find((v2) => v2.active && v2.id === m.id);
          if (v) {
            v.vibDepth = m.depth;
            v.vibRate = m.rate;
          }
          break;
        }
        case "drum":
          this.fireDrum(m);
          break;
        case "params":
          if (m.duck !== void 0) this.duckAmt = m.duck;
          if (m.melodyGain !== void 0) this.melGain = m.melodyGain;
          if (m.drumGain !== void 0) this.drumGain = m.drumGain;
          break;
        case "allOff":
          for (const v of this.voices) if (v.active) {
            v.envState = 3;
          }
          break;
        case "recStart":
          this.recOn = true;
          this.recDrops = 0;
          break;
        case "recStop":
          this.recOn = false;
          this.port.postMessage({ type: "recFlush" });
          break;
        case "pcmBack":
          this.recPool.push(m.buf);
          break;
      }
    }
    noteOn(m) {
      let v;
      if (m.legato) v = this.voices.find((x) => x.active && x.id === m.legatoOf);
      if (!v) v = this.voices.find((x) => !x.active);
      if (!v) {
        v = this.voices.reduce((a, b) => a.age < b.age ? a : b);
      }
      const freq = midi2freq(m.midi);
      const timbre = m.timbre === "dizi" ? 1 : m.timbre === "yangqin" ? 2 : 0;
      const isNew = !v.active || v.timbre !== timbre || !m.legato;
      v.active = true;
      v.id = m.id;
      v.timbre = timbre;
      v.vel = m.vel ?? 0.8;
      v.age = ++this.ageCounter;
      v.targetFreq = freq;
      if (isNew) {
        v.freq = freq;
        v.phase = 0;
        v.phase2 = 0;
        v.env = 0;
        v.envState = 1;
        v.vibDepth = 0;
        v.vibRate = 5.5;
        v.vibPhase = 0;
        v.vibOnset = 0;
        v.lp = 0;
        v.sv1L = 0;
        v.sv1B = 0;
        v.sv2L = 0;
        v.sv2B = 0;
        v.atk = timbre === 2 ? 2e-3 : timbre === 1 ? 0.045 : 0.06;
        v.rel = timbre === 2 ? 0.6 : 0.18;
        if (timbre === 2) {
          const len = Math.min(KS_MAX - 2, Math.max(8, Math.round(sampleRate / freq)));
          v.ksLen = len;
          v.ksIdx = 0;
          v.ksPrev = 0;
          v.ks2Prev = 0;
          for (let i = 0; i < len; i++) {
            v.ks[i] = noise() * (1 - i / len);
            v.ks2[i] = noise() * (1 - i / len);
          }
        }
      } else {
        v.envState = v.envState === 0 ? 1 : v.envState;
      }
    }
    noteOff(id, release) {
      const v = this.voices.find((x) => x.active && x.id === id);
      if (v) {
        v.envState = 3;
        v.rel = Math.max(0.03, release);
      }
    }
    fireDrum(m) {
      const d = this.drums.find((x) => !x.active) ?? this.drums[0];
      d.active = true;
      d.type = m.drum ?? 0;
      d.gain = m.gain ?? 1;
      d.n = 0;
      d.phase = 0;
      d.hp = 0;
      if (d.type === 1) {
        for (let i = 0; i < GONG_PARTIALS.length; i++) {
          d.pf[i] = 168 * GONG_PARTIALS[i];
          d.pd[i] = Math.exp(-1 / (GONG_DECAYS[i] * sampleRate));
          d.pa[i] = GONG_AMPS[i];
          d.pp[i] = 0;
        }
      } else if (d.type === 2) {
        for (let i = 0; i < CYMB_PARTIALS.length; i++) {
          d.pf[i] = 620 * CYMB_PARTIALS[i];
          d.pd[i] = Math.exp(-1 / (CYMB_DECAYS[i] * sampleRate));
          d.pa[i] = CYMB_AMPS[i];
          d.pp[i] = 0;
        }
      }
    }
    renderVoice(v) {
      if (v.envState === 1) {
        v.env += 1 / (v.atk * sampleRate);
        if (v.env >= 1) {
          v.env = 1;
          v.envState = 2;
        }
      } else if (v.envState === 3) {
        v.env -= 1 / (v.rel * sampleRate);
        if (v.env <= 0) {
          v.env = 0;
          v.envState = 0;
          v.active = false;
          return 0;
        }
      }
      v.freq += (v.targetFreq - v.freq) * (1 - Math.exp(-1 / (v.porta * sampleRate)));
      if (v.vibOnset < 0.4 * sampleRate) v.vibOnset++;
      const vibFade = v.vibOnset / (0.4 * sampleRate);
      v.vibPhase += 2 * Math.PI * v.vibRate / sampleRate;
      if (v.vibPhase > 2 * Math.PI) v.vibPhase -= 2 * Math.PI;
      const vibCents = v.vibDepth * vibFade * 38 * Math.sin(v.vibPhase);
      const f = v.freq * Math.pow(2, vibCents / 1200);
      const dt = f / sampleRate;
      let out = 0;
      if (v.timbre === 0) {
        v.phase += dt;
        if (v.phase >= 1) v.phase -= 1;
        v.phase2 += dt * 1.004;
        if (v.phase2 >= 1) v.phase2 -= 1;
        const s1 = 2 * v.phase - 1 - polyblep(v.phase, dt);
        const s2 = 2 * v.phase2 - 1 - polyblep(v.phase2, dt * 1.004);
        const x = (s1 + s2 * 0.7) * 0.55;
        v.lp += 0.22 * (x - v.lp);
        const f1 = 0.055, q1 = 0.24;
        v.sv1L += f1 * v.sv1B;
        const h1 = v.lp - v.sv1L - q1 * v.sv1B;
        v.sv1B += f1 * h1;
        const f2 = 0.17, q2 = 0.3;
        v.sv2L += f2 * v.sv2B;
        const h2 = v.lp - v.sv2L - q2 * v.sv2B;
        v.sv2B += f2 * h2;
        out = (v.lp * 0.7 + v.sv1B * 1.1 + v.sv2B * 0.7) * 0.5;
      } else if (v.timbre === 1) {
        v.phase += dt;
        if (v.phase >= 1) v.phase -= 1;
        const p2 = v.phase * 2 % 1;
        const p3 = v.phase * 3.006 % 1;
        const s = Math.sin(2 * Math.PI * v.phase) + 0.32 * Math.sin(2 * Math.PI * p2) + 0.08 * Math.sin(2 * Math.PI * p3);
        const breath = noise() * 0.12;
        v.lp += 0.3 * (breath - v.lp);
        out = (s * 0.8 + (breath - v.lp) * 0.9) * 0.62;
      } else {
        if (v.ksLen > 0) {
          const i = v.ksIdx;
          const y = v.ks[i], y2 = v.ks2[i];
          const fb = 0.9965;
          const nx = (y + v.ksPrev) * 0.5 * fb;
          const nx2 = (y2 + v.ks2Prev) * 0.5 * (fb - 4e-4);
          v.ksPrev = y;
          v.ks2Prev = y2;
          v.ks[i] = nx;
          v.ks2[i] = nx2;
          v.ksIdx = (i + 1) % v.ksLen;
          out = (y + y2) * 0.45;
        }
        return out * (v.envState === 3 ? v.env : 1) * v.vel;
      }
      return out * v.env * v.vel;
    }
    renderDrum(d) {
      const t = d.n / sampleRate;
      let out = 0;
      if (d.type === 0) {
        const f = 150 * Math.exp(-t / 0.09) + 52;
        d.phase += 2 * Math.PI * f / sampleRate;
        out = Math.sin(d.phase) * Math.exp(-t / 0.3) + noise() * 0.25 * Math.exp(-t / 0.02);
        if (t > 0.5) d.active = false;
      } else if (d.type === 1) {
        const len = GONG_PARTIALS.length;
        for (let i = 0; i < len; i++) {
          d.pp[i] += 2 * Math.PI * d.pf[i] / sampleRate;
          const amp = Math.pow(d.pd[i], d.n);
          out += Math.sin(d.pp[i]) * d.pa[i] * amp;
        }
        out *= Math.min(1, t / 8e-3) * 0.3;
        if (t > 3.5) d.active = false;
      } else {
        const nz = noise();
        const hp = nz - d.hp;
        d.hp = nz * 0.96 + d.hp * 0.04;
        out = hp * Math.exp(-t / 0.35) * 0.5;
        for (let i = 0; i < CYMB_PARTIALS.length; i++) {
          d.pp[i] += 2 * Math.PI * d.pf[i] / sampleRate;
          out += Math.sin(d.pp[i]) * d.pa[i] * Math.pow(d.pd[i], d.n) * 0.12;
        }
        if (t > 1.2) d.active = false;
      }
      d.n++;
      return out * d.gain;
    }
    process(_inputs, outputs) {
      const outL = outputs[0][0], outR = outputs[0][1] ?? outputs[0][0];
      const melL = outputs[1]?.[0], melR = outputs[1]?.[1] ?? outputs[1]?.[0];
      const drmL = outputs[2]?.[0], drmR = outputs[2]?.[1] ?? outputs[2]?.[0];
      const n = outL.length;
      if (this.lastBlockTime >= 0 && currentTime - this.lastBlockTime > n / sampleRate * 2.5) this.underruns++;
      this.lastBlockTime = currentTime;
      while (this.queue.length && this.queue[0].at <= this.sampleIdx + n) {
        this.applyMsg(this.queue.shift().msg);
      }
      let rec = null;
      if (this.recOn) {
        rec = this.recPool.pop() ?? null;
        if (!rec) this.recDrops++;
      }
      for (let i = 0; i < n; i++) {
        let mel = 0;
        for (let vi = 0; vi < MAX_VOICES; vi++) {
          const v = this.voices[vi];
          if (v.active) mel += this.renderVoice(v);
        }
        let drm = 0;
        for (let di = 0; di < MAX_DRUMS; di++) {
          const d = this.drums[di];
          if (d.active) drm += this.renderDrum(d);
        }
        const a = Math.abs(mel);
        this.melEnv += (a > this.melEnv ? 2e-3 : 4e-5) * (a - this.melEnv);
        const duck = 1 - this.duckAmt * Math.min(1, this.melEnv * 2.2);
        const m = mel * this.melGain;
        const dr = drm * this.drumGain * duck;
        let mix = m + dr;
        mix = Math.tanh(mix * 1.05);
        outL[i] = mix;
        outR[i] = mix;
        if (melL) {
          melL[i] = m;
          melR[i] = m;
        }
        if (drmL) {
          drmL[i] = dr;
          drmR[i] = dr;
        }
        if (rec) {
          rec[i * 2] = mix;
          rec[i * 2 + 1] = mix;
        }
      }
      this.sampleIdx += n;
      if (rec) this.port.postMessage({ type: "pcm", buf: rec }, [rec.buffer]);
      if (++this.statCount >= 344) {
        this.statCount = 0;
        this.port.postMessage({
          type: "stats",
          underruns: this.underruns,
          recDrops: this.recDrops,
          melEnv: this.melEnv,
          voices: this.voices.filter((v) => v.active).length
        });
      }
      return true;
    }
  };
  registerProcessor("stage-synth", StageSynth);
})();

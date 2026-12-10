// Procedural Web Audio Synthesizer for APEX-22 Raptor (zero external audio files)
export class FlightAudio {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.ready = false;
    this.engineGain = null;
    this.engineFilter = null;
    this.turbineOsc = null;
    this.turbineGain = null;
    this.abGain = null;
    this.abFilter = null;
    this.lastLockBeep = 0;
  }

  init() {
    if (this.ready) {
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.42;
    this.master.connect(this.ctx.destination);

    // Looping pink-ish noise buffer for jet wash & afterburner roar
    const len = this.ctx.sampleRate * 2;
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + w * 0.029;
      b1 = 0.985 * b1 + w * 0.032;
      b2 = 0.950 * b2 + w * 0.048;
      data[i] = (b0 + b1 + b2 + w * 0.14) * 0.65;
    }

    // Core jet air wash
    const noise1 = this.ctx.createBufferSource();
    noise1.buffer = buf;
    noise1.loop = true;
    this.engineFilter = this.ctx.createBiquadFilter();
    this.engineFilter.type = 'bandpass';
    this.engineFilter.frequency.value = 340;
    this.engineFilter.Q.value = 0.7;
    this.engineGain = this.ctx.createGain();
    this.engineGain.gain.value = 0.18;
    noise1.connect(this.engineFilter);
    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(this.master);
    noise1.start();

    // High-pitched turbine whine
    this.turbineOsc = this.ctx.createOscillator();
    this.turbineOsc.type = 'triangle';
    this.turbineOsc.frequency.value = 260;
    this.turbineGain = this.ctx.createGain();
    this.turbineGain.gain.value = 0.025;
    this.turbineOsc.connect(this.turbineGain);
    this.turbineGain.connect(this.master);
    this.turbineOsc.start();

    // Low-end afterburner roar
    const noise2 = this.ctx.createBufferSource();
    noise2.buffer = buf;
    noise2.loop = true;
    this.abFilter = this.ctx.createBiquadFilter();
    this.abFilter.type = 'lowpass';
    this.abFilter.frequency.value = 180;
    this.abGain = this.ctx.createGain();
    this.abGain.gain.value = 0.0;
    noise2.connect(this.abFilter);
    this.abFilter.connect(this.abGain);
    this.abGain.connect(this.master);
    noise2.start();

    this.ready = true;
  }

  setMuted(m) {
    this.muted = m;
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(m ? 0 : 0.42, this.ctx.currentTime, 0.04);
    }
  }

  updateEngine(speedNorm, afterburnerAmount) {
    if (!this.ready || !this.ctx) return;
    const t = this.ctx.currentTime;
    const clamped = Math.max(0, Math.min(1.5, speedNorm));
    this.engineFilter.frequency.setTargetAtTime(220 + clamped * 680 + afterburnerAmount * 360, t, 0.06);
    this.engineGain.gain.setTargetAtTime(0.14 + clamped * 0.22 + afterburnerAmount * 0.14, t, 0.06);
    this.turbineOsc.frequency.setTargetAtTime(200 + clamped * 380 + afterburnerAmount * 140, t, 0.08);
    this.turbineGain.gain.setTargetAtTime(0.015 + clamped * 0.025, t, 0.08);
    this.abGain.gain.setTargetAtTime(afterburnerAmount * 0.48, t, 0.05);
    this.abFilter.frequency.setTargetAtTime(140 + afterburnerAmount * 340, t, 0.05);
  }

  playCannon() {
    if (!this.ready || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(520, t);
    osc.frequency.exponentialRampToValueAtTime(110, t + 0.085);
    g.gain.setValueAtTime(0.18, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    osc.connect(g);
    g.connect(this.master);
    osc.start(t);
    osc.stop(t + 0.095);
  }

  playMissile() {
    if (!this.ready || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(260, t);
    osc.frequency.exponentialRampToValueAtTime(920, t + 0.14);
    osc.frequency.exponentialRampToValueAtTime(160, t + 0.42);
    g.gain.setValueAtTime(0.24, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.44);
    osc.connect(g);
    g.connect(this.master);
    osc.start(t);
    osc.stop(t + 0.45);
  }

  playLockBeep(locked) {
    if (!this.ready || this.muted) return;
    const now = performance.now();
    const interval = locked ? 155 : 360;
    if (now - this.lastLockBeep < interval) return;
    this.lastLockBeep = now;

    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(locked ? 1480 : 980, t);
    g.gain.setValueAtTime(locked ? 0.075 : 0.04, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.055);
    osc.connect(g);
    g.connect(this.master);
    osc.start(t);
    osc.stop(t + 0.06);
  }

  playRing(combo = 1) {
    if (!this.ready || this.muted) return;
    const t = this.ctx.currentTime;
    const base = 523.25 * Math.pow(1.06, Math.min(combo - 1, 8));
    [base, base * 1.25, base * 1.5].forEach((freq, i) => {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t + i * 0.055);
      g.gain.setValueAtTime(0.14, t + i * 0.055);
      g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.055 + 0.28);
      osc.connect(g);
      g.connect(this.master);
      osc.start(t + i * 0.055);
      osc.stop(t + i * 0.055 + 0.30);
    });
  }

  playExplosion() {
    if (!this.ready || this.muted) return;
    const t = this.ctx.currentTime;
    const len = Math.floor(this.ctx.sampleRate * 0.65);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 1.8);
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const flt = this.ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.frequency.setValueAtTime(620, t);
    flt.frequency.exponentialRampToValueAtTime(65, t + 0.6);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.55, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.65);
    src.connect(flt);
    flt.connect(g);
    g.connect(this.master);
    src.start(t);
  }

  playHit() {
    if (!this.ready || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(1650, t);
    osc.frequency.exponentialRampToValueAtTime(920, t + 0.045);
    g.gain.setValueAtTime(0.11, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
    osc.connect(g);
    g.connect(this.master);
    osc.start(t);
    osc.stop(t + 0.055);
  }

  playMissileWarning() {
    if (!this.ready || this.muted) return;
    const t = this.ctx.currentTime;
    [0, 0.14].forEach((offset) => {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(1180, t + offset);
      osc.frequency.linearRampToValueAtTime(1520, t + offset + 0.1);
      g.gain.setValueAtTime(0.09, t + offset);
      g.gain.exponentialRampToValueAtTime(0.001, t + offset + 0.11);
      osc.connect(g);
      g.connect(this.master);
      osc.start(t + offset);
      osc.stop(t + offset + 0.12);
    });
  }

  playTouchdown() {
    if (!this.ready || this.muted) return;
    const t = this.ctx.currentTime;
    // Crisp tire-chirp + hydraulic thump
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(980, t);
    osc.frequency.exponentialRampToValueAtTime(340, t + 0.16);
    g.gain.setValueAtTime(0.16, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    osc.connect(g);
    g.connect(this.master);
    osc.start(t);
    osc.stop(t + 0.19);
  }

  playStunt() {
    if (!this.ready || this.muted) return;
    const t = this.ctx.currentTime;
    [587.33, 783.99, 1046.5, 1318.5].forEach((freq, i) => {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t + i * 0.055);
      g.gain.setValueAtTime(0.13, t + i * 0.055);
      g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.055 + 0.28);
      osc.connect(g);
      g.connect(this.master);
      osc.start(t + i * 0.055);
      osc.stop(t + i * 0.055 + 0.30);
    });
  }
}

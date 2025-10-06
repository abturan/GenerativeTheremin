// src/audio/AudioEngine.ts
// Reverted rhythm engine (polymetric 16th scheduler) + richer main instruments.
// Adds: setSeed, updateControls, setOnTick, setScene (no tempo jumps), stable Aphex-like drive.
// --- PRNG (cyrb128 + sfc32) ---
function cyrb128(str) {
    let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
    for (let i = 0, k; i < str.length; i++) {
        k = str.charCodeAt(i);
        h1 = (h2 ^ Math.imul(h1 ^ k, 597399067)) >>> 0;
        h2 = (h3 ^ Math.imul(h2 ^ k, 2869860233)) >>> 0;
        h3 = (h4 ^ Math.imul(h3 ^ k, 951274213)) >>> 0;
        h4 = (h1 ^ Math.imul(h4 ^ k, 2716044179)) >>> 0;
    }
    h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067) >>> 0;
    h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233) >>> 0;
    h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213) >>> 0;
    h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179) >>> 0;
    const toFloat = (x) => (x >>> 0) / 4294967296;
    return [toFloat(h1), toFloat(h2), toFloat(h3), toFloat(h4)];
}
function sfc32(a, b, c, d) {
    return function () {
        a |= 0;
        b |= 0;
        c |= 0;
        d |= 0;
        let t = (a + b | 0) + d | 0;
        d = d + 1 | 0;
        a = b ^ b >>> 9;
        b = c + (c << 3) | 0;
        c = (c << 21 | c >>> 11);
        c = c + t | 0;
        return (t >>> 0) / 4294967296;
    };
}
const SCALES = [
    [0, 1, 3, 5, 7, 8, 10], // Phrygian
    [0, 1, 3, 5, 6, 8, 10], // Locrian
    [0, 2, 4, 6, 8, 10], // Whole tone
    [0, 2, 3, 5, 7, 9, 10], // Dorian
    [0, 2, 3, 5, 7, 8, 11], // Harm. minor
    [0, 2, 3, 5, 6, 8, 9, 11] // Octatonic
];
export default class AudioEngine {
    constructor(seed) {
        this.rng = Math.random;
        this.running = false;
        this.nextNoteTime = 0;
        this.beat = 0;
        // Visual sync
        this.onTick = null;
        // Core tempo — keep stable (no scene tempo jumps to preserve "previous vibe")
        this.lookahead = 0.025;
        this.scheduleAheadTime = 0.15;
        this.bpm = 120;
        this.swing = 0.06;
        this.vol = 0.85;
        // Polymetric lengths (unchanged, "previous version" feel)
        this.Lk = 15;
        this.Ls = 12;
        this.Lh = 17;
        this.La = 14;
        this.Lb = 13;
        this.Lp = 16;
        // Hit densities
        this.denKick = 6;
        this.denSnare = 5;
        this.denHat = 10;
        this.denArp = 7;
        this.denBass = 6;
        this.denClaps = 3;
        // Pitch world
        this.baseNote = 36; // C2
        this.scale = SCALES[5]; // octatonic-ish
        // Cached
        this.noiseBuf = null;
        this.traits = {
            seed: '00000000', edition: 1, palette: ['#ffffff', '#cccccc', '#999999', '#666666', '#333333'], algorithm: 'Nebula Flow'
        };
        // ---------- Public API ----------
        this.start = async () => {
            if (this.running)
                return;
            this.running = true;
            await this.ctx.resume();
            this.nextNoteTime = this.ctx.currentTime + 0.05;
            this.beat = 0;
            this._int = window.setInterval(() => this.scheduler(), this.lookahead * 1000);
        };
        this.ctx = new (window.AudioContext || window.webkitAudioContext)();
        // Output chain
        this.master = this.ctx.createGain();
        this.master.gain.value = this.vol;
        this.comp = this.ctx.createDynamicsCompressor();
        this.convolver = this.ctx.createConvolver();
        this.revGain = this.ctx.createGain();
        this.revGain.gain.value = 0.22;
        this.delay = this.ctx.createDelay(1.0);
        this.delayGain = this.ctx.createGain();
        this.delayGain.gain.value = 0.16;
        this.panHats = this.ctx.createStereoPanner();
        this.panArp = this.ctx.createStereoPanner();
        this.master.connect(this.comp);
        this.delay.connect(this.delayGain);
        this.delayGain.connect(this.comp);
        this.revGain.connect(this.comp);
        this.comp.connect(this.ctx.destination);
        if (seed) {
            const s = cyrb128(seed);
            this.rng = sfc32((s[0] * 2 ** 32) | 0, (s[1] * 2 ** 32) | 0, (s[2] * 2 ** 32) | 0, (s[3] * 2 ** 32) | 0);
        }
        // tiny IR
        const ir = this.ctx.createBuffer(2, this.ctx.sampleRate * 1.6, this.ctx.sampleRate);
        for (let ch = 0; ch < 2; ch++) {
            const d = ir.getChannelData(ch);
            for (let i = 0; i < d.length; i++) {
                d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 1.8);
            }
        }
        this.convolver.buffer = ir;
        this.convolver.connect(this.revGain);
        // white noise cache
        const nb = this.ctx.createBuffer(1, this.ctx.sampleRate, this.ctx.sampleRate);
        const a = nb.getChannelData(0);
        for (let i = 0; i < a.length; i++)
            a[i] = Math.random() * 2 - 1;
        this.noiseBuf = nb;
    }
    stop() {
        if (!this.running)
            return;
        this.running = false;
        if (this._int)
            window.clearInterval(this._int);
        this.ctx.suspend();
    }
    setVolume(v) { this.vol = v; this.master.gain.value = v; }
    setTraits(t) {
        this.traits = t;
        // palette → panning hue mapping
        const hue = this.hexToHue(t.palette[0]);
        this.panHats.pan.value = (hue * 2 - 1) * 0.55;
        this.panArp.pan.value = (1 - hue * 2) * 0.55;
    }
    setSeed(seed) {
        const s = cyrb128(seed);
        this.rng = sfc32((s[0] * 2 ** 32) | 0, (s[1] * 2 ** 32) | 0, (s[2] * 2 ** 32) | 0, (s[3] * 2 ** 32) | 0);
        this.traits.seed = seed;
        // small evolution that doesn't kill groove
        const roll = (a, b) => a + Math.floor(this.rng() * (b - a + 1));
        this.Lk = roll(14, 16);
        this.Ls = roll(11, 13);
        this.Lh = roll(16, 18);
        this.La = roll(13, 15);
        this.Lb = roll(12, 14);
        this.Lp = roll(15, 17);
    }
    updateControls(c) {
        const clamp = (x, min = -1, max = 1) => Math.max(min, Math.min(max, x));
        const fx = clamp(c.fx), fy = clamp(c.fy);
        const appr = clamp(c.approach), act = clamp(c.activity);
        // Stereo
        this.panHats.pan.value = fx * 0.7;
        this.panArp.pan.value = fy * 0.7;
        // Space
        const now = this.ctx.currentTime;
        const reverbAmt = 0.06 + Math.abs(appr) * 0.4;
        const delayAmt = 0.06 + Math.abs(act) * 0.3;
        this.revGain.gain.cancelScheduledValues(now);
        this.revGain.gain.linearRampToValueAtTime(reverbAmt, now + 0.05);
        this.delayGain.gain.cancelScheduledValues(now);
        this.delayGain.gain.linearRampToValueAtTime(delayAmt, now + 0.05);
    }
    setOnTick(cb) { this.onTick = cb; }
    setScene(_scene) {
        // Keep tempo/scales stable for "previous version" vibe,
        // but allow tiny swing/scale drift for color.
        const idx = Math.abs(this.hash(String(_scene))) % 9999;
        this.swing = 0.05 + (idx % 7) * 0.003; // subtle
        this.scale = SCALES[idx % SCALES.length];
    }
    // ---------- Scheduler ----------
    scheduler() {
        const cur = this.ctx.currentTime;
        const secPerBeat = 60 / this.bpm; // quarter
        while (this.nextNoteTime < cur + this.scheduleAheadTime) {
            let t = this.nextNoteTime;
            // swing on 8ths
            const step16 = this.beat % 2 === 1 ? this.swing * secPerBeat * 0.5 : 0;
            t += step16;
            this.scheduleStep(this.beat, t);
            // visual tick @ exact audio time
            if (this.onTick) {
                const step = this.beat % 16;
                const bar = Math.floor(this.beat / 16);
                const phase = step / 16;
                const delayMs = Math.max(0, (t - this.ctx.currentTime) * 1000);
                setTimeout(() => { try {
                    this.onTick({ time: t, beat: this.beat, step, bar, phase });
                }
                catch { } }, delayMs);
            }
            this.nextNoteTime += 0.25 * secPerBeat; // move by a 16th
            this.beat = (this.beat + 1) % 4096;
        }
    }
    scheduleStep(beat, time) {
        const kStep = beat % this.Lk;
        const sStep = beat % this.Ls;
        const hStep = beat % this.Lh;
        const aStep = beat % this.La;
        const bStep = beat % this.Lb;
        const pStep = beat % this.Lp;
        const r = this.rng();
        // --- KICK (always sine-based, but with click/noise/drive options) ---
        if (kStep % 4 === 0 || (r < this.denKick / 64)) {
            const click = (this.rng() < 0.45);
            const drive = 0.8 + this.rng() * 0.4;
            this.trigKick(time, drive, click);
        }
        // --- SNARE (noise + tone mix, freq varies) ---
        if (sStep % 8 === 4 || (r * 1.2 < this.denSnare / 64)) {
            const f = 1800 + this.rng() * 900;
            const tone = (this.rng() < 0.35);
            this.trigSnare(time, f, tone);
        }
        // --- HAT (closed/open alt lengths) ---
        if (hStep % 2 === 0 || (r * 1.7 < this.denHat / 64)) {
            const open = (hStep % 8 === 2) && (this.rng() < 0.4);
            this.trigHat(time, open);
        }
        // --- ARP (quantized to scale, varying wave) ---
        if (aStep % 2 === 1 && (r * 1.1 < this.denArp / 64)) {
            const wavePool = ['triangle', 'sawtooth', 'sine', 'square'];
            const w = wavePool[Math.floor(this.rng() * wavePool.length)];
            const note = this.baseNote + this.scale[(aStep + 3) % this.scale.length] + 12;
            const det = (this.rng() - 0.5) * 0.25;
            this.trigArp(time, this.mtof(note) * (1 + det), 0.32, w);
        }
        // --- BASS (rare glide) ---
        if (bStep % 4 === 0 && (r * 1.05 < this.denBass / 64)) {
            const wavePool = ['sawtooth', 'square', 'triangle'];
            const w = wavePool[Math.floor(this.rng() * wavePool.length)];
            const n = this.baseNote + this.scale[(bStep) % this.scale.length];
            const n2 = this.baseNote + this.scale[(bStep + 1) % this.scale.length];
            const glide = (this.rng() < 0.25);
            this.trigBass(time, this.mtof(n), this.mtof(n2), glide, w);
        }
    }
    // ---------- Building blocks ----------
    noise() {
        const src = this.ctx.createBufferSource();
        src.buffer = this.noiseBuf;
        src.loop = true;
        return src;
    }
    trigKick(t, amp, withClick) {
        const o = this.ctx.createOscillator();
        o.type = 'sine';
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(amp, t + 0.002);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
        const startF = 120 + this.rng() * 40;
        o.frequency.setValueAtTime(startF, t);
        o.frequency.exponentialRampToValueAtTime(42, t + 0.12);
        let mix = o;
        if (withClick) {
            const click = this.noise();
            const hp = this.ctx.createBiquadFilter();
            hp.type = 'highpass';
            hp.frequency.value = 4000;
            const cg = this.ctx.createGain();
            cg.gain.value = 0.15;
            click.connect(hp);
            hp.connect(cg);
            // mix osc + click
            const m = this.ctx.createGain();
            o.connect(m);
            cg.connect(m);
            mix = m;
        }
        mix.connect(g);
        g.connect(this.master);
        // slight reverb send
        const send = this.ctx.createGain();
        send.gain.value = 0.12;
        g.connect(send);
        send.connect(this.convolver);
        o.start(t);
        o.stop(t + 0.3);
    }
    trigSnare(t, freq, withTone) {
        const src = this.noise();
        const bp = this.ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(freq, t);
        bp.Q.value = 1.1;
        const hp = this.ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 1100;
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.34, t + 0.004);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
        src.connect(bp);
        bp.connect(hp);
        hp.connect(g);
        g.connect(this.master);
        if (withTone) {
            const o = this.ctx.createOscillator();
            o.type = 'triangle';
            const og = this.ctx.createGain();
            og.gain.value = 0.07;
            o.frequency.setValueAtTime(freq * 0.5, t);
            o.connect(og);
            og.connect(this.master);
            o.start(t);
            o.stop(t + 0.16);
        }
        // plate-ish send
        const send = this.ctx.createGain();
        send.gain.value = 0.18;
        g.connect(send);
        send.connect(this.convolver);
        src.start(t);
        src.stop(t + 0.2);
    }
    trigHat(t, open) {
        const src = this.noise();
        const hp = this.ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 9500 + this.rng() * 4000;
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        const len = open ? 0.25 : 0.08;
        const peak = open ? 0.22 : 0.16;
        g.gain.exponentialRampToValueAtTime(peak, t + 0.002);
        g.gain.exponentialRampToValueAtTime(0.0001, t + len);
        src.connect(hp);
        hp.connect(g);
        g.connect(this.panHats);
        this.panHats.connect(this.master);
        src.start(t);
        src.stop(t + Math.max(0.1, len));
    }
    trigArp(t, freq, amp, wave) {
        const o = this.ctx.createOscillator();
        o.type = wave;
        const g = this.ctx.createGain();
        const hp = this.ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 180;
        const lp = this.ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 3800;
        o.frequency.setValueAtTime(freq, t);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(amp, t + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
        o.connect(hp);
        hp.connect(lp);
        lp.connect(g);
        g.connect(this.panArp);
        this.panArp.connect(this.master);
        // ping-pongish delay send
        const send = this.ctx.createGain();
        send.gain.value = 0.12;
        g.connect(send);
        send.connect(this.delay);
        o.start(t);
        o.stop(t + 0.22);
    }
    trigBass(t, f1, f2, glide, wave) {
        const o = this.ctx.createOscillator();
        o.type = wave;
        const lp = this.ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 260;
        lp.Q.value = 0.45;
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.34, t + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.26);
        o.frequency.setValueAtTime(f1, t);
        if (glide) {
            o.frequency.linearRampToValueAtTime(f2, t + 0.18);
        }
        o.connect(lp);
        lp.connect(g);
        g.connect(this.master);
        // short room send
        const send = this.ctx.createGain();
        send.gain.value = 0.08;
        g.connect(send);
        send.connect(this.convolver);
        o.start(t);
        o.stop(t + 0.28);
    }
    mtof(m) { return 440 * Math.pow(2, (m - 69) / 12); }
    hexToHue(hex) {
        const h = hex.replace('#', '');
        const r = parseInt(h.slice(0, 2), 16) / 255, g = parseInt(h.slice(2, 4), 16) / 255, b = parseInt(h.slice(4, 6), 16) / 255;
        const maxv = Math.max(r, g, b), minv = Math.min(r, g, b);
        const d = maxv - minv;
        let H = 0;
        if (d === 0)
            H = 0;
        else if (maxv === r)
            H = ((g - b) / d) % 6;
        else if (maxv === g)
            H = (b - r) / d + 2;
        else
            H = (r - g) / d + 4;
        H /= 6;
        if (H < 0)
            H += 1;
        return H;
    }
    hash(s) {
        let h = 2166136261 >>> 0;
        for (let i = 0; i < s.length; i++) {
            h ^= s.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        return h >>> 0;
    }
}

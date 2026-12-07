/**
 * Every sound in the game is synthesised live with Web Audio — no samples to download.
 * Uses a multi-texture procedural noise bank (white, pink, sparse crackle), optional
 * stereo panning, fabric-distinct tear physics, continuous pre-tear strain tension,
 * and automatic node disconnection on completion.
 */
import type { EnvId } from "../gfx/environments";

export type RipSound = {
	freq: number;
	q: number;
	grain: number;
	kind: string;
};

export type RipOptions = {
	pan?: number;
	streak?: number;
	wet?: number;
	speed?: number;
};

export type SnipOptions = {
	speed?: number;
	tapSnip?: boolean;
	pan?: number;
};

type NoiseKind = "white" | "pink" | "crackle";

type Loop = {
	src: AudioBufferSourceNode;
	gain: GainNode;
	filter: BiquadFilterNode;
	panner: StereoPannerNode | null;
};

type TensionGraph = {
	src: AudioBufferSourceNode;
	filter: BiquadFilterNode;
	gain: GainNode;
	panner: StereoPannerNode | null;
	osc: OscillatorNode | null;
	oscGain: GainNode | null;
	kind: string;
};

// Small, composed pentatonic phrases leave room for the cloth sounds. The pauses
// are intentional; bass changes every four beats rather than following each note.
const SCORES: Record<EnvId, { root: number; beat: number; phrase: (number | null)[] }> = {
	studio: {
		root: 246.94,
		beat: 2.6,
		phrase: [0, 4, 7, null, 9, 7, 4, null, 2, 4, 7, 4, 2, null, 0, null],
	},
	backyard: {
		root: 261.63,
		beat: 2.2,
		phrase: [0, 7, 4, 2, null, 4, 9, 7, 4, null, 2, 7, 4, 2, 0, null],
	},
	theatre: {
		root: 220,
		beat: 2.8,
		phrase: [0, 3, 7, 10, null, 7, 5, 3, 0, null, 5, 7, 3, null, 0, null],
	},
	forge: {
		root: 196,
		beat: 2.9,
		phrase: [0, null, 7, 3, null, 5, 3, 0, 10, 7, null, 5, 3, null, 0, null],
	},
	dojo: {
		root: 293.66,
		beat: 2.7,
		phrase: [0, 2, 7, null, 9, 7, null, 2, 4, null, 7, 4, 2, null, 0, null],
	},
};

const MAX_VOICES = 48;
const RIP_VOICE_BUDGET = 36;

const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

function isRipSound(v: unknown): v is RipSound {
	return typeof v === "object" && v !== null && "freq" in v && "kind" in v;
}

export class AudioEngine {
	private ctx: AudioContext | null = null;
	private master: GainNode | null = null;
	private musicBus: GainNode | null = null;
	private noises: Record<NoiseKind, AudioBuffer> | null = null;
	private muted = false;
	private volume = 0.8;
	private ambience = true;
	private music = false;
	private nextNote = 0;
	private note = 0;
	private lastRipAt = Number.NEGATIVE_INFINITY;
	private ripQueueEnd = 0;
	private activeVoices = 0;
	private loops: Record<string, Loop> = {};
	private tension: TensionGraph | null = null;
	private lastTensionPop = 0;
	private ambTimer: ReturnType<typeof setInterval> | null = null;
	private fireTimer: ReturnType<typeof setTimeout> | null = null;
	private env: EnvId | null = null;
	private fireLevel = 0;

	/** Must be called from a user gesture at least once. */
	wake() {
		if (!this.ctx) {
			try {
				const Ctor =
					window.AudioContext ||
					(window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
				const ctx = new Ctor();
				const comp = ctx.createDynamicsCompressor();
				comp.threshold.value = -16;
				comp.ratio.value = 5;
				comp.attack.value = 0.003;
				comp.release.value = 0.2;
				// Keep master as gains[0] and musicBus as gains[1] for deterministic bus layout.
				const master = ctx.createGain();
				master.gain.value = this.muted ? 0 : 0.7 * this.volume;
				master.connect(comp);
				comp.connect(ctx.destination);
				const musicBus = ctx.createGain();
				musicBus.gain.value = this.music ? 1 : 0;
				musicBus.connect(master);

				this.ctx = ctx;
				this.master = master;
				this.musicBus = musicBus;
				this.noises = this.buildNoiseBank(ctx);
				if (this.env) this.startAmbience();
				if (this.fireLevel > 0.01) this.scheduleFireCrackle();
			} catch {
				this.ctx = null;
			}
		}
		if (this.ctx && this.ctx.state === "suspended") void this.ctx.resume().catch(() => {});
	}

	private buildNoiseBank(ctx: AudioContext): Record<NoiseKind, AudioBuffer> {
		const len = ctx.sampleRate * 2;

		// White noise: crisp transients, silk zip, metallic shear, spray mist.
		const white = ctx.createBuffer(1, len, ctx.sampleRate);
		const wd = white.getChannelData(0);
		for (let i = 0; i < len; i++) wd[i] = Math.random() * 2 - 1;

		// Pink noise (Paul Kellet 7-state filter): warm low-end fibrous cloth body & fire roar.
		const pink = ctx.createBuffer(1, len, ctx.sampleRate);
		const pd = pink.getChannelData(0);
		let b0 = 0;
		let b1 = 0;
		let b2 = 0;
		let b3 = 0;
		let b4 = 0;
		let b5 = 0;
		let b6 = 0;
		for (let i = 0; i < len; i++) {
			const w = Math.random() * 2 - 1;
			b0 = 0.99886 * b0 + w * 0.0555179;
			b1 = 0.99332 * b1 + w * 0.0750759;
			b2 = 0.969 * b2 + w * 0.153852;
			b3 = 0.8665 * b3 + w * 0.3104856;
			b4 = 0.55 * b4 + w * 0.5329522;
			b5 = -0.7616 * b5 - w * 0.016898;
			const out = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
			b6 = w * 0.115926;
			pd[i] = clamp(out, -1, 1);
		}

		// Sparse impulse crackle buffer: crisp paper fibres, yarn snaps, fire embers.
		const crackle = ctx.createBuffer(1, len, ctx.sampleRate);
		const cd = crackle.getChannelData(0);
		let hold = 0;
		for (let i = 0; i < len; i++) {
			if (Math.random() > 0.97) {
				const amp = Math.random() ** 2 * (Math.random() < 0.5 ? -1 : 1);
				hold = amp;
				cd[i] = amp;
			} else {
				hold *= 0.28;
				cd[i] = clamp(hold + (Math.random() * 2 - 1) * 0.025, -1, 1);
			}
		}

		return { white, pink, crackle };
	}

	setMuted(m: boolean) {
		this.muted = m;
		if (this.master && this.ctx) {
			const t = this.ctx.currentTime;
			this.master.gain.setTargetAtTime(m ? 0 : 0.7 * this.volume, t, 0.05);
			if (m && this.tension) {
				this.tension.gain.gain.setTargetAtTime(0, t, 0.03);
				this.tension.oscGain?.gain.setTargetAtTime(0, t, 0.03);
			}
		}
	}

	configure(s: { sound: boolean; volume: number; ambience: boolean; music: boolean }) {
		this.volume = clamp(s.volume, 0, 1);
		this.ambience = s.ambience;
		this.music = s.music;
		this.setMuted(!s.sound);
		if (this.ctx) {
			this.musicBus?.gain.setTargetAtTime(this.music ? 1 : 0, this.ctx.currentTime, 0.15);
			this.startAmbience();
		}
	}

	dispose() {
		if (this.ambTimer) clearInterval(this.ambTimer);
		this.ambTimer = null;
		this.clearFireTimer();
		this.stopTension();
		for (const loop of Object.values(this.loops)) {
			loop.src.stop();
			loop.src.disconnect();
			loop.filter.disconnect();
			loop.gain.disconnect();
			loop.panner?.disconnect();
		}
		this.loops = {};
		if (this.ctx) void this.ctx.close().catch(() => {});
		this.ctx = null;
		this.master = null;
		this.musicBus = null;
		this.noises = null;
		this.nextNote = 0;
		this.activeVoices = 0;
		this.ripQueueEnd = 0;
		this.lastRipAt = Number.NEGATIVE_INFINITY;
		this.fireLevel = 0;
	}

	resume() {
		if (this.ctx?.state === "suspended") void this.ctx.resume().catch(() => {});
		if (this.ctx && this.fireLevel > 0.01 && !this.fireTimer) this.scheduleFireCrackle();
	}

	suspend() {
		this.stopTension();
		this.clearFireTimer();
		if (this.ctx && this.ctx.state === "running") void this.ctx.suspend().catch(() => {});
	}

	// ── building blocks ─────────────────────────────────────────

	private createPanner(pan?: number, force = false): StereoPannerNode | null {
		if (!this.ctx || typeof this.ctx.createStereoPanner !== "function") return null;
		if (!force && (pan === undefined || Math.abs(pan) < 0.01)) return null;
		try {
			const p = this.ctx.createStereoPanner();
			p.pan.value = clamp(pan ?? 0, -1, 1);
			return p;
		} catch {
			return null;
		}
	}

	private burst(o: {
		f: number;
		fTo?: number;
		q?: number;
		type?: BiquadFilterType;
		g: number;
		d: number;
		a?: number;
		rate?: number;
		delay?: number;
		noise?: NoiseKind;
		pan?: number;
		budget?: number;
	}) {
		const { ctx, master, noises } = this;
		if (!ctx || !master || !noises || this.muted) return;
		if (this.activeVoices >= (o.budget ?? MAX_VOICES)) return;
		const t0 = ctx.currentTime + Math.max(0, o.delay ?? 0);
		const d = Math.max(0.005, o.d);
		const a = Math.min(o.a ?? 0.004, d * 0.45);
		const src = ctx.createBufferSource();
		src.buffer = noises[o.noise ?? "white"];
		src.playbackRate.value = o.rate ?? 1;
		const f = ctx.createBiquadFilter();
		f.type = o.type ?? "bandpass";
		f.frequency.setValueAtTime(clamp(o.f, 20, 20000), t0);
		if (o.fTo !== undefined) {
			f.frequency.exponentialRampToValueAtTime(clamp(o.fTo, 20, 20000), t0 + d);
		}
		f.Q.value = o.q ?? 1;
		const g = ctx.createGain();
		g.gain.setValueAtTime(0.0001, t0);
		g.gain.exponentialRampToValueAtTime(Math.max(0.0002, o.g), t0 + a);
		g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
		const panner = this.createPanner(o.pan);
		src.connect(f);
		f.connect(g);
		if (panner) {
			g.connect(panner);
			panner.connect(master);
		} else {
			g.connect(master);
		}
		this.activeVoices++;
		let cleaned = false;
		src.start(t0, Math.random() * 1.5);
		src.stop(t0 + d + 0.03);
		src.onended = () => {
			if (cleaned) return;
			cleaned = true;
			this.activeVoices = Math.max(0, this.activeVoices - 1);
			src.disconnect();
			f.disconnect();
			g.disconnect();
			panner?.disconnect();
		};
	}

	private tone(o: {
		f: number;
		music?: boolean;
		fTo?: number;
		w?: OscillatorType;
		g: number;
		d: number;
		a?: number;
		delay?: number;
		pan?: number;
		budget?: number;
	}) {
		const { ctx, master } = this;
		if (!ctx || !master || this.muted) return;
		if (!o.music && this.activeVoices >= (o.budget ?? MAX_VOICES)) return;
		const t0 = ctx.currentTime + Math.max(0, o.delay ?? 0);
		const d = Math.max(0.005, o.d);
		const a = Math.min(o.a ?? 0.005, d * 0.45);
		const osc = ctx.createOscillator();
		osc.type = o.w ?? "sine";
		osc.frequency.setValueAtTime(clamp(o.f, 20, 20000), t0);
		if (o.fTo !== undefined) {
			osc.frequency.exponentialRampToValueAtTime(clamp(o.fTo, 20, 20000), t0 + d);
		}
		const g = ctx.createGain();
		g.gain.setValueAtTime(0.0001, t0);
		g.gain.exponentialRampToValueAtTime(Math.max(0.0002, o.g), t0 + a);
		g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
		const dest = o.music && this.musicBus ? this.musicBus : master;
		const panner = o.music ? null : this.createPanner(o.pan);
		osc.connect(g);
		if (panner) {
			g.connect(panner);
			panner.connect(dest);
		} else {
			g.connect(dest);
		}
		this.activeVoices++;
		let cleaned = false;
		osc.start(t0);
		osc.stop(t0 + d + 0.03);
		osc.onended = () => {
			if (cleaned) return;
			cleaned = true;
			this.activeVoices = Math.max(0, this.activeVoices - 1);
			osc.disconnect();
			g.disconnect();
			panner?.disconnect();
		};
	}

	private loop(
		name: string,
		type: BiquadFilterType,
		freq: number,
		q: number,
		rate = 1,
		noise: NoiseKind = "white",
	): Loop | null {
		const { ctx, master, noises } = this;
		if (!ctx || !master || !noises) return null;
		let l = this.loops[name];
		if (!l) {
			const src = ctx.createBufferSource();
			src.buffer = noises[noise];
			src.loop = true;
			src.playbackRate.value = rate;
			const filter = ctx.createBiquadFilter();
			filter.type = type;
			filter.frequency.value = freq;
			filter.Q.value = q;
			const gain = ctx.createGain();
			gain.gain.value = 0;
			src.connect(filter);
			filter.connect(gain);
			gain.connect(master);
			src.start(0, Math.random());
			l = { src, gain, filter, panner: null };
			this.loops[name] = l;
		}
		return l;
	}

	private setLoop(
		name: string,
		level: number,
		type: BiquadFilterType,
		freq: number,
		q: number,
		rate = 1,
		noise: NoiseKind = "white",
	) {
		if (!this.ctx) return;
		if (level <= 0 && !this.loops[name]) return;
		const l = this.loop(name, type, freq, q, rate, noise);
		if (!l) return;
		const t = this.ctx.currentTime;
		l.gain.gain.setTargetAtTime(this.muted ? 0 : level, t, 0.08);
		l.filter.frequency.setTargetAtTime(freq, t, 0.1);
	}

	// ── cloth ───────────────────────────────────────────────────

	/**
	 * `count` fibres just broke with the given violence (`mag` 0..1+).
	 * Uses smart rate-limiting + polyphony budgeting so rapid tears sound smooth
	 * and continuous instead of stuttering, with distinct physical synthesis per fabric kind.
	 */
	rip(s: RipSound, mag: number, count = 1, opts?: RipOptions) {
		if (!this.ctx || !this.noises || this.muted) return;
		if (this.activeVoices >= RIP_VOICE_BUDGET) return;

		const now = typeof performance !== "undefined" ? performance.now() : Date.now();
		const streak = Math.max(0, opts?.streak ?? 0);
		const speed = clamp(opts?.speed ?? 0, 0, 2);
		const wet = clamp(opts?.wet ?? 0, 0, 1);
		const pan = opts?.pan;

		const momentum = Math.min(1, streak / 10 + speed * 0.25);
		const minGapMs = Math.max(5, 11 - momentum * 5.5);
		const dt = now - this.lastRipAt;
		const tNow = this.ctx.currentTime;
		let baseDelay = 0;
		let densityScale = 1;

		if (dt < minGapMs) {
			if (this.ripQueueEnd >= tNow + 0.036) return;
			const targetTime = Math.max(tNow, this.ripQueueEnd) + minGapMs * 0.001;
			baseDelay = Math.min(0.03, targetTime - tNow);
			this.ripQueueEnd = tNow + baseDelay;
			densityScale = 0.74;
		} else {
			this.ripQueueEnd = tNow;
		}
		this.lastRipAt = now;

		const safeCount = Math.max(1, count);
		const v = Math.min(1, 0.25 + mag * 0.5 + safeCount * 0.06) * densityScale;
		const pitchLift = 1 + momentum * 0.26;
		const grainTighten = 1 - momentum * 0.24;
		const wetFactor = wet > 0.1 ? (wet - 0.1) / 0.9 : 0;
		const freqMul = pitchLift * (1 - wetFactor * 0.42);
		const crispScale = 1 - wetFactor * 0.55;
		const compact = densityScale < 1;

		if (s.kind === "snap") {
			// Elastic whip-crack transient + resonant downward pitch thwack
			this.tone({
				f: rnd(480, 640) * pitchLift,
				fTo: 65,
				w: "triangle",
				g: 0.52 * v,
				d: 0.11,
				a: 0.002,
				delay: baseDelay,
				pan,
				budget: RIP_VOICE_BUDGET,
			});
			this.burst({
				noise: "white",
				f: 2400 * freqMul,
				fTo: 650,
				q: 1.8,
				g: 0.36 * v,
				d: 0.034,
				a: 0.001,
				delay: baseDelay,
				pan,
				budget: RIP_VOICE_BUDGET,
			});
			if (!compact) {
				this.burst({
					noise: "crackle",
					f: 3600 * freqMul,
					type: "highpass",
					g: 0.22 * v * crispScale,
					d: 0.02,
					a: 0.001,
					delay: baseDelay + 0.007,
					pan,
					budget: RIP_VOICE_BUDGET,
				});
			}
		} else if (s.kind === "clink") {
			// Multi-partial inharmonic steel ring cluster + metallic rattle
			const n = compact ? 1 : Math.min(3, safeCount);
			const partials = [
				{ ratio: 1, gain: 0.15, dur: 0.22 },
				{ ratio: 1.47, gain: 0.08, dur: 0.14 },
				{ ratio: 2.76, gain: 0.045, dur: 0.085 },
				{ ratio: 3.91, gain: 0.022, dur: 0.045 },
			];
			for (let i = 0; i < n; i++) {
				const f = rnd(2300, 3900) * (1 + momentum * 0.12);
				const dly = baseDelay + i * 0.016;
				const limit = compact ? 2 : partials.length;
				for (let p = 0; p < limit; p++) {
					const part = partials[p];
					this.tone({
						f: f * part.ratio,
						g: part.gain * v,
						d: part.dur * rnd(0.85, 1.2),
						a: 0.001,
						delay: dly,
						pan,
						budget: RIP_VOICE_BUDGET,
					});
				}
			}
			this.burst({
				noise: "crackle",
				f: 5200,
				type: "highpass",
				g: 0.16 * v,
				d: 0.022,
				delay: baseDelay,
				pan,
				budget: RIP_VOICE_BUDGET,
			});
		} else if (s.kind === "crackle") {
			// Paper: crisp high-passed sparse crackle impulse bursts + tight bright bandpass snap
			const n = compact ? 2 : Math.min(4, 1 + safeCount);
			for (let i = 0; i < n; i++) {
				this.burst({
					noise: "crackle",
					type: "highpass",
					f: Math.max(1900, s.freq * 0.8) * freqMul * rnd(0.85, 1.25),
					g: 0.48 * v * (0.45 + 0.55 * crispScale) * rnd(0.75, 1),
					d: clamp(s.grain * rnd(0.35, 0.75) * grainTighten, 0.006, 0.022),
					a: 0.001,
					rate: rnd(0.9, 1.35) * (1 + momentum * 0.15),
					delay: baseDelay + i * rnd(0.003, 0.008),
					pan,
					budget: RIP_VOICE_BUDGET,
				});
			}
			this.burst({
				noise: "white",
				type: "bandpass",
				f: clamp(s.freq * 0.52, 1600, 3200) * freqMul,
				fTo: clamp(s.freq * 0.92, 2400, 5200) * freqMul,
				q: Math.max(2.4, s.q * 2.5),
				g: 0.28 * v * (0.55 + 0.45 * crispScale),
				d: clamp(s.grain * 0.9 * grainTighten, 0.009, 0.024),
				a: 0.001,
				delay: baseDelay,
				pan,
				budget: RIP_VOICE_BUDGET,
			});
		} else if (s.kind === "zip") {
			// Silk: shimmering high-frequency narrowband whistle-zip with harmonic sweep
			const n = compact ? 1 : Math.min(3, 1 + (safeCount >> 1));
			for (let i = 0; i < n; i++) {
				const fStart = s.freq * 0.9 * freqMul * rnd(0.92, 1.08);
				this.burst({
					noise: "white",
					type: "bandpass",
					f: fStart,
					fTo: fStart * rnd(1.38, 1.62),
					q: Math.max(3.2, s.q * 2.4),
					g: 0.36 * v * rnd(0.75, 1),
					d: clamp(s.grain * rnd(0.65, 1.15) * grainTighten, 0.009, 0.032),
					a: 0.002,
					rate: rnd(0.95, 1.25) * (1 + momentum * 0.15),
					delay: baseDelay + i * rnd(0.004, 0.009),
					pan,
					budget: RIP_VOICE_BUDGET,
				});
			}
			this.burst({
				noise: "white",
				type: "highpass",
				f: Math.max(4600, s.freq * 1.55) * freqMul,
				g: 0.15 * v * crispScale,
				d: s.grain * 1.6 * grainTighten,
				a: 0.002,
				delay: baseDelay,
				pan,
				budget: RIP_VOICE_BUDGET,
			});
			this.tone({
				f: s.freq * 1.05 * freqMul,
				fTo: s.freq * 1.52 * freqMul,
				w: "sine",
				g: (compact ? 0.026 : 0.034) * v,
				d: s.grain * 1.45 * grainTighten,
				a: 0.003,
				delay: baseDelay,
				pan,
				budget: RIP_VOICE_BUDGET,
			});
		} else if (s.kind === "heavy") {
			// Denim / burlap / leather: pink fibrous body + staggered tough yarn-snap grains
			const n = compact ? 1 : Math.min(3, 1 + (safeCount >> 1));
			for (let i = 0; i < n; i++) {
				// Tough individual yarn-snap micro-pop
				this.burst({
					noise: "crackle",
					type: "bandpass",
					f: clamp(s.freq * 1.55, 950, 2600) * freqMul * rnd(0.8, 1.25),
					q: 1.8,
					g: 0.34 * v * (0.55 + 0.45 * crispScale),
					d: s.grain * rnd(0.45, 0.85) * grainTighten,
					a: 0.002,
					delay: baseDelay + i * rnd(0.006, 0.014),
					pan,
					budget: RIP_VOICE_BUDGET,
				});
				// Coarse mid-fibrous grit
				this.burst({
					noise: "pink",
					type: "bandpass",
					f: s.freq * freqMul * rnd(0.78, 1.22),
					fTo: s.freq * 0.56 * freqMul,
					q: Math.max(1.1, s.q * 1.4),
					g: 0.5 * v * rnd(0.75, 1),
					d: s.grain * rnd(0.95, 1.75) * grainTighten,
					rate: rnd(0.65, 1.05),
					delay: baseDelay + i * rnd(0.006, 0.015),
					pan,
					budget: RIP_VOICE_BUDGET,
				});
			}
			// Low resonant fibrous chesty body
			this.burst({
				noise: "pink",
				type: "lowpass",
				f: clamp(s.freq * 0.36, 150, 340) * freqMul,
				fTo: 110,
				g: 0.42 * v,
				d: Math.max(0.055, s.grain * 2.5),
				delay: baseDelay,
				pan,
				budget: RIP_VOICE_BUDGET,
			});
		} else {
			// Cotton / linen / velvet ("rip" or "soft"): warm dual-band fibrous tear
			const soft = s.kind === "soft";
			const n = compact ? 1 : Math.min(4, 1 + (safeCount >> 1));
			for (let i = 0; i < n; i++) {
				this.burst({
					noise: "white",
					type: "bandpass",
					f: s.freq * freqMul * rnd(0.75, 1.35),
					fTo: s.freq * freqMul * rnd(0.45, 0.78),
					q: s.q,
					g: (soft ? 0.34 : 0.44) * v * (0.55 + 0.45 * crispScale) * rnd(0.65, 1),
					d: s.grain * rnd(0.75, 1.55) * grainTighten,
					rate: rnd(0.75, 1.25) * (1 + momentum * 0.12),
					delay: baseDelay + i * rnd(0.004, 0.011),
					pan,
					budget: RIP_VOICE_BUDGET,
				});
			}
			// Warm pink fibrous body
			this.burst({
				noise: "pink",
				type: soft ? "lowpass" : "bandpass",
				f: clamp(s.freq * 0.42, 240, 860) * freqMul,
				fTo: clamp(s.freq * 0.25, 150, 520) * freqMul,
				q: 0.9,
				g: (soft ? 0.42 : 0.34) * v,
				d: s.grain * 2.9,
				delay: baseDelay,
				pan,
				budget: RIP_VOICE_BUDGET,
			});
		}

		// Wetness modulation: dampen highs (above) and layer heavy wet low-mid thud + squelch
		if (wetFactor > 0) {
			this.burst({
				noise: "pink",
				type: "lowpass",
				f: 240 + (1 - wetFactor) * 140,
				fTo: 140,
				g: 0.3 * v * wetFactor,
				d: 0.068,
				a: 0.004,
				delay: baseDelay,
				pan,
				budget: RIP_VOICE_BUDGET,
			});
			this.burst({
				noise: "white",
				type: "bandpass",
				f: 440,
				fTo: 1080 - wetFactor * 300,
				q: 4.5,
				g: 0.15 * v * wetFactor,
				d: 0.048,
				a: 0.005,
				delay: baseDelay + 0.004,
				pan,
				budget: RIP_VOICE_BUDGET,
			});
		}
	}

	/**
	 * Continuous pre-tear strain node driven by drag/grab tension (0..1).
	 * Smoothly ramps filter frequency & gain, silences when <= 0.02 or muted,
	 * and disconnects cleanly on suspend/dispose.
	 */
	setTension(level: number, kindOrSound: string | RipSound = "rip", pan?: number) {
		const clamped = clamp(level, 0, 1);
		const kind = typeof kindOrSound === "string" ? kindOrSound : kindOrSound.kind;

		if (!this.ctx || !this.master || !this.noises) return;
		const t = this.ctx.currentTime;

		if (clamped <= 0.02 || this.muted) {
			if (this.tension) {
				this.tension.gain.gain.setTargetAtTime(0, t, 0.04);
				this.tension.oscGain?.gain.setTargetAtTime(0, t, 0.04);
			}
			return;
		}

		if (!this.tension || this.tension.kind !== kind) {
			this.stopTension();
			const bufKind: NoiseKind =
				kind === "crackle"
					? "crackle"
					: kind === "zip" || kind === "snap" || kind === "clink"
						? "white"
						: "pink";
			const src = this.ctx.createBufferSource();
			src.buffer = this.noises[bufKind];
			src.loop = true;
			src.playbackRate.value = kind === "heavy" ? 0.72 : kind === "crackle" ? 1.1 : 0.9;

			const filter = this.ctx.createBiquadFilter();
			filter.type = "bandpass";
			filter.frequency.value = 320;
			filter.Q.value = 6;

			const gain = this.ctx.createGain();
			gain.gain.value = 0;

			const panner = this.createPanner(pan, true);
			src.connect(filter);
			filter.connect(gain);
			if (panner) {
				gain.connect(panner);
				panner.connect(this.master);
			} else {
				gain.connect(this.master);
			}
			src.start(0, Math.random());

			let osc: OscillatorNode | null = null;
			let oscGain: GainNode | null = null;
			if (kind === "snap" || kind === "heavy") {
				osc = this.ctx.createOscillator();
				osc.type = kind === "snap" ? "triangle" : "sine";
				osc.frequency.value = kind === "snap" ? 360 : 150;
				oscGain = this.ctx.createGain();
				oscGain.gain.value = 0;
				osc.connect(oscGain);
				oscGain.connect(filter);
				osc.start(0);
			}

			this.tension = { src, filter, gain, panner, osc, oscGain, kind };
		}

		const node = this.tension;
		let freq = 260 + clamped * 460;
		let q = 7;
		let targetGain = clamped * 0.068;
		let oscFreq = 0;
		let oscTargetGain = 0;

		if (kind === "snap") {
			freq = 360 + clamped * 540;
			q = 8;
			targetGain = clamped * 0.06;
			oscFreq = 320 + clamped * 540;
			oscTargetGain = clamped * 0.032;
		} else if (kind === "heavy") {
			freq = 165 + clamped * 200;
			q = 6.5;
			targetGain = clamped * 0.082;
			oscFreq = 130 + clamped * 115;
			oscTargetGain = clamped * 0.024;
		} else if (kind === "crackle") {
			freq = 1650 + clamped * 2200;
			q = 5;
			targetGain = clamped * 0.052;
		} else if (kind === "zip") {
			freq = 2400 + clamped * 1850;
			q = 7.5;
			targetGain = clamped * 0.044;
		} else if (kind === "clink") {
			freq = 2800 + clamped * 1600;
			q = 10;
			targetGain = clamped * 0.04;
		}

		node.filter.Q.value = q;
		node.filter.frequency.setTargetAtTime(freq, t, 0.06);
		node.gain.gain.setTargetAtTime(targetGain, t, 0.06);
		if (node.osc && node.oscGain && oscFreq > 0) {
			node.osc.frequency.setTargetAtTime(oscFreq, t, 0.06);
			node.oscGain.gain.setTargetAtTime(oscTargetGain, t, 0.06);
		}
		if (node.panner && pan !== undefined) {
			node.panner.pan.setTargetAtTime(clamp(pan, -1, 1), t, 0.05);
		}

		// Pre-snap micro-fibre ticks as tension nears breaking point
		const now = typeof performance !== "undefined" ? performance.now() : Date.now();
		if (clamped > 0.45 && now - this.lastTensionPop > 95) {
			if (Math.random() < clamped * clamped * 0.65) {
				this.lastTensionPop = now;
				if (kind === "clink") {
					this.tone({
						f: rnd(2900, 4100),
						g: 0.025 * clamped,
						d: 0.035,
						a: 0.001,
						pan,
					});
				} else {
					this.burst({
						noise: "crackle",
						f: kind === "crackle" ? rnd(2600, 4400) : rnd(900, 2200),
						q: 3,
						g: 0.055 * clamped,
						d: 0.016,
						a: 0.001,
						pan,
					});
				}
			}
		}
	}

	private stopTension() {
		if (!this.tension) return;
		const node = this.tension;
		this.tension = null;
		try {
			node.src.stop();
		} catch {
			/* ignore already-stopped */
		}
		node.src.disconnect();
		node.filter.disconnect();
		node.gain.disconnect();
		node.panner?.disconnect();
		if (node.osc) {
			try {
				node.osc.stop();
			} catch {
				/* ignore */
			}
			node.osc.disconnect();
		}
		node.oscGain?.disconnect();
	}

	/** Backwards-compatible discrete pre-tear creak helper. */
	creak(pan?: number) {
		this.burst({
			noise: "pink",
			f: rnd(240, 390),
			fTo: rnd(310, 490),
			q: 10,
			g: 0.07,
			d: 0.08,
			pan,
		});
	}

	/**
	 * Crisp metallic scissor shear slide + steel blade-close click.
	 * Accepts either `snip(pan?)` or `snip(sound, panOrOpts?)`.
	 */
	snip(panOrSound?: number | RipSound, opts?: number | SnipOptions) {
		let sound: RipSound | undefined;
		let pan: number | undefined;
		let tapSnip = false;
		let speed = 0.7;

		if (typeof panOrSound === "number") {
			pan = panOrSound;
		} else if (isRipSound(panOrSound)) {
			sound = panOrSound;
			if (typeof opts === "number") {
				pan = opts;
			} else if (opts) {
				pan = opts.pan;
				tapSnip = opts.tapSnip ?? false;
				speed = clamp(opts.speed ?? 0.7, 0.2, 1.5);
			}
		}

		// Stage 1: steel-on-steel sliding shear scrape
		this.burst({
			noise: "white",
			type: "bandpass",
			f: 4400 + speed * 600,
			fTo: 7200,
			q: 3.2,
			g: 0.17,
			d: 0.032,
			a: 0.002,
			pan,
		});
		// Subtle inharmonic steel edge ring (quiet metallic resonance, not a sine beep)
		this.tone({ f: 3420, g: 0.022, d: 0.022, a: 0.001, pan });
		this.tone({ f: 5180, g: 0.015, d: 0.018, a: 0.001, pan });

		// Stage 2: fabric bite shaped by material (if provided)
		const biteFreq = sound ? clamp(sound.freq * 1.1, 700, 4800) : 2400;
		const biteNoise: NoiseKind =
			sound?.kind === "crackle" || sound?.kind === "heavy" || !sound ? "crackle" : "white";
		this.burst({
			noise: biteNoise,
			type: "bandpass",
			f: biteFreq,
			fTo: biteFreq * 0.68,
			q: sound ? Math.max(1.2, sound.q) : 1.6,
			g: 0.16,
			d: 0.028,
			a: 0.002,
			delay: 0.012,
			pan,
		});

		// Stage 3: crisp mechanical steel blade-close click
		const closeDelay = tapSnip ? 0.022 : 0.03;
		this.burst({
			noise: "crackle",
			type: "highpass",
			f: 5400,
			g: tapSnip ? 0.19 : 0.14,
			d: 0.015,
			a: 0.001,
			delay: closeDelay,
			pan,
		});
		this.burst({
			noise: "white",
			type: "bandpass",
			f: 1850,
			fTo: 1120,
			q: 4.5,
			g: 0.08,
			d: 0.018,
			a: 0.001,
			delay: closeDelay,
			pan,
		});
	}

	/**
	 * Fabric-aware swift blade air + cut whoosh.
	 * Backwards-compatible with `slash(v: number)` as well as `slash(sound?, pan?)`
	 * and `slash(v, sound, pan)`.
	 */
	slash(vOrSound?: number | RipSound, soundOrPan?: number | RipSound, panArg?: number) {
		let v = 0.65;
		let sound: RipSound | undefined;
		let pan = panArg;

		if (typeof vOrSound === "number") {
			v = clamp(vOrSound, 0.1, 1.5);
			if (isRipSound(soundOrPan)) {
				sound = soundOrPan;
			} else if (typeof soundOrPan === "number") {
				pan = soundOrPan;
			}
		} else if (isRipSound(vOrSound)) {
			sound = vOrSound;
			if (typeof soundOrPan === "number") pan = soundOrPan;
		}

		// Swift air whoosh
		this.burst({
			noise: "pink",
			type: "bandpass",
			f: 440 + v * 620,
			fTo: 1500 + v * 1700,
			q: 1.0,
			g: 0.14 + v * 0.24,
			d: 0.135,
			a: 0.016,
			pan,
		});
		// Razor air-edge hiss
		this.burst({
			noise: "white",
			type: "highpass",
			f: 3400 + v * 1800,
			fTo: 1900,
			g: 0.07 + v * 0.11,
			d: 0.08,
			a: 0.004,
			pan,
		});

		if (sound) {
			if (sound.kind === "clink") {
				this.burst({
					noise: "crackle",
					type: "bandpass",
					f: 4400,
					q: 5.5,
					g: 0.14 * v,
					d: 0.045,
					delay: 0.01,
					pan,
				});
				this.tone({ f: 3600, fTo: 2900, g: 0.04 * v, d: 0.07, delay: 0.01, pan });
			} else {
				this.burst({
					noise: sound.kind === "crackle" || sound.kind === "heavy" ? "crackle" : "white",
					type: "bandpass",
					f: clamp(sound.freq * 1.15, 600, 5600),
					fTo: clamp(sound.freq * 0.72, 400, 4000),
					q: Math.max(1.2, sound.q),
					g: 0.14 + v * 0.14,
					d: 0.05,
					a: 0.003,
					delay: 0.012,
					pan,
				});
			}
		} else {
			this.tone({ f: 5000, fTo: 2400, g: 0.024 + v * 0.024, d: 0.08, pan });
		}
	}

	/** Satisfying soft flutter / release accent when a cloth piece separates. */
	detach(mass = 1, pan?: number) {
		const m = clamp(mass, 0.3, 3);
		const invSqrt = 1 / Math.sqrt(m);
		this.burst({
			noise: "pink",
			type: "lowpass",
			f: 540 * invSqrt,
			fTo: 180 * invSqrt,
			g: 0.24,
			d: 0.12 + m * 0.028,
			a: 0.008,
			pan,
		});
		this.burst({
			noise: "white",
			type: "bandpass",
			f: 1850 * invSqrt,
			fTo: 920 * invSqrt,
			q: 1.5,
			g: 0.11,
			d: 0.055,
			a: 0.003,
			pan,
		});
		this.tone({
			f: 330 * m ** -0.25,
			fTo: 480 * m ** -0.25,
			w: "sine",
			g: 0.07,
			d: 0.095,
			a: 0.004,
			delay: 0.012,
			pan,
		});
	}

	/** Filtered bubbly splash when water strikes the cloth. */
	splash(pan?: number, intensity = 0.75) {
		const v = clamp(intensity, 0.15, 1);
		this.burst({
			noise: "white",
			type: "bandpass",
			f: rnd(650, 950),
			fTo: rnd(1450, 2150),
			q: 5.5,
			g: 0.18 * v,
			d: 0.058,
			a: 0.004,
			pan,
		});
		this.burst({
			noise: "pink",
			type: "lowpass",
			f: 440,
			fTo: 210,
			g: 0.16 * v,
			d: 0.072,
			a: 0.004,
			pan,
		});
		for (let i = 0; i < 2; i++) {
			const f = rnd(720, 1080);
			this.tone({
				f,
				fTo: f * rnd(1.55, 1.9),
				w: "sine",
				g: 0.042 * v,
				d: 0.034,
				a: 0.002,
				delay: 0.008 + i * rnd(0.018, 0.032),
				pan,
			});
		}
	}

	/** Subtle resonant water droplet bloop. */
	drip(pan?: number) {
		const f = rnd(880, 1180);
		this.tone({
			f,
			fTo: f * rnd(1.5, 1.75),
			w: "sine",
			g: 0.04,
			d: 0.038,
			a: 0.002,
			pan,
		});
		this.burst({
			noise: "white",
			type: "bandpass",
			f: 3200,
			q: 4,
			g: 0.02,
			d: 0.012,
			a: 0.001,
			pan,
		});
	}

	/** Piezo flint spark click + butane torch whoosh. */
	torchStrike(pan?: number) {
		// Piezo spark click
		this.burst({
			noise: "crackle",
			type: "highpass",
			f: 4200,
			g: 0.28,
			d: 0.016,
			a: 0.001,
			pan,
		});
		this.tone({
			f: 2900,
			fTo: 1200,
			w: "triangle",
			g: 0.075,
			d: 0.014,
			a: 0.001,
			pan,
		});
		// Butane ignition whoosh
		this.burst({
			noise: "pink",
			type: "bandpass",
			f: 680,
			fTo: 1850,
			q: 1.1,
			g: 0.26,
			d: 0.14,
			a: 0.016,
			delay: 0.018,
			pan,
		});
		this.burst({
			noise: "white",
			type: "highpass",
			f: 2600,
			g: 0.1,
			d: 0.12,
			a: 0.015,
			delay: 0.02,
			pan,
		});
	}

	/** Soft organic cloth fire catch (warm whump + subtle ember pops). */
	ignite(pan?: number) {
		this.burst({
			noise: "pink",
			f: 980,
			fTo: 220,
			type: "lowpass",
			g: 0.36,
			d: 0.28,
			a: 0.026,
			pan,
		});
		for (let i = 0; i < 2; i++) {
			this.burst({
				noise: "crackle",
				type: "highpass",
				f: rnd(1800, 3800),
				g: 0.14,
				d: 0.032,
				a: 0.002,
				delay: 0.03 + i * 0.045,
				pan,
			});
		}
	}

	thud(v: number, pan?: number) {
		this.tone({ f: 95, fTo: 48, g: 0.3 * v, d: 0.16, pan });
		this.burst({ noise: "pink", f: 260, type: "lowpass", g: 0.22 * v, d: 0.09, pan });
	}

	pin(pan?: number) {
		this.tone({ f: 220, fTo: 150, g: 0.22, d: 0.06, pan });
		this.burst({ noise: "crackle", f: 2400, type: "highpass", g: 0.12, d: 0.02, pan });
	}

	sew(pan?: number) {
		this.tone({ f: rnd(1700, 2100), w: "triangle", g: 0.07, d: 0.03, pan });
		this.burst({ noise: "white", f: 3000, q: 4, g: 0.06, d: 0.05, delay: 0.01, pan });
	}

	hiss(pan?: number) {
		this.burst({ noise: "white", f: 6500, type: "highpass", g: 0.2, d: 0.35, a: 0.02, pan });
	}

	fuse(pan?: number) {
		for (let i = 0; i < 8; i++)
			this.burst({
				noise: "crackle",
				f: rnd(4000, 7000),
				type: "highpass",
				g: 0.12,
				d: 0.045,
				delay: i * 0.08,
				pan,
			});
	}

	boom(pan?: number) {
		this.tone({ f: 130, fTo: 30, g: 1, d: 0.6, a: 0.002, pan });
		this.burst({ noise: "pink", f: 900, fTo: 90, type: "lowpass", g: 0.9, d: 0.5, a: 0.002, pan });
		this.burst({ noise: "white", f: 3500, type: "highpass", g: 0.4, d: 0.08, pan });
		for (let i = 0; i < 5; i++)
			this.burst({
				noise: "crackle",
				f: rnd(1500, 5000),
				type: "highpass",
				g: 0.12,
				d: 0.04,
				delay: 0.1 + i * rnd(0.03, 0.09),
				pan,
			});
	}

	// ── continuous ──────────────────────────────────────────────

	/** 0..1 how much is burning. Layers warm pink roar + organic crackle bursts. */
	setFire(level: number) {
		this.fireLevel = clamp(level, 0, 1);
		this.setLoop(
			"fire",
			Math.min(0.32, this.fireLevel * 0.4),
			"bandpass",
			500 + this.fireLevel * 320,
			0.6,
			0.6,
			"pink",
		);
		if (this.fireLevel > 0.01) {
			if (this.ctx && !this.fireTimer) this.scheduleFireCrackle();
		} else {
			this.clearFireTimer();
		}
	}

	private clearFireTimer() {
		if (this.fireTimer) {
			clearTimeout(this.fireTimer);
			this.fireTimer = null;
		}
	}

	private scheduleFireCrackle() {
		this.clearFireTimer();
		if (!this.ctx || this.fireLevel <= 0.01) return;
		const delayMs = Math.round(rnd(75, 220) / (0.65 + this.fireLevel * 1.35));
		this.fireTimer = setTimeout(() => {
			this.fireTimer = null;
			if (!this.ctx || this.fireLevel <= 0.01) return;
			if (!this.muted && this.ctx.state === "running") {
				const n = 1 + Math.round(this.fireLevel * 2.5);
				for (let i = 0; i < n; i++) {
					this.burst({
						noise: "crackle",
						type: "highpass",
						f: rnd(1500, 5400),
						g: rnd(0.035, 0.14) * (0.5 + 0.5 * this.fireLevel),
						d: rnd(0.012, 0.038),
						a: 0.001,
						delay: rnd(0, 0.07),
						pan: rnd(-0.35, 0.35),
					});
				}
			}
			this.scheduleFireCrackle();
		}, delayMs);
	}

	setWind(level: number) {
		this.setLoop(
			"wind",
			Math.min(0.16, level * 0.05),
			"lowpass",
			250 + level * 110,
			0.4,
			0.5,
			"pink",
		);
	}
	setSpray(on: boolean) {
		this.setLoop("spray", on ? 0.095 : 0, "bandpass", 2900, 0.7, 1, "white");
	}
	setBlower(on: boolean) {
		this.setLoop("blower", on ? 0.16 : 0, "bandpass", 320, 0.5, 0.7, "pink");
	}
	setTorch(on: boolean) {
		this.setLoop("torch", on ? 0.07 : 0, "bandpass", 1500, 0.8, 1.3, "white");
	}

	// ── interface ───────────────────────────────────────────────

	/** Crisp, warm tactile micro-click for UI buttons. */
	tap() {
		this.burst({ noise: "white", f: 2200, q: 2.2, g: 0.08, d: 0.014, a: 0.001 });
		this.tone({ f: 380, fTo: 230, w: "sine", g: 0.065, d: 0.024, a: 0.001 });
	}

	/** Subtle rising/falling tactile click for switches and tabs. */
	toggle(on = true) {
		this.burst({
			noise: "crackle",
			f: on ? 2800 : 1900,
			q: 2.0,
			g: 0.065,
			d: 0.012,
			a: 0.001,
		});
		this.tone({
			f: on ? 320 : 460,
			fTo: on ? 520 : 280,
			w: "sine",
			g: 0.06,
			d: 0.03,
			a: 0.002,
		});
	}

	swish() {
		this.burst({ noise: "pink", f: 900, fTo: 2600, q: 0.8, g: 0.08, d: 0.16, a: 0.04 });
	}
	star(i: number) {
		const f = [784, 988, 1319][i] ?? 1319;
		this.tone({ f, g: 0.22, d: 0.5 });
		this.tone({ f: f * 2, g: 0.08, d: 0.3 });
		this.tone({ f: f * 3.01, g: 0.03, d: 0.18 });
	}
	win() {
		[523, 659, 784, 1047].forEach((f, i) => {
			this.tone({ f, w: "triangle", g: 0.16, d: 0.5, delay: i * 0.09 });
			this.tone({ f: f * 2, g: 0.05, d: 0.3, delay: i * 0.09 });
		});
	}
	fail() {
		this.tone({ f: 330, fTo: 262, w: "triangle", g: 0.16, d: 0.3 });
		this.tone({ f: 247, fTo: 175, w: "triangle", g: 0.16, d: 0.5, delay: 0.22 });
	}

	// ── ambience ────────────────────────────────────────────────

	setAmbience(env: EnvId | null) {
		if (this.env === env) return;
		this.env = env;
		this.note = 0;
		this.nextNote = this.ctx?.currentTime ?? 0;
		if (this.ctx) this.startAmbience();
	}

	private startAmbience() {
		if (this.ambTimer) clearInterval(this.ambTimer);
		this.ambTimer = null;
		const env = this.env;
		this.setLoop(
			"room",
			this.ambience ? (env === "forge" ? 0.025 : env ? 0.008 : 0) : 0,
			"lowpass",
			env === "forge" ? 180 : 320,
			0.3,
			0.4,
			"pink",
		);
		if (!env) return;
		this.ambTimer = setInterval(() => {
			if (this.muted || !this.ctx || this.ctx.state !== "running") return;
			if (this.music && this.ctx.currentTime >= this.nextNote) {
				const score = SCORES[env];
				const step = this.note++ % score.phrase.length;
				const semitone = score.phrase[step];
				if (semitone !== null) {
					const f = score.root * 2 ** (semitone / 12);
					this.tone({ f, g: 0.04, d: score.beat * 1.4, a: 0.22, music: true });
					this.tone({ f: f * 2, g: 0.006, d: score.beat, a: 0.3, music: true });
				}
				if (step % 4 === 0) {
					const bass = (score.root / 2) * (step === 8 ? 1.5 : 1);
					this.tone({ f: bass, g: 0.018, d: score.beat * 2, a: 0.45, music: true });
				}
				this.nextNote = this.ctx.currentTime + score.beat;
			}
			if (!this.ambience) return;
			const r = Math.random();
			if (env === "backyard" && r < 0.09) {
				// a bird: a few quick downward chirps
				const base = rnd(2600, 4600);
				const n = 2 + ((Math.random() * 4) | 0);
				const pan = rnd(-0.6, 0.6);
				for (let i = 0; i < n; i++)
					this.tone({
						f: base * rnd(0.95, 1.2),
						fTo: base * rnd(0.6, 0.8),
						g: 0.028,
						d: rnd(0.05, 0.1),
						delay: i * rnd(0.09, 0.14),
						pan,
					});
			} else if (env === "dojo" && r < 0.06) {
				// wind chime, pentatonic
				const notes = [1047, 1175, 1319, 1568, 1760, 2093];
				const n = 1 + ((Math.random() * 3) | 0);
				const pan = rnd(-0.5, 0.5);
				for (let i = 0; i < n; i++) {
					const f = notes[(Math.random() * notes.length) | 0];
					this.tone({ f, g: 0.035, d: 1.6, delay: i * rnd(0.12, 0.4), pan });
					this.tone({ f: f * 2.76, g: 0.01, d: 0.6, delay: i * rnd(0.12, 0.4), pan });
				}
			} else if (env === "forge" && r < 0.05) {
				// someone at an anvil, far off
				const pan = rnd(-0.45, 0.45);
				for (let i = 0; i < 2; i++) {
					this.tone({ f: 2100, g: 0.02, d: 0.25, delay: i * 0.38, pan });
					this.tone({ f: 3270, g: 0.012, d: 0.18, delay: i * 0.38, pan });
				}
			} else if (env === "theatre" && r < 0.025) {
				// old boards settling
				this.burst({
					noise: "pink",
					f: rnd(180, 300),
					q: 14,
					g: 0.03,
					d: 0.18,
					pan: rnd(-0.5, 0.5),
				});
			}
		}, 260);
	}
}

export const audio = new AudioEngine();

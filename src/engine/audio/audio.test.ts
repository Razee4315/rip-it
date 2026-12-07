import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { haptic, resetHaptics } from "../../lib/haptics";
import { AudioEngine } from "./audio";

const param = () => ({
	value: 0,
	setTargetAtTime: vi.fn(),
	setValueAtTime: vi.fn(),
	exponentialRampToValueAtTime: vi.fn(),
});

const node = () => ({
	connect: vi.fn().mockReturnThis(),
	disconnect: vi.fn(),
	start: vi.fn(),
	stop: vi.fn(),
	type: "bandpass" as string,
	loop: false,
	buffer: null as { data: Float32Array; getChannelData: () => Float32Array } | null,
	gain: param(),
	frequency: param(),
	Q: param(),
	playbackRate: param(),
	pan: param(),
	onended: null as (() => void) | null,
});

type MockNode = ReturnType<typeof node>;

class Context {
	state = "running";
	currentTime = 0;
	sampleRate = 100;
	destination = {};
	gains: MockNode[] = [];
	sources: MockNode[] = [];
	tones: MockNode[] = [];
	filters: MockNode[] = [];
	panners: MockNode[] = [];
	buffers: { data: Float32Array; getChannelData: () => Float32Array }[] = [];

	createGain() {
		const n = node();
		this.gains.push(n);
		return n;
	}
	createOscillator() {
		const n = node();
		this.tones.push(n);
		return n;
	}
	createBufferSource() {
		const n = node();
		this.sources.push(n);
		return n;
	}
	createBiquadFilter() {
		const n = node();
		this.filters.push(n);
		return n;
	}
	createStereoPanner?: () => MockNode = () => {
		const n = node();
		this.panners.push(n);
		return n;
	};
	createDynamicsCompressor = () => ({
		...node(),
		threshold: param(),
		ratio: param(),
		attack: param(),
		release: param(),
	});
	createBuffer(_channels: number, length: number) {
		const data = new Float32Array(length);
		const buf = { data, getChannelData: () => data };
		this.buffers.push(buf);
		return buf;
	}
	resume = vi.fn(async () => {
		this.state = "running";
	});
	suspend = vi.fn(async () => {
		this.state = "suspended";
	});
	close = vi.fn(async () => {
		this.state = "closed";
	});
}

describe("audio preferences and lifetime", () => {
	let engine: AudioEngine;
	let ctx: Context;
	beforeEach(() => {
		vi.useFakeTimers();
		ctx = new Context();
		vi.stubGlobal("window", {
			AudioContext: vi.fn(() => ctx),
		});
		engine = new AudioEngine();
		engine.setAmbience("backyard");
	});
	afterEach(() => {
		engine.dispose();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});
	it("honors saved volume and mute before the first gesture", () => {
		engine.configure({ sound: false, volume: 0.5, ambience: false, music: false });
		engine.wake();
		expect(ctx.gains[0].gain.value).toBe(0);
		engine.configure({ sound: true, volume: 0.5, ambience: false, music: false });
		expect(ctx.gains[0].gain.setTargetAtTime).toHaveBeenLastCalledWith(0.35, 0, 0.05);
	});
	it("music works independently of ambience and fades out when disabled", () => {
		engine.configure({ sound: true, volume: 0.8, ambience: false, music: true });
		engine.wake();
		vi.advanceTimersByTime(260);
		expect(ctx.tones).toHaveLength(3);
		engine.configure({ sound: true, volume: 0.8, ambience: false, music: false });
		expect(ctx.gains[1].gain.setTargetAtTime).toHaveBeenLastCalledWith(0, 0, 0.15);
		ctx.currentTime = 5;
		vi.advanceTimersByTime(3000);
		expect(ctx.tones).toHaveLength(3);
	});
	it("suspends background audio and releases completed effects and timers", async () => {
		engine.wake();
		engine.tap();
		const tone = ctx.tones[0];
		tone.onended?.();
		expect(tone.disconnect).toHaveBeenCalledOnce();
		engine.suspend();
		expect(ctx.state).toBe("suspended");
		engine.resume();
		expect(ctx.resume).toHaveBeenCalledOnce();
		engine.dispose();
		expect(ctx.close).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
		for (const src of ctx.sources) expect(src.stop).toHaveBeenCalled();
	});
});

describe("multi-texture noise bank, stereo panning and rip synthesis", () => {
	let engine: AudioEngine;
	let ctx: Context;
	let perfNow = 1000;

	beforeEach(() => {
		perfNow = 1000;
		vi.useFakeTimers();
		ctx = new Context();
		vi.stubGlobal("window", { AudioContext: vi.fn(() => ctx) });
		vi.stubGlobal("performance", { now: () => perfNow });
		engine = new AudioEngine();
		engine.wake();
	});

	afterEach(() => {
		engine.dispose();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("builds white, pink, and crackle noise buffers on init", () => {
		expect(ctx.buffers).toHaveLength(3);
		const [white, pink, crackle] = ctx.buffers;
		expect(white.data).toHaveLength(200);
		expect(pink.data).toHaveLength(200);
		expect(crackle.data).toHaveLength(200);
		// Every buffer stays within [-1, 1] and is non-zero
		for (const buf of [white, pink, crackle]) {
			let peak = 0;
			for (const s of buf.data) {
				expect(Math.abs(s)).toBeLessThanOrEqual(1);
				if (Math.abs(s) > peak) peak = Math.abs(s);
			}
			expect(peak).toBeGreaterThan(0);
		}
		// Crackle is sparse (most samples are tiny background grit)
		const quietSamples = Array.from(crackle.data).filter((v) => Math.abs(v) < 0.05).length;
		expect(quietSamples).toBeGreaterThan(140);
	});

	it("synthesises all 6 fabric rip kinds with distinct noise textures and nodes", () => {
		const [whiteBuf, pinkBuf, crackleBuf] = ctx.buffers;

		// 1. Paper ("crackle") -> crackle highpass + white bandpass snap
		let s0 = ctx.sources.length;
		engine.rip({ freq: 3800, q: 0.7, grain: 0.02, kind: "crackle" }, 0.7, 2);
		const paperSources = ctx.sources.slice(s0);
		expect(paperSources.some((s) => s.buffer === crackleBuf)).toBe(true);
		expect(paperSources.some((s) => s.buffer === whiteBuf)).toBe(true);
		expect(paperSources.some((s) => s.buffer === pinkBuf)).toBe(false);

		// 2. Silk ("zip") -> upward-sweeping white bandpass + highpass + harmonic whistle tone
		perfNow += 30;
		s0 = ctx.sources.length;
		const t0 = ctx.tones.length;
		engine.rip({ freq: 3200, q: 1.2, grain: 0.022, kind: "zip" }, 0.7, 2);
		expect(ctx.sources.slice(s0).every((s) => s.buffer === whiteBuf)).toBe(true);
		expect(ctx.tones.length).toBeGreaterThan(t0);

		// 3. Heavy (denim/burlap/leather) -> pink fibrous body + crackle yarn snaps
		perfNow += 30;
		s0 = ctx.sources.length;
		engine.rip({ freq: 780, q: 0.8, grain: 0.045, kind: "heavy" }, 0.8, 2);
		const heavySources = ctx.sources.slice(s0);
		expect(heavySources.some((s) => s.buffer === pinkBuf)).toBe(true);
		expect(heavySources.some((s) => s.buffer === crackleBuf)).toBe(true);

		// 4. Classic ("rip") -> dual-band white crispness + pink warm body
		perfNow += 30;
		s0 = ctx.sources.length;
		engine.rip({ freq: 1500, q: 0.9, grain: 0.03, kind: "rip" }, 0.6, 2);
		const ripSources = ctx.sources.slice(s0);
		expect(ripSources.some((s) => s.buffer === whiteBuf)).toBe(true);
		expect(ripSources.some((s) => s.buffer === pinkBuf)).toBe(true);

		// 5. Latex ("snap") -> downward pitch triangle thwack + whip-crack burst
		perfNow += 30;
		const snapTone0 = ctx.tones.length;
		engine.rip({ freq: 900, q: 2, grain: 0.05, kind: "snap" }, 0.8, 1);
		expect(ctx.tones.length).toBeGreaterThan(snapTone0);
		expect(ctx.tones[snapTone0].type).toBe("triangle");
		expect(ctx.tones[snapTone0].frequency.exponentialRampToValueAtTime).toHaveBeenCalled();

		// 6. Chainmail ("clink") -> multi-partial inharmonic metallic rings
		perfNow += 30;
		const clinkTone0 = ctx.tones.length;
		engine.rip({ freq: 3400, q: 6, grain: 0.09, kind: "clink" }, 0.7, 2);
		expect(ctx.tones.length - clinkTone0).toBeGreaterThanOrEqual(4);
	});

	it("modulates pitch with streak and dampens highs + adds wet thud when wet > 0.1", () => {
		const linen = { freq: 1800, q: 0.9, grain: 0.028, kind: "rip" };
		vi.spyOn(Math, "random").mockReturnValue(0.5);

		const fStartDry = ctx.filters.length;
		engine.rip(linen, 0.7, 1, { streak: 0, wet: 0 });
		const dryFilters = ctx.filters.slice(fStartDry);
		const dryPeakFreq = Math.max(
			...dryFilters.map((f) => (f.frequency.setValueAtTime.mock.calls[0]?.[0] as number) ?? 0),
		);

		perfNow += 30;
		const fStartWet = ctx.filters.length;
		engine.rip(linen, 0.7, 1, { streak: 0, wet: 0.95 });
		const wetFilters = ctx.filters.slice(fStartWet);
		const wetPeakFreq = Math.max(
			...wetFilters.map((f) => (f.frequency.setValueAtTime.mock.calls[0]?.[0] as number) ?? 0),
		);
		// Wet dampens highs and adds extra lowpass thud + squelch layers
		expect(wetPeakFreq).toBeLessThan(dryPeakFreq);
		expect(wetFilters.length).toBeGreaterThan(dryFilters.length);
		expect(wetFilters.some((f) => f.type === "lowpass")).toBe(true);

		perfNow += 30;
		const fStartFast = ctx.filters.length;
		engine.rip(linen, 0.7, 1, { streak: 10, wet: 0 });
		const fastFilters = ctx.filters.slice(fStartFast);
		const fastPeakFreq = Math.max(
			...fastFilters.map((f) => (f.frequency.setValueAtTime.mock.calls[0]?.[0] as number) ?? 0),
		);
		vi.restoreAllMocks();
		expect(fastPeakFreq).toBeGreaterThan(dryPeakFreq);
	});

	it("supports stereo panning with node cleanup and degrades cleanly without createStereoPanner", () => {
		const s0 = ctx.sources.length;
		const p0 = ctx.panners.length;
		engine.rip({ freq: 1500, q: 0.9, grain: 0.03, kind: "rip" }, 0.6, 1, { pan: 1.8 });
		expect(ctx.panners.length).toBeGreaterThan(p0);
		// Pan value clamped to [-1, 1]
		expect(ctx.panners[p0].pan.value).toBe(1);

		// Triggering onended disconnects every transient node including panner
		for (const src of ctx.sources.slice(s0)) src.onended?.();
		for (const p of ctx.panners.slice(p0)) expect(p.disconnect).toHaveBeenCalledOnce();

		// Minimal context without createStereoPanner falls back to mono cleanly
		engine.dispose();
		ctx = new Context();
		ctx.createStereoPanner = undefined;
		vi.stubGlobal("window", { AudioContext: vi.fn(() => ctx) });
		engine = new AudioEngine();
		engine.wake();
		expect(() => {
			engine.rip({ freq: 1500, q: 0.9, grain: 0.03, kind: "rip" }, 0.6, 1, { pan: -0.6 });
			engine.setTension(0.5, "rip", 0.4);
			engine.detach(1, -0.5);
		}).not.toThrow();
	});

	it("rate-limits rapid rips smoothly and enforces polyphony cap", () => {
		const cloth = { freq: 1500, q: 0.9, grain: 0.03, kind: "rip" };
		const s0 = ctx.sources.length;
		// Fire many rapid rips within the same millisecond without advancing timers
		for (let i = 0; i < 30; i++) {
			engine.rip(cloth, 0.9, 4, { streak: i });
		}
		const created = ctx.sources.length - s0;
		expect(created).toBeGreaterThan(2);
		expect(created).toBeLessThanOrEqual(36);
	});
});

describe("continuous tension, tool SFX, fire crackle, and UI clicks", () => {
	let engine: AudioEngine;
	let ctx: Context;

	beforeEach(() => {
		vi.useFakeTimers();
		ctx = new Context();
		vi.stubGlobal("window", { AudioContext: vi.fn(() => ctx) });
		engine = new AudioEngine();
		engine.wake();
	});

	afterEach(() => {
		engine.dispose();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("drives continuous setTension smoothly, silences below 0.02, and disconnects on suspend", () => {
		const s0 = ctx.sources.length;
		engine.setTension(0.01, "rip");
		expect(ctx.sources.length).toBe(s0);

		// Latex ("snap") tension creates a loop + stretch oscillator
		const t0 = ctx.tones.length;
		engine.setTension(0.65, "snap", -0.35);
		expect(ctx.sources.length).toBeGreaterThan(s0);
		expect(ctx.tones.length).toBeGreaterThan(t0);
		const tensionSrc = ctx.sources[s0];
		const tensionOsc = ctx.tones[t0];
		expect(tensionSrc.loop).toBe(true);

		// Raising tension updates frequency smoothly
		engine.setTension(0.95, "snap", 0.25);
		expect(tensionOsc.frequency.setTargetAtTime).toHaveBeenCalled();

		// Dropping below 0.02 ramps gain to 0
		engine.setTension(0.0, "snap");
		const tensionGain = ctx.gains.find((g) =>
			g.gain.setTargetAtTime.mock.calls.some((call) => call[0] === 0),
		);
		expect(tensionGain).toBeDefined();

		// Suspend stops and disconnects the tension nodes cleanly
		engine.suspend();
		expect(tensionSrc.stop).toHaveBeenCalled();
		expect(tensionSrc.disconnect).toHaveBeenCalled();
		expect(tensionOsc.stop).toHaveBeenCalled();
		expect(tensionOsc.disconnect).toHaveBeenCalled();

		// Backwards-compatible creak() still works after resume
		engine.resume();
		const sBeforeCreak = ctx.sources.length;
		engine.creak(0.2);
		expect(ctx.sources.length).toBeGreaterThan(sBeforeCreak);
	});

	it("synthesises detach, splash, drip, torchStrike, ignite, snip, slash, and toggle with full cleanup", () => {
		const s0 = ctx.sources.length;
		const t0 = ctx.tones.length;
		const p0 = ctx.panners.length;

		engine.detach(1.2, -0.4);
		engine.splash(0.3);
		engine.drip(-0.2);
		engine.torchStrike(0.5);
		engine.ignite(-0.1);
		engine.snip(0.25);
		engine.slash(0.8);
		engine.slash({ freq: 3200, q: 1.2, grain: 0.022, kind: "zip" }, -0.3);
		engine.toggle(true);
		engine.toggle(false);

		const newSources = ctx.sources.slice(s0);
		const newTones = ctx.tones.slice(t0);
		const newPanners = ctx.panners.slice(p0);
		expect(newSources.length).toBeGreaterThanOrEqual(16);
		expect(newTones.length).toBeGreaterThanOrEqual(10);
		expect(newPanners.length).toBeGreaterThan(0);

		// Every transient source and tone disconnects cleanly on ended
		for (const s of newSources) s.onended?.();
		for (const t of newTones) t.onended?.();
		for (const s of newSources) expect(s.disconnect).toHaveBeenCalledOnce();
		for (const t of newTones) expect(t.disconnect).toHaveBeenCalledOnce();
		for (const p of newPanners) expect(p.disconnect).toHaveBeenCalledOnce();
	});

	it("layers organic crackle bursts into continuous fire loop and cleans up timer", () => {
		const [, pinkBuf, crackleBuf] = ctx.buffers;
		const s0 = ctx.sources.length;
		engine.setFire(0.8);
		// Continuous fire body uses pink noise
		expect(ctx.sources[s0].buffer).toBe(pinkBuf);

		// Advancing timers triggers organic crackle bursts even with env === null
		vi.advanceTimersByTime(500);
		const crackles = ctx.sources.slice(s0 + 1).filter((s) => s.buffer === crackleBuf);
		expect(crackles.length).toBeGreaterThan(0);

		// Turning fire off clears the crackle timer
		engine.setFire(0);
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe("haptics priority dispatcher", () => {
	let vibrateMock: ReturnType<typeof vi.fn>;
	let now = 1000;

	beforeEach(() => {
		now = 1000;
		resetHaptics();
		vibrateMock = vi.fn(() => true);
		vi.stubGlobal("navigator", { vibrate: vibrateMock });
		vi.stubGlobal("performance", { now: () => now });
	});

	afterEach(() => {
		resetHaptics();
		vi.unstubAllGlobals();
	});

	it("preserves backwards compatibility and throttles rapid low-priority ticks", () => {
		expect(haptic(6)).toBe(true);
		expect(vibrateMock).toHaveBeenCalledWith(6);

		now += 15;
		expect(haptic(6)).toBe(false);
		expect(vibrateMock).toHaveBeenCalledTimes(1);

		now += 35;
		expect(haptic(6)).toBe(true);
		expect(vibrateMock).toHaveBeenCalledTimes(2);
	});

	it("lets higher-priority haptics override low ticks and protects active bursts", () => {
		expect(haptic(5, "low")).toBe(true);

		// High-priority detach/boom immediately overrides low tick
		now += 10;
		expect(haptic([12, 24, 16], "high")).toBe(true);
		expect(vibrateMock).toHaveBeenLastCalledWith([12, 24, 16]);

		// Low-priority tear tick during the active 52ms high pattern is suppressed
		now += 25;
		expect(haptic(5, "low")).toBe(false);
		expect(vibrateMock).toHaveBeenCalledTimes(2);

		// After the high burst finishes and cooldown elapses, low ticks resume
		now += 40;
		expect(haptic(5, "low")).toBe(true);
		expect(vibrateMock).toHaveBeenCalledTimes(3);
	});

	it("no-ops cleanly when Vibration API is absent", () => {
		vi.stubGlobal("navigator", {});
		expect(haptic(10, "high")).toBe(false);
	});
});

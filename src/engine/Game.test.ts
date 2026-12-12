import { LEVELS, levelById } from "@/game/levels";
import { DEFAULT_SANDBOX, sandboxLevel, titleLevel } from "@/game/sandbox";
import type { HudState, LevelResult } from "@/game/types";
import type { ReticleState } from "@/ui/Reticle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Game } from "./Game";
import { Cloth, DT, EV_CUT, EV_STRIDE, EV_TEAR } from "./cloth/Cloth";
import { FABRICS } from "./cloth/fabrics";
import { buildLayout } from "./cloth/layout";
import { P_CONFETTI, P_FIBER, P_SPARK } from "./gfx/particles";
import { invert, mul } from "./math";

const audioMocks = new Map<string | symbol, ReturnType<typeof vi.fn>>();
vi.mock("./audio/audio", () => ({
	audio: new Proxy(
		{},
		{
			get: (_, prop) => {
				let fn = audioMocks.get(prop);
				if (!fn) {
					fn = vi.fn();
					audioMocks.set(prop, fn);
				}
				return fn;
			},
		},
	),
}));
vi.mock("./gfx/prints", async (original) => ({
	...(await original<typeof import("./gfx/prints")>()),
	drawPrint: () => null,
}));
vi.mock("./gfx/Renderer", () => ({
	QUALITY: { medium: {}, low: {}, high: {} },
	Renderer: class {
		vp = new Float32Array(16);
		invVp = new Float32Array(16);
		props: unknown[] = [];
		dynamicProps: unknown[] = [];
		recommendedTier = () => "medium" as const;
		resize = vi.fn();
		setCamera(view: Float32Array, proj: Float32Array) {
			mul(this.vp, proj, view);
			invert(this.invVp, this.vp);
		}
		setQuality = vi.fn();
		setCloth = vi.fn();
		setEnvironment = vi.fn();
		setArt = vi.fn();
		render = vi.fn();
	},
}));

import { audio } from "./audio/audio";

class Canvas extends EventTarget {
	getBoundingClientRect() {
		return { left: 0, top: 0 };
	}
	setPointerCapture() {}
}

describe("game controls", () => {
	let game: Game;
	let canvas: Canvas;
	let tick: FrameRequestCallback;
	beforeEach(() => {
		for (const fn of audioMocks.values()) fn.mockClear();
		vi.stubGlobal("window", Object.assign(new EventTarget(), { devicePixelRatio: 1 }));
		vi.stubGlobal("document", Object.assign(new EventTarget(), { hidden: false }));
		vi.stubGlobal("cancelAnimationFrame", vi.fn());
		vi.stubGlobal(
			"requestAnimationFrame",
			vi.fn((cb: FrameRequestCallback) => {
				tick = cb;
				return 1;
			}),
		);
		canvas = new Canvas();
		game = new Game(canvas as unknown as HTMLCanvasElement);
		const lay = buildLayout(12, 10, 0.6, 0.5, 0, 1, 0, { kind: "batten" });
		game.cloth = new Cloth({
			cols: 12,
			rows: 10,
			width: 0.6,
			height: 0.5,
			fabric: FABRICS.cotton,
			positions: lay.positions,
			pins: lay.pins,
			floorY: 0,
			wallZ: -1,
		});
		game.level = titleLevel();
	});
	afterEach(() => {
		game.dispose();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});
	const pointer = (target: Canvas, type: string, extra: Record<string, unknown> = {}) =>
		target.dispatchEvent(
			Object.assign(new Event(type), {
				pointerId: 1,
				pointerType: "touch",
				clientX: 200,
				clientY: 200,
				button: 0,
				...extra,
			}),
		);

	it("uses coalesced positions to follow a curved touch stroke", () => {
		game.setTool("scissors");
		const cut = vi.spyOn(game.cloth!, "cutSegment").mockReturnValue(1);
		pointer(canvas, "pointerdown");
		canvas.dispatchEvent(
			Object.assign(new Event("pointermove"), {
				pointerId: 1,
				clientX: 250,
				clientY: 250,
				getCoalescedEvents: () => [
					{ pointerId: 1, clientX: 220, clientY: 200, timeStamp: 10 },
					{ pointerId: 1, clientX: 240, clientY: 220, timeStamp: 20 },
				],
			}),
		);
		expect(cut.mock.calls.map((args) => args.slice(0, 4))).toEqual([
			[200, 200, 220, 200],
			[220, 200, 240, 220],
			[240, 220, 250, 250],
		]);
	});

	it("cuts the final segment delivered only on pointer release", () => {
		game.setTool("scissors");
		const cut = vi.spyOn(game.cloth!, "cutSegment").mockReturnValue(1);
		pointer(canvas, "pointerdown");
		canvas.dispatchEvent(
			Object.assign(new Event("pointerup"), {
				pointerId: 1,
				clientX: 260,
				clientY: 220,
			}),
		);
		expect(cut).toHaveBeenCalledWith(200, 200, 260, 220, 0.12);
	});

	it("a repeated final touch sample does not slow the blade or cut twice", () => {
		game.setTool("blade");
		const cut = vi.spyOn(game.cloth!, "cutSegment").mockReturnValue(1);
		canvas.dispatchEvent(
			Object.assign(Object.defineProperty(new Event("pointerdown"), "timeStamp", { value: 0 }), {
				pointerId: 1,
				pointerType: "touch",
				clientX: 200,
				clientY: 200,
				button: 0,
			}),
		);
		for (let i = 1; i <= 5; i++) {
			const sample = { pointerId: 1, clientX: 200 + i * 16, clientY: 200, timeStamp: i * 16 };
			canvas.dispatchEvent(
				Object.assign(
					Object.defineProperty(new Event("pointermove"), "timeStamp", { value: sample.timeStamp }),
					{
						pointerId: sample.pointerId,
						clientX: sample.clientX,
						clientY: sample.clientY,
						getCoalescedEvents: () => [sample],
					},
				),
			);
		}
		// 1000 px/s crosses the 520 px/s threshold on the first sample (no zero-averaging) and never double-cuts.
		expect(cut).toHaveBeenCalledTimes(5);
	});

	it("shows a helpful hint when dragging the blade too slowly to bite", () => {
		const hint = vi.fn();
		game.cb.onHint = hint;
		game.setTool("blade");
		vi.spyOn(performance, "now").mockReturnValue(5000);
		canvas.dispatchEvent(
			Object.assign(Object.defineProperty(new Event("pointerdown"), "timeStamp", { value: 0 }), {
				pointerId: 1,
				pointerType: "mouse",
				clientX: 100,
				clientY: 200,
				button: 0,
			}),
		);
		canvas.dispatchEvent(
			Object.assign(Object.defineProperty(new Event("pointermove"), "timeStamp", { value: 1000 }), {
				pointerId: 1,
				pointerType: "mouse",
				clientX: 190,
				clientY: 200,
			}),
		);
		canvas.dispatchEvent(
			Object.assign(Object.defineProperty(new Event("pointerup"), "timeStamp", { value: 1050 }), {
				pointerId: 1,
				pointerType: "mouse",
				clientX: 190,
				clientY: 200,
				button: 0,
			}),
		);
		expect(hint).toHaveBeenCalledWith("Slash faster for the blade to bite");
	});

	it("an empty-space tap does not spend a firecracker", () => {
		game.load(sandboxLevel(DEFAULT_SANDBOX));
		game.setTool("cracker");
		vi.spyOn(game.cloth!, "raycast").mockReturnValue(-1);
		const fuse = vi.spyOn(game.cloth!, "explode");
		pointer(canvas, "pointerdown");
		pointer(canvas, "pointerup");
		vi.spyOn(performance, "now").mockReturnValue(0);
		game.start();
		for (let frame = 1; frame <= 60; frame++) tick(frame * 30);
		expect(fuse).not.toHaveBeenCalled();
	});

	it.each(["rod", "pole", "line"] as const)(
		"new %s cloth stays calm until interaction and adds hardware colliders",
		(mount) => {
			game.load(sandboxLevel({ ...DEFAULT_SANDBOX, mount }));
			const cloth = game.cloth!;
			expect(cloth.colliders.length).toBeGreaterThan(0);
			const rest = cloth.pos.slice(0, cloth.np * 3);
			const substep = vi.spyOn(cloth, "substep");
			vi.spyOn(performance, "now").mockReturnValue(0);
			game.start();
			for (let frame = 1; frame <= 150; frame++) tick((frame * 1000) / 30);
			expect(cloth.pos.slice(0, cloth.np * 3)).toEqual(rest);
			expect(substep).not.toHaveBeenCalled();
			expect(game.wind.speed).toBe(0);
			expect(game.wind.turb).toBe(0);
			// Explicitly enabling wind wakes physics; a fresh cloth resets it again.
			game.setWindScale(1);
			tick(5100);
			expect(substep).toHaveBeenCalled();
			game.load(sandboxLevel({ ...DEFAULT_SANDBOX, mount }));
			expect(game.wind.speed).toBe(0);
		},
	);

	it("stays in calm equilibrium when awake in still air with live physics", () => {
		game.load(sandboxLevel({ ...DEFAULT_SANDBOX, mount: "batten" }));
		const cloth = game.cloth!;
		const rest = cloth.pos.slice(0, cloth.np * 3);
		const normals = vi.spyOn(cloth, "updateNormals");
		// Wake physics via gravity nudge then restore to 1g in still air
		game.setGravityScale(1.01);
		game.setGravityScale(1);
		game.setWindScale(0);
		vi.spyOn(performance, "now").mockReturnValue(0);
		game.start();
		for (let frame = 1; frame <= 20; frame++) tick(frame * 30);
		expect(normals).toHaveBeenCalled();
		expect(cloth.tearCount).toBe(0);
		let maxDrift = 0;
		for (let p = 0; p < cloth.np; p++) {
			maxDrift = Math.max(
				maxDrift,
				Math.hypot(
					cloth.pos[p * 3] - rest[p * 3],
					cloth.pos[p * 3 + 1] - rest[p * 3 + 1],
					cloth.pos[p * 3 + 2] - rest[p * 3 + 2],
				),
			);
		}
		expect(maxDrift).toBeLessThan(0.02);
	});

	it("zero wind disables turbulence too, and can be turned back on", () => {
		game.setWindScale(0);
		game.wind.update(1);
		const v = new Float32Array(3);
		game.wind.base(0.7, 0.8, 0.2, v);
		expect(Math.hypot(...v)).toBe(0);
		game.setWindScale(1);
		game.wind.base(0.7, 0.8, 0.2, v);
		expect(Math.hypot(...v)).toBeGreaterThan(0);
	});

	it("setWindDirection steers the breeze and clears back to environment heading", () => {
		game.setWindScale(2);
		game.setWindDirection(90);
		expect(game.wind.directed).toBe(true);
		expect(Math.abs(game.wind.bx)).toBeLessThan(1e-6);
		expect(game.wind.bz).toBeGreaterThan(0);

		game.setWindDirection(null);
		expect(game.wind.directed).toBe(false);
		expect(game.wind.bx).toBeGreaterThan(0);
	});

	it("setStrengthScale clamps safely and applies to current and newly loaded cloth", () => {
		game.setStrengthScale(0.1);
		expect(game.cloth!.strengthScale).toBe(0.35);
		game.setStrengthScale(10);
		expect(game.cloth!.strengthScale).toBe(2.5);
		game.setStrengthScale(1.4);
		expect(game.cloth!.strengthScale).toBe(1.4);
		game.load(sandboxLevel(DEFAULT_SANDBOX));
		expect(game.cloth!.strengthScale).toBe(1.4);
	});

	it("unpinAll drops all pins, wakes the cloth and clears user pin props", () => {
		game.load(sandboxLevel(DEFAULT_SANDBOX));
		const c = game.cloth!;
		c.togglePin(c.cols + 5);
		const substep = vi.spyOn(c, "substep");
		game.unpinAll();
		let pinned = 0;
		for (let p = 0; p < c.np; p++) if (c.alive[p] && c.pin[p]) pinned++;
		expect(pinned).toBe(0);
		vi.spyOn(performance, "now").mockReturnValue(0);
		game.start();
		tick(30);
		expect(substep).toHaveBeenCalled();
	});

	it("activates level.wind on Kintsugi when unpaused", () => {
		const kintsugi = levelById("4-5")!;
		game.load(kintsugi);
		expect(game.wind.speed).toBe(0);
		game.setPaused(true);
		game.setPaused(false);
		expect(game.wind.speed).toBeGreaterThan(1.5);
	});

	it("large repeated tears never freeze physics or shake the camera", () => {
		vi.spyOn(performance, "now").mockReturnValue(0);
		game.setWindScale(1);
		game.start();
		const c = game.cloth!;
		const step = vi.spyOn(c, "substep");
		const render = vi.mocked(game.renderer.render);
		const minSteps = Math.floor(0.03 / DT);
		for (let frame = 1; frame <= 8; frame++) {
			c.evN = 8;
			for (let i = 0; i < c.evN; i++) {
				c.ev[i * EV_STRIDE] = EV_TEAR;
				c.ev[i * EV_STRIDE + 7] = 1;
			}
			step.mockClear();
			tick(frame * 30);
			expect(step.mock.calls.length).toBeGreaterThanOrEqual(minSteps);
			const frameState = render.mock.calls.at(-1)?.[0];
			expect(frameState?.shakeX).toBe(0);
			expect(frameState?.shakeY).toBe(0);
		}
	});

	it.each(["cotton", "mail"] as const)(
		"dense %s tears and cuts have a bounded cosmetic cost",
		(fabric) => {
			game.load(sandboxLevel({ ...DEFAULT_SANDBOX, fabric }));
			game.setQuality("low");
			const c = game.cloth!;
			expect(c.selfCollide).toBe(false);
			expect(c.bendEvery).toBe(2);
			const emit = vi.spyOn(game.particles, "emit");
			vi.spyOn(Math, "random").mockReturnValue(0.25);
			vi.spyOn(performance, "now").mockReturnValue(0);
			game.start();
			c.evN = 120;
			for (let i = 0; i < c.evN; i++) {
				c.ev[i * EV_STRIDE] = i % 2 ? EV_TEAR : EV_CUT;
				c.ev[i * EV_STRIDE + 7] = 1;
			}
			tick(30);
			const debris = emit.mock.calls.filter((args) => args[0] === P_FIBER || args[0] === P_SPARK);
			expect(debris.length).toBeGreaterThan(0);
			expect(debris.length).toBeLessThanOrEqual(8);
			expect(c.evN).toBe(0);
			for (const args of debris)
				if (args[0] === P_FIBER) expect(args[8]).toBeLessThanOrEqual(0.005);
		},
	);

	it("auto-switches off an exhausted limited tool to hand or first available tool on release", () => {
		const onSwitch = vi.fn();
		game.cb.onToolAutoSwitch = onSwitch;
		game.load(levelById("1-6")!);
		game.setTool("scissors");
		vi.spyOn(game.cloth!, "cutSegment").mockReturnValue(2);

		// Two cuts exhaust limits.scissors = 2 -> switches to hand
		for (let i = 0; i < 2; i++) {
			pointer(canvas, "pointerdown", { clientX: 100, clientY: 150 });
			pointer(canvas, "pointermove", { clientX: 200, clientY: 150 });
			pointer(canvas, "pointerup", { clientX: 200, clientY: 150 });
		}
		expect(game.tool).toBe("hand");
		expect(onSwitch).toHaveBeenCalledTimes(1);
		expect(onSwitch).toHaveBeenLastCalledWith("hand");

		// When hand is not in level.tools (e.g. 3-3: water + torch), falls back to first tool with charges
		game.load({ ...levelById("3-3")!, limits: { water: 0.01, torch: 5 } });
		game.setTool("water");
		pointer(canvas, "pointerdown");
		vi.spyOn(performance, "now").mockReturnValue(0);
		game.start();
		tick(30);
		pointer(canvas, "pointerup");
		expect(game.tool).toBe("torch");
		expect(onSwitch).toHaveBeenCalledTimes(2);
		expect(onSwitch).toHaveBeenLastCalledWith("torch");
	});

	it("plays audio.detach when piece count increases", () => {
		game.load(LEVELS[0]);
		const c = game.cloth!;
		vi.spyOn(c, "analyze").mockImplementation(() => {
			c.pieces = 2;
		});
		vi.spyOn(performance, "now").mockReturnValue(0);
		game.start();
		for (let frame = 1; frame <= 6; frame++) tick(frame * 30);
		expect(audio.detach).toHaveBeenCalledOnce();
		expect(audio.detach).toHaveBeenCalledWith(c.fabric.mass, expect.any(Number));
	});

	it("supports desktop two-hand anchor rip via right-click and Shift+click with reticle anchor", () => {
		const reticles: ReticleState[] = [];
		game.cb.onReticle = (r) => reticles.push(r);
		game.setTool("hand");
		const c = game.cloth!;
		vi.spyOn(c, "raycast").mockReturnValue(2);
		c.hitTri = 0;

		// Right-click places anchor
		pointer(canvas, "pointerdown", { pointerType: "mouse", button: 2, clientX: 120, clientY: 160 });
		expect(c.grabs).toHaveLength(1);
		expect(reticles.at(-1)?.anchorX).toBeDefined();
		expect(reticles.at(-1)?.anchorY).toBeDefined();

		// Releasing right-click removes anchor
		pointer(canvas, "pointerup", { pointerType: "mouse", button: 2, buttons: 0 });
		expect(c.grabs).toHaveLength(0);
		expect(reticles.at(-1)?.anchorX).toBeUndefined();

		// Shift + left-click places anchor, Shift keyup releases it
		pointer(canvas, "pointerdown", {
			pointerType: "mouse",
			button: 0,
			shiftKey: true,
			clientX: 150,
			clientY: 180,
		});
		expect(c.grabs).toHaveLength(1);
		window.dispatchEvent(Object.assign(new Event("keyup"), { key: "Shift" }));
		expect(c.grabs).toHaveLength(0);
	});

	it("lifts the title linen on deliberate drags and restores the complete banner", () => {
		game.resize(390, 844);
		game.setInsets(63, 288);
		game.load(titleLevel());
		const c = game.cloth!;
		expect(c.pin.filter(Boolean)).toHaveLength(2);
		expect(c.tearCount).toBe(0);
		pointer(canvas, "pointerdown", { clientX: 195, clientY: 330 });
		const grip = c.grabs[0];
		expect(grip).toBeDefined();
		pointer(canvas, "pointermove", { clientX: 198, clientY: 333 });
		expect(Math.abs(grip.tz - grip.sz)).toBeLessThan(0.005);
		pointer(canvas, "pointermove", { clientX: 292, clientY: 675 });
		expect(grip.tz - grip.sz).toBeGreaterThan(0.08);
		for (let frame = 0; frame < 12; frame++) {
			c.prepare(null);
			for (let j = 8; j > 0; j--) c.substep(j);
		}
		expect(c.tearCount).toBeGreaterThan(0);
		game.load(titleLevel());
		expect(game.cloth?.tearCount).toBe(0);
		expect(game.cloth?.grabs).toHaveLength(0);
	});

	it("can complete First Rip with a firm diagonal pointer drag", () => {
		game.resize(1180, 740);
		game.setInsets(80, 108);
		game.load(LEVELS[0]);
		const c = game.cloth!;
		c.project(game.renderer.vp, 1180, 740);
		const v = 14 * (c.cols + 1) + 15;
		const x = c.scr[v * 2],
			y = c.scr[v * 2 + 1];
		vi.spyOn(performance, "now").mockReturnValue(0);
		game.start();
		pointer(canvas, "pointerdown", { clientX: x, clientY: y });
		for (let frame = 1; frame <= 65; frame++) {
			const t = Math.min(1, frame / 21);
			pointer(canvas, "pointermove", { clientX: x + 370 * t, clientY: y + 210 * t });
			tick(frame * (1000 / 60));
		}
		c.analyze(c.initialArea * 0.035);
		expect(c.tearCount).toBeGreaterThan(0);
		expect(c.pieces).toBeGreaterThanOrEqual(2);
	});
	it("centres picking in the space beside the studio drawer", () => {
		game.resize(1200, 800);
		game.load(sandboxLevel(DEFAULT_SANDBOX));
		const c = game.cloth!;
		game.setInsets(76, 124, 400);
		c.project(game.renderer.vp, 1200, 800);
		const middle = Math.floor(c.rows / 2) * (c.cols + 1) + Math.floor(c.cols / 2);
		expect(Math.abs(c.scr[middle * 2] - 400)).toBeLessThan(32);
		pointer(canvas, "pointerdown", { clientX: 400, clientY: 360 });
		expect(c.grabs).toHaveLength(1);
	});

	it("rotation preserves the same cloth and its cuts", () => {
		game.resize(1200, 800);
		const cloth = game.cloth;
		const load = vi.spyOn(game, "load");
		game.resize(390, 844);
		expect(game.cloth).toBe(cloth);
		expect(load).not.toHaveBeenCalled();
	});

	it.each(["pointercancel", "lostpointercapture"])("%s never makes a scissor snip", (event) => {
		game.setTool("scissors");
		const cut = vi.spyOn(game.cloth!, "cutSegment");
		pointer(canvas, "pointerdown");
		pointer(canvas, event);
		expect(cut).not.toHaveBeenCalled();
	});

	it("pausing releases held tools and disables the blower jet", () => {
		game.setTool("blower");
		pointer(canvas, "pointerdown");
		game.wind.jetOn = true;
		game.setPaused(true);
		expect(game.wind.jetOn).toBe(false);
	});

	it("result particles expire in real time while the cloth and clock stay paused", () => {
		vi.spyOn(performance, "now").mockReturnValue(0);
		game.particles.emit(P_CONFETTI, 0, 2, 0, 0, 0, 0, 1, 0.01, 1, 1, 1);
		const rest = game.cloth!.pos.slice();
		game.setPaused(true);
		game.start();
		for (let frame = 1; frame <= 90; frame++) tick((frame * 1000) / 60);
		expect(game.particles.n).toBe(0);
		expect(game.cloth!.pos).toEqual(rest);
		expect(game.stats.time).toBe(0);
	});

	it("gentle controls increase the deliberate pull distance", () => {
		game.setControls(false, false);
		const normal = game.cloth!.pullThreshold;
		game.setControls(true, true);
		expect(game.cloth!.pullThreshold).toBeGreaterThan(normal);
	});

	it("the last fraction of torch fuel cannot overshoot its budget", () => {
		game.load({ ...sandboxLevel(DEFAULT_SANDBOX), limits: { torch: 0.01 } });
		game.setTool("torch");
		const heat = vi.spyOn(game.cloth!, "heatAt");
		pointer(canvas, "pointerdown");
		expect(audio.torchStrike).toHaveBeenCalledOnce();
		vi.spyOn(performance, "now").mockReturnValue(0);
		game.start();
		tick(30);
		tick(60);
		expect(heat).toHaveBeenCalledOnce();
		expect(heat.mock.calls[0][3]).toBeCloseTo(0.034);
	});

	it("a winning piece count remains stable while loose scraps settle and reports metrics", () => {
		const huds: HudState[] = [];
		const complete = vi.fn<(r: LevelResult) => void>();
		game.cb.onHud = (h) => huds.push(h);
		game.cb.onComplete = complete;
		game.load(LEVELS[0]);
		expect(huds.at(-1)?.paceStars).toBe(3);
		expect(huds.at(-1)?.pieces).toBe(1);
		expect(huds.at(-1)?.strain).toBe(0);

		let pieces = 2;
		vi.spyOn(game.cloth!, "analyze").mockImplementation(() => {
			game.cloth!.pieces = pieces;
		});
		vi.spyOn(performance, "now").mockReturnValue(0);
		game.start();
		for (let frame = 1; frame <= 6; frame++) tick(frame * 30);
		pieces = 1;
		for (let frame = 7; frame <= 45; frame++) tick(frame * 30);
		expect(complete).toHaveBeenCalledOnce();
		const res = complete.mock.calls[0][0];
		expect(res.stats.pieces).toBe(2);
		expect(res.metricLabel).toBe("Pieces");
		expect(res.metricValue).toBe("2");
	});

	it("offers a retry when the remaining scraps cannot make enough playable pieces", () => {
		game.load(LEVELS.find((l) => l.id === "1-5")!);
		const fail = vi.fn();
		game.cb.onFail = fail;
		const c = game.cloth!;
		vi.spyOn(c, "analyze").mockImplementation(() => {
			c.pieces = 0;
			c.compArea.fill(0);
			for (let p = 0; p < c.np; p++)
				if (c.alive[p] && c.parent[p] === p) c.compArea[p] = c.initialArea * 0.02;
		});
		pointer(canvas, "pointerdown");
		pointer(canvas, "pointerup");
		vi.spyOn(performance, "now").mockReturnValue(0);
		game.start();
		for (let frame = 1; frame <= 30; frame++) tick(frame * 30);
		expect(fail).toHaveBeenCalledOnce();
		expect(fail).toHaveBeenCalledWith("The pieces became too small. Try shorter pulls");
	});

	it("the soaked band leaves enough dry cloth to finish Wet Blanket in both orientations", () => {
		for (const [w, h] of [
			[375, 667],
			[1280, 800],
		]) {
			game.resize(w, h);
			game.load(LEVELS.find((l) => l.id === "3-2")!);
			const c = game.cloth!;
			let dry = 0;
			for (let t = 0; t < c.nt; t++) {
				const a = c.tri[t * 3],
					b = c.tri[t * 3 + 1],
					d = c.tri[t * 3 + 2];
				if ((c.wet[a] + c.wet[b] + c.wet[d]) / 3 < 0.3) dry += c.triArea[t];
			}
			expect(dry / c.initialArea).toBeGreaterThan(0.6);
		}
	});
});

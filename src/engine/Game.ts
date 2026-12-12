/**
 * The game loop: owns the cloth, the wind, the renderer and the player's tools,
 * and reports progress toward the level objective.
 */
import type { HudState, LevelDef, LevelResult, RunStats } from "@/game/types";
import { type HapticPriority, haptic } from "@/lib/haptics";
import type { ReticleState } from "@/ui/Reticle";
import { audio } from "./audio/audio";
import {
	Cloth,
	type Collider,
	DT,
	EV_BURN,
	EV_CUT,
	EV_STEAM,
	EV_STRIDE,
	EV_TEAR,
	type Grab,
	MAX_FAN,
	PIN_USER,
} from "./cloth/Cloth";
import { type Fabric, getFabric } from "./cloth/fabrics";
import { type Mount, bannerCord, buildLayout } from "./cloth/layout";
import { Wind } from "./cloth/wind";
import { type Frame, type Prop, QUALITY, Renderer } from "./gfx/Renderer";
import { paintArt } from "./gfx/art";
import { ENVS, type EnvDef, TITLE_ENV } from "./gfx/environments";
import { hexToLinear } from "./gfx/gl";
import { artProps, crackerProps, mountProps, pinProps } from "./gfx/hardware";
import {
	P_CONFETTI,
	P_DROP,
	P_EMBER,
	P_FIBER,
	P_FLAME,
	P_FLASH,
	P_GLINT,
	P_MIST,
	P_MOTE,
	P_PETAL,
	P_PUFF,
	P_RING,
	P_SMOKE,
	P_SPARK,
	P_STEAM,
	Particles,
} from "./gfx/particles";
import { drawPrint, insidePolygon, shapePolygon } from "./gfx/prints";
import { TAU, clamp, compose, lookAt, mat4, perspective, rand } from "./math";
import { TOOLS, type ToolId } from "./tools";

/** every cloth uses the same mesh density so every level tears the same way */
const CELL = 0.042;
const FOV = (30 * Math.PI) / 180;
/** most substeps one frame may run: enough to cover a 30 fps frame at DT = 1/480 */
const MAX_STEPS = 20;

export type QualityTier = "low" | "medium" | "high";

export type GameCallbacks = {
	onHud?: (h: HudState) => void;
	onComplete?: (r: LevelResult) => void;
	onFail?: (reason: string) => void;
	onHint?: (msg: string) => void;
	onQuality?: (tier: QualityTier) => void;
	onReticle?: (r: ReticleState) => void;
	onToolAutoSwitch?: (tool: ToolId) => void;
};

type Ptr = {
	id: number;
	x: number;
	y: number;
	px: number;
	py: number;
	vx: number;
	vy: number;
	moved: boolean;
	t: number;
	downX: number;
	downY: number;
	travel: number;
	grab: Grab | null;
	/** drag plane: point and normal */
	plx: number;
	ply: number;
	plz: number;
	cut: boolean;
};

type Anchor = {
	grab: Grab;
	x: number;
	y: number;
	mode: "right" | "shift";
};

type Cracker = { p: number; t: number; x: number; y: number; z: number };

const CONFETTI: [number, number, number][] = [
	[1, 0.25, 0.14],
	[1, 0.72, 0.1],
	[0.2, 0.75, 1],
	[0.35, 0.9, 0.4],
	[1, 0.4, 0.75],
	[0.98, 0.95, 0.88],
];

export class Game {
	readonly canvas: HTMLCanvasElement;
	readonly renderer: Renderer;
	readonly wind = new Wind();
	readonly particles = new Particles(3200);
	cb: GameCallbacks;

	cloth: Cloth | null = null;
	level: LevelDef | null = null;
	private env: EnvDef = ENVS.studio;
	private fabric: Fabric = getFabric("cotton");
	private staticProps: Prop[] = [];
	private threadCol: [number, number, number] = [1, 1, 1];

	// view
	private cssW = 1;
	private cssH = 1;
	private rectLeft = 0;
	private rectTop = 0;
	private insetTop = 64;
	private insetBottom = 104;
	private insetRight = 0;
	private portrait = false;
	private view = mat4();
	private proj = mat4();
	private camPos: [number, number, number] = [0, 1, 3];
	private camFwd: [number, number, number] = [0, 0, -1];
	private topY = 1.4;
	private clothW = 1;
	private artRect: { cx: number; cy: number; z: number; w: number; h: number } | null = null;

	// time
	private raf = 0;
	private last = 0;
	private acc = 0;
	private time = 0;
	private running = false;
	private paused = false;
	private slowmo = false;
	private windScale = 0;
	private autoWind = 0;
	private windManual = false;
	/** Fresh cloth rests until a tool or world control wakes it. */
	private clothAwake = false;
	private gravScale = 1;
	private strengthScale = 1;
	private frameMs = 16;
	private lastInput = 0;
	private hiddenStop = false;
	private slowFrames = 0;
	private fpsAcc = 0;
	private fpsN = 0;
	private fps = 60;
	tier: QualityTier;
	private autoQuality = true;

	// play
	tool: ToolId = "hand";
	private ptrs = new Map<number, Ptr>();
	private anchor: Anchor | null = null;
	private crackers: Cracker[] = [];
	private state: "idle" | "playing" | "done" | "failed" = "idle";
	private started = false;
	private stats: RunStats = blankStats();
	private left: Partial<Record<ToolId, number>> = {};
	private checkAcc = 0;
	private doneTimer = -1;
	private exhausted = 0;
	private progress = 0;
	private readout = "";
	private guard = -1;
	private initialSplits = 0;
	private lastPieces = 1;
	private hudAcc = 0;
	private lastHint = 0;
	private lastSnip = 0;
	private lastSplash = -1;
	private lastDrip = -1;
	private ripStreak = 0;
	private lastRipMs = Number.NEGATIVE_INFINITY;
	private lastActionPan = 0;
	private peakStrain = 0;
	private tensionActive = false;
	private cutThisStroke = false;
	private cover = new Uint8Array(40 * 30);

	// reticle
	private reticleVisible = false;
	private reticleX = 0;
	private reticleY = 0;
	private reticleOverCloth = false;
	private reticleTrail: Array<{ x: number; y: number; age: number }> = [];
	private reticleDirty = false;
	private lastReticlePush = 0;
	private lastHoverPick = 0;

	// fx
	private shake = 0;
	private fade = 1;
	private fadeTo = 0;
	private flash = 0;
	private fireI = 0;
	private fire: [number, number, number] = [0, 0, 0];
	private boomLight = 0;
	private boomPos: [number, number, number] = [0, 0, 0];
	private torchOn = false;
	private torchPos: [number, number, number] = [0, 0, 0];
	private moteTarget = 46;
	private haptics = true;
	private gentleControls = false;
	private reducedMotion = false;
	private blast = 0;
	private unbind: Array<() => void> = [];
	private frame: Frame = {
		time: 0,
		shakeX: 0,
		shakeY: 0,
		fade: 1,
		flash: 0,
		flicker: 1,
		fireX: 0,
		fireY: 0,
		fireZ: 0,
		fireR: 1,
		fireG: 0.45,
		fireB: 0.12,
		fireI: 0,
		blast: 0,
		blastX: 0,
		blastY: 0,
		blastZ: 0,
	};

	constructor(canvas: HTMLCanvasElement, cb: GameCallbacks = {}, tier?: QualityTier) {
		this.canvas = canvas;
		this.cb = cb;
		this.tier = tier ?? "medium";
		this.autoQuality = !tier;
		this.renderer = new Renderer(canvas, QUALITY[this.tier]);
		if (!tier && typeof this.renderer.recommendedTier === "function") {
			const rec = this.renderer.recommendedTier();
			if (rec !== this.tier) {
				this.tier = rec;
				this.renderer.setQuality(QUALITY[rec]);
			}
		}
		this.syncRect();
		this.bindInput();
		const vis = () => {
			if (document.hidden) {
				this.reticleVisible = false;
				this.releaseAll();
				if (this.running) {
					this.hiddenStop = true;
					this.stop();
					audio.suspend();
				}
			} else if (this.hiddenStop) {
				this.hiddenStop = false;
				audio.resume();
				this.start();
			}
		};
		document.addEventListener("visibilitychange", vis);
		this.unbind.push(() => document.removeEventListener("visibilitychange", vis));
	}

	// ════════════════════════════════════════════════════════════
	//  lifecycle
	// ════════════════════════════════════════════════════════════

	start() {
		if (this.running) return;
		this.running = true;
		this.last = performance.now();
		this.lastInput = this.last;
		this.raf = requestAnimationFrame(this.loop);
	}

	stop() {
		this.running = false;
		cancelAnimationFrame(this.raf);
	}

	dispose() {
		this.stop();
		for (const u of this.unbind) u();
		this.unbind = [];
		audio.setTension(0);
		audio.setFire(0);
		audio.setSpray(false);
		audio.setBlower(false);
		audio.setTorch(false);
	}

	setPaused(p: boolean) {
		this.paused = p;
		this.acc = 0;
		this.last = performance.now();
		if (p) {
			this.releaseAll();
			this.reticleVisible = false;
			this.reticleTrail.length = 0;
			this.pushReticle(true);
		} else if (this.level?.wind && this.level.wind > 0 && !this.clothAwake) {
			this.wakeCloth();
		}
	}

	setHaptics(on: boolean) {
		this.haptics = on;
	}

	setControls(gentle: boolean, reducedMotion: boolean) {
		this.gentleControls = gentle;
		this.reducedMotion = reducedMotion;
		if (this.cloth) this.cloth.pullThreshold = gentle ? 0.1 : 0.045;
	}

	setQuality(tier: QualityTier | "auto") {
		this.autoQuality = tier === "auto";
		const target =
			tier === "auto"
				? typeof this.renderer.recommendedTier === "function"
					? this.renderer.recommendedTier()
					: "medium"
				: tier;
		if (target !== this.tier) {
			this.tier = target;
			this.renderer.setQuality(QUALITY[target]);
			this.applyClothQuality();
			this.resize(this.cssW, this.cssH);
		}
	}

	/** Sandbox dials. */
	setWindScale(v: number) {
		this.windManual = true;
		this.windScale = Number.isFinite(v) ? clamp(v, 0, 100) : 0;
		this.applyWind();
		if (this.windScale > 0) this.clothAwake = true;
	}
	setWindDirection(deg: number | null) {
		if (deg === null || !Number.isFinite(deg)) this.wind.clearDirection();
		else this.wind.setDirection(deg);
		this.applyWind();
	}
	setGravityScale(v: number) {
		if (v !== this.gravScale) this.clothAwake = true;
		this.gravScale = v;
		if (this.cloth) this.cloth.gravity = -9.81 * v;
	}
	setStrengthScale(scale: number) {
		this.strengthScale = Number.isFinite(scale) ? clamp(scale, 0.35, 2.5) : 1;
		if (this.cloth) this.cloth.strengthScale = this.strengthScale;
	}
	unpinAll() {
		if (!this.cloth) return;
		this.cloth.unpinAll();
		this.clothAwake = true;
		this.rebuildProps();
	}
	setSlowmo(on: boolean) {
		this.slowmo = on;
	}

	setTool(t: ToolId) {
		if (t === this.tool) return;
		this.releaseAll();
		this.tool = t;
		this.reticleTrail.length = 0;
		this.pushReticle(true);
	}

	/** Screen space the UI covers (px): the cloth is framed between the two. */
	setInsets(top: number, bottom: number, right = 0) {
		if (
			Math.abs(top - this.insetTop) < 2 &&
			Math.abs(bottom - this.insetBottom) < 2 &&
			Math.abs(right - this.insetRight) < 2
		)
			return;
		this.insetTop = top;
		this.insetBottom = bottom;
		this.insetRight = right;
		this.frameCamera();
	}

	resize(cssW: number, cssH: number) {
		this.cssW = Math.max(1, cssW);
		this.cssH = Math.max(1, cssH);
		this.syncRect();
		this.portrait = this.cssW / this.cssH < 0.85;
		this.renderer.resize(this.cssW, this.cssH, window.devicePixelRatio || 1);
		// Reframe the existing cloth; rotation must not erase a run or sandbox edits.
		this.releaseAll();
		this.frameCamera();
	}

	private syncRect() {
		const r = this.canvas.getBoundingClientRect();
		this.rectLeft = r.left;
		this.rectTop = r.top;
	}

	private applyClothQuality() {
		if (!this.cloth) return;
		this.cloth.selfCollide = this.tier !== "low";
		this.cloth.bendEvery = this.tier === "low" ? 2 : 1;
	}

	private wakeCloth() {
		this.clothAwake = true;
		if (!this.windManual && this.windScale === 0 && this.autoWind > 0) {
			this.windScale = this.autoWind;
			this.applyWind();
		}
	}

	private fx(pattern: number | number[], priority: HapticPriority = "low") {
		if (this.haptics) haptic(pattern, priority);
	}

	// ════════════════════════════════════════════════════════════
	//  scene
	// ════════════════════════════════════════════════════════════

	load(level: LevelDef, fadeIn = true) {
		this.releaseAll();
		this.level = level;
		const env = level.id === "title" ? TITLE_ENV : ENVS[level.env];
		this.env = env;
		const def = level.cloth;
		const fabric = getFabric(def.fabric);
		this.fabric = fabric;
		this.threadCol = hexToLinear(def.dye ?? fabric.look.warp);
		const print = def.print;
		const ink =
			print?.base ?? (print?.pattern && "color" in print.pattern ? print.pattern.color : undefined);
		if (ink && !def.dye) {
			const tint = hexToLinear(ink);
			for (let i = 0; i < 3; i++) this.threadCol[i] *= 0.55 + tint[i] * 0.45;
		}

		const size = this.portrait && def.tall ? def.tall : { w: def.w, h: def.h };
		const cols = Math.max(6, Math.round(size.w / CELL));
		const rows = Math.max(6, Math.round(size.h / CELL));
		const w = cols * CELL,
			h = rows * CELL;
		const gap = def.gap ?? 0.26;
		const topY = gap + h;
		this.topY = topY;
		this.clothW = w;

		const lay = buildLayout(cols, rows, w, h, 0, topY, 0, def.mount);
		const cloth = new Cloth({
			cols,
			rows,
			width: w,
			height: h,
			fabric,
			positions: lay.positions,
			pins: lay.pins,
			floorY: 0,
			wallZ: env.wallZ,
			colliders: mountColliders(def.mount, topY, w, h),
		});
		cloth.pullThreshold = this.gentleControls ? 0.1 : 0.045;
		cloth.gravity = -9.81 * this.gravScale;
		cloth.strengthScale = this.strengthScale;
		this.cloth = cloth;
		this.applyClothQuality();

		if (def.target) {
			const poly = shapePolygon(def.target, w / h);
			cloth.tagRegion((u, v) => insidePolygon(poly, u, v));
		}

		// damage or soaking the level starts with — done in flat uv space
		if (level.pre) {
			for (let p = 0; p < cloth.np; p++) {
				cloth.scr[p * 2] = cloth.uv[p * 2] * 1000;
				cloth.scr[p * 2 + 1] = cloth.uv[p * 2 + 1] * 1000;
			}
			for (const op of level.pre) {
				if (op.op === "cut") {
					cloth.beginStroke();
					for (let i = 1; i < op.pts.length; i++)
						cloth.cutSegment(
							op.pts[i - 1][0] * 1000,
							op.pts[i - 1][1] * 1000,
							op.pts[i][0] * 1000,
							op.pts[i][1] * 1000,
							0.9,
						);
				} else {
					cloth.wetAt(op.u * 1000, op.v * 1000, op.r * 1000, 1.6);
				}
			}
			cloth.cutCount = 0;
			cloth.evN = 0;
			cloth.refreshMass();
		}

		this.windScale = 0;
		this.windManual = false;
		this.clothAwake = false;
		const baseWind = Math.abs(env.wind[0]) || 0.1;
		if (level.wind !== undefined && level.wind > 0) {
			this.autoWind = level.wind / baseWind;
		} else if (def.mount.kind === "pole") {
			this.autoWind = 1.8 / baseWind;
		} else {
			this.autoWind = 0;
		}
		this.applyWind();
		this.wind.time = 0;
		if (def.mount.kind === "pole") {
			const breeze = new Wind();
			breeze.set(3.5, 0, 0.15, 0.2, 0.05);
			cloth.settle(level.pre ? 1.6 : 1.1, breeze);
		} else {
			cloth.settle(level.pre ? 1.6 : 1.1, null);
		}
		cloth.prepare(this.wind);
		// soaked patches should still be wet when play begins
		if (level.pre) for (const op of level.pre) if (op.op === "wet") this.rewet(op.u, op.v, op.r);
		this.initialSplits = cloth.countSplits();

		// hardware and scenery
		const metal = env.id === "theatre" || env.id === "studio" || env.id === "forge";
		this.staticProps = mountProps(def.mount, lay, {
			cx: 0,
			topY,
			z: 0,
			w,
			h,
			wallZ: env.wallZ,
			metal,
		});
		this.artRect = null;
		if (level.art) {
			const aw = w * 0.78,
				ah = h * 0.78;
			const cy = topY - h * 0.52;
			const z = -0.11;
			this.artRect = { cx: 0, cy, z, w: aw, h: ah };
			this.staticProps.push(...artProps(0, cy, z, aw, ah));
			this.renderer.setArt(paintArt(level.art, aw / ah), compose(mat4(), 0, cy, z, aw, ah, 0.012), [
				aw,
				ah,
				0.012,
			]);
			cloth.colliders.push({
				kind: "box",
				x: 0,
				y: cy,
				z: z - 0.01,
				hx: aw / 2 + 0.05,
				hy: ah / 2 + 0.05,
				hz: 0.03,
			});
		} else this.renderer.setArt(null);
		this.rebuildProps();

		this.renderer.setEnvironment(
			env,
			{ cx: 0, cy: topY - h / 2, hw: w / 2, hh: h / 2 },
			(level.world * 7 + level.n * 3) % 17,
		);
		this.renderer.setCloth(cloth, drawPrint(def.print, w, h), def.dye);
		this.frameCamera();

		// fresh run
		this.particles.clear();
		this.particles.floorY = 0;
		this.crackers = [];
		this.renderer.dynamicProps = [];
		this.stats = blankStats();
		this.left = { ...(level.limits ?? {}) };
		this.state = level.objective.type === "sandbox" ? "idle" : "playing";
		this.started = false;
		this.doneTimer = -1;
		this.exhausted = 0;
		this.progress = 0;
		this.guard = -1;
		this.shake = 0;
		this.flash = 0;
		this.blast = 0;
		this.boomLight = 0;
		this.acc = 0;
		this.ripStreak = 0;
		this.lastRipMs = Number.NEGATIVE_INFINITY;
		this.lastActionPan = 0;
		this.lastSplash = -1;
		this.lastDrip = -1;
		this.peakStrain = 0;
		this.reticleOverCloth = false;
		this.reticleTrail.length = 0;
		if (this.tensionActive) {
			audio.setTension(0);
			this.tensionActive = false;
		}
		if (!level.tools.includes(this.tool)) this.tool = level.tools[0];
		if (fadeIn) {
			this.fade = 1;
			this.fadeTo = 0;
		}
		audio.setAmbience(env.id);
		this.lastPieces = Number.MAX_SAFE_INTEGER;
		this.evaluate();
		this.lastPieces = cloth.pieces;
		this.pushHud();
		this.pushReticle(true);
		this.last = performance.now();
		this.lastInput = this.last;
	}

	private rewet(u: number, v: number, r: number) {
		const c = this.cloth;
		if (!c) return;
		for (let p = 0; p < c.np; p++) {
			const du = c.uv[p * 2] - u,
				dv = c.uv[p * 2 + 1] - v;
			if (du * du + dv * dv < r * r) c.wet[p] = 1;
		}
		c.refreshMass();
	}

	private applyWind() {
		const w = this.env.wind;
		const s = this.windScale;
		this.wind.set(w[0] * s, 0, w[1] * s, w[2], w[3] * Math.min(2, s));
		this.particles.windX = this.wind.bx * 0.35;
		this.particles.windZ = this.wind.bz * 0.35;
	}

	private rebuildProps() {
		const c = this.cloth;
		const pins: number[] = [];
		if (c)
			for (let p = 0; p < c.np; p++)
				if (c.alive[p] && c.pin[p] === PIN_USER)
					pins.push(c.pos[p * 3], c.pos[p * 3 + 1], c.pos[p * 3 + 2]);
		this.renderer.props = pins.length ? this.staticProps.concat(pinProps(pins)) : this.staticProps;
	}

	/** Fit the cloth, its mount and a strip of floor between the top bar and the tool dock. */
	private frameCamera() {
		const W = this.cssW,
			H = this.cssH;
		const aspect = W / H;
		const mount = this.level?.cloth.mount.kind;
		const isTitle = this.level?.id === "title";
		const top = this.topY + (mount === "rod" || mount === "batten" ? 0.18 : 0.14);
		const bottom = isTitle ? 0.32 : -0.06;
		const a = 1 - (2 * this.insetTop) / H,
			b = 1 - (2 * this.insetBottom) / H;
		let hh = (top - bottom) / Math.max(0.5, a + b);
		const side = isTitle ? 0.055 : mount === "line" ? 0.2 : mount === "pole" ? 0.22 : 0.16;
		hh = Math.max(hh, ((this.clothW / 2 + side) * H) / Math.max(W * 0.45, W - this.insetRight));
		const yc = (top + bottom) / 2 + ((this.insetTop - this.insetBottom) / H) * hh;
		const dist = hh / Math.tan(FOV / 2);
		const cx = mount === "pole" ? -0.02 : 0;
		this.camPos = [cx, yc + hh * (isTitle ? 0.1 : 0.16), dist];
		lookAt(this.view, this.camPos, [cx, yc, 0], [0, 1, 0]);
		perspective(this.proj, FOV, aspect, 0.2, 40);
		// Off-axis projection keeps the grab ray aligned while the drawer is open.
		this.proj[8] = this.insetRight / W;
		const fx = cx - this.camPos[0],
			fy = yc - this.camPos[1],
			fz = -this.camPos[2];
		const fl = Math.hypot(fx, fy, fz);
		this.camFwd = [fx / fl, fy / fl, fz / fl];
		this.renderer.setCamera(this.view, this.proj, this.camPos);
	}

	// ════════════════════════════════════════════════════════════
	//  loop
	// ════════════════════════════════════════════════════════════

	private loop = (now: number) => {
		if (!this.running) return;
		this.raf = requestAnimationFrame(this.loop);
		// Pacing, to keep phones cool and batteries alive:
		//  · never draw faster than 60 fps, whatever the display refresh
		//  · a paused game redraws a few times a second
		//  · when nothing is being touched and nothing is burning, drop to 30 fps
		if (now - this.last < 1000 / 60 - 0.5) return;
		if (this.paused) {
			const animating = this.particles.n > 0 || Math.abs(this.fade - this.fadeTo) > 0.01;
			if (now - this.last < 1000 / (animating ? 30 : 5) - 0.5) return;
		}
		const c0 = this.cloth;
		const busy =
			this.ptrs.size > 0 ||
			this.anchor !== null ||
			this.reticleTrail.length > 0 ||
			now - this.lastInput < 2500 ||
			(c0 !== null && c0.nBurning > 0) ||
			this.crackers.length > 0 ||
			this.doneTimer >= 0 ||
			Math.abs(this.fade - this.fadeTo) > 0.01 ||
			this.shake > 0 ||
			this.blast > 0;
		if (!busy && now - this.last < 1000 / 30 - 0.5) return;
		const raw = now - this.last;
		this.last = now;
		const dt = Math.min(0.05, raw / 1000);
		this.frameMs += (raw - this.frameMs) * 0.05;
		this.fpsAcc += raw;
		if (++this.fpsN >= 30) {
			this.fps = Math.round(30000 / this.fpsAcc);
			this.fpsAcc = 0;
			this.fpsN = 0;
		}
		if (busy) this.adapt(raw);

		const cloth = this.cloth;
		// dip to black quickly, come back up gently
		this.fade += (this.fadeTo - this.fade) * Math.min(1, dt * (this.fadeTo > this.fade ? 11 : 4));
		if (cloth && !this.paused) {
			const simDt = dt * (this.slowmo ? 0.28 : 1);
			this.time += simDt;
			this.wind.update(simDt);
			this.acc += simDt;
			let steps = Math.floor(this.acc / DT);
			if (steps > MAX_STEPS) {
				steps = MAX_STEPS;
				this.acc = 0;
			} else this.acc -= steps * DT;
			if (steps > 0) {
				this.heldTools(simDt);
				if (this.clothAwake) {
					cloth.prepare(this.wind);
					for (let s = 0; s < steps; s++) cloth.substep(steps - s);
					cloth.updateNormals();
					cloth.updateState(simDt);
				}
				this.updateCrackers(simDt);
				this.drainEvents();
				this.ambient(simDt);
			}
			if (this.started && this.state === "playing") this.stats.time += simDt;
			this.checkAcc += dt;
			if (this.checkAcc > 0.16) {
				this.checkAcc = 0;
				this.evaluate();
			}
			this.hudAcc += dt;
			if (this.hudAcc > 0.1) {
				this.hudAcc = 0;
				this.pushHud();
			}
			if (this.doneTimer >= 0) {
				this.doneTimer -= dt;
				if (this.doneTimer < 0) this.finish();
			}
		}
		// Celebrations and loose fibres keep falling behind a result card. Menus still
		// pause the cloth, the clock and fuel; cosmetic particles fade out naturally.
		this.particles.update(dt * (this.slowmo && !this.paused ? 0.28 : 1), this.time);

		// effects that decay in real time
		this.shake *= 0.002 ** dt;
		if (this.shake < 0.0002) this.shake = 0;
		this.flash *= 0.0005 ** dt;
		this.boomLight *= 0.001 ** dt;
		if (this.blast > 0) this.blast = Math.max(0, this.blast - dt * 2.4);
		const f = this.frame;
		f.time = this.time;
		f.shakeX = !this.reducedMotion && this.shake ? rand(-this.shake, this.shake) : 0;
		f.shakeY = !this.reducedMotion && this.shake ? rand(-this.shake, this.shake) : 0;
		f.fade = clamp(this.fade, 0, 1);
		f.flash = this.reducedMotion ? 0 : this.flash;
		f.blast = this.reducedMotion ? 0 : this.blast;
		f.blastX = this.boomPos[0];
		f.blastY = this.boomPos[1];
		f.blastZ = this.boomPos[2];
		f.flicker = this.env.flicker
			? 1 +
				0.16 * Math.sin(this.time * 11) * Math.sin(this.time * 4.3) +
				0.07 * Math.sin(this.time * 27)
			: 1;
		this.lightFrame(f);
		this.renderer.render(f, this.particles);
		this.tickReticle(dt);
	};

	/** Step the render quality down if this device can't hold a smooth frame rate. */
	private adapt(raw: number) {
		if (!this.autoQuality || this.tier === "low" || this.paused) return;
		if (raw > 26 && raw < 200) this.slowFrames += 2;
		else if (this.slowFrames > 0) this.slowFrames--;
		if (this.slowFrames > 180) {
			this.slowFrames = 0;
			this.tier = this.tier === "high" ? "medium" : "low";
			this.renderer.setQuality(QUALITY[this.tier]);
			this.applyClothQuality();
			this.renderer.resize(this.cssW, this.cssH, window.devicePixelRatio || 1);
			this.cb.onQuality?.(this.tier);
		}
	}

	/** One moving light for whatever is burning brightest: fire, torch or blast. */
	private lightFrame(f: Frame) {
		const c = this.cloth;
		let i = 0;
		if (c && c.nBurning > 0) {
			let sx = 0,
				sy = 0,
				sz = 0,
				n = 0;
			const step = Math.max(1, (c.np / 60) | 0);
			for (let p = 0; p < c.np; p += step) {
				if (!c.burning[p]) continue;
				sx += c.pos[p * 3];
				sy += c.pos[p * 3 + 1];
				sz += c.pos[p * 3 + 2];
				n++;
			}
			if (n) {
				const k = 0.12;
				this.fire[0] += (sx / n - this.fire[0]) * k;
				this.fire[1] += (sy / n - this.fire[1]) * k;
				this.fire[2] += (sz / n + 0.12 - this.fire[2]) * k;
			}
			i =
				Math.min(1.6, 0.35 + Math.sqrt(c.nBurning) * 0.14) *
				(0.8 + 0.2 * Math.sin(this.time * 31) * Math.sin(this.time * 13));
		} else if (this.torchOn) {
			this.fire = [this.torchPos[0], this.torchPos[1], this.torchPos[2] + 0.1];
			i = 0.45 + 0.1 * Math.sin(this.time * 40);
		}
		this.fireI += (i - this.fireI) * 0.2;
		if (this.boomLight > 0.02 && this.boomLight > this.fireI) {
			f.fireX = this.boomPos[0];
			f.fireY = this.boomPos[1];
			f.fireZ = this.boomPos[2] + 0.15;
			f.fireI = this.boomLight;
		} else {
			f.fireX = this.fire[0];
			f.fireY = this.fire[1];
			f.fireZ = this.fire[2];
			f.fireI = this.fireI;
		}
		audio.setFire(!this.paused && c ? Math.min(1, c.nBurning / 70) : 0);
		audio.setWind(this.paused ? 0 : this.wind.speed);
	}

	// ════════════════════════════════════════════════════════════
	//  input
	// ════════════════════════════════════════════════════════════

	private bindInput() {
		const cv = this.canvas;
		const pos = (e: PointerEvent) => [e.clientX - this.rectLeft, e.clientY - this.rectTop];
		const startPointer = (e: PointerEvent, x: number, y: number) => {
			const p: Ptr = {
				id: e.pointerId,
				x,
				y,
				px: x,
				py: y,
				vx: 0,
				vy: 0,
				moved: false,
				t: e.timeStamp,
				downX: x,
				downY: y,
				travel: 0,
				grab: null,
				plx: 0,
				ply: 0,
				plz: 0,
				cut: false,
			};
			this.ptrs.set(e.pointerId, p);
			try {
				cv.setPointerCapture(e.pointerId);
			} catch {
				/* not capturable */
			}
			if (!this.started && this.state === "playing") this.started = true;
			this.toolDown(p);
			if (p.grab || this.tool !== "hand") this.wakeCloth();
		};
		const down = (e: PointerEvent) => {
			audio.wake();
			this.lastInput = performance.now();
			this.syncRect();
			if (this.paused || !this.cloth || this.state === "done" || this.state === "failed") return;
			const [x, y] = pos(e);
			this.reticleX = x;
			this.reticleY = y;
			this.reticleVisible = true;
			if (e.pointerType === "mouse" && e.button === 2) {
				if (this.tool === "hand") {
					this.placeAnchor(x, y, "right");
					try {
						cv.setPointerCapture(e.pointerId);
					} catch {
						/* not capturable */
					}
				}
				return;
			}
			if (e.pointerType === "mouse" && e.button !== 0) return;
			if (e.pointerType === "mouse" && e.shiftKey && this.tool === "hand" && !this.anchor) {
				if (this.placeAnchor(x, y, "shift")) return;
			}
			// only the hand is multi-touch; every other tool follows the first finger
			if (this.tool !== "hand" && this.ptrs.size > 0) return;
			startPointer(e, x, y);
			this.pushReticle(true);
		};
		const movePoint = (e: PointerEvent) => {
			const p = this.ptrs.get(e.pointerId);
			if (!p) return;
			const [x, y] = pos(e);
			const now = performance.now();
			this.lastInput = now;
			this.reticleX = x;
			this.reticleY = y;
			this.reticleVisible = true;
			this.reticleDirty = true;
			// The dispatch event often repeats the final coalesced sample. Counting
			// that zero-distance sample halves blade velocity on touch devices.
			if (x === p.x && y === p.y) return;
			const dt = Math.max(1, e.timeStamp - p.t);
			const vx = ((x - p.x) / dt) * 1000;
			const vy = ((y - p.y) / dt) * 1000;
			if (!p.moved) {
				p.vx = vx;
				p.vy = vy;
				p.moved = true;
			} else {
				p.vx = p.vx * 0.5 + vx * 0.5;
				p.vy = p.vy * 0.5 + vy * 0.5;
			}
			p.t = e.timeStamp;
			p.px = p.x;
			p.py = p.y;
			p.x = x;
			p.y = y;
			p.travel += Math.hypot(x - p.px, y - p.py);
			if (!this.paused) this.toolMove(p);
		};
		const move = (e: PointerEvent) => {
			if (
				e.pointerType === "mouse" &&
				typeof e.buttons === "number" &&
				!this.paused &&
				this.cloth &&
				this.state !== "done" &&
				this.state !== "failed"
			) {
				if (this.anchor?.mode === "right" && (e.buttons & 2) === 0) {
					this.releaseAnchor();
				}
				if (this.tool === "hand" && this.anchor?.mode === "right") {
					if ((e.buttons & 1) !== 0 && !this.ptrs.has(e.pointerId)) {
						const [x, y] = pos(e);
						startPointer(e, x, y);
					} else if ((e.buttons & 1) === 0 && this.ptrs.has(e.pointerId)) {
						const p = this.ptrs.get(e.pointerId);
						if (p) {
							this.ptrs.delete(e.pointerId);
							this.toolUp(p);
						}
					}
				}
			}
			if (this.ptrs.has(e.pointerId)) {
				// Touchscreens merge samples. Preserve the actual curve and event timing so a
				// fast stroke does not shortcut a corner or depend on how long this handler takes.
				const samples = e.getCoalescedEvents?.() ?? [];
				if (samples.length) {
					const stride = Math.max(1, Math.ceil(samples.length / 32));
					for (let i = 0; i < samples.length; i += stride) movePoint(samples[i]);
				}
				movePoint(e);
				this.pushReticle(false);
			} else if (e.pointerType !== "touch") {
				const [x, y] = pos(e);
				this.reticleX = x;
				this.reticleY = y;
				this.reticleVisible = !this.paused;
				this.reticleDirty = true;
				const now = performance.now();
				if (this.cloth && !this.paused && now - this.lastHoverPick > 32) {
					this.lastHoverPick = now;
					this.reticleOverCloth = this.pick(x, y);
				}
				this.pushReticle(false);
			}
		};
		const up = (e: PointerEvent) => {
			if (
				e.pointerType === "mouse" &&
				this.anchor?.mode === "right" &&
				(e.button === 2 || (typeof e.buttons === "number" && (e.buttons & 2) === 0))
			) {
				this.releaseAnchor();
			}
			const p = this.ptrs.get(e.pointerId);
			if (p) {
				// Some devices deliver the final position only on release.
				movePoint(e);
				this.ptrs.delete(e.pointerId);
				this.toolUp(p);
			}
			if (e.pointerType === "touch" && this.ptrs.size === 0) this.reticleVisible = false;
			else if (e.pointerType !== "touch") {
				const [ux, uy] = pos(e);
				if (ux < 0 || uy < 0 || ux > this.cssW || uy > this.cssH) {
					this.reticleVisible = false;
					this.reticleOverCloth = false;
				}
			}
			this.pushReticle(true);
		};
		const cancel = (e: PointerEvent) => {
			if (this.anchor?.mode === "right") this.releaseAnchor();
			const p = this.ptrs.get(e.pointerId);
			if (p) {
				this.ptrs.delete(e.pointerId);
				this.toolUp(p, true);
			}
			if (e.pointerType === "touch" && this.ptrs.size === 0) this.reticleVisible = false;
			else if (e.pointerType !== "touch") {
				const [cx, cy] = pos(e);
				if (cx < 0 || cy < 0 || cx > this.cssW || cy > this.cssH) {
					this.reticleVisible = false;
					this.reticleOverCloth = false;
				}
			}
			this.pushReticle(true);
		};
		const leave = () => {
			if (this.ptrs.size === 0 && !this.anchor) {
				this.reticleVisible = false;
				this.reticleOverCloth = false;
				this.pushReticle(true);
			}
		};
		const keyUp = (e: KeyboardEvent) => {
			if (e.key === "Shift" && this.anchor?.mode === "shift") {
				this.releaseAnchor();
				this.pushReticle(true);
			}
		};
		const ctx = (e: Event) => e.preventDefault();
		const blur = () => {
			this.reticleVisible = false;
			this.releaseAll();
		};
		cv.addEventListener("pointerdown", down);
		cv.addEventListener("pointermove", move);
		cv.addEventListener("pointerup", up);
		cv.addEventListener("pointercancel", cancel);
		cv.addEventListener("lostpointercapture", cancel);
		cv.addEventListener("pointerleave", leave);
		cv.addEventListener("contextmenu", ctx);
		window.addEventListener("blur", blur);
		window.addEventListener("keyup", keyUp);
		this.unbind.push(
			() => cv.removeEventListener("pointerdown", down),
			() => cv.removeEventListener("pointermove", move),
			() => cv.removeEventListener("pointerup", up),
			() => cv.removeEventListener("pointercancel", cancel),
			() => cv.removeEventListener("lostpointercapture", cancel),
			() => cv.removeEventListener("pointerleave", leave),
			() => cv.removeEventListener("contextmenu", ctx),
			() => window.removeEventListener("blur", blur),
			() => window.removeEventListener("keyup", keyUp),
		);
	}

	private releaseAll() {
		this.releaseAnchor();
		const pointers = [...this.ptrs.values()];
		this.ptrs.clear();
		for (const p of pointers) this.toolUp(p, true);
		this.peakStrain = 0;
		this.tensionActive = false;
		audio.setTension(0);
		this.wind.jetOn = false;
		this.torchOn = false;
		audio.setSpray(false);
		audio.setBlower(false);
		audio.setTorch(false);
		this.reticleTrail.length = 0;
		this.reticleOverCloth = false;
		this.pushReticle(true);
	}

	private releaseAnchor() {
		if (!this.anchor) return;
		this.cloth?.release(this.anchor.grab);
		this.anchor = null;
		this.reticleDirty = true;
		if (this.ptrs.size === 0) {
			this.peakStrain = 0;
			if (this.tensionActive) {
				audio.setTension(0);
				this.tensionActive = false;
			}
		}
	}

	private placeAnchor(x: number, y: number, mode: "right" | "shift"): boolean {
		this.releaseAnchor();
		const got = this.grabAt(x, y);
		if (!got) return false;
		this.anchor = { grab: got.grab, x, y, mode };
		this.reticleOverCloth = true;
		this.lastActionPan = this.panAt(got.hx);
		if (!this.started && this.state === "playing") this.started = true;
		this.wakeCloth();
		this.fx(6, "medium");
		this.pushReticle(true);
		return true;
	}

	private grabAt(x: number, y: number): { grab: Grab; hx: number; hy: number; hz: number } | null {
		const c = this.cloth;
		if (!c) return null;
		let real = this.pick(x, y);
		let hitTri = real ? c.hitTri : -1;
		if (!real) {
			// forgiving grab: a near miss still takes hold of the closest cloth
			this.project();
			const n = c.pickScreen(x, y, 20);
			if (n >= 0) {
				this.hit[0] = c.pos[n * 3];
				this.hit[1] = c.pos[n * 3 + 1];
				this.hit[2] = c.pos[n * 3 + 2];
				hitTri = c.fanN[n] > 0 ? c.fan[n * MAX_FAN] : -1;
				real = true;
			}
		}
		if (!real) return null;
		const grab = c.grab(this.hit[0], this.hit[1], this.hit[2], CELL * 2.0, hitTri);
		if (!grab) return null;
		return { grab, hx: this.hit[0], hy: this.hit[1], hz: this.hit[2] };
	}

	/** World-space ray through a screen point. */
	private ray(x: number, y: number, out: Float32Array) {
		const m = this.renderer.invVp;
		const nx = (x / this.cssW) * 2 - 1,
			ny = 1 - (y / this.cssH) * 2;
		const w0 = m[3] * nx + m[7] * ny - m[11] + m[15];
		const ax = (m[0] * nx + m[4] * ny - m[8] + m[12]) / w0,
			ay = (m[1] * nx + m[5] * ny - m[9] + m[13]) / w0,
			az = (m[2] * nx + m[6] * ny - m[10] + m[14]) / w0;
		const w1 = m[3] * nx + m[7] * ny + m[11] + m[15];
		const bx = (m[0] * nx + m[4] * ny + m[8] + m[12]) / w1,
			by = (m[1] * nx + m[5] * ny + m[9] + m[13]) / w1,
			bz = (m[2] * nx + m[6] * ny + m[10] + m[14]) / w1;
		const l = Math.hypot(bx - ax, by - ay, bz - az) || 1;
		out[0] = this.camPos[0];
		out[1] = this.camPos[1];
		out[2] = this.camPos[2];
		out[3] = (bx - ax) / l;
		out[4] = (by - ay) / l;
		out[5] = (bz - az) / l;
	}

	private rayBuf = new Float32Array(6);
	private hit = new Float32Array(3);

	/** Where a screen point touches the cloth; falls back to the cloth's rest plane. Returns true on a real hit. */
	private pick(x: number, y: number): boolean {
		const c = this.cloth;
		const r = this.rayBuf;
		this.ray(x, y, r);
		let t = c ? c.raycast(r[0], r[1], r[2], r[3], r[4], r[5]) : -1;
		const real = t > 0;
		if (!real) t = r[5] !== 0 ? -r[2] / r[5] : 3;
		this.hit[0] = r[0] + r[3] * t;
		this.hit[1] = r[1] + r[4] * t;
		this.hit[2] = r[2] + r[5] * t;
		return real;
	}

	private project() {
		this.cloth?.project(this.renderer.vp, this.cssW, this.cssH);
	}

	private canUse(tool: ToolId): boolean {
		const l = this.left[tool];
		if (l === undefined || l > 0) return true;
		this.hint(`Out of ${TOOLS[tool].name.toLowerCase()}`);
		return false;
	}

	private spend(tool: ToolId, amount: number) {
		this.stats.used[tool] = (this.stats.used[tool] ?? 0) + amount;
		const l = this.left[tool];
		if (l !== undefined) this.left[tool] = Math.max(0, l - amount);
	}

	private hint(msg: string) {
		const now = performance.now();
		if (now - this.lastHint < 2500) return;
		this.lastHint = now;
		this.cb.onHint?.(msg);
	}

	private panAt(x: number): number {
		const hw = Math.max(0.35, this.clothW * 0.65);
		return clamp(x / hw, -0.7, 0.7);
	}

	private panScreen(sx: number): number {
		if (this.cssW <= 1) return 0;
		return clamp(((sx / this.cssW) * 2 - 1) * 0.7, -0.7, 0.7);
	}

	private checkAutoSwitch() {
		const lv = this.level;
		if (!lv || this.state === "done" || this.state === "failed") return;
		const curLeft = this.left[this.tool];
		if (curLeft === undefined || curLeft > 0) return;
		let next: ToolId | undefined;
		if (lv.tools.includes("hand") && (this.left.hand === undefined || this.left.hand > 0)) {
			next = "hand";
		} else {
			next = lv.tools.find((t) => {
				if (t === this.tool) return false;
				const rem = this.left[t];
				return rem === undefined || rem > 0;
			});
		}
		if (next && next !== this.tool) {
			this.tool = next;
			this.reticleTrail.length = 0;
			this.cb.onToolAutoSwitch?.(next);
			this.pushHud();
			this.pushReticle(true);
		}
	}

	private toolDown(p: Ptr) {
		const c = this.cloth;
		if (!c) return;
		const tool = this.tool;
		if (!this.canUse(tool)) return;
		switch (tool) {
			case "hand": {
				const got = this.grabAt(p.x, p.y);
				this.reticleOverCloth = Boolean(got);
				if (got) {
					p.grab = got.grab;
					p.plx = got.hx;
					p.ply = got.hy;
					p.plz = got.hz;
					if (this.level?.id === "title") this.started = true;
					this.lastActionPan = this.panAt(got.hx);
					this.fx(6, "low");
				}
				break;
			}
			case "scissors":
			case "blade":
				c.beginStroke();
				this.cutThisStroke = false;
				this.reticleTrail = [{ x: p.x, y: p.y, age: 0 }];
				break;
			case "torch":
				audio.torchStrike(this.panScreen(p.x));
				audio.setTorch(true);
				break;
			case "water":
				audio.setSpray(true);
				break;
			case "blower":
				audio.setBlower(true);
				break;
			case "pin": {
				this.project();
				const n = c.pickScreen(p.x, p.y, 30);
				if (n >= 0) {
					c.togglePin(n);
					this.spend("pin", 1);
					this.rebuildProps();
					const pan = this.panScreen(p.x);
					this.lastActionPan = pan;
					audio.pin(pan);
					this.fx(10, "medium");
				}
				break;
			}
			case "needle":
				this.sew(p);
				break;
			case "cracker": {
				const real = this.pick(p.x, p.y);
				this.reticleOverCloth = real;
				if (!real) break;
				let n = -1;
				if (real) {
					this.project();
					n = c.pickScreen(p.x, p.y, 40);
				}
				this.crackers.push({
					p: n,
					t: 0.75,
					x: this.hit[0],
					y: this.hit[1],
					z: this.hit[2] + 0.02,
				});
				this.spend("cracker", 1);
				const pan = this.panAt(this.hit[0]);
				this.lastActionPan = pan;
				audio.fuse(pan);
				this.fx(8, "medium");
				break;
			}
		}
	}

	/** Pick a point along the pointer ray. Lift loose folds toward the player
	 * as the hand travels, then add a smaller lift when the fabric resists.
	 * A stationary hold or motion inside the safe radius adds no force. */
	private updateGrip(p: Ptr, grab: Grab) {
		const r = this.rayBuf;
		this.ray(p.x, p.y, r);
		const f = this.camFwd;
		const den = r[3] * f[0] + r[4] * f[1] + r[5] * f[2];
		if (Math.abs(den) < 1e-5) return;
		const t = ((p.plx - r[0]) * f[0] + (p.ply - r[1]) * f[1] + (p.plz - r[2]) * f[2]) / den;
		const travel = Math.hypot(
			r[0] + r[3] * t - p.plx,
			r[1] + r[4] * t - p.ply,
			r[2] + r[5] * t - p.plz,
		);
		const slack = this.cloth?.pullThreshold ?? 0.045;
		const lift = clamp((travel - slack) / 0.24, 0, 1);
		const depth = lift * lift * (3 - 2 * lift) * (0.105 + Math.min(0.065, grab.strain * 0.28));
		const reach = t - depth;
		grab.tx = r[0] + r[3] * reach;
		grab.ty = Math.max(0.02, r[1] + r[4] * reach);
		grab.tz = r[2] + r[5] * reach;
	}

	private toolMove(p: Ptr) {
		const c = this.cloth;
		if (!c) return;
		switch (this.tool) {
			case "hand": {
				if (!p.grab) break;
				this.updateGrip(p, p.grab);
				this.lastActionPan = this.panAt(p.grab.tx);
				break;
			}
			case "scissors": {
				this.pushTrailPoint(p.x, p.y);
				if (!this.canUse("scissors")) break;
				const d = Math.hypot(p.x - p.px, p.y - p.py);
				if (d < 0.5) break;
				this.project();
				const n = c.cutSegment(p.px, p.py, p.x, p.y, 0.12);
				if (n) this.afterCut(p, n, false);
				break;
			}
			case "blade": {
				this.pushTrailPoint(p.x, p.y);
				if (!this.canUse("blade")) break;
				const sp = Math.hypot(p.vx, p.vy);
				const bladeMin =
					this.cssW > 10 ? clamp(Math.min(this.cssW, this.cssH) * 0.65, 320, 520) : 520;
				if (sp < bladeMin) break;
				this.project();
				const n = c.cutSegment(p.px, p.py, p.x, p.y, 0.5);
				if (n) this.afterCut(p, n, true);
				break;
			}
			case "needle":
				this.sew(p);
				break;
			default:
				break;
		}
	}

	private afterCut(p: Ptr, n: number, blade: boolean) {
		p.cut = true;
		this.cutThisStroke = true;
		const pan = this.panScreen(p.x);
		this.lastActionPan = pan;
		const now = performance.now();
		if (blade) {
			if (now - this.lastSnip > 110) {
				audio.slash(clamp(Math.hypot(p.vx, p.vy) / 2600, 0.2, 1), this.fabric.sound, pan);
				this.lastSnip = now;
				this.fx(12, "medium");
			}
			if (this.tier !== "low" && this.pick(p.x, p.y)) {
				this.particles.emit(
					P_GLINT,
					this.hit[0],
					this.hit[1],
					this.hit[2] + 0.018,
					rand(-0.2, 0.2),
					rand(-0.1, 0.25),
					0.08,
					rand(0.12, 0.22),
					0.032,
					2.8,
					2.9,
					3.2,
					0.9,
				);
				this.particles.emit(
					P_SPARK,
					this.hit[0],
					this.hit[1],
					this.hit[2] + 0.015,
					rand(-0.7, 0.7),
					rand(-0.3, 0.9),
					rand(0.1, 0.6),
					rand(0.12, 0.24),
					0.004,
					2.6,
					2.7,
					3.0,
					0.85,
				);
			}
		} else if (now - this.lastSnip > 150) {
			audio.snip(this.fabric.sound, {
				pan,
				speed: clamp(Math.hypot(p.vx, p.vy) / 1400, 0.2, 1.5),
				tapSnip: false,
			});
			this.lastSnip = now;
			this.fx(5, "medium");
			if (this.tier !== "low" && this.pick(p.x, p.y)) {
				this.particles.emit(
					P_GLINT,
					this.hit[0],
					this.hit[1],
					this.hit[2] + 0.018,
					0,
					0.05,
					0.05,
					0.16,
					0.026,
					2.4,
					2.5,
					2.7,
					0.85,
				);
			}
		}
		void n;
	}

	private sew(p: Ptr) {
		const c = this.cloth;
		if (!c) return;
		this.project();
		const m = c.sewAt(p.x, p.y, 38);
		if (m > 0) {
			const pan = this.panScreen(p.x);
			this.lastActionPan = pan;
			audio.sew(pan);
			this.fx(4, "low");
			this.spend("needle", 0);
			this.pick(p.x, p.y);
			this.particles.emit(
				P_GLINT,
				this.hit[0],
				this.hit[1],
				this.hit[2] + 0.02,
				0,
				0.08,
				0.06,
				0.22,
				0.024,
				1.2,
				2.4,
				1.5,
				0.85,
			);
			for (let i = 0; i < 2; i++)
				this.particles.emit(
					P_SPARK,
					this.hit[0],
					this.hit[1],
					this.hit[2] + 0.02,
					rand(-0.3, 0.3),
					rand(0, 0.5),
					rand(0, 0.3),
					0.25,
					0.006,
					0.6,
					1,
					0.7,
					0.8,
				);
		}
	}

	/** `forced`: the pointer was taken away (pause, tool change), not lifted by the player. */
	private toolUp(p: Ptr, forced = false) {
		const c = this.cloth;
		if (p.grab && c) c.release(p.grab);
		p.grab = null;
		if (!c) return;
		const tool = this.tool;
		if (tool === "scissors" || tool === "blade") {
			// a tap with the scissors is a single snip
			if (tool === "scissors" && !forced && p.travel < 8 && this.canUse("scissors")) {
				this.project();
				c.beginStroke();
				const half = (CELL * 1.5 * this.cssH) / (2 * Math.tan(FOV / 2) * this.camPos[2]);
				const n = c.cutSegment(p.x - half, p.y, p.x + half, p.y, 0.12);
				audio.snip(this.fabric.sound, { pan: this.panScreen(p.x), tapSnip: true });
				this.fx(6, "medium");
				if (n && this.tier !== "low" && this.pick(p.x, p.y)) {
					this.particles.emit(
						P_GLINT,
						this.hit[0],
						this.hit[1],
						this.hit[2] + 0.018,
						0,
						0.06,
						0.06,
						0.18,
						0.03,
						2.6,
						2.7,
						2.9,
						0.9,
					);
				}
				if (n) this.cutThisStroke = true;
			}
			if (tool === "blade" && !forced && !this.cutThisStroke && p.travel > 70) {
				this.hint("Slash faster for the blade to bite");
			}
			if (this.cutThisStroke) {
				c.endStroke();
				this.stats.strokes++;
				this.spend(tool, 1);
				this.cutThisStroke = false;
			}
		}
		if (this.ptrs.size === 0) {
			this.wind.jetOn = false;
			this.torchOn = false;
			audio.setSpray(false);
			audio.setBlower(false);
			audio.setTorch(false);
			if (!this.anchor) {
				this.peakStrain = 0;
				if (this.tensionActive) {
					audio.setTension(0);
					this.tensionActive = false;
				}
			}
			if (!forced || (!this.paused && this.state === "playing" && (this.left[this.tool] ?? 1) <= 0))
				this.checkAutoSwitch();
		}
	}

	/** Tools that act for as long as they are held. */
	private heldTools(dt: number) {
		const c = this.cloth;
		if (!c) return;
		this.torchOn = false;
		this.wind.jetOn = false;
		let peakTension = 0;
		let peakLag = 0;
		let tensionX = 0;
		const sampleGrab = (g: Grab) => {
			const lagNorm = clamp(g.strain / 0.22, 0, 1);
			const tNorm = clamp(Math.max(g.tension, lagNorm * 0.75), 0, 1);
			if (tNorm > peakTension) {
				peakTension = tNorm;
				tensionX = g.tx;
			}
			if (g.strain > peakLag) peakLag = g.strain;
		};
		if (this.anchor) sampleGrab(this.anchor.grab);
		for (const p of this.ptrs.values()) {
			if (p.grab) {
				if (p.moved) this.updateGrip(p, p.grab);
				sampleGrab(p.grab);
				continue;
			}
			const tool = this.tool;
			if (tool !== "torch" && tool !== "water" && tool !== "blower") continue;
			const l = this.left[tool];
			if (l !== undefined && l <= 0) {
				this.canUse(tool);
				audio.setSpray(false);
				audio.setBlower(false);
				audio.setTorch(false);
				continue;
			}
			const toolDt = Math.min(dt, l ?? dt);
			this.spend(tool, toolDt);
			const real = this.pick(p.x, p.y);
			this.reticleOverCloth = real;
			const hx = this.hit[0],
				hy = this.hit[1],
				hz = this.hit[2];
			const pan = this.panAt(hx);
			this.lastActionPan = pan;
			const pxPerM = this.cssH / (2 * Math.tan(FOV / 2) * this.camPos[2]);
			if (tool === "torch") {
				this.project();
				const lit = c.heatAt(p.x, p.y, 0.07 * pxPerM, toolDt * 3.4);
				if (lit) {
					audio.ignite(pan);
					this.fx(10, "medium");
				}
				this.torchOn = true;
				this.torchPos = [hx, hy, hz];
				// the flame itself
				for (let i = 0; i < 3; i++)
					this.particles.emit(
						P_FLAME,
						hx + rand(-0.012, 0.012),
						hy + rand(-0.01, 0.01),
						hz + 0.03,
						rand(-0.12, 0.12),
						rand(0.3, 0.7),
						rand(0, 0.1),
						rand(0.18, 0.32),
						rand(0.03, 0.05),
						3.2,
						1.9,
						0.7,
						0.9,
					);
				if (!real && Math.random() < dt * 2) this.hint("Hold the flame on the cloth");
				if (c.fabric.flammability <= 0 && real) this.hint(`${c.fabric.name} will not burn`);
			} else if (tool === "water") {
				this.project();
				const out = c.wetAt(p.x, p.y, 0.1 * pxPerM, toolDt * 2.4);
				if (out) audio.hiss(pan);
				if (real && this.time - this.lastSplash > 0.18) {
					this.lastSplash = this.time;
					audio.splash(pan, 0.7);
				}
				// spray from the nozzle toward the cloth
				const r = this.rayBuf;
				for (let i = 0; i < 4; i++) {
					const sx = hx - r[3] * 0.5 + rand(-0.02, 0.02),
						sy = hy - r[4] * 0.5 + rand(-0.02, 0.02),
						sz = hz - r[5] * 0.5;
					this.particles.emit(
						P_MIST,
						sx,
						sy,
						sz,
						r[3] * 3.4 + rand(-0.5, 0.5),
						r[4] * 3.4 + rand(-0.4, 0.6),
						r[5] * 3.4,
						0.16,
						rand(0.006, 0.012),
						0.75,
						0.88,
						1,
						0.5,
					);
				}
				// the jet pushes the cloth back a little
				this.jet(hx, hy, hz, 5);
			} else {
				this.jet(hx, hy, hz, 17);
				if (Math.random() < dt * 30) {
					const r = this.rayBuf;
					this.particles.emit(
						P_MOTE,
						hx + rand(-0.15, 0.15),
						hy + rand(-0.15, 0.15),
						hz + 0.5,
						r[3] * 6,
						r[4] * 6,
						r[5] * 6,
						0.3,
						0.006,
						0.8,
						0.9,
						1,
						0.5,
					);
				}
			}
		}
		this.peakStrain = peakTension;
		if (peakTension > 0.02) {
			audio.setTension(peakTension, this.fabric.sound, this.panAt(tensionX));
			this.tensionActive = true;
			if (peakLag > 0.24 && c.tearCount === this.stats.tears && this.fabric.strength > 5000) {
				this.hint(`${this.fabric.name} is too tough to rip bare-handed`);
			}
		} else if (this.tensionActive) {
			audio.setTension(0);
			this.tensionActive = false;
		}
	}

	private jet(hx: number, hy: number, hz: number, power: number) {
		const r = this.rayBuf;
		const w = this.wind;
		w.jetOn = true;
		w.jx = hx - r[3] * 0.8;
		w.jy = hy - r[4] * 0.8;
		w.jz = hz - r[5] * 0.8;
		w.jdx = r[3];
		w.jdy = r[4];
		w.jdz = r[5];
		w.jetPower = power;
		w.jetRadius = 0.3;
	}

	private updateCrackers(dt: number) {
		const c = this.cloth;
		if (!c) return;
		for (let i = this.crackers.length - 1; i >= 0; i--) {
			const k = this.crackers[i];
			if (k.p >= 0 && c.alive[k.p]) {
				k.x = c.pos[k.p * 3];
				k.y = c.pos[k.p * 3 + 1];
				k.z = c.pos[k.p * 3 + 2] + 0.02;
			}
			k.t -= dt;
			// the fuse spits
			if (Math.random() < dt * 60)
				this.particles.emit(
					P_SPARK,
					k.x,
					k.y,
					k.z,
					rand(-0.8, 0.8),
					rand(0.2, 1.4),
					rand(0, 0.8),
					rand(0.12, 0.3),
					0.006,
					3,
					2.2,
					0.8,
					1,
				);
			this.particles.emit(P_FLAME, k.x, k.y, k.z, 0, 0.1, 0, 0.05, 0.02, 2.5, 0.5, 0.2, 0.9);
			if (k.t <= 0) {
				this.crackers.splice(i, 1);
				this.explode(k.x, k.y, k.z);
			}
		}
		if (this.crackers.length === 0) {
			if (this.renderer.dynamicProps.length > 0) this.renderer.dynamicProps = [];
		} else {
			const dyn: Prop[] = [];
			for (let i = 0; i < this.crackers.length; i++) {
				const k = this.crackers[i];
				dyn.push(...crackerProps(k.x, k.y, k.z - 0.02, clamp(k.t / 0.75, 0, 1)));
			}
			this.renderer.dynamicProps = dyn;
		}
	}

	private explode(x: number, y: number, z: number) {
		const c = this.cloth;
		if (!c) return;
		c.explode(x, y, z, 0.3, 46);
		this.rebuildProps();
		const ps = this.particles;
		ps.emit(P_FLASH, x, y, z + 0.05, 0, 0, 0, 0.16, 0.34, 3.5, 2.6, 1.4, 1);
		ps.emit(P_RING, x, y, z + 0.04, 0, 0, 0, 0.36, 0.12, 2.8, 1.8, 0.9, 0.9);
		for (let i = 0; i < 46; i++) {
			const a = Math.random() * TAU,
				e = rand(-1, 1),
				sp = rand(1.5, 6.5);
			const ce = Math.sqrt(1 - e * e);
			ps.emit(
				P_SPARK,
				x,
				y,
				z,
				Math.cos(a) * ce * sp,
				e * sp + 1,
				Math.abs(Math.sin(a) * ce) * sp * 0.6,
				rand(0.25, 0.7),
				rand(0.004, 0.009),
				3,
				2.2,
				1,
				1,
			);
		}
		for (let i = 0; i < 9; i++)
			ps.emit(
				P_SMOKE,
				x + rand(-0.08, 0.08),
				y + rand(-0.08, 0.08),
				z + 0.04,
				rand(-0.4, 0.4),
				rand(0.2, 0.9),
				rand(0, 0.3),
				rand(0.9, 1.7),
				rand(0.1, 0.2),
				0.16,
				0.15,
				0.15,
				0.55,
			);
		const t = this.threadCol;
		for (let i = 0; i < 24; i++)
			ps.emit(
				P_FIBER,
				x + rand(-0.08, 0.08),
				y + rand(-0.08, 0.08),
				z,
				rand(-2.5, 2.5),
				rand(-1, 3),
				rand(0, 2),
				rand(0.8, 1.8),
				rand(0.012, 0.03),
				t[0] * 0.5,
				t[1] * 0.5,
				t[2] * 0.5,
				1,
			);
		this.shake = 0.014;
		this.flash = 0.5;
		this.blast = 1;
		this.boomLight = 3.2;
		this.boomPos = [x, y, z];
		const pan = this.panAt(x);
		this.lastActionPan = pan;
		audio.boom(pan);
		this.fx([30, 20, 60], "high");
	}

	// ════════════════════════════════════════════════════════════
	//  effects
	// ════════════════════════════════════════════════════════════

	private sampleWet(x: number, y: number): number {
		const c = this.cloth;
		if (!c || !c.anyWet) return 0;
		let best = Number.POSITIVE_INFINITY;
		let w = 0;
		const step = Math.max(1, (c.np / 180) | 0);
		for (let p = 0; p < c.np; p += step) {
			if (!c.alive[p]) continue;
			const dx = c.pos[p * 3] - x;
			const dy = c.pos[p * 3 + 1] - y;
			const d2 = dx * dx + dy * dy;
			if (d2 < best) {
				best = d2;
				w = c.wet[p];
			}
		}
		return best < 0.04 ? w : 0;
	}

	private drainEvents() {
		const c = this.cloth;
		if (!c) return;
		const ev = c.ev;
		const ps = this.particles;
		const t = this.threadCol;
		let tears = 0,
			mag = 0,
			tearX = 0,
			tearY = 0,
			cuts = 0,
			cutX = 0,
			burns = 0;
		let debris = this.tier === "low" ? 8 : this.tier === "medium" ? 12 : 18;
		const mail = c.fabric.look.metal > 0.5;
		for (let i = 0; i < c.evN; i++) {
			const o = i * EV_STRIDE;
			const type = ev[o],
				x = ev[o + 1],
				y = ev[o + 2],
				z = ev[o + 3];
			if (type === EV_TEAR) {
				tears++;
				mag += ev[o + 7];
				tearX += x;
				tearY += y;
				if (mail && debris > 0) {
					const n = Math.min(3, debris);
					debris -= n;
					for (let k = 0; k < n; k++)
						ps.emit(
							P_SPARK,
							x,
							y,
							z + 0.01,
							rand(-1.6, 1.6),
							rand(-0.5, 2),
							rand(0, 1.2),
							rand(0.15, 0.4),
							0.005,
							3,
							2.4,
							1.2,
							1,
						);
				} else if (!mail && debris > 0 && Math.random() < 0.55) {
					debris--;
					ps.emit(
						P_FIBER,
						x + rand(-0.008, 0.008),
						y + rand(-0.008, 0.008),
						z + 0.006,
						ev[o + 4] * 0.08 + rand(-0.12, 0.12),
						rand(-0.15, 0.3),
						rand(0.02, 0.18),
						rand(0.3, 0.65),
						rand(0.002, 0.005),
						t[0] * rand(0.5, 0.8),
						t[1] * rand(0.5, 0.8),
						t[2] * rand(0.5, 0.8),
						1,
					);
				}
			} else if (type === EV_CUT) {
				cuts++;
				cutX += x;
				if (mail && debris > 0) {
					const n = Math.min(4, debris);
					debris -= n;
					for (let k = 0; k < n; k++)
						ps.emit(
							P_SPARK,
							x,
							y,
							z + 0.01,
							rand(-1.8, 1.8),
							rand(-0.4, 2.2),
							rand(0.2, 1.4),
							rand(0.15, 0.4),
							0.005,
							3,
							2.5,
							1.3,
							1,
						);
				} else if (!mail && debris > 0 && Math.random() < 0.3) {
					debris--;
					ps.emit(
						P_FIBER,
						x,
						y,
						z + 0.006,
						rand(-0.3, 0.3),
						rand(-0.1, 0.4),
						rand(0.1, 0.4),
						rand(0.25, 0.5),
						rand(0.002, 0.004),
						t[0] * 0.7,
						t[1] * 0.7,
						t[2] * 0.7,
						1,
					);
				}
			} else if (type === EV_BURN) {
				burns++;
				for (let k = 0; k < 2; k++)
					ps.emit(
						P_EMBER,
						x + rand(-0.02, 0.02),
						y,
						z + 0.01,
						rand(-0.25, 0.25),
						rand(0.2, 0.8),
						rand(-0.1, 0.3),
						rand(0.7, 1.8),
						rand(0.004, 0.008),
						3,
						1.2,
						0.25,
						1,
					);
				if (Math.random() < 0.6)
					ps.emit(
						P_SMOKE,
						x,
						y + 0.02,
						z,
						rand(-0.1, 0.1),
						rand(0.3, 0.6),
						0,
						rand(1.2, 2.2),
						rand(0.05, 0.09),
						0.1,
						0.1,
						0.1,
						0.4,
					);
			} else if (type === EV_STEAM) {
				for (let k = 0; k < 2; k++)
					ps.emit(
						P_STEAM,
						x,
						y,
						z + 0.01,
						rand(-0.15, 0.15),
						rand(0.4, 0.9),
						rand(0, 0.2),
						rand(0.5, 1),
						rand(0.03, 0.06),
						0.9,
						0.93,
						0.96,
						0.35,
					);
				if (Math.random() < 0.3) audio.hiss(this.panAt(x));
			}
		}
		c.evN = 0;
		if (burns > 0 && this.renderer.props.length > this.staticProps.length) this.rebuildProps();
		if (tears) {
			this.stats.tears = c.tearCount;
			const now = performance.now();
			this.ripStreak = now - this.lastRipMs < 450 ? Math.min(20, this.ripStreak + 1) : 1;
			this.lastRipMs = now;
			const mx = tearX / tears;
			const my = tearY / tears;
			const pan = this.panAt(mx);
			this.lastActionPan = pan;
			const wet = this.sampleWet(mx, my);
			let speed = 0;
			for (let i = 0; i < c.grabs.length; i++) {
				const s = c.grabs[i].speed / 2.5;
				if (s > speed) speed = s;
			}
			audio.rip(c.fabric.sound, mag / tears, tears, {
				pan,
				streak: this.ripStreak,
				wet,
				speed: clamp(speed, 0, 2),
			});
			if (tears >= 4) {
				// Feedback never interrupts the simulation or moves the camera.
				this.fx([8, 18, 12], "low");
			} else this.fx(5, "low");
		}
		if (cuts && mail) {
			const pan = this.panAt(cutX / cuts);
			this.lastActionPan = pan;
			audio.rip(c.fabric.sound, 0.4, cuts, { pan });
		}

		// things landing on the floor
		if (c.impactN > 3 && c.impactV > 1.2) {
			const v = clamp((c.impactV - 1) / 4, 0.15, 1);
			audio.thud(v, this.panAt(c.impactX));
			const dusty = this.env.id !== "backyard";
			for (let k = 0; k < 4; k++)
				ps.emit(
					P_PUFF,
					c.impactX + rand(-0.1, 0.1),
					0.02,
					c.impactZ + rand(-0.05, 0.05),
					rand(-0.5, 0.5),
					rand(0.05, 0.3),
					rand(-0.1, 0.3),
					rand(0.6, 1.2),
					rand(0.06, 0.12),
					dusty ? 0.5 : 0.3,
					dusty ? 0.46 : 0.36,
					dusty ? 0.4 : 0.2,
					0.16 * v,
				);
		}
		c.impactN = 0;
		c.impactV = 0;
	}

	/** Flames, drips and the motes that hang in each room's air. */
	private ambient(dt: number) {
		const c = this.cloth;
		const ps = this.particles;
		if (!c) return;
		if (c.nBurning > 0) {
			// sample the burning particles; budget stays flat however big the fire
			const want = Math.min(26, 4 + c.nBurning * 0.5);
			const start = (Math.random() * c.np) | 0;
			let made = 0;
			for (let k = 0; k < c.np && made < want; k++) {
				const p = (start + k * 7) % c.np;
				if (!c.burning[p]) continue;
				const x = c.pos[p * 3],
					y = c.pos[p * 3 + 1],
					z = c.pos[p * 3 + 2];
				ps.emit(
					P_FLAME,
					x + rand(-0.015, 0.015),
					y + rand(-0.01, 0.02),
					z + rand(0.005, 0.03),
					rand(-0.12, 0.12),
					rand(0.35, 0.9),
					rand(-0.05, 0.12),
					rand(0.22, 0.5),
					rand(0.035, 0.075),
					3,
					1.6,
					0.45,
					0.85,
				);
				made++;
				if (Math.random() < 0.12)
					ps.emit(
						P_EMBER,
						x,
						y,
						z + 0.02,
						rand(-0.3, 0.3),
						rand(0.4, 1.2),
						rand(-0.1, 0.3),
						rand(0.8, 2.2),
						rand(0.003, 0.007),
						3,
						1.3,
						0.3,
						1,
					);
				if (Math.random() < 0.14)
					ps.emit(
						P_SMOKE,
						x,
						y + 0.08,
						z,
						rand(-0.1, 0.1),
						rand(0.4, 0.8),
						rand(-0.05, 0.05),
						rand(1.4, 2.6),
						rand(0.06, 0.12),
						0.07,
						0.07,
						0.075,
						0.45,
					);
			}
		}
		if (c.anyWet && Math.random() < dt * 24) {
			const p = (Math.random() * c.np) | 0;
			if (c.alive[p] && c.wet[p] > 0.55) {
				ps.emit(
					P_DROP,
					c.pos[p * 3],
					c.pos[p * 3 + 1] - 0.005,
					c.pos[p * 3 + 2],
					0,
					-0.1,
					0,
					1.6,
					0.007,
					0.7,
					0.85,
					1,
					0.75,
				);
				if (this.time - this.lastDrip > 0.5) {
					this.lastDrip = this.time;
					audio.drip(this.panAt(c.pos[p * 3]));
				}
			}
		}
		// room atmosphere
		if (Math.random() < dt * (this.moteTarget / 6)) {
			const hw = this.clothW * 0.9,
				top = this.topY + 0.3;
			const x = rand(-hw, hw),
				y = rand(0.05, top),
				z = rand(this.env.wallZ * 0.8, 0.7);
			const m = this.env.motes;
			if (m === "dust")
				ps.emit(
					P_MOTE,
					x,
					y,
					z,
					rand(-0.02, 0.02),
					rand(-0.02, 0.01),
					0,
					rand(4, 8),
					rand(0.004, 0.008),
					1,
					0.9,
					0.72,
					0.5,
				);
			else if (m === "pollen")
				ps.emit(
					P_MOTE,
					x,
					y,
					z,
					rand(0.05, 0.2),
					rand(-0.02, 0.04),
					0,
					rand(4, 8),
					rand(0.004, 0.009),
					1,
					1,
					0.8,
					0.55,
				);
			else if (m === "embers")
				ps.emit(
					P_EMBER,
					x,
					rand(0, 0.4),
					z,
					rand(-0.05, 0.1),
					rand(0.15, 0.4),
					0,
					rand(2, 4),
					rand(0.003, 0.006),
					2.5,
					0.9,
					0.2,
					0.9,
				);
			else if (Math.random() < 0.3)
				ps.emit(
					P_PETAL,
					rand(-hw * 1.3, hw),
					top + 0.2,
					z,
					rand(0.1, 0.4),
					rand(-0.3, -0.1),
					0,
					rand(6, 10),
					rand(0.008, 0.014),
					1,
					0.62,
					0.72,
					0.9,
				);
			else
				ps.emit(
					P_MOTE,
					x,
					y,
					z,
					rand(-0.02, 0.02),
					rand(-0.02, 0.01),
					0,
					rand(4, 8),
					rand(0.004, 0.008),
					1,
					0.86,
					0.6,
					0.45,
				);
		}
	}

	private confetti() {
		const ps = this.particles;
		const top = this.topY + 0.35;
		const count = this.reducedMotion
			? 18
			: this.tier === "low"
				? 48
				: this.tier === "high"
					? 120
					: 84;
		for (let i = 0; i < count; i++) {
			const col = CONFETTI[(Math.random() * CONFETTI.length) | 0];
			ps.emit(
				P_CONFETTI,
				rand(-this.clothW * 0.7, this.clothW * 0.7),
				top + rand(-0.1, 0.5),
				rand(-0.2, 0.5),
				rand(-0.45, 0.45),
				rand(-0.3, this.reducedMotion ? 0 : 0.7),
				rand(-0.3, 0.3),
				rand(2.8, 4.5),
				rand(0.008, 0.015),
				col[0],
				col[1],
				col[2],
				1,
			);
		}
	}

	// ════════════════════════════════════════════════════════════
	//  objectives
	// ════════════════════════════════════════════════════════════

	/** Fraction of the hidden picture no longer covered by cloth, sampled on a coarse grid. */
	private revealed(): number {
		const c = this.cloth;
		const a = this.artRect;
		if (!c || !a) return 0;
		const GW = 40,
			GH = 30;
		const cov = this.cover;
		cov.fill(0);
		// project the picture's corners; treat it as an axis-aligned screen rectangle
		const vp = this.renderer.vp;
		const sx = (x: number, y: number, z: number) => {
			const w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
			return [
				((vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / w + 1) * 0.5 * this.cssW,
				(1 - (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / w) * 0.5 * this.cssH,
			];
		};
		const tl = sx(a.cx - a.w / 2, a.cy + a.h / 2, a.z),
			br = sx(a.cx + a.w / 2, a.cy - a.h / 2, a.z);
		const x0 = tl[0],
			y0 = tl[1],
			gw = (br[0] - tl[0]) / GW,
			gh = (br[1] - tl[1]) / GH;
		if (gw <= 0 || gh <= 0) return 0;
		this.project();
		const s = c.scr;
		for (let t = 0; t < c.nt; t++) {
			if (!c.triAlive[t]) continue;
			const i0 = c.tri[t * 3] * 2,
				i1 = c.tri[t * 3 + 1] * 2,
				i2 = c.tri[t * 3 + 2] * 2;
			const ax = (s[i0] - x0) / gw,
				ay = (s[i0 + 1] - y0) / gh,
				bx = (s[i1] - x0) / gw,
				by = (s[i1 + 1] - y0) / gh,
				cx = (s[i2] - x0) / gw,
				cy = (s[i2 + 1] - y0) / gh;
			const minx = Math.max(0, Math.floor(Math.min(ax, bx, cx))),
				maxx = Math.min(GW - 1, Math.floor(Math.max(ax, bx, cx))),
				miny = Math.max(0, Math.floor(Math.min(ay, by, cy))),
				maxy = Math.min(GH - 1, Math.floor(Math.max(ay, by, cy)));
			if (minx > maxx || miny > maxy) continue;
			const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
			if (Math.abs(area) < 1e-6) continue;
			for (let gy = miny; gy <= maxy; gy++)
				for (let gx = minx; gx <= maxx; gx++) {
					const px = gx + 0.5,
						py = gy + 0.5;
					const w0 = ((bx - ax) * (py - ay) - (by - ay) * (px - ax)) / area,
						w1 = ((cx - bx) * (py - by) - (cy - by) * (px - bx)) / area,
						w2 = ((ax - cx) * (py - cy) - (ay - cy) * (px - cx)) / area;
					if (w0 >= 0 && w1 >= 0 && w2 >= 0) cov[gy * GW + gx] = 1;
				}
		}
		let n = 0;
		for (let i = 0; i < GW * GH; i++) n += cov[i];
		return 1 - n / (GW * GH);
	}

	private evaluate() {
		// A completed run keeps the score it earned. Loose pieces may still settle
		// during the short celebration, but cannot undo the winning readout.
		if (this.state === "done" || this.state === "failed") return;
		const c = this.cloth;
		const lv = this.level;
		if (!c || !lv) return;
		const o = lv.objective;
		c.analyze(
			o.type === "pieces" ? c.initialArea * 0.035 : o.type === "sandbox" ? c.initialArea * 0.02 : 0,
		);
		if (c.pieces > this.lastPieces) {
			audio.detach(this.fabric.mass, this.lastActionPan);
			this.fx([10, 24, 14], "medium");
		}
		this.lastPieces = c.pieces;
		const st = this.stats;
		st.pieces = c.pieces;
		st.burnt = c.burntArea / c.initialArea;
		let prog = 0,
			text = "",
			done = false,
			fail = "";
		this.guard = -1;
		switch (o.type) {
			case "pieces":
				prog = clamp((c.pieces - 1) / (o.count - 1), 0, 1);
				text = `${Math.min(c.pieces, o.count)} / ${o.count}`;
				done = c.pieces >= o.count;
				st.quality = 1;
				if (!done && this.started) {
					let possible = 0;
					const minimum = c.initialArea * 0.035;
					for (let p = 0; p < c.np; p++)
						if (c.alive[p] && c.parent[p] === p)
							possible += Math.floor(c.compArea[p] / minimum + 1e-5);
					if (possible < o.count) fail = "The pieces became too small. Try shorter pulls";
				}
				break;
			case "clear": {
				const cleared = 1 - c.hangingArea / c.initialArea;
				prog = clamp(cleared / o.pct, 0, 1);
				text = `${Math.round(Math.min(1, cleared / o.pct) * 100)}%`;
				done = cleared >= o.pct;
				st.quality = cleared;
				break;
			}
			case "burn": {
				const b = c.burntArea / c.initialArea;
				prog = clamp(b / o.pct, 0, 1);
				text = `${Math.round(prog * 100)}%`;
				done = b >= o.pct;
				st.quality = b;
				// nothing alight and no way to relight it
				if (
					!done &&
					c.nBurning === 0 &&
					this.started &&
					!this.hasFuel("torch") &&
					!this.hasFuel("cracker") &&
					this.crackers.length === 0
				)
					this.exhausted += 0.16;
				else this.exhausted = 0;
				if (this.exhausted > 2.5) fail = "The fire went out";
				break;
			}
			case "cutout": {
				// the piece holding most of the shape
				let best = -1,
					bt = 0,
					alive = 0;
				for (let p = 0; p < c.np; p++) {
					if (!c.alive[p] || c.parent[p] !== p) continue;
					alive += c.compTag[p];
					if (c.compTag[p] > bt) {
						bt = c.compTag[p];
						best = p;
					}
				}
				const recall = c.targetArea > 0 ? bt / c.targetArea : 0;
				const precision = best >= 0 && c.compArea[best] > 0 ? bt / c.compArea[best] : 0;
				const free = best >= 0 && !c.compPin[best];
				st.quality = recall * precision;
				// progress: how close the piece is to being only the shape
				prog =
					clamp(
						(precision - c.targetArea / c.initialArea) / (0.6 - c.targetArea / c.initialArea),
						0,
						1,
					) * (free ? 1 : 0.9);
				text = `${Math.round(precision * recall * 100)}%`;
				done = free && recall >= 0.72 && precision >= 0.6;
				this.guard = clamp(recall, 0, 1);
				if (recall < 0.72 || alive < c.targetArea * 0.72) fail = "The shape was cut apart";
				break;
			}
			case "protect": {
				let tagHang = 0;
				for (let p = 0; p < c.np; p++)
					if (c.alive[p] && c.parent[p] === p && c.compPin[p]) tagHang += c.compTag[p];
				const keep = c.targetArea > 0 ? tagHang / c.targetArea : 1;
				const plain = c.initialArea - c.targetArea;
				const cleared = 1 - (c.hangingArea - tagHang) / plain;
				prog = clamp(cleared / o.clear, 0, 1);
				text = `${Math.round(prog * 100)}%`;
				this.guard = clamp(keep, 0, 1);
				st.quality = keep;
				done = cleared >= o.clear && keep >= o.keep && c.nBurning === 0;
				if (keep < o.keep) fail = "The emblem was lost";
				break;
			}
			case "reveal": {
				const r = this.revealed();
				prog = clamp(r / o.pct, 0, 1);
				text = `${Math.round(prog * 100)}%`;
				done = r >= o.pct;
				st.quality = r;
				break;
			}
			case "mend": {
				const s = c.countSplits();
				prog = this.initialSplits > 0 ? clamp(1 - s / this.initialSplits, 0, 1) : 1;
				text = `${Math.round(prog * 100)}%`;
				done = s <= Math.max(1, this.initialSplits * 0.04) && c.pieces === 1;
				st.quality = prog;
				break;
			}
			default:
				prog = 1 - c.hangingArea / c.initialArea;
				text = `${c.pieces} ${c.pieces === 1 ? "piece" : "pieces"}`;
				break;
		}
		this.progress = prog;
		this.readout = text;
		if (this.state !== "playing") return;
		if (done && this.doneTimer < 0) {
			this.state = "done";
			this.doneTimer = 0.9;
			this.releaseAll();
			this.confetti();
			audio.win();
			this.fx([20, 40, 20, 40, 90], "high");
			return;
		}
		if (!fail && lv.timeLimit && st.time >= lv.timeLimit) fail = "Out of time";
		if (!fail && o.type !== "burn" && this.started) {
			// every tool spent and nothing left to try
			const spent = lv.tools.every((t) => (this.left[t] ?? 1) <= 0);
			if (spent && this.crackers.length === 0 && c.nBurning === 0) {
				this.exhausted += 0.16;
				if (this.exhausted > 3) fail = "Nothing left to use";
			} else this.exhausted = 0;
		}
		if (fail) {
			this.state = "failed";
			this.releaseAll();
			this.pushHud();
			audio.fail();
			this.cb.onFail?.(fail);
		}
	}

	/** Does this level offer the tool, with some allowance left? */
	private hasFuel(tool: ToolId): boolean {
		const lv = this.level;
		return !!lv && lv.tools.includes(tool) && (this.left[tool] ?? 1) > 0;
	}

	private resultMetric(lv: LevelDef): { metricLabel?: string; metricValue?: string } {
		const st = this.stats;
		switch (lv.objective.type) {
			case "cutout":
				return { metricLabel: "Accuracy", metricValue: `${Math.round(st.quality * 100)}%` };
			case "protect":
				return { metricLabel: "Intact", metricValue: `${Math.round(st.quality * 100)}%` };
			case "burn":
				if (lv.tools.includes("torch")) {
					return {
						metricLabel: "Torch used",
						metricValue: `${(st.used.torch ?? 0).toFixed(1)}s`,
					};
				}
				return { metricLabel: "Burnt", metricValue: `${Math.round(st.burnt * 100)}%` };
			case "pieces":
				if (lv.tools.includes("blade")) {
					return { metricLabel: "Slashes", metricValue: `${st.used.blade ?? st.strokes}` };
				}
				return { metricLabel: "Pieces", metricValue: `${st.pieces}` };
			case "clear":
				if (lv.tools.includes("cracker")) {
					return { metricLabel: "Crackers", metricValue: `${st.used.cracker ?? 0}` };
				}
				if (lv.tools.includes("scissors") || lv.tools.includes("blade")) {
					return { metricLabel: "Cuts", metricValue: `${st.strokes}` };
				}
				return { metricLabel: "Cleared", metricValue: `${Math.round(st.quality * 100)}%` };
			case "reveal":
				if (lv.tools.includes("scissors")) {
					return { metricLabel: "Cuts", metricValue: `${st.strokes}` };
				}
				return { metricLabel: "Revealed", metricValue: `${Math.round(st.quality * 100)}%` };
			case "mend":
				return {};
			default:
				return {};
		}
	}

	private computePaceStars(): 1 | 2 | 3 {
		const lv = this.level;
		if (!lv || lv.objective.type === "sandbox") return 3;
		const probe: RunStats =
			lv.objective.type === "cutout" && this.state === "playing"
				? { ...this.stats, quality: Math.max(this.stats.quality, this.guard >= 0 ? this.guard : 1) }
				: this.stats;
		const s2 = lv.stars[0].test(probe);
		const s3 = lv.stars[1].test(probe);
		return (1 + (s2 ? 1 : 0) + (s3 ? 1 : 0)) as 1 | 2 | 3;
	}

	private finish() {
		const lv = this.level;
		if (!lv) return;
		const s2 = lv.stars[0].test(this.stats),
			s3 = lv.stars[1].test(this.stats);
		const earned: [boolean, boolean, boolean] = [true, s2, s3];
		this.cb.onComplete?.({
			levelId: lv.id,
			stars: 1 + (s2 ? 1 : 0) + (s3 ? 1 : 0),
			earned,
			stats: { ...this.stats, used: { ...this.stats.used } },
			...this.resultMetric(lv),
		});
	}

	private pushHud() {
		const lv = this.level;
		this.cb.onHud?.({
			progress: this.progress,
			readout: this.readout,
			time: this.stats.time,
			timeLeft: lv?.timeLimit ? Math.max(0, lv.timeLimit - this.stats.time) : null,
			left: { ...this.left },
			guard: this.guard,
			fps: this.fps,
			started: this.started,
			pieces: this.cloth?.pieces ?? this.stats.pieces,
			tears: this.cloth?.tearCount ?? this.stats.tears,
			strain: this.peakStrain,
			paceStars: this.computePaceStars(),
		});
	}

	// ════════════════════════════════════════════════════════════
	//  reticle
	// ════════════════════════════════════════════════════════════

	private pushTrailPoint(x: number, y: number) {
		const tr = this.reticleTrail;
		const last = tr[tr.length - 1];
		if (!last || Math.hypot(x - last.x, y - last.y) >= 4) {
			tr.push({ x, y, age: 0 });
			if (tr.length > 24) tr.shift();
			this.reticleDirty = true;
		}
	}

	private tickReticle(dt: number) {
		const tr = this.reticleTrail;
		if (tr.length > 0) {
			const rate = this.tool === "blade" ? 1 / 0.24 : 1 / 0.34;
			let w = 0;
			for (let i = 0; i < tr.length; i++) {
				const pt = tr[i];
				pt.age += dt * rate;
				if (pt.age < 1) tr[w++] = pt;
			}
			tr.length = w;
			this.reticleDirty = true;
		}
		if (this.reticleDirty || this.ptrs.size > 0 || this.anchor !== null) {
			this.pushReticle(false);
		}
	}

	private toolRadiusPx(): number {
		const pxPerM = this.cssH / (2 * Math.tan(FOV / 2) * Math.max(0.5, this.camPos[2]));
		switch (this.tool) {
			case "torch":
				return 0.07 * pxPerM;
			case "water":
				return 0.1 * pxPerM;
			case "needle":
				return 38;
			case "blower":
				return 0.24 * pxPerM;
			default:
				return 24;
		}
	}

	private anchorScreen(): { x: number; y: number } | null {
		if (!this.anchor) return null;
		const g = this.anchor.grab;
		const vp = this.renderer.vp;
		if (this.cssW > 1 && this.cssH > 1) {
			const x = g.tx,
				y = g.ty,
				z = g.tz;
			const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
			if (cw > 1e-4) {
				const cx = vp[0] * x + vp[4] * y + vp[8] * z + vp[12];
				const cy = vp[1] * x + vp[5] * y + vp[9] * z + vp[13];
				return {
					x: (cx / cw + 1) * 0.5 * this.cssW,
					y: (1 - cy / cw) * 0.5 * this.cssH,
				};
			}
		}
		return { x: this.anchor.x, y: this.anchor.y };
	}

	private pushReticle(force: boolean) {
		const emit = this.cb.onReticle;
		if (!emit) return;
		const now = performance.now();
		if (!force && now - this.lastReticlePush < 14) return;
		this.lastReticlePush = now;
		this.reticleDirty = false;
		const anc = this.tool === "hand" ? this.anchorScreen() : null;
		const trail =
			(this.tool === "scissors" || this.tool === "blade") && this.reticleTrail.length >= 2
				? this.reticleTrail.map((pt) => ({ x: pt.x, y: pt.y, age: pt.age }))
				: undefined;
		emit({
			visible: this.reticleVisible && !this.paused,
			x: this.reticleX,
			y: this.reticleY,
			active: this.ptrs.size > 0,
			overCloth: this.reticleOverCloth || this.ptrs.size > 0,
			tool: this.tool,
			strain: this.peakStrain,
			radiusPx: this.toolRadiusPx(),
			anchorX: anc?.x,
			anchorY: anc?.y,
			trail,
		});
	}

	/** Fade the picture out (for screen changes). Resolves when dark. */
	fadeOut(): Promise<void> {
		this.fadeTo = 1;
		return new Promise((r) => setTimeout(r, 260));
	}
}

/** Physical colliders matching mountProps() so cloth drapes over rods, poles, battens and frames. */
function mountColliders(mount: Mount, topY: number, w: number, h: number): Collider[] {
	if (mount.kind === "rod") {
		const rodY = topY + 0.075;
		const half = (w * mount.gather + 0.34) / 2;
		return [{ kind: "capsule", ax: -half, ay: rodY, az: 0, bx: half, by: rodY, bz: 0, r: 0.016 }];
	}
	if (mount.kind === "pole") {
		const x = -w / 2 - 0.026;
		const ph = topY + 0.22;
		return [{ kind: "capsule", ax: x, ay: 0, az: 0, bx: x, by: ph, bz: 0, r: 0.021 }];
	}
	if (mount.kind === "batten") {
		return [{ kind: "box", x: 0, y: topY + 0.006, z: 0, hx: w / 2 + 0.035, hy: 0.019, hz: 0.012 }];
	}
	if (mount.kind === "frame") {
		const t = 0.05;
		const cy = topY - h / 2;
		return [
			{ kind: "box", x: 0, y: topY + t / 2, z: 0, hx: w / 2 + t, hy: t / 2, hz: t / 2 },
			{ kind: "box", x: 0, y: topY - h - t / 2, z: 0, hx: w / 2 + t, hy: t / 2, hz: t / 2 },
			{ kind: "box", x: -(w / 2 + t / 2), y: cy, z: 0, hx: t / 2, hy: h / 2, hz: t / 2 },
			{ kind: "box", x: w / 2 + t / 2, y: cy, z: 0, hx: t / 2, hy: h / 2, hz: t / 2 },
		];
	}
	if (mount.kind === "line") {
		if (mount.banner) {
			return bannerCord((w - 2 * CELL) * (mount.gather ?? 1)).map(({ x0, y0, x1, y1, z, r }) => ({
				kind: "capsule",
				ax: x0,
				ay: topY + y0,
				az: z,
				bx: x1,
				by: topY + y1,
				bz: z,
				r,
			}));
		}
		const postX = w / 2 + 0.42;
		const ph = topY + 0.3;
		return [
			{
				kind: "capsule",
				ax: -postX,
				ay: topY + 0.004,
				az: -0.006,
				bx: postX,
				by: topY + 0.004,
				bz: -0.006,
				r: 0.006,
			},
			{ kind: "capsule", ax: -postX, ay: 0, az: -0.006, bx: -postX, by: ph, bz: -0.006, r: 0.038 },
			{ kind: "capsule", ax: postX, ay: 0, az: -0.006, bx: postX, by: ph, bz: -0.006, r: 0.038 },
		];
	}
	return [];
}

function blankStats(): RunStats {
	return { time: 0, strokes: 0, tears: 0, quality: 0, pieces: 1, burnt: 0, used: {} };
}

/**
 * WebGL2 renderer.
 *
 * Frame: shadow map → HDR scene (props, art, cloth, then the backdrop behind them so early
 *        depth skips every covered pixel, then particles) → bloom → AgX grade to the canvas.
 */
import type { Cloth } from "../cloth/Cloth";
import type { Fabric } from "../cloth/fabrics";
import { type Mat4, invert, lookAt, mat4, mul, ortho } from "../math";
import type { EnvDef } from "./environments";
import {
	FULLSCREEN_VS,
	type GL,
	type Program,
	type Target,
	freeTarget,
	hexToLinear,
	program,
	target,
	texture,
} from "./gl";
import {
	type Geo,
	type Mesh,
	bevelBoxGeo,
	bevelBoxMesh,
	boxMesh,
	cylinderMesh,
	finialGeo,
	pegGeo,
	sphereMesh,
	tackGeo,
	torusMesh,
	uploadGeo,
} from "./meshes";
import { INSTANCE_STRIDE, type Particles } from "./particles";
import {
	CLOTH_ATTRIBS,
	CLOTH_DEPTH_FS,
	CLOTH_DEPTH_OPAQUE_VS,
	CLOTH_DEPTH_VS,
	CLOTH_FS,
	CLOTH_VS,
} from "./shaders/cloth";
import { BACKDROP_FS, BACKDROP_VS, ENV_BAKE_FS } from "./shaders/env";
import {
	ART_FS,
	BRIGHT_FS,
	COMPOSITE_FS,
	DOWN_FS,
	EMPTY_FS,
	NOISE_BAKE_FS,
	PARTICLE_FS,
	PARTICLE_VS,
	PROP_ATTRIBS,
	PROP_BATCH_ATTRIBS,
	PROP_DEPTH_VS,
	PROP_FS,
	PROP_VS,
	UP_FS,
} from "./shaders/misc";
import { WEAVE_FS } from "./shaders/weave";
import { paintValley } from "./valley";

export type Quality = {
	/** fraction of device pixels to render */
	scale: number;
	/** cap on device pixel ratio */
	maxDpr: number;
	msaa: number;
	shadow: number;
	bloom: boolean;
	/** shadow-filter taps per lookup (4 · 6 · 8); defaults from the shadow-map size */
	taps?: number;
};

export const QUALITY: Record<"low" | "medium" | "high", Quality> = {
	low: { scale: 0.75, maxDpr: 1, msaa: 0, shadow: 512, bloom: false, taps: 4 },
	medium: { scale: 1, maxDpr: 1.75, msaa: 2, shadow: 1024, bloom: true, taps: 6 },
	high: { scale: 1, maxDpr: 2, msaa: 4, shadow: 2048, bloom: true, taps: 8 },
};

export type MeshKind =
	| "box"
	| "cyl"
	| "cone"
	| "sphere"
	| "torus"
	/** box with rounded edges (see Prop.bevel) */
	| "bevel"
	/** one prong of a wooden clothes peg */
	| "peg"
	/** push-pin head */
	| "tack"
	/** turned curtain-rod finial */
	| "finial";

export type Prop = {
	mesh: MeshKind;
	model: Mat4;
	scale: [number, number, number];
	color: [number, number, number];
	rough: number;
	metal: number;
	/** 0 plain · 1 wood · 2 rope */
	kind: number;
	shadow?: boolean;
	/** edge radius in metres for "bevel" meshes (kept round at any size once merged) */
	bevel?: number;
};

export type Frame = {
	time: number;
	shakeX: number;
	shakeY: number;
	fade: number;
	flash: number;
	flicker: number;
	fireX: number;
	fireY: number;
	fireZ: number;
	fireR: number;
	fireG: number;
	fireB: number;
	fireI: number;
	/**
	 * Optional screen shockwave from a detonation: strength 1 → 0 as it fades (the ring races
	 * outward as it does). Leave unset or 0 for none — and keep it 0 under reduced motion.
	 */
	blast?: number;
	blastX?: number;
	blastY?: number;
	blastZ?: number;
};

type Fmt = { internal: number; format: number; type: number };

/** Static props merged into one vertex buffer: two draws (shadow + colour) for all of them. */
type Batch = {
	vao: WebGLVertexArrayObject;
	vbo: WebGLBuffer;
	ibo: WebGLBuffer;
	count: number;
	castCount: number;
	type: number;
};

const BATCH_STRIDE = 20; // floats: pos 3, nrm 3, obj 3, axis 3, colour 4, pm 4

/** Yarns per weave tile (the woven edge fray needs it), by weave id; 0 = not woven. */
const YARNS = [8, 12, 20, 0, 0, 0, 0, 0, 6];
/** Torn-edge style by weave id: 0 woven · 1 paper · 2 leather · 3 latex · 4 ring mail */
const EDGE = [0, 0, 0, 0, 2, 3, 1, 4, 0];
/** Cloth-sheen roughness by fabric: tight, bright sheen on silk and latex, broad on paper. */
const SHEEN_R: Record<string, number> = {
	cotton: 0.5,
	linen: 0.55,
	silk: 0.3,
	velvet: 0.38,
	denim: 0.55,
	burlap: 0.65,
	leather: 0.6,
	latex: 0.32,
	paper: 0.7,
	mail: 0.45,
};
/**
 * Width of the folded, stitched hem round woven cloth (m); raw-edged materials have none.
 * Its stitch line falls at 0.78 of the width — where a printed hem (prints.ts) puts its stitches.
 */
const HEM: Record<string, number> = {
	cotton: 0.028,
	linen: 0.028,
	silk: 0.02,
	velvet: 0.024,
	denim: 0.028,
};

export class Renderer {
	readonly gl: GL;
	readonly canvas: HTMLCanvasElement;
	quality: Quality;
	/** drawing-buffer size */
	w = 1;
	h = 1;

	private floatOK = false;
	private halfOK = false;
	private samples = 0;
	private aniso: EXT_texture_filter_anisotropic | null = null;
	/** formats that failed framebuffer completeness on this GPU are never tried again */
	private badFmt = new Set<number>();
	private envFloat = false;

	private pCloth: Program;
	private pClothDepth: Program;
	private pClothDepthOpaque: Program;
	private pProp: Program;
	private pPropBatch: Program;
	private pPropDepth: Program;
	private pPropDepthBatch: Program;
	private pArt: Program;
	private pBake: Program;
	private pBackdrop: Program;
	private pParticle: Program;
	private pBright: Program;
	private pDown: Program;
	private pUp: Program;
	private pComposite: Program;

	private meshes: Record<MeshKind, Mesh>;
	private noiseTex: WebGLTexture;
	private weaveTex: WebGLTexture[] = [];
	private pWeave: Program | null = null;
	private printTex: WebGLTexture;
	private valleyTex: WebGLTexture | null = null;
	private artTex: WebGLTexture | null = null;

	private scene: Target | null = null;
	private sceneDepth: WebGLRenderbuffer | null = null;
	private msaaFbo: WebGLFramebuffer | null = null;
	private msaaColor: WebGLRenderbuffer | null = null;
	private msaaDepth: WebGLRenderbuffer | null = null;
	private envTex: Target | null = null;
	private bloom: Target[] = [];
	private shadowFbo: WebGLFramebuffer | null = null;
	private shadowTex: WebGLTexture | null = null;
	private shadowSize = 0;
	/** reads the shadow map's raw depth (no comparison) for the soft-shadow blocker search */
	private rawSampler: WebGLSampler | null;
	private readonly invColorDepth: number[];
	private readonly invDepth: number[];

	// cloth
	private cloth: Cloth | null = null;
	private fabric: Fabric | null = null;
	private clothVao: WebGLVertexArrayObject | null = null;
	private bPos: WebGLBuffer | null = null;
	private bNrm: WebGLBuffer | null = null;
	private bUv: WebGLBuffer | null = null;
	private bAux: WebGLBuffer | null = null;
	private bIdx: WebGLBuffer | null = null;
	private auxData = new Uint8Array(0);
	private idxData: Uint16Array | Uint32Array = new Uint16Array(0);
	private idxType = 0;
	private idxCount = 0;
	private topoSeen = -1;
	private uvSeen = -1;
	private npSeen = -1;
	private posPrev = new Float32Array(0);
	private nrmPrev = new Float32Array(0);
	/** displayed ember heat: a burnt-out point cools down even though the cloth keeps its heat */
	private ember = new Float32Array(0);
	/** some fragment of the cloth is burnt, torn ragged or ring mail: the shadow pass must discard */
	private clothHoles = true;
	private lastTime = 0;
	private warpCol: [number, number, number] = [1, 1, 1];
	private weftCol: [number, number, number] = [1, 1, 1];
	private sheenCol: [number, number, number] = [1, 1, 1];
	private threadCol: [number, number, number] = [1, 1, 1];
	/** weave id, yarns per tile, ring-mail cutout, torn-edge style */
	private weaveInfo: [number, number, number, number] = [0, 0, 0, 0];
	private sheenRough = 0.5;
	private hemW = 0;

	// particles
	private partVao: WebGLVertexArrayObject;
	private bPart: WebGLBuffer;
	private partCap = 0;

	// static prop batching
	private batch: Batch | null = null;
	private batchN = 0;
	private batchSrc: Prop[] = [];
	private lastProps: Prop[] = [];
	private lastN = 0;
	private commonPrev = -1;
	private bevelCache = new WeakMap<Prop, Mesh>();

	// scene state
	env: EnvDef | null = null;
	private stage: [number, number, number, number] = [0, 1, 1, 1];
	private seed = 0;
	/**
	 * Hardware drawn this frame. Items that stay the same objects frame after frame are merged
	 * into one buffer automatically; replace a prop (don't edit its matrix) to move it.
	 */
	props: Prop[] = [];
	/** Props that move every frame (e.g. lit firecrackers): drawn one by one, never merged. */
	dynamicProps: Prop[] = [];
	art: { model: Mat4; scale: [number, number, number] } | null = null;
	private envDirty = true;

	readonly view = mat4();
	readonly proj = mat4();
	readonly vp = mat4();
	readonly invVp = mat4();
	readonly camPos: [number, number, number] = [0, 1, 3];
	private lightVP = mat4();
	private spotPos: [number, number, number] = [0, 0, 0];
	private spotAim: [number, number, number, number] = [0, -1, 0, 0];
	private lightDir: [number, number, number] = [0, 1, 0];
	/** shadow frustum half-size and depth range (m) */
	private shadowR = 2;
	private shadowDepth = 10;

	lost = false;

	constructor(canvas: HTMLCanvasElement, quality: Quality) {
		this.canvas = canvas;
		this.quality = quality;
		const gl = canvas.getContext("webgl2", {
			antialias: false,
			alpha: false,
			depth: false,
			stencil: false,
			powerPreference: "high-performance",
			preserveDrawingBuffer: false,
		});
		if (!gl) throw new Error("WebGL2 is not available on this device");
		this.gl = gl;
		this.floatOK = !!gl.getExtension("EXT_color_buffer_float");
		this.halfOK = !!gl.getExtension("EXT_color_buffer_half_float");
		this.aniso = gl.getExtension("EXT_texture_filter_anisotropic");
		this.invColorDepth = [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT];
		this.invDepth = [gl.DEPTH_ATTACHMENT];

		const BATCH = "#define BATCH\n";
		this.pCloth = program(gl, "cloth", CLOTH_VS, CLOTH_FS, CLOTH_ATTRIBS);
		this.pClothDepth = program(gl, "clothDepth", CLOTH_DEPTH_VS, CLOTH_DEPTH_FS, CLOTH_ATTRIBS);
		this.pClothDepthOpaque = program(
			gl,
			"clothDepthOpaque",
			CLOTH_DEPTH_OPAQUE_VS,
			EMPTY_FS,
			CLOTH_ATTRIBS,
		);
		this.pProp = program(gl, "prop", PROP_VS, PROP_FS, PROP_ATTRIBS);
		this.pPropBatch = program(gl, "propBatch", PROP_VS, PROP_FS, PROP_BATCH_ATTRIBS, BATCH);
		this.pPropDepth = program(gl, "propDepth", PROP_DEPTH_VS, EMPTY_FS, PROP_ATTRIBS);
		this.pPropDepthBatch = program(
			gl,
			"propDepthBatch",
			PROP_DEPTH_VS,
			EMPTY_FS,
			PROP_BATCH_ATTRIBS,
			BATCH,
		);
		this.pArt = program(gl, "art", PROP_VS, ART_FS, PROP_ATTRIBS);
		this.pBake = program(gl, "envBake", FULLSCREEN_VS, ENV_BAKE_FS);
		this.pBackdrop = program(gl, "backdrop", BACKDROP_VS, BACKDROP_FS);
		this.pParticle = program(gl, "particles", PARTICLE_VS, PARTICLE_FS);
		this.pBright = program(gl, "bright", FULLSCREEN_VS, BRIGHT_FS);
		this.pDown = program(gl, "down", FULLSCREEN_VS, DOWN_FS);
		this.pUp = program(gl, "up", FULLSCREEN_VS, UP_FS);
		this.pComposite = program(gl, "composite", FULLSCREEN_VS, COMPOSITE_FS);

		this.meshes = {
			box: boxMesh(gl),
			cyl: cylinderMesh(gl, 18, 1),
			cone: cylinderMesh(gl, 14, 0),
			sphere: sphereMesh(gl),
			torus: torusMesh(gl),
			bevel: bevelBoxMesh(gl),
			peg: uploadGeo(gl, pegGeo()),
			tack: uploadGeo(gl, tackGeo()),
			finial: uploadGeo(gl, finialGeo()),
		};
		this.noiseTex = this.makeNoise();
		// 1×1 white until a real print arrives
		this.printTex = texture(
			gl,
			1,
			1,
			gl.SRGB8_ALPHA8,
			gl.RGBA,
			gl.UNSIGNED_BYTE,
			gl.LINEAR,
			gl.CLAMP_TO_EDGE,
			new Uint8Array([255, 255, 255, 255]),
		);

		this.rawSampler = gl.createSampler();
		if (this.rawSampler) {
			gl.samplerParameteri(this.rawSampler, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
			gl.samplerParameteri(this.rawSampler, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
			gl.samplerParameteri(this.rawSampler, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
			gl.samplerParameteri(this.rawSampler, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
			gl.samplerParameteri(this.rawSampler, gl.TEXTURE_COMPARE_MODE, gl.NONE);
		}

		// particle quad + instance buffer
		const vao = gl.createVertexArray();
		const quad = gl.createBuffer();
		const inst = gl.createBuffer();
		if (!vao || !quad || !inst) throw new Error("particle buffers failed");
		this.partVao = vao;
		this.bPart = inst;
		gl.bindVertexArray(vao);
		gl.bindBuffer(gl.ARRAY_BUFFER, quad);
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
		gl.enableVertexAttribArray(0);
		gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
		gl.bindBuffer(gl.ARRAY_BUFFER, inst);
		for (let i = 0; i < 4; i++) {
			gl.enableVertexAttribArray(1 + i);
			gl.vertexAttribPointer(1 + i, 4, gl.FLOAT, false, INSTANCE_STRIDE * 4, i * 16);
			gl.vertexAttribDivisor(1 + i, 1);
		}
		gl.bindVertexArray(null);
		gl.clearColor(0, 0, 0, 1);

		canvas.addEventListener("webglcontextlost", (e) => {
			e.preventDefault();
			this.lost = true;
		});
		// When the OS hands the GPU back, every texture and buffer is gone. Progress is saved
		// as it is earned, so the simplest correct recovery is a clean restart.
		canvas.addEventListener("webglcontextrestored", () => window.location.reload());
	}

	/**
	 * A sensible starting tier for this device: desktops and laptops with multisampled float
	 * targets start on high, phones and tablets on medium, GPUs without float targets on low.
	 */
	recommendedTier(): "low" | "medium" | "high" {
		const gl = this.gl;
		if (!this.floatOK && !this.halfOK) return "low";
		const coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
		const nav = (typeof navigator !== "undefined" ? navigator : {}) as {
			deviceMemory?: number;
			hardwareConcurrency?: number;
		};
		const mem = nav.deviceMemory ?? 8;
		const cores = nav.hardwareConcurrency ?? 4;
		if (coarse) return mem < 3 || cores < 4 ? "low" : "medium";
		const maxSamples = gl.getParameter(gl.MAX_SAMPLES) as number;
		return maxSamples >= 4 && this.floatOK && mem >= 4 ? "high" : "medium";
	}

	// ════════════════════════════════════════════════════════════
	//  resources
	// ════════════════════════════════════════════════════════════

	/** Tiling RGBA noise, four independent fractal channels — baked on the GPU in one draw. */
	private makeNoise() {
		const gl = this.gl;
		const N = 256;
		const p = program(gl, "noiseBake", FULLSCREEN_VS, NOISE_BAKE_FS);
		const t = target(gl, N, N, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR_MIPMAP_LINEAR);
		gl.viewport(0, 0, N, N);
		gl.disable(gl.DEPTH_TEST);
		gl.disable(gl.BLEND);
		gl.useProgram(p.prog);
		gl.bindVertexArray(null);
		gl.drawArrays(gl.TRIANGLES, 0, 3);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		gl.bindTexture(gl.TEXTURE_2D, t.tex);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
		gl.generateMipmap(gl.TEXTURE_2D);
		gl.deleteFramebuffer(t.fbo);
		gl.deleteProgram(p.prog);
		return t.tex;
	}

	private makeWeave(kind: number) {
		if (this.weaveTex[kind]) return;
		const gl = this.gl;
		const p = this.pWeave ?? (this.pWeave = program(gl, "weave", FULLSCREEN_VS, WEAVE_FS));
		const N = 512;
		gl.useProgram(p.prog);
		gl.disable(gl.DEPTH_TEST);
		gl.disable(gl.BLEND);
		gl.viewport(0, 0, N, N);
		const t = target(gl, N, N, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR_MIPMAP_LINEAR);
		gl.uniform1i(p.u.uKind, kind);
		gl.bindVertexArray(null);
		gl.drawArrays(gl.TRIANGLES, 0, 3);
		gl.bindTexture(gl.TEXTURE_2D, t.tex);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
		gl.generateMipmap(gl.TEXTURE_2D);
		this.setAniso();
		gl.deleteFramebuffer(t.fbo);
		this.weaveTex[kind] = t.tex;
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
	}

	private setAniso() {
		if (!this.aniso) return;
		const gl = this.gl;
		const max = gl.getParameter(this.aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number;
		gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, max));
	}

	private uploadCanvas(cv: HTMLCanvasElement, old: WebGLTexture | null) {
		const gl = this.gl;
		if (old) gl.deleteTexture(old);
		const tex = gl.createTexture();
		if (!tex) throw new Error("createTexture failed");
		gl.bindTexture(gl.TEXTURE_2D, tex);
		gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, cv);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		gl.generateMipmap(gl.TEXTURE_2D);
		this.setAniso();
		return tex;
	}

	/** Size the drawing buffer and every render target. Returns true if anything changed. */
	resize(cssW: number, cssH: number, dpr: number): boolean {
		const q = this.quality;
		const r = Math.min(dpr, q.maxDpr) * q.scale;
		const w = Math.max(2, Math.round(cssW * r)),
			h = Math.max(2, Math.round(cssH * r));
		if (w === this.w && h === this.h && this.scene) return false;
		this.w = w;
		this.h = h;
		this.canvas.width = w;
		this.canvas.height = h;
		this.makeTargets();
		this.envDirty = true;
		return true;
	}

	setQuality(q: Quality) {
		this.quality = q;
		// force the next resize() to rebuild every target at the new settings
		this.w = this.h = 0;
	}

	/** HDR colour formats to try, best first: 32-bit packed float, 64-bit half float, 8-bit. */
	private colorFormats(alpha: boolean): Fmt[] {
		const gl = this.gl;
		const out: Fmt[] = [];
		if (this.floatOK && !alpha)
			out.push({ internal: gl.R11F_G11F_B10F, format: gl.RGB, type: gl.HALF_FLOAT });
		if (this.floatOK || this.halfOK)
			out.push({ internal: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT });
		out.push({ internal: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE });
		return out;
	}

	/** The first format this GPU will actually render to (some advertise float and refuse it). */
	private colorTarget(w: number, h: number, alpha: boolean, filter?: number): [Target, Fmt] {
		const gl = this.gl;
		for (const f of this.colorFormats(alpha)) {
			if (this.badFmt.has(f.internal)) continue;
			const t = target(gl, w, h, f.internal, f.format, f.type, filter ?? gl.LINEAR);
			if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) return [t, f];
			freeTarget(gl, t);
			if (f.internal !== gl.RGBA8) this.badFmt.add(f.internal);
		}
		const f = { internal: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE };
		return [target(gl, w, h, f.internal, f.format, f.type, filter ?? gl.LINEAR), f];
	}

	private makeTargets() {
		const gl = this.gl;
		const { w, h } = this;
		freeTarget(gl, this.scene);
		freeTarget(gl, this.envTex);
		for (const b of this.bloom) freeTarget(gl, b);
		this.bloom = [];
		if (this.sceneDepth) gl.deleteRenderbuffer(this.sceneDepth);
		if (this.msaaFbo) gl.deleteFramebuffer(this.msaaFbo);
		if (this.msaaColor) gl.deleteRenderbuffer(this.msaaColor);
		if (this.msaaDepth) gl.deleteRenderbuffer(this.msaaDepth);
		this.msaaFbo = this.msaaColor = this.msaaDepth = this.sceneDepth = null;

		// the scene and bloom never need alpha after the resolve: the packed 11/11/10 float
		// format halves their bandwidth; the baked surroundings keep alpha for their light mix
		const [scene, fmt] = this.colorTarget(w, h, false);
		this.scene = scene;
		const [envTex, envFmt] = this.colorTarget(w, h, true, gl.NEAREST);
		this.envTex = envTex;
		this.envFloat = envFmt.internal !== gl.RGBA8;

		// multisampling, when this GPU can do it for our colour format
		let samples = Math.min(this.quality.msaa, gl.getParameter(gl.MAX_SAMPLES) as number);
		if (samples > 1) {
			const ok = gl.getInternalformatParameter(
				gl.RENDERBUFFER,
				fmt.internal,
				gl.SAMPLES,
			) as Int32Array | null;
			let best = 0;
			if (ok) for (const s of ok) if (s <= samples && s > best) best = s;
			samples = best > 1 ? best : 0;
		}
		if (samples > 1) {
			this.msaaFbo = gl.createFramebuffer();
			this.msaaColor = gl.createRenderbuffer();
			this.msaaDepth = gl.createRenderbuffer();
			gl.bindFramebuffer(gl.FRAMEBUFFER, this.msaaFbo);
			gl.bindRenderbuffer(gl.RENDERBUFFER, this.msaaColor);
			gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, fmt.internal, w, h);
			gl.framebufferRenderbuffer(
				gl.FRAMEBUFFER,
				gl.COLOR_ATTACHMENT0,
				gl.RENDERBUFFER,
				this.msaaColor,
			);
			gl.bindRenderbuffer(gl.RENDERBUFFER, this.msaaDepth);
			gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, w, h);
			gl.framebufferRenderbuffer(
				gl.FRAMEBUFFER,
				gl.DEPTH_ATTACHMENT,
				gl.RENDERBUFFER,
				this.msaaDepth,
			);
			if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
				gl.deleteFramebuffer(this.msaaFbo);
				gl.deleteRenderbuffer(this.msaaColor);
				gl.deleteRenderbuffer(this.msaaDepth);
				this.msaaFbo = this.msaaColor = this.msaaDepth = null;
				samples = 0;
			}
		}
		this.samples = samples > 1 ? samples : 0;
		if (!this.msaaFbo) {
			this.sceneDepth = gl.createRenderbuffer();
			gl.bindFramebuffer(gl.FRAMEBUFFER, this.scene.fbo);
			gl.bindRenderbuffer(gl.RENDERBUFFER, this.sceneDepth);
			gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
			gl.framebufferRenderbuffer(
				gl.FRAMEBUFFER,
				gl.DEPTH_ATTACHMENT,
				gl.RENDERBUFFER,
				this.sceneDepth,
			);
		}

		if (this.quality.bloom) {
			let bw = w >> 1,
				bh = h >> 1;
			for (let i = 0; i < 5 && bw > 8 && bh > 8; i++) {
				this.bloom.push(target(gl, bw, bh, fmt.internal, fmt.format, fmt.type));
				bw >>= 1;
				bh >>= 1;
			}
		}

		if (this.shadowSize !== this.quality.shadow) {
			if (this.shadowFbo) gl.deleteFramebuffer(this.shadowFbo);
			if (this.shadowTex) gl.deleteTexture(this.shadowTex);
			const s = this.quality.shadow;
			this.shadowSize = s;
			this.shadowTex = gl.createTexture();
			gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
			gl.texImage2D(
				gl.TEXTURE_2D,
				0,
				gl.DEPTH_COMPONENT24,
				s,
				s,
				0,
				gl.DEPTH_COMPONENT,
				gl.UNSIGNED_INT,
				null,
			);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
			this.shadowFbo = gl.createFramebuffer();
			gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
			gl.framebufferTexture2D(
				gl.FRAMEBUFFER,
				gl.DEPTH_ATTACHMENT,
				gl.TEXTURE_2D,
				this.shadowTex,
				0,
			);
			gl.drawBuffers([gl.NONE]);
			gl.readBuffer(gl.NONE);
		}
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
	}

	// ════════════════════════════════════════════════════════════
	//  scene setup
	// ════════════════════════════════════════════════════════════

	setEnvironment(
		env: EnvDef,
		stage: { cx: number; cy: number; hw: number; hh: number },
		seed: number,
	) {
		this.env = env;
		this.stage = [stage.cx, stage.cy, stage.hw, stage.hh];
		this.seed = seed;
		this.envDirty = true;
		// key light
		let dir = env.lightDir;
		if (env.spot) {
			const o = env.spot.offset;
			this.spotPos = [stage.cx + o[0] * stage.hw, stage.cy + o[1] * stage.hh, o[2]];
			const dx = stage.cx - this.spotPos[0],
				dy = stage.cy - this.spotPos[1],
				dz = -this.spotPos[2];
			const l = Math.hypot(dx, dy, dz);
			this.spotAim = [dx / l, dy / l, dz / l, Math.cos(env.spot.angle)];
			dir = [-dx / l, -dy / l, -dz / l];
		}
		this.lightDir = dir;
		// shadow frustum: an orthographic box around the play area, looking down the light,
		// only as deep as the scene so the depth buffer's precision isn't wasted
		const R = Math.hypot(stage.hw + 0.5, stage.hh + 0.7) + 0.3;
		const near = Math.max(0.5, 7 - R - 1.5),
			far = 7 + R + 2.5;
		this.shadowR = R;
		this.shadowDepth = far - near;
		const eye: [number, number, number] = [
			stage.cx + dir[0] * 7,
			stage.cy + dir[1] * 7,
			-0.2 + dir[2] * 7,
		];
		const lv = lookAt(mat4(), eye, [stage.cx, stage.cy, -0.2], [0, 1, 0]);
		const lp = ortho(mat4(), -R, R, -R, R, near, far);
		mul(this.lightVP, lp, lv);
	}

	setCamera(view: Mat4, proj: Mat4, pos: [number, number, number]) {
		this.view.set(view);
		this.proj.set(proj);
		mul(this.vp, proj, view);
		invert(this.invVp, this.vp);
		this.camPos[0] = pos[0];
		this.camPos[1] = pos[1];
		this.camPos[2] = pos[2];
		this.envDirty = true;
	}

	setCloth(cloth: Cloth | null, print: HTMLCanvasElement | null, dye?: string) {
		const gl = this.gl;
		this.cloth = cloth;
		this.fabric = cloth ? cloth.fabric : null;
		if (cloth) {
			const fab = cloth.fabric;
			const lk = fab.look;
			const wk = lk.weave;
			this.makeWeave(wk);
			this.weaveInfo = [wk, YARNS[wk] ?? 0, wk === 7 ? 1 : 0, EDGE[wk] ?? 0];
			this.sheenRough = SHEEN_R[fab.id] ?? 0.5;
			this.hemW = HEM[fab.id] ?? 0;
			this.warpCol = hexToLinear(dye ?? lk.warp);
			// a dyed cloth keeps a slightly darker weft so the weave still reads
			const wf = hexToLinear(dye ?? lk.weft);
			this.weftCol = dye ? [wf[0] * 0.86, wf[1] * 0.86, wf[2] * 0.86] : wf;
			this.sheenCol = hexToLinear(lk.sheenTint);
			this.threadCol = hexToLinear(lk.thread);
		}
		this.topoSeen = -1;
		this.uvSeen = -1;
		this.npSeen = -1;
		this.clothHoles = true;
		if (print) this.printTex = this.uploadCanvas(print, this.printTex);
		if (!cloth) return;
		if (this.clothVao) {
			gl.deleteVertexArray(this.clothVao);
			for (const b of [this.bPos, this.bNrm, this.bUv, this.bAux, this.bIdx]) gl.deleteBuffer(b);
		}
		const mp = cloth.maxP;
		const big = mp > 65535;
		this.clothVao = gl.createVertexArray();
		gl.bindVertexArray(this.clothVao);
		const mk = (bytes: number) => {
			const b = gl.createBuffer();
			gl.bindBuffer(gl.ARRAY_BUFFER, b);
			gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.DYNAMIC_DRAW);
			return b;
		};
		this.bPos = mk(mp * 12);
		gl.enableVertexAttribArray(0);
		gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
		this.bNrm = mk(mp * 12);
		gl.enableVertexAttribArray(1);
		gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
		this.bUv = mk(mp * 8);
		gl.enableVertexAttribArray(2);
		gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0);
		// burn, wet, fray, heat | seam, clean cut, strain, fold occlusion: 8 bytes, interleaved
		this.bAux = mk(mp * 8);
		gl.enableVertexAttribArray(3);
		gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, 8, 0);
		gl.enableVertexAttribArray(4);
		gl.vertexAttribPointer(4, 4, gl.UNSIGNED_BYTE, true, 8, 4);
		this.bIdx = gl.createBuffer();
		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.bIdx);
		gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, cloth.nt * 3 * (big ? 4 : 2), gl.DYNAMIC_DRAW);
		gl.bindVertexArray(null);
		this.auxData = new Uint8Array(mp * 8);
		this.idxData = big ? new Uint32Array(cloth.nt * 3) : new Uint16Array(cloth.nt * 3);
		this.idxType = big ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
		this.idxCount = 0;
		this.posPrev = new Float32Array(mp * 3);
		this.nrmPrev = new Float32Array(mp * 3);
		this.ember = new Float32Array(mp);
	}

	setArt(cv: HTMLCanvasElement | null, model?: Mat4, scale?: [number, number, number]) {
		if (!cv || !model || !scale) {
			this.art = null;
			return;
		}
		this.artTex = this.uploadCanvas(cv, this.artTex);
		this.art = { model, scale };
	}

	/**
	 * Upload only what changed: positions and normals when the cloth moved, the packed state
	 * bytes when any of them changed, uvs and triangles when the topology did. A cloth at rest
	 * costs nothing.
	 */
	private updateCloth(dt: number) {
		const gl = this.gl;
		const c = this.cloth;
		if (!c) return;
		const np = c.np;
		const n3 = np * 3;
		const fresh = np !== this.npSeen;

		const { pos, nrm } = c;
		const pp = this.posPrev,
			pn = this.nrmPrev;
		let moved = fresh;
		if (!moved)
			for (let i = 0; i < n3; i++)
				if (pp[i] !== pos[i] || pn[i] !== nrm[i]) {
					moved = true;
					break;
				}
		if (moved) {
			for (let i = 0; i < n3; i++) {
				pp[i] = pos[i];
				pn[i] = nrm[i];
			}
			gl.bindBuffer(gl.ARRAY_BUFFER, this.bPos);
			gl.bufferSubData(gl.ARRAY_BUFFER, 0, pos, 0, n3);
			gl.bindBuffer(gl.ARRAY_BUFFER, this.bNrm);
			gl.bufferSubData(gl.ARRAY_BUFFER, 0, nrm, 0, n3);
		}
		if (this.uvSeen !== c.uvVersion || fresh) {
			this.uvSeen = c.uvVersion;
			gl.bindBuffer(gl.ARRAY_BUFFER, this.bUv);
			gl.bufferSubData(gl.ARRAY_BUFFER, 0, c.uv, 0, np * 2);
		}

		const aux = this.auxData;
		const em = this.ember;
		const { burn, wet, fray, heat, seam, cleanCut, strain, foldAO, burning } = c;
		// a point that has finished burning cools from glowing to dark char in about a second
		const cool = Math.exp(-dt * 1.6);
		let changed = fresh;
		let holes = this.weaveInfo[2] > 0;
		for (let p = 0, o = 0; p < np; p++, o += 8) {
			let ht = heat[p];
			if (burn[p] > 0 && !burning[p]) ht = Math.min(ht, em[p] * cool);
			else if (ht > 1) ht = 1;
			em[p] = ht;
			const b0 = burn[p],
				b1 = wet[p],
				b2 = fray[p],
				b4 = seam[p],
				b5 = cleanCut[p],
				b6 = strain[p],
				b7 = foldAO[p];
			const v0 = b0 <= 0 ? 0 : b0 >= 1 ? 255 : (b0 * 255 + 0.5) | 0;
			const v1 = b1 <= 0 ? 0 : b1 >= 1 ? 255 : (b1 * 255 + 0.5) | 0;
			const v2 = b2 <= 0 ? 0 : b2 >= 1 ? 255 : (b2 * 255 + 0.5) | 0;
			const v3 = ht <= 0 ? 0 : ht >= 1 ? 255 : (ht * 255 + 0.5) | 0;
			const v4 = b4 <= 0 ? 0 : b4 >= 1 ? 255 : (b4 * 255 + 0.5) | 0;
			const v5 = b5 <= 0 ? 0 : b5 >= 1 ? 255 : (b5 * 255 + 0.5) | 0;
			const v6 = b6 <= 0 ? 0 : b6 >= 1 ? 255 : (b6 * 255 + 0.5) | 0;
			const v7 = b7 <= 0 ? 0 : b7 >= 1 ? 255 : (b7 * 255 + 0.5) | 0;
			// fire or a ragged tear can open holes the shadow pass has to cut out
			if (v0 > 140 || v2 > 170) holes = true;
			if (
				aux[o] !== v0 ||
				aux[o + 1] !== v1 ||
				aux[o + 2] !== v2 ||
				aux[o + 3] !== v3 ||
				aux[o + 4] !== v4 ||
				aux[o + 5] !== v5 ||
				aux[o + 6] !== v6 ||
				aux[o + 7] !== v7
			) {
				aux[o] = v0;
				aux[o + 1] = v1;
				aux[o + 2] = v2;
				aux[o + 3] = v3;
				aux[o + 4] = v4;
				aux[o + 5] = v5;
				aux[o + 6] = v6;
				aux[o + 7] = v7;
				changed = true;
			}
		}
		this.clothHoles = holes;
		if (changed) {
			gl.bindBuffer(gl.ARRAY_BUFFER, this.bAux);
			gl.bufferSubData(gl.ARRAY_BUFFER, 0, aux, 0, np * 8);
		}
		if (this.topoSeen !== c.topoVersion) {
			this.topoSeen = c.topoVersion;
			const idx = this.idxData;
			let n = 0;
			const { tri, triAlive } = c;
			for (let t = 0; t < c.nt; t++) {
				if (!triAlive[t]) continue;
				idx[n++] = tri[t * 3];
				idx[n++] = tri[t * 3 + 1];
				idx[n++] = tri[t * 3 + 2];
			}
			this.idxCount = n;
			gl.bindVertexArray(null);
			gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.bIdx);
			gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, idx, 0, n);
		}
		this.npSeen = np;
	}

	// ════════════════════════════════════════════════════════════
	//  static prop batching
	// ════════════════════════════════════════════════════════════

	/**
	 * Keep the merged buffer in step with `props`: the longest run at the front of the list
	 * that has stayed the same objects for two frames gets merged; anything after it (pins the
	 * player pushed in, say) is drawn one by one.
	 */
	private syncBatch() {
		const props = this.props;
		const bn = this.batchN;
		if (bn > 0) {
			let ok = props.length >= bn;
			if (ok)
				for (let i = 0; i < bn; i++)
					if (props[i] !== this.batchSrc[i]) {
						ok = false;
						break;
					}
			if (!ok) {
				this.freeBatch();
				this.batchN = 0;
			}
		}
		const last = this.lastProps;
		const lim = Math.min(props.length, this.lastN);
		let common = 0;
		while (common < lim && props[common] === last[common]) common++;
		if (last.length < props.length) last.length = props.length;
		for (let i = 0; i < props.length; i++) last[i] = props[i];
		this.lastN = props.length;
		if (common > this.batchN && common === this.commonPrev) this.buildBatch(common);
		this.commonPrev = common;
	}

	private buildBatch(n: number) {
		const gl = this.gl;
		const props = this.props;
		// shadow casters first, so the shadow pass draws one prefix of the index buffer
		const order: Prop[] = [];
		for (let i = 0; i < n; i++) if (props[i].shadow !== false) order.push(props[i]);
		const casters = order.length;
		for (let i = 0; i < n; i++) if (props[i].shadow === false) order.push(props[i]);
		const geos: Geo[] = [];
		const real: boolean[] = [];
		let nv = 0,
			ni = 0,
			castI = 0;
		for (let k = 0; k < order.length; k++) {
			const pr = order[k];
			let g: Geo | undefined;
			let r = false;
			if (pr.mesh === "bevel") {
				// built at its true size so the rounded edge stays round on long thin pieces
				g = bevelBoxGeo(pr.scale[0], pr.scale[1], pr.scale[2], pr.bevel ?? 0.004);
				r = true;
			} else g = this.meshes[pr.mesh]?.geo;
			if (!g) g = this.meshes.box.geo as Geo;
			geos.push(g);
			real.push(r);
			nv += g.pos.length / 3;
			ni += g.idx.length;
			if (k < casters) castI += g.idx.length;
		}
		const vd = new Float32Array(nv * BATCH_STRIDE);
		const big = nv > 65535;
		const id = big ? new Uint32Array(ni) : new Uint16Array(ni);
		let v0 = 0,
			i0 = 0;
		for (let k = 0; k < order.length; k++) {
			const pr = order[k];
			const g = geos[k];
			const M = pr.model;
			const [sx, sy, sz] = pr.scale;
			const isx = sx ? 1 / sx : 0,
				isy = sy ? 1 / sy : 0,
				isz = sz ? 1 / sz : 0;
			let ax = M[4],
				ay = M[5],
				az = M[6];
			const al = Math.hypot(ax, ay, az) || 1;
			ax /= al;
			ay /= al;
			az /= al;
			const grain = sy >= sx && sy >= sz ? 1 : sx >= sz ? 0 : 2;
			const cnt = g.pos.length / 3;
			for (let v = 0; v < cnt; v++) {
				// unit-space position and the normal that makes M·(n / s²) come out right
				let px = g.pos[v * 3],
					py = g.pos[v * 3 + 1],
					pz = g.pos[v * 3 + 2];
				let nx = g.nrm[v * 3],
					ny = g.nrm[v * 3 + 1],
					nz = g.nrm[v * 3 + 2];
				if (real[k]) {
					px *= isx;
					py *= isy;
					pz *= isz;
					nx *= sx;
					ny *= sy;
					nz *= sz;
				}
				const o = (v0 + v) * BATCH_STRIDE;
				vd[o] = M[0] * px + M[4] * py + M[8] * pz + M[12];
				vd[o + 1] = M[1] * px + M[5] * py + M[9] * pz + M[13];
				vd[o + 2] = M[2] * px + M[6] * py + M[10] * pz + M[14];
				const qx = nx * isx * isx,
					qy = ny * isy * isy,
					qz = nz * isz * isz;
				let wx = M[0] * qx + M[4] * qy + M[8] * qz,
					wy = M[1] * qx + M[5] * qy + M[9] * qz,
					wz = M[2] * qx + M[6] * qy + M[10] * qz;
				const wl = Math.hypot(wx, wy, wz) || 1;
				wx /= wl;
				wy /= wl;
				wz /= wl;
				vd[o + 3] = wx;
				vd[o + 4] = wy;
				vd[o + 5] = wz;
				vd[o + 6] = px * sx;
				vd[o + 7] = py * sy;
				vd[o + 8] = pz * sz;
				vd[o + 9] = ax;
				vd[o + 10] = ay;
				vd[o + 11] = az;
				vd[o + 12] = pr.color[0];
				vd[o + 13] = pr.color[1];
				vd[o + 14] = pr.color[2];
				vd[o + 15] = grain / 2;
				vd[o + 16] = pr.rough;
				vd[o + 17] = pr.metal;
				vd[o + 18] = pr.kind / 3;
				vd[o + 19] = 0;
			}
			for (let t = 0; t < g.idx.length; t++) id[i0 + t] = g.idx[t] + v0;
			v0 += cnt;
			i0 += g.idx.length;
		}
		this.freeBatch();
		const vao = gl.createVertexArray();
		const vbo = gl.createBuffer();
		const ibo = gl.createBuffer();
		if (!vao || !vbo || !ibo) return;
		gl.bindVertexArray(vao);
		gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
		gl.bufferData(gl.ARRAY_BUFFER, vd, gl.STATIC_DRAW);
		const sizes = [3, 3, 3, 3, 4, 4];
		let off = 0;
		for (let a = 0; a < sizes.length; a++) {
			gl.enableVertexAttribArray(a);
			gl.vertexAttribPointer(a, sizes[a], gl.FLOAT, false, BATCH_STRIDE * 4, off * 4);
			off += sizes[a];
		}
		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
		gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, id, gl.STATIC_DRAW);
		gl.bindVertexArray(null);
		this.batch = {
			vao,
			vbo,
			ibo,
			count: ni,
			castCount: castI,
			type: big ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
		};
		this.batchN = n;
		this.batchSrc = props.slice(0, n);
	}

	private freeBatch() {
		const b = this.batch;
		if (!b) return;
		const gl = this.gl;
		gl.deleteVertexArray(b.vao);
		gl.deleteBuffer(b.vbo);
		gl.deleteBuffer(b.ibo);
		this.batch = null;
	}

	// ════════════════════════════════════════════════════════════
	//  drawing
	// ════════════════════════════════════════════════════════════

	private setLights(p: Program, f: Frame) {
		const gl = this.gl;
		const e = this.env;
		if (!e) return;
		gl.uniform3fv(p.u.uCam, this.camPos);
		gl.uniform3fv(p.u.uLightDir, this.lightDir);
		gl.uniform3fv(p.u.uLightCol, e.lightCol);
		gl.uniform3fv(p.u.uSky, e.sky);
		gl.uniform3fv(p.u.uGround, e.ground);
		gl.uniform3fv(p.u.uRimDir, e.rimDir);
		gl.uniform3fv(p.u.uRimCol, e.rimCol);
		gl.uniform4f(p.u.uSpot, this.spotPos[0], this.spotPos[1], this.spotPos[2], e.spot ? 1 : 0);
		gl.uniform4fv(p.u.uSpotAim, this.spotAim);
		gl.uniform3f(p.u.uFirePos, f.fireX, f.fireY, f.fireZ);
		gl.uniform4f(p.u.uFireCol, f.fireR, f.fireG, f.fireB, f.fireI);
	}

	/** Shadow-map sampler and filter settings, for every program that receives shadows. */
	private setShadow(p: Program) {
		const gl = this.gl;
		this.bindTex(3, this.shadowTex, p.u.uShadow);
		gl.uniform1f(p.u.uShadowTexel, 1 / this.shadowSize);
		const taps =
			this.quality.taps ?? (this.shadowSize >= 2048 ? 8 : this.shadowSize >= 1024 ? 6 : 4);
		gl.uniform1i(p.u.uShadowTaps, taps);
	}

	private bindTex(unit: number, tex: WebGLTexture | null, loc: WebGLUniformLocation | null) {
		const gl = this.gl;
		gl.activeTexture(gl.TEXTURE0 + unit);
		gl.bindTexture(gl.TEXTURE_2D, tex);
		gl.uniform1i(loc, unit);
	}

	private bakeEnv() {
		const gl = this.gl;
		const e = this.env;
		if (!e || !this.envTex) return;
		if (e.valley) {
			this.valleyTex = this.uploadCanvas(paintValley(this.w, this.h), this.valleyTex);
			this.envDirty = false;
			return;
		}
		if (this.valleyTex) {
			gl.deleteTexture(this.valleyTex);
			this.valleyTex = null;
		}
		const p = this.pBake;
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.envTex.fbo);
		gl.viewport(0, 0, this.w, this.h);
		gl.disable(gl.DEPTH_TEST);
		gl.disable(gl.BLEND);
		gl.useProgram(p.prog);
		this.setLights(p, ZERO_FRAME);
		gl.uniformMatrix4fv(p.u.uInvVP, false, this.invVp);
		gl.uniform1f(p.u.uWallZ, e.wallZ);
		gl.uniform1f(p.u.uCove, e.cove ?? 0);
		gl.uniform1i(p.u.uEnv, e.index);
		gl.uniform4fv(p.u.uStage, this.stage);
		gl.uniform1f(p.u.uSeed, this.seed);
		gl.uniform1f(p.u.uEncode, this.envFloat ? 0 : 1);
		gl.bindVertexArray(null);
		gl.drawArrays(gl.TRIANGLES, 0, 3);
		this.envDirty = false;
	}

	private bevelMeshFor(pr: Prop): Mesh {
		const cached = this.bevelCache.get(pr);
		if (cached) return cached;
		const [sx, sy, sz] = pr.scale;
		const isx = sx ? 1 / sx : 0,
			isy = sy ? 1 / sy : 0,
			isz = sz ? 1 / sz : 0;
		const g = bevelBoxGeo(sx, sy, sz, pr.bevel ?? 0.004);
		for (let i = 0; i < g.pos.length; i += 3) {
			g.pos[i] *= isx;
			g.pos[i + 1] *= isy;
			g.pos[i + 2] *= isz;
			g.nrm[i] *= sx;
			g.nrm[i + 1] *= sy;
			g.nrm[i + 2] *= sz;
		}
		const m = uploadGeo(this.gl, g);
		this.bevelCache.set(pr, m);
		return m;
	}

	/** Props from `from` onward in `list`, one draw each. */
	private drawPropList(p: Program, list: Prop[], from: number, depthOnly: boolean) {
		const gl = this.gl;
		for (let i = from; i < list.length; i++) {
			const pr = list[i];
			if (depthOnly && pr.shadow === false) continue;
			gl.uniformMatrix4fv(p.u.uModel, false, pr.model);
			if (!depthOnly) {
				gl.uniform3fv(p.u.uScale, pr.scale);
				gl.uniform3fv(p.u.uColor, pr.color);
				gl.uniform4f(p.u.uPm, pr.rough, pr.metal, pr.kind, 0);
			}
			const m =
				pr.mesh === "bevel" ? this.bevelMeshFor(pr) : (this.meshes[pr.mesh] ?? this.meshes.box);
			gl.bindVertexArray(m.vao);
			gl.drawElements(gl.TRIANGLES, m.count, gl.UNSIGNED_SHORT, 0);
		}
	}

	private clothUniformsShared(p: Program) {
		const gl = this.gl;
		const c = this.cloth;
		const f = this.fabric;
		if (!c || !f) return;
		const wi = this.weaveInfo;
		this.bindTex(1, this.weaveTex[wi[0]], p.u.uWeave);
		this.bindTex(2, this.noiseTex, p.u.uNoise);
		gl.uniform2f(p.u.uSize, c.width, c.height);
		gl.uniform1f(p.u.uTile, f.look.tile);
		gl.uniform4f(p.u.uWeaveInfo, wi[0], wi[1], wi[2], wi[3]);
	}

	render(f: Frame, particles: Particles | null) {
		const gl = this.gl;
		const e = this.env;
		if (this.lost || !e || !this.scene || !this.envTex) return;
		const dt = Math.min(0.1, Math.max(0, f.time - this.lastTime));
		this.lastTime = f.time;
		if (this.envDirty) this.bakeEnv();
		this.updateCloth(dt);
		this.syncBatch();
		const c = this.cloth;
		const fab = this.fabric;
		const haveCloth = !!c && !!fab && this.idxCount > 0;
		const batch = this.batchN > 0 ? this.batch : null;
		const from = batch ? this.batchN : 0;
		const dyn = this.dynamicProps;
		const anyProps = this.props.length > 0 || dyn.length > 0;

		// ── 1. shadow map ──
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
		gl.viewport(0, 0, this.shadowSize, this.shadowSize);
		gl.enable(gl.DEPTH_TEST);
		gl.depthFunc(gl.LESS);
		gl.depthMask(true);
		gl.disable(gl.BLEND);
		gl.clear(gl.DEPTH_BUFFER_BIT);
		gl.enable(gl.POLYGON_OFFSET_FILL);
		gl.polygonOffset(2, 3);
		gl.disable(gl.CULL_FACE);
		if (haveCloth) {
			// whole cloth casts with no discard, so the GPU keeps its fast depth path
			const p = this.clothHoles ? this.pClothDepth : this.pClothDepthOpaque;
			gl.useProgram(p.prog);
			gl.uniformMatrix4fv(p.u.uVP, false, this.lightVP);
			if (this.clothHoles) this.clothUniformsShared(p);
			gl.bindVertexArray(this.clothVao);
			gl.drawElements(gl.TRIANGLES, this.idxCount, this.idxType, 0);
		}
		if (batch && batch.castCount > 0) {
			const p = this.pPropDepthBatch;
			gl.useProgram(p.prog);
			gl.uniformMatrix4fv(p.u.uVP, false, this.lightVP);
			gl.bindVertexArray(batch.vao);
			gl.drawElements(gl.TRIANGLES, batch.castCount, batch.type, 0);
		}
		if (anyProps) {
			const p = this.pPropDepth;
			gl.useProgram(p.prog);
			gl.uniformMatrix4fv(p.u.uVP, false, this.lightVP);
			this.drawPropList(p, this.props, from, true);
			this.drawPropList(p, dyn, 0, true);
		}
		gl.disable(gl.POLYGON_OFFSET_FILL);

		// ── 2. scene: opaques front to back-ish, then the backdrop where nothing covered it ──
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.msaaFbo ?? this.scene.fbo);
		gl.viewport(0, 0, this.w, this.h);
		gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

		// props
		gl.enable(gl.CULL_FACE);
		if (batch) {
			const p = this.pPropBatch;
			gl.useProgram(p.prog);
			this.setLights(p, f);
			gl.uniformMatrix4fv(p.u.uVP, false, this.vp);
			gl.uniformMatrix4fv(p.u.uLightVP, false, this.lightVP);
			this.bindTex(2, this.noiseTex, p.u.uNoise);
			this.setShadow(p);
			gl.bindVertexArray(batch.vao);
			gl.drawElements(gl.TRIANGLES, batch.count, batch.type, 0);
		}
		if (this.props.length > from || dyn.length) {
			const p = this.pProp;
			gl.useProgram(p.prog);
			this.setLights(p, f);
			gl.uniformMatrix4fv(p.u.uVP, false, this.vp);
			gl.uniformMatrix4fv(p.u.uLightVP, false, this.lightVP);
			this.bindTex(2, this.noiseTex, p.u.uNoise);
			this.setShadow(p);
			this.drawPropList(p, this.props, from, false);
			this.drawPropList(p, dyn, 0, false);
		}
		gl.disable(gl.CULL_FACE);

		// hidden artwork
		if (this.art && this.artTex) {
			const p = this.pArt;
			gl.useProgram(p.prog);
			this.setLights(p, f);
			gl.uniformMatrix4fv(p.u.uVP, false, this.vp);
			gl.uniformMatrix4fv(p.u.uLightVP, false, this.lightVP);
			gl.uniformMatrix4fv(p.u.uModel, false, this.art.model);
			gl.uniform3fv(p.u.uScale, this.art.scale);
			this.bindTex(0, this.artTex, p.u.uArt);
			this.setShadow(p);
			gl.bindVertexArray(this.meshes.box.vao);
			gl.drawElements(gl.TRIANGLES, this.meshes.box.count, gl.UNSIGNED_SHORT, 0);
		}

		// cloth
		if (haveCloth && c && fab) {
			const p = this.pCloth;
			const lk = fab.look;
			gl.useProgram(p.prog);
			this.setLights(p, f);
			gl.uniformMatrix4fv(p.u.uVP, false, this.vp);
			gl.uniformMatrix4fv(p.u.uLightVP, false, this.lightVP);
			this.bindTex(0, this.printTex, p.u.uPrint);
			this.clothUniformsShared(p);
			this.setShadow(p);
			gl.uniform3fv(p.u.uWarp, this.warpCol);
			gl.uniform3fv(p.u.uWeft, this.weftCol);
			gl.uniform4f(p.u.uMat, lk.rough, lk.spec, lk.sheen, lk.aniso);
			gl.uniform4f(p.u.uMat2, lk.trans, lk.metal, lk.bump, lk.wrinkle);
			// the dojo mends in gold, kintsugi-style
			gl.uniform4f(
				p.u.uMat3,
				this.sheenRough,
				this.hemW,
				e.id === "dojo" ? 1 : 0,
				e.valley ? 0.32 : 0,
			);
			gl.uniform3fv(p.u.uSheenTint, this.sheenCol);
			gl.uniform3fv(p.u.uThread, this.threadCol);
			gl.uniform1f(p.u.uTime, f.time);
			const a2c = this.samples > 1;
			gl.uniform1f(p.u.uA2C, a2c ? 1 : 0);
			if (a2c) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
			gl.bindVertexArray(this.clothVao);
			gl.drawElements(gl.TRIANGLES, this.idxCount, this.idxType, 0);
			if (a2c) gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
		}

		// backdrop on the far plane: early depth skips every pixel already covered above
		gl.depthFunc(gl.LEQUAL);
		gl.depthMask(false);
		{
			const p = this.pBackdrop;
			gl.useProgram(p.prog);
			this.bindTex(0, this.valleyTex ?? this.envTex.tex, p.u.uEnvTex);
			gl.uniform1i(p.u.uValley, e.valley ? 1 : 0);
			this.bindTex(2, this.noiseTex, p.u.uNoise);
			this.setShadow(p);
			gl.activeTexture(gl.TEXTURE4);
			gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
			gl.bindSampler(4, this.rawSampler);
			gl.uniform1i(p.u.uShadowRaw, 4);
			const s = this.shadowSize;
			const texPerM = s / (2 * this.shadowR);
			const maxR = Math.min(12, Math.max(3, 0.03 * texPerM));
			gl.uniform4f(p.u.uShadowSoft, (e.softness ?? 0.02) * texPerM, 1, maxR, this.shadowDepth);
			gl.uniformMatrix4fv(p.u.uInvVP, false, this.invVp);
			gl.uniformMatrix4fv(p.u.uLightVP, false, this.lightVP);
			gl.uniform3fv(p.u.uCam, this.camPos);
			gl.uniform1f(p.u.uWallZ, e.wallZ);
			gl.uniform1f(p.u.uCove, e.cove ?? 0);
			gl.uniform3fv(p.u.uShadowTint, e.shadowTint);
			gl.uniform1f(p.u.uFlicker, f.flicker);
			gl.uniform1f(p.u.uEncode, this.envFloat ? 0 : 1);
			gl.uniform3f(p.u.uFirePos, f.fireX, f.fireY, f.fireZ);
			gl.uniform4f(p.u.uFireCol, f.fireR, f.fireG, f.fireB, f.fireI);
			gl.uniform1f(p.u.uFlash, f.flash);
			gl.uniform1i(p.u.uEnv, e.index);
			gl.uniform4fv(p.u.uStage, this.stage);
			gl.uniform1f(p.u.uTime, f.time);
			gl.bindVertexArray(null);
			gl.drawArrays(gl.TRIANGLES, 0, 3);
			gl.bindSampler(4, null);
		}
		gl.depthFunc(gl.LESS);

		// particles (depth-tested against the opaques, never writing depth)
		if (particles) {
			const n = particles.fill();
			if (n > 0) {
				const p = this.pParticle;
				gl.useProgram(p.prog);
				this.setLights(p, f);
				gl.uniformMatrix4fv(p.u.uView, false, this.view);
				gl.uniformMatrix4fv(p.u.uProj, false, this.proj);
				gl.uniform1f(p.u.uTime, f.time);
				this.bindTex(2, this.noiseTex, p.u.uNoise);
				gl.bindVertexArray(this.partVao);
				gl.bindBuffer(gl.ARRAY_BUFFER, this.bPart);
				if (this.partCap < particles.max) {
					gl.bufferData(gl.ARRAY_BUFFER, particles.out.byteLength, gl.DYNAMIC_DRAW);
					this.partCap = particles.max;
				}
				gl.bufferSubData(gl.ARRAY_BUFFER, 0, particles.out, 0, n * INSTANCE_STRIDE);
				gl.enable(gl.BLEND);
				gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
				gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
				gl.disable(gl.BLEND);
			}
		}
		gl.depthMask(true);

		// ── 3. resolve; tell tiled GPUs the samples and depth needn't be written back ──
		if (this.msaaFbo) {
			gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.msaaFbo);
			gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.scene.fbo);
			gl.blitFramebuffer(
				0,
				0,
				this.w,
				this.h,
				0,
				0,
				this.w,
				this.h,
				gl.COLOR_BUFFER_BIT,
				gl.NEAREST,
			);
			gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, this.invColorDepth);
		} else {
			gl.invalidateFramebuffer(gl.FRAMEBUFFER, this.invDepth);
		}

		// ── 4. bloom ──
		gl.disable(gl.DEPTH_TEST);
		gl.bindVertexArray(null);
		const bl = this.bloom;
		if (bl.length) {
			let src = this.scene;
			for (let i = 0; i < bl.length; i++) {
				const p = i === 0 ? this.pBright : this.pDown;
				gl.bindFramebuffer(gl.FRAMEBUFFER, bl[i].fbo);
				gl.viewport(0, 0, bl[i].w, bl[i].h);
				gl.useProgram(p.prog);
				this.bindTex(0, src.tex, p.u.uTex);
				gl.uniform2f(p.u.uTexel, 1 / src.w, 1 / src.h);
				if (i === 0) gl.uniform1f(p.u.uExposure, e.exposure);
				gl.drawArrays(gl.TRIANGLES, 0, 3);
				src = bl[i];
			}
			gl.enable(gl.BLEND);
			gl.blendFunc(gl.ONE, gl.ONE);
			gl.useProgram(this.pUp.prog);
			for (let i = bl.length - 1; i > 0; i--) {
				gl.bindFramebuffer(gl.FRAMEBUFFER, bl[i - 1].fbo);
				gl.viewport(0, 0, bl[i - 1].w, bl[i - 1].h);
				this.bindTex(0, bl[i].tex, this.pUp.u.uTex);
				gl.uniform2f(this.pUp.u.uTexel, 1 / bl[i].w, 1 / bl[i].h);
				gl.drawArrays(gl.TRIANGLES, 0, 3);
			}
			gl.disable(gl.BLEND);
		}

		// ── 5. grade to screen ──
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		gl.viewport(0, 0, this.w, this.h);
		{
			const p = this.pComposite;
			gl.useProgram(p.prog);
			this.bindTex(0, this.scene.tex, p.u.uScene);
			this.bindTex(1, bl.length ? bl[0].tex : this.scene.tex, p.u.uBloom);
			gl.uniform1f(p.u.uHasBloom, bl.length ? 1 : 0);
			gl.uniform2f(p.u.uShake, f.shakeX, f.shakeY);
			gl.uniform4f(
				p.u.uGrade,
				e.exposure,
				e.bloom / Math.max(1, bl.length * 0.6),
				e.vignette,
				e.grain,
			);
			gl.uniform3fv(p.u.uTint, e.tint);
			gl.uniform1i(p.u.uValley, e.valley ? 1 : 0);
			gl.uniform1f(p.u.uFade, f.fade);
			gl.uniform1f(p.u.uTime, f.time);
			gl.uniform1f(p.u.uAspect, this.w / this.h);
			this.setBlast(p, f);
			gl.drawArrays(gl.TRIANGLES, 0, 3);
		}
	}

	/** Project a detonation to the screen for the composite's shockwave. */
	private setBlast(p: Program, f: Frame) {
		const gl = this.gl;
		const k = f.blast ?? 0;
		if (k <= 0) {
			gl.uniform4f(p.u.uBlast, 0, 0, 0, 0);
			return;
		}
		const m = this.vp;
		const x = f.blastX ?? 0,
			y = f.blastY ?? 0,
			z = f.blastZ ?? 0;
		const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
		if (cw <= 1e-4) {
			gl.uniform4f(p.u.uBlast, 0, 0, 0, 0);
			return;
		}
		const cx = (m[0] * x + m[4] * y + m[8] * z + m[12]) / cw;
		const cy = (m[1] * x + m[5] * y + m[9] * z + m[13]) / cw;
		const s = Math.min(1, k);
		gl.uniform4f(p.u.uBlast, cx * 0.5 + 0.5, cy * 0.5 + 0.5, 0.04 + (1 - s) * 0.55, s * 0.9);
	}
}

const ZERO_FRAME: Frame = {
	time: 0,
	shakeX: 0,
	shakeY: 0,
	fade: 0,
	flash: 0,
	flicker: 1,
	fireX: 0,
	fireY: 0,
	fireZ: 0,
	fireR: 0,
	fireG: 0,
	fireB: 0,
	fireI: 0,
};

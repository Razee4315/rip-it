/**
 * Tearable cloth — XPBD solver over a triangle mesh whose topology changes at runtime.
 *
 * The mesh is the truth: particles are shared by a "fan" of triangles, and cloth comes apart
 * by *splitting particles* so neighbouring triangles stop sharing them. One fixed substep:
 *
 *   1. aerodynamics (every 2nd substep): drag and lift relax each triangle toward the local
 *      air, implicitly, so no wind speed or fabric weight can make it overshoot
 *   2. prediction: gravity and a whisper of still-air viscosity
 *   3. hands: a force-limited pull on the grabbed patch (soft while slack, hard when taut)
 *   4. two symmetric XPBD sweeps over warp and weft threads, the bias diagonals and each quad's
 *      cross diagonal, accumulating every thread's true tension
 *   5. signed-dihedral bending (Bridson gradients) with plastic creasing
 *   6. collisions: floor, wall, props, and the cloth against itself
 *   7. velocities, then Rayleigh damping of ringing along the threads
 *   8. fracture (every 4th substep): mean thread tension against strength, concentrated at
 *      crack tips (Griffith). A crack advances one thread per front per pass, along the
 *      grain, in material space — so rips unzip under a hand and stop when it lets go.
 *
 * Everything lives in typed arrays; the hot loops allocate nothing.
 */
import { clamp, hash01, smoothstep } from "../math";
import type { Fabric } from "./fabrics";
import type { Wind } from "./wind";

/** Fixed physics substep. Every device runs the same simulation; slow ones just run fewer per frame. */
export const DT = 1 / 480;
/** Fracture is judged on thread tension averaged over this many substeps (120 Hz). */
export const TEAR_EVERY = 4;
export const MAX_FAN = 8;

export const PIN_NONE = 0;
export const PIN_MOUNT = 1;
export const PIN_USER = 2;

export const EV_TEAR = 1;
export const EV_CUT = 2;
export const EV_BURN = 3;
export const EV_STEAM = 4;
export const EV_STRIDE = 8;
const MAX_EV = 256;

/** aerodynamics run every Nth substep (240 Hz) */
const AERO_EVERY = 2;
/** self-collision runs every Nth substep */
const SELF_EVERY = 2;
/**
 * Unit of `Fabric.bend`, in m⁻². A hinge's dihedral compliance (rad² per unit of bending
 * energy) is `bend · BEND_UNIT · spacing² · (A₀ + A₁) / L²`: the spacing² keeps a fabric's
 * bending length (how far it reaches before gravity folds it) the same at any mesh resolution,
 * since particle mass is per grid cell; the area ratio is the discrete-shell weight that makes
 * diagonal and straight hinges equally stiff. Cotton at 4.2 cm cells bends over ~4 cm.
 */
const BEND_UNIT = 1e6;
/** fastest any particle may move (m/s) — high enough that blasts are not clipped */
const VMAX = 45;
/** hand force curve as fractions of `handForce`: slack hold, taut haul, and the yank bonus */
const HAND_Z1 = 450 / 4700;
const HAND_Z2 = 3350 / 4700;
const HAND_Z3 = 900 / 4700;
/** metres of lag beyond the slack zone over which a taut haul ramps to full force */
const HAND_RAMP = 0.14;
/** hand speed (m/s) at which the yank bonus is complete */
const HAND_YANK = 2.5;
/** smoothing time of the measured hand speed (s) */
const HAND_TAU = 0.06;
/** A hauling grip clamps the cloth; threads leaving the clamp carry extra stress. */
const GRIP_K = 1.65;
/** overload ratio above which fibres start to fatigue */
const YIELD = 0.7;
const TIP_CAP = 512;
const FRESH_CAP = 4;
const GRAB_CAP = 64;
const MAX_GRABS = 8;
/** self-collision: hash buckets, cell size and cloth thickness (m) */
const HASH_N = 4096;
const HASH_CELL = 0.032;
const SELF_D = 0.011;
/** wind is sampled on a coarse lattice over the cloth (two depth slices) and interpolated */
const LX = 7;
const LY = 6;

export type Collider =
	| { kind: "sphere"; x: number; y: number; z: number; r: number }
	| { kind: "box"; x: number; y: number; z: number; hx: number; hy: number; hz: number }
	/** a rod, pole or rail: every point within r of the segment a–b */
	| {
			kind: "capsule";
			ax: number;
			ay: number;
			az: number;
			bx: number;
			by: number;
			bz: number;
			r: number;
	  };

export type ClothBuild = {
	cols: number;
	rows: number;
	/** rest size in metres */
	width: number;
	height: number;
	fabric: Fabric;
	/** (cols+1)*(rows+1)*3 starting positions */
	positions: Float32Array;
	/** per grid vertex, non-zero = pinned where it starts */
	pins: Uint8Array;
	floorY: number;
	wallZ: number;
	colliders?: Collider[];
};

export type Grab = {
	n: number;
	idx: Int32Array;
	/** normalized falloff weights (they sum to 1), so a grip pulls as hard at a corner as in the middle */
	wgt: Float32Array;
	off: Float32Array;
	tx: number;
	ty: number;
	tz: number;
	/** Original contact: wind and a stationary hold must never arm tearing. */
	sx: number;
	sy: number;
	sz: number;
	/** how far the hand is from where the cloth is (m) — drives creaks and haptics */
	strain: number;
	/**
	 * Load on the most stressed thread in the held piece relative to what it can take,
	 * smoothed: 0 slack, 0.7 creaking, ≥ 1 ripping.
	 */
	tension: number;
	/** smoothed hand speed (m/s) */
	speed: number;
	/** true while the hand hauls taut cloth — only then can it start and drive rips */
	pulling: boolean;
	/** hand target on the previous substep, for its speed */
	lx: number;
	ly: number;
	lz: number;
};

const lab = new Int32Array(MAX_FAN);
const ft = new Int32Array(MAX_FAN);
const grpArea = new Float32Array(MAX_FAN);
const moveBuf = new Int32Array(MAX_FAN);
const sideBuf = new Int32Array(MAX_FAN);
const ends = new Int32Array(8);
const cen = new Float32Array(6);

function hashCell(ix: number, iy: number, iz: number) {
	return (
		(Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) & (HASH_N - 1)
	);
}

export class Cloth {
	readonly cols: number;
	readonly rows: number;
	readonly width: number;
	readonly height: number;
	readonly spacing: number;
	readonly fabric: Fabric;
	readonly n0: number;
	readonly nt: number;
	readonly maxP: number;
	readonly maxE: number;
	/** rest area of one grid cell (m²) — one fabric.mass unit of cloth */
	private readonly cellArea: number;

	np = 0;
	ne = 0;

	// ── particles ──────────────────────────────────────────────
	pos: Float32Array;
	prev: Float32Array;
	vel: Float32Array;
	/** external acceleration, cleared by prepare() */
	acc: Float32Array;
	nrm: Float32Array;
	uv: Float32Array;
	/** unpinned inverse mass (area-lumped, so splitting a particle never creates mass) */
	w0: Float32Array;
	/** effective inverse mass (0 when pinned) */
	im: Float32Array;
	pin: Uint8Array;
	alive: Uint8Array;
	origin: Int32Array;
	wet: Float32Array;
	/** 0 fresh → 1 burnt through */
	burn: Float32Array;
	/** ignition progress / residual heat */
	heat: Float32Array;
	burning: Uint8Array;
	/** 0..1 ragged-edge amount for the shader */
	fray: Float32Array;
	/** 0..1 visible mending stitches */
	seam: Float32Array;
	/** 0 relaxed → 1 at breaking point: stress glow for the shader */
	strain: Float32Array;
	/** 0..1 how deep in a fold the front (+normal) face sits — ambient occlusion for the shader */
	foldAO: Float32Array;
	/** 1 where scissors or a blade parted the cloth (a clean edge), 0 where it was torn */
	cleanCut: Float32Array;
	/** crack-tip state: heading in material space (metres, unit length), strength, cooldown (s) */
	tipU: Float32Array;
	tipV: Float32Array;
	tipStr: Float32Array;
	tipCd: Float32Array;
	fan: Int32Array;
	fanN: Uint8Array;
	/** projected screen position (px) — valid after project() */
	scr: Float32Array;
	private floorOff: Float32Array;
	private stroke: Uint8Array;
	/** Local fracture front. A cut must never authorize failure at a distant mount. */
	private tearUntil: Float32Array;
	private freeP: Int32Array;
	private nFreeP = 0;

	// ── triangles ──────────────────────────────────────────────
	tri: Int32Array;
	triE: Int32Array;
	triAlive: Uint8Array;
	triArea: Float32Array;
	/** bit 0: inside the level's target region */
	triTag: Uint8Array;

	// ── edges ──────────────────────────────────────────────────
	ea: Int32Array;
	eb: Int32Array;
	eT0: Int32Array;
	eT1: Int32Array;
	eO0: Int32Array;
	eO1: Int32Array;
	eRest: Float32Array;
	/** rest distance between the two opposite corners (> 0 exactly when the edge is interior) */
	eBend: Float32Array;
	/** tension (mass·m/s²) the thread survives before damage — fabric strength × eMul */
	eThr: Float32Array;
	/** strength multiplier (bias direction, reinforced hems) */
	eMul: Float32Array;
	/** 1 pristine → 0 about to go */
	eDmg: Float32Array;
	eAlive: Uint8Array;
	eCut: Uint8Array;
	/** 0 warp (vertical thread), 1 weft (horizontal thread), 2 bias (diagonal) */
	eKind: Uint8Array;
	/** plastic rest dihedral angle (radians) — creases set into paper and leather */
	eRestAng: Float32Array;
	/** summed XPBD tension impulse over the current fracture window */
	eTens: Float32Array;
	private eLam: Float32Array;
	private eLamX: Float32Array;
	private freeE: Int32Array;
	private nFreeE = 0;

	// ── world ──────────────────────────────────────────────────
	gravity = -9.81;
	floorY: number;
	wallZ: number;
	colliders: Collider[];
	/** total force a hauling hand can apply (mass·m/s², in the cloth's cell-mass units) */
	handForce = 12200;
	/** Metres of lag (and of deliberate hand travel) before a hand is hauling and can rip. */
	pullThreshold = 0.045;
	/** multiplies every thread's strength (difficulty, level tuning) */
	strengthScale = 1;
	bendOn = true;
	/** solve bending every Nth substep (1 = best; 2 halves its cost on slow devices) */
	bendEvery = 1;
	/** cloth-on-cloth collision so heaps and folds keep their thickness */
	selfCollide = true;
	/** when false nothing tears (settling, cutscenes) */
	tearOn = true;
	time = 0;

	grabs: Grab[] = [];

	// ── bookkeeping ────────────────────────────────────────────
	/** bumps whenever triangles or their vertices change — renderer rebuilds indices */
	topoVersion = 0;
	/** bumps whenever uv changes */
	uvVersion = 0;
	/** bumps when strain or cleanCut changed enough to re-upload (foldAO changes every frame) */
	auxVersion = 0;
	initialArea = 0;
	targetArea = 0;
	tearCount = 0;
	cutCount = 0;
	nBurning = 0;
	anyWet = false;
	anyHeat = false;
	burntArea = 0;

	ev = new Float32Array(EV_STRIDE * MAX_EV);
	evN = 0;
	/** floor landings since last cleared: count, hardest speed and where */
	impactN = 0;
	impactV = 0;
	impactX = 0;
	impactZ = 0;

	// analysis results (see analyze())
	pieces = 1;
	aliveArea = 0;
	hangingArea = 0;
	parent: Int32Array;
	compArea: Float32Array;
	compTag: Float32Array;
	compPin: Uint8Array;

	/** Nearest ray hit against the cloth. Set by raycast(). */
	hitTri = -1;

	// ── solver lists, rebuilt lazily when the topology changes ──
	private listTopo = -1;
	private actE: Int32Array;
	private nAct = 0;
	/** bias edges whose quad's other diagonal is solved as a shear constraint */
	private crsE: Int32Array;
	private nCrs = 0;
	/** bending hinges: oriented corners (T0 = p1 p2 p3 counter-clockwise), edge, area weight */
	private hP1: Int32Array;
	private hP2: Int32Array;
	private hP3: Int32Array;
	private hP4: Int32Array;
	private hE: Int32Array;
	private hAl: Float32Array;
	private nHinge = 0;

	// ── fracture state ─────────────────────────────────────────
	private tipList = new Int32Array(TIP_CAP);
	private tipN = 0;
	private tipIn: Uint8Array;
	private comp: Int32Array;
	private compTopo = -1;
	private gRoot = new Int32Array(MAX_GRABS);
	private gPull = new Uint8Array(MAX_GRABS);
	private gMax = new Float32Array(MAX_GRABS);
	private nG = 0;
	private gripStamp: Int32Array;
	private gripGen = 0;
	/** substep of each particle's last contact with the floor, wall or a prop */
	private contactStep: Int32Array;
	private anchorStamp: Int32Array;
	private anchorGen = 0;
	private touchStamp: Int32Array;
	private touchGen = 0;
	private candE = new Int32Array(TIP_CAP + FRESH_CAP);
	private candR = new Float32Array(TIP_CAP + FRESH_CAP);
	private candT = new Int32Array(TIP_CAP + FRESH_CAP);
	private candA = new Uint8Array(TIP_CAP + FRESH_CAP);
	private freshE = new Int32Array(FRESH_CAP);
	private freshR = new Float32Array(FRESH_CAP);
	private freshA = new Uint8Array(FRESH_CAP);
	private strainLive = false;
	private stepN = 0;
	/** seconds until the last local fracture front expires */
	private gate = 0;
	/** seconds of blast-driven fracture left: more threads may go per pass */
	private blastGate = 0;

	// ── air ────────────────────────────────────────────────────
	private windRef: Wind | null = null;
	private jetOn = false;
	private lat0 = new Float32Array(LX * LY * 3);
	private lat1 = new Float32Array(LX * LY * 3);
	private latX0 = 0;
	private latY0 = 0;
	private latIdx = 0;
	private latIdy = 0;
	private latZ0 = 0;
	private latIdz = 0;
	private wtmp = new Float32Array(3);

	// ── bounds (for raycast early-out and the wind lattice) ────
	private bMinX = Number.NEGATIVE_INFINITY;
	private bMinY = Number.NEGATIVE_INFINITY;
	private bMinZ = Number.NEGATIVE_INFINITY;
	private bMaxX = Number.POSITIVE_INFINITY;
	private bMaxY = Number.POSITIVE_INFINITY;
	private bMaxZ = Number.POSITIVE_INFINITY;
	private vMax = 0;

	// ── self-collision hash ────────────────────────────────────
	private hStart = new Int32Array(HASH_N + 1);
	private hFill = new Int32Array(HASH_N);
	private hItems: Int32Array;
	private hKey: Int32Array;
	private blk = new Int32Array(8);

	// ── scratch for tools (no allocation per stroke or brush dab) ──
	private cutHits: Int32Array;
	private cutT: Float32Array;
	private cutOrd: Int32Array;
	private cutFlag: Int32Array;
	private cutKey: Float32Array;
	private cutPath: Int32Array;
	private seBuf = new Int32Array(2);
	private flagStamp: Int32Array;
	private flagGen = 0;
	private splitStamp: Int32Array;
	private splitList: Int32Array;
	private splitGen = 0;
	private orgStamp: Int32Array;
	private orgSlot: Int32Array;
	private orgGen = 0;
	private bfsStamp: Int32Array;
	private bfsQ: Int32Array;
	private bfsGen = 0;
	private litBuf: Int32Array;

	private strokeLast = -1;
	private strokeFirst = -1;
	private strokeX = Number.NaN;
	private strokeY = 0;
	private strokeLength = 0;
	private crossS = 0;
	private slabT0 = 0;
	private slabT1 = 0;
	private readonly kSpeed = 1 - Math.exp(-DT / HAND_TAU);

	constructor(b: ClothBuild) {
		const { cols, rows } = b;
		this.cols = cols;
		this.rows = rows;
		this.width = b.width;
		this.height = b.height;
		this.fabric = b.fabric;
		this.floorY = b.floorY;
		this.wallZ = b.wallZ;
		this.colliders = b.colliders ?? [];
		const nx = cols + 1,
			ny = rows + 1;
		const n0 = nx * ny;
		const nt = cols * rows * 2;
		this.n0 = n0;
		this.nt = nt;
		this.maxP = Math.min(65535, nt * 3);
		this.maxE = nt * 3 + 8;
		this.spacing = (b.width / cols + b.height / rows) / 2;
		this.cellArea = (b.width / cols) * (b.height / rows);

		const mp = this.maxP;
		this.pos = new Float32Array(mp * 3);
		this.prev = new Float32Array(mp * 3);
		this.vel = new Float32Array(mp * 3);
		this.acc = new Float32Array(mp * 3);
		this.nrm = new Float32Array(mp * 3);
		this.uv = new Float32Array(mp * 2);
		this.w0 = new Float32Array(mp);
		this.im = new Float32Array(mp);
		this.pin = new Uint8Array(mp);
		this.alive = new Uint8Array(mp);
		this.origin = new Int32Array(mp);
		this.wet = new Float32Array(mp);
		this.burn = new Float32Array(mp);
		this.heat = new Float32Array(mp);
		this.burning = new Uint8Array(mp);
		this.fray = new Float32Array(mp);
		this.seam = new Float32Array(mp);
		this.strain = new Float32Array(mp);
		this.foldAO = new Float32Array(mp);
		this.cleanCut = new Float32Array(mp);
		this.tipU = new Float32Array(mp);
		this.tipV = new Float32Array(mp);
		this.tipStr = new Float32Array(mp);
		this.tipCd = new Float32Array(mp);
		this.tipIn = new Uint8Array(mp);
		this.fan = new Int32Array(mp * MAX_FAN);
		this.fanN = new Uint8Array(mp);
		this.scr = new Float32Array(mp * 2);
		this.floorOff = new Float32Array(mp);
		this.stroke = new Uint8Array(mp);
		this.tearUntil = new Float32Array(mp);
		this.freeP = new Int32Array(mp);
		this.parent = new Int32Array(mp);
		this.compArea = new Float32Array(mp);
		this.compTag = new Float32Array(mp);
		this.compPin = new Uint8Array(mp);
		this.comp = new Int32Array(mp);
		this.gripStamp = new Int32Array(mp);
		this.contactStep = new Int32Array(mp).fill(-1_000_000);
		this.anchorStamp = new Int32Array(mp);
		this.touchStamp = new Int32Array(mp);
		this.hItems = new Int32Array(mp);
		this.hKey = new Int32Array(mp);
		this.flagStamp = new Int32Array(mp);
		this.splitStamp = new Int32Array(mp);
		this.splitList = new Int32Array(mp);
		this.bfsStamp = new Int32Array(mp);
		this.bfsQ = new Int32Array(mp);
		this.litBuf = new Int32Array(mp);
		this.orgStamp = new Int32Array(n0);
		this.orgSlot = new Int32Array(n0);

		this.tri = new Int32Array(nt * 3);
		this.triE = new Int32Array(nt * 3);
		this.triAlive = new Uint8Array(nt);
		this.triArea = new Float32Array(nt);
		this.triTag = new Uint8Array(nt);

		const me = this.maxE;
		this.ea = new Int32Array(me);
		this.eb = new Int32Array(me);
		this.eT0 = new Int32Array(me);
		this.eT1 = new Int32Array(me);
		this.eO0 = new Int32Array(me);
		this.eO1 = new Int32Array(me);
		this.eRest = new Float32Array(me);
		this.eBend = new Float32Array(me);
		this.eThr = new Float32Array(me);
		this.eMul = new Float32Array(me);
		this.eDmg = new Float32Array(me);
		this.eAlive = new Uint8Array(me);
		this.eCut = new Uint8Array(me);
		this.eKind = new Uint8Array(me);
		this.eRestAng = new Float32Array(me);
		this.eTens = new Float32Array(me);
		this.eLam = new Float32Array(me);
		this.eLamX = new Float32Array(me);
		this.freeE = new Int32Array(me);
		this.actE = new Int32Array(me);
		this.crsE = new Int32Array(me);
		this.hP1 = new Int32Array(me);
		this.hP2 = new Int32Array(me);
		this.hP3 = new Int32Array(me);
		this.hP4 = new Int32Array(me);
		this.hE = new Int32Array(me);
		this.hAl = new Float32Array(me);
		this.cutHits = new Int32Array(me);
		this.cutT = new Float32Array(me);
		this.cutOrd = new Int32Array(me);
		this.cutFlag = new Int32Array(me + 4);
		this.cutKey = new Float32Array(me + 4);
		this.cutPath = new Int32Array(me + 8);

		// particles
		for (let j = 0; j < ny; j++)
			for (let i = 0; i < nx; i++) {
				const p = j * nx + i;
				this.pos[p * 3] = this.prev[p * 3] = b.positions[p * 3];
				this.pos[p * 3 + 1] = this.prev[p * 3 + 1] = b.positions[p * 3 + 1];
				this.pos[p * 3 + 2] = this.prev[p * 3 + 2] = b.positions[p * 3 + 2];
				this.uv[p * 2] = i / cols;
				this.uv[p * 2 + 1] = j / rows;
				this.pin[p] = b.pins[p] ? PIN_MOUNT : PIN_NONE;
				this.alive[p] = 1;
				this.origin[p] = p;
				this.floorOff[p] = 0.002 + hash01(p) * 0.0015;
			}
		this.np = n0;

		// triangles + shared edges; diagonals alternate so the weave has no built-in lean
		const edgeMap = new Map<number, number>();
		const kindOf = (p: number, q: number) => {
			const d = Math.abs(p - q);
			return d === nx ? 0 : d === 1 ? 1 : 2;
		};
		const addEdge = (T: number, k: number, a: number, c: number, opp: number) => {
			const key = a < c ? a * n0 + c : c * n0 + a;
			let e = edgeMap.get(key);
			if (e === undefined) {
				e = this.ne++;
				edgeMap.set(key, e);
				this.ea[e] = a;
				this.eb[e] = c;
				this.eT0[e] = T;
				this.eO0[e] = opp;
				this.eT1[e] = -1;
				this.eO1[e] = -1;
				this.eAlive[e] = 1;
				this.eDmg[e] = 1;
				this.eKind[e] = kindOf(a, c);
				// woven cloth is stronger across its threads than along them
				this.eMul[e] = this.eKind[e] === 2 ? b.fabric.bias : 1;
			} else {
				this.eT1[e] = T;
				this.eO1[e] = opp;
			}
			this.triE[T * 3 + k] = e;
		};
		const addTri = (T: number, v0: number, v1: number, v2: number) => {
			this.tri[T * 3] = v0;
			this.tri[T * 3 + 1] = v1;
			this.tri[T * 3 + 2] = v2;
			this.triAlive[T] = 1;
			addEdge(T, 0, v0, v1, v2);
			addEdge(T, 1, v1, v2, v0);
			addEdge(T, 2, v2, v0, v1);
			this.fan[v0 * MAX_FAN + this.fanN[v0]++] = T;
			this.fan[v1 * MAX_FAN + this.fanN[v1]++] = T;
			this.fan[v2 * MAX_FAN + this.fanN[v2]++] = T;
		};
		let T = 0;
		for (let j = 0; j < rows; j++)
			for (let i = 0; i < cols; i++) {
				const a = j * nx + i,
					bb = a + 1,
					d = a + nx,
					c = d + 1;
				if (((i + j) & 1) === 0) {
					addTri(T++, a, c, bb);
					addTri(T++, a, d, c);
				} else {
					addTri(T++, a, d, bb);
					addTri(T++, bb, d, c);
				}
			}

		// Reinforced hems where the cloth is mounted, so grommets don't rip out first — but only
		// a couple of cells deep: the rest of the cloth must still tear where it is pulled.
		const near = new Uint8Array(n0);
		const R = 2;
		for (let j = 0; j < ny; j++)
			for (let i = 0; i < nx; i++) {
				if (!b.pins[j * nx + i]) continue;
				for (let dj = -R; dj <= R; dj++)
					for (let di = -R; di <= R; di++) {
						const ii = i + di,
							jj = j + dj;
						if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue;
						const ring = Math.max(Math.abs(di), Math.abs(dj));
						const q = jj * nx + ii;
						const val = R + 1 - ring;
						if (val > near[q]) near[q] = val;
					}
			}
		// strength multiplier for threads touching ring 1 / ring 0 (the held point itself)
		const HEM = [1, 1.3, 1.85];
		for (let e = 0; e < this.ne; e++) {
			const nr = Math.max(near[this.ea[e]], near[this.eb[e]]);
			this.eMul[e] *= HEM[Math.max(0, nr - 1)];
			this.refreshEdge(e);
		}
		for (let t = 0; t < nt; t++) {
			this.triArea[t] = Math.abs(this.restArea(t));
			this.initialArea += this.triArea[t];
		}
		for (let p = 0; p < n0; p++) this.recomputeMass(p);
		this.aliveArea = this.hangingArea = this.initialArea;
		this.updateNormals();
	}

	// ════════════════════════════════════════════════════════════
	//  rest geometry and mass
	// ════════════════════════════════════════════════════════════

	private restLen(a: number, b: number) {
		const du = (this.uv[a * 2] - this.uv[b * 2]) * this.width;
		const dv = (this.uv[a * 2 + 1] - this.uv[b * 2 + 1]) * this.height;
		return Math.sqrt(du * du + dv * dv);
	}

	private restArea(t: number) {
		const a = this.tri[t * 3],
			b = this.tri[t * 3 + 1],
			c = this.tri[t * 3 + 2];
		return this.uvArea(
			this.uv[a * 2],
			this.uv[a * 2 + 1],
			this.uv[b * 2],
			this.uv[b * 2 + 1],
			this.uv[c * 2],
			this.uv[c * 2 + 1],
		);
	}

	/** signed area in metres² of a triangle given in uv space */
	private uvArea(ax: number, ay: number, bx: number, by: number, cx: number, cy: number) {
		return (
			0.5 *
			((bx - ax) * this.width * ((cy - ay) * this.height) -
				(cx - ax) * this.width * ((by - ay) * this.height))
		);
	}

	private refreshEdge(e: number) {
		const rest = Math.max(1e-5, this.restLen(this.ea[e], this.eb[e]));
		this.eRest[e] = rest;
		this.eThr[e] = this.fabric.strength * this.eMul[e];
		const o0 = this.eO0[e],
			o1 = this.eO1[e];
		this.eBend[e] = o0 >= 0 && o1 >= 0 ? Math.max(1e-5, this.restLen(o0, o1)) : 0;
	}

	/**
	 * Share of triangle T's rest area that belongs to its corner v. Each corner takes the
	 * fraction of the area its angle subtends (the angles sum to π, so shares sum to the area).
	 * On this grid that gives every particle exactly one cell of cloth, where a flat 1/3 split
	 * would alternate heavy and light particles in a checkerboard.
	 */
	private cornerShare(T: number, v: number) {
		const kv = this.localIndex(T, v);
		if (kv < 0) return 0;
		const q = this.tri[T * 3 + ((kv + 1) % 3)],
			r = this.tri[T * 3 + ((kv + 2) % 3)];
		const uv = this.uv,
			W = this.width,
			H = this.height;
		const ax = (uv[q * 2] - uv[v * 2]) * W,
			ay = (uv[q * 2 + 1] - uv[v * 2 + 1]) * H;
		const bx = (uv[r * 2] - uv[v * 2]) * W,
			by = (uv[r * 2 + 1] - uv[v * 2 + 1]) * H;
		const ang = Math.atan2(Math.abs(ax * by - ay * bx), ax * bx + ay * by);
		return (this.triArea[T] * ang) / Math.PI;
	}

	/**
	 * Area-lumped mass: the cloth each particle carries. Splitting a particle divides its fan,
	 * so the two halves together weigh exactly what the one did — torn lips never get heavier.
	 */
	private recomputeMass(v: number) {
		if (!this.alive[v]) return;
		const base = v * MAX_FAN;
		let a = 0;
		for (let k = 0; k < this.fanN[v]; k++) a += this.cornerShare(this.fan[base + k], v);
		const mf = this.fabric.mass;
		const m = Math.max(0.18 * mf, (mf * a) / this.cellArea);
		this.w0[v] = 1 / m;
		this.im[v] = this.pin[v] ? 0 : this.w0[v] / (1 + this.wet[v] * 1.4);
	}

	/** Recompute rest state of everything touching particle v (after its uv moved). */
	private refreshAround(v: number) {
		const base = v * MAX_FAN;
		for (let k = 0; k < this.fanN[v]; k++) {
			const T = this.fan[base + k];
			for (let j = 0; j < 3; j++) this.refreshEdge(this.triE[T * 3 + j]);
			this.triArea[T] = Math.abs(this.restArea(T));
		}
		for (let k = 0; k < this.fanN[v]; k++) {
			const T = this.fan[base + k];
			for (let j = 0; j < 3; j++) this.recomputeMass(this.tri[T * 3 + j]);
		}
	}

	// ════════════════════════════════════════════════════════════
	//  topology primitives
	// ════════════════════════════════════════════════════════════

	private pushEvent(
		type: number,
		x: number,
		y: number,
		z: number,
		dx: number,
		dy: number,
		dz: number,
		mag: number,
	) {
		if (this.evN >= MAX_EV) return;
		const o = this.evN++ * EV_STRIDE;
		const ev = this.ev;
		ev[o] = type;
		ev[o + 1] = x;
		ev[o + 2] = y;
		ev[o + 3] = z;
		ev[o + 4] = dx;
		ev[o + 5] = dy;
		ev[o + 6] = dz;
		ev[o + 7] = mag;
	}

	/**
	 * A new particle at src. It starts with no triangles and no pin: whichever side of a split
	 * moves onto it must earn its own mass (moveTris) and never inherits the mount.
	 */
	private cloneParticle(src: number) {
		const p = this.nFreeP > 0 ? this.freeP[--this.nFreeP] : this.np++;
		const s3 = src * 3,
			p3 = p * 3;
		for (let k = 0; k < 3; k++) {
			this.pos[p3 + k] = this.pos[s3 + k];
			this.prev[p3 + k] = this.prev[s3 + k];
			this.vel[p3 + k] = this.vel[s3 + k];
			this.acc[p3 + k] = this.acc[s3 + k];
			this.nrm[p3 + k] = this.nrm[s3 + k];
		}
		this.uv[p * 2] = this.uv[src * 2];
		this.uv[p * 2 + 1] = this.uv[src * 2 + 1];
		this.scr[p * 2] = this.scr[src * 2];
		this.scr[p * 2 + 1] = this.scr[src * 2 + 1];
		this.pin[p] = PIN_NONE;
		this.w0[p] = this.w0[src];
		this.im[p] = this.w0[src] / (1 + this.wet[src] * 1.4);
		this.alive[p] = 1;
		this.origin[p] = this.origin[src];
		this.wet[p] = this.wet[src];
		this.burn[p] = this.burn[src];
		this.heat[p] = this.heat[src];
		this.burning[p] = this.burning[src];
		this.fray[p] = this.fray[src];
		this.seam[p] = this.seam[src];
		this.strain[p] = this.strain[src];
		this.foldAO[p] = this.foldAO[src];
		this.cleanCut[p] = this.cleanCut[src];
		this.tipStr[p] = 0;
		this.tipCd[p] = 0;
		this.stroke[p] = this.stroke[src];
		this.tearUntil[p] = this.tearUntil[src];
		this.comp[p] = this.comp[src];
		this.contactStep[p] = this.contactStep[src];
		this.floorOff[p] = 0.002 + hash01(p * 7 + 3) * 0.0015;
		this.fanN[p] = 0;
		this.uvVersion++;
		return p;
	}

	private killParticle(p: number) {
		this.alive[p] = 0;
		this.tearUntil[p] = 0;
		this.burning[p] = 0;
		this.pin[p] = PIN_NONE;
		this.tipStr[p] = 0;
		this.strain[p] = 0;
		this.fanN[p] = 0;
		this.freeP[this.nFreeP++] = p;
	}

	private newEdge(src: number) {
		const e = this.nFreeE > 0 ? this.freeE[--this.nFreeE] : this.ne++;
		this.ea[e] = this.ea[src];
		this.eb[e] = this.eb[src];
		this.eRest[e] = this.eRest[src];
		this.eBend[e] = 0;
		this.eThr[e] = this.eThr[src];
		this.eMul[e] = this.eMul[src];
		this.eDmg[e] = this.eDmg[src];
		this.eKind[e] = this.eKind[src];
		this.eRestAng[e] = 0;
		this.eTens[e] = 0;
		this.eLam[e] = 0;
		this.eLamX[e] = 0;
		this.eAlive[e] = 1;
		this.eCut[e] = 0;
		this.eT0[e] = this.eT1[e] = -1;
		this.eO0[e] = this.eO1[e] = -1;
		return e;
	}

	private killEdge(e: number) {
		this.eAlive[e] = 0;
		this.freeE[this.nFreeE++] = e;
	}

	private fanRemove(v: number, T: number) {
		const base = v * MAX_FAN;
		const n = this.fanN[v];
		for (let k = 0; k < n; k++)
			if (this.fan[base + k] === T) {
				this.fan[base + k] = this.fan[base + n - 1];
				this.fanN[v] = n - 1;
				return;
			}
	}

	private localIndex(T: number, v: number) {
		const t3 = T * 3;
		return this.tri[t3] === v ? 0 : this.tri[t3 + 1] === v ? 1 : this.tri[t3 + 2] === v ? 2 : -1;
	}

	/** Detach triangle T from edge e, leaving the edge to its other triangle (if any). */
	private edgeDropTri(e: number, T: number) {
		if (this.eT0[e] === T) {
			this.eT0[e] = this.eT1[e];
			this.eO0[e] = this.eO1[e];
		} else if (this.eT1[e] !== T) return;
		this.eT1[e] = -1;
		this.eO1[e] = -1;
		this.eBend[e] = 0;
		this.eRestAng[e] = 0;
	}

	/**
	 * Re-home `n` triangles (in moveBuf) from particle v onto particle v2.
	 * Edges shared with a triangle that stays behind are duplicated — that is the crack.
	 */
	private moveTris(v: number, v2: number, n: number) {
		for (let m = 0; m < n; m++) {
			const T = moveBuf[m];
			const kv = this.localIndex(T, v);
			if (kv < 0) continue;
			this.tri[T * 3 + kv] = v2;
			for (let s = 0; s < 2; s++) {
				const le = s === 0 ? kv : (kv + 2) % 3;
				const e = this.triE[T * 3 + le];
				const To = this.eT0[e] === T ? this.eT1[e] : this.eT0[e];
				let moving = To < 0;
				if (!moving) for (let q = 0; q < n; q++) if (moveBuf[q] === To) moving = true;
				if (moving) {
					if (this.ea[e] === v) this.ea[e] = v2;
					else if (this.eb[e] === v) this.eb[e] = v2;
				} else {
					const opp = this.eT0[e] === T ? this.eO0[e] : this.eO1[e];
					const e2 = this.newEdge(e);
					if (this.ea[e2] === v) this.ea[e2] = v2;
					else this.eb[e2] = v2;
					this.eT0[e2] = T;
					this.eO0[e2] = opp;
					this.edgeDropTri(e, T);
					this.eCut[e] = 0;
					this.triE[T * 3 + le] = e2;
				}
			}
			// the edge facing v sees v as its opposite corner on this side
			const eo = this.triE[T * 3 + ((kv + 1) % 3)];
			if (this.eT0[eo] === T) this.eO0[eo] = v2;
			else if (this.eT1[eo] === T) this.eO1[eo] = v2;
			this.fanRemove(v, T);
			this.fan[v2 * MAX_FAN + this.fanN[v2]++] = T;
		}
		this.recomputeMass(v);
		this.recomputeMass(v2);
		this.topoVersion++;
	}

	/**
	 * If v's triangles no longer form one connected fan (ignoring cut edges), give each loose
	 * group its own copy of the particle. The largest group keeps v (and any pin). `kick`
	 * (m/s) pushes each new copy away from v so a fresh cut visibly opens. Returns copies made.
	 */
	private splitComponents(v: number, frayAmt: number, kick = 0): number {
		const n = this.fanN[v];
		if (n <= 1) return 0;
		const base = v * MAX_FAN;
		for (let k = 0; k < n; k++) {
			lab[k] = k;
			ft[k] = this.fan[base + k];
		}
		for (let k = 0; k < n; k++) {
			const T = ft[k];
			const kv = this.localIndex(T, v);
			for (let s = 0; s < 2; s++) {
				const e = this.triE[T * 3 + (s === 0 ? kv : (kv + 2) % 3)];
				if (this.eCut[e]) continue;
				const To = this.eT0[e] === T ? this.eT1[e] : this.eT0[e];
				if (To < 0) continue;
				for (let m = 0; m < n; m++)
					if (ft[m] === To) {
						let ra = k,
							rb = m;
						while (lab[ra] !== ra) ra = lab[ra];
						while (lab[rb] !== rb) rb = lab[rb];
						if (ra !== rb) lab[rb] = ra;
						break;
					}
			}
		}
		for (let k = 0; k < n; k++) {
			let r = k;
			while (lab[r] !== r) r = lab[r];
			lab[k] = r;
			grpArea[k] = 0;
		}
		for (let k = 0; k < n; k++) grpArea[lab[k]] += this.triArea[ft[k]];
		let keep = lab[0];
		for (let k = 0; k < n; k++) if (lab[k] === k && grpArea[k] > grpArea[keep]) keep = k;
		let made = 0;
		for (let k = 0; k < n; k++) {
			const r = lab[k];
			if (r === keep || r < 0) continue;
			let cnt = 0;
			for (let m = k; m < n; m++)
				if (lab[m] === r) {
					moveBuf[cnt++] = ft[m];
					lab[m] = -1;
				}
			const v2 = this.cloneParticle(v);
			this.moveTris(v, v2, cnt);
			if (frayAmt > this.fray[v2]) this.fray[v2] = frayAmt;
			if (kick > 0) this.separate(v, v2, kick);
			made++;
		}
		if (made) {
			if (frayAmt > this.fray[v]) this.fray[v] = frayAmt;
			this.tipStr[v] = 0;
		}
		return made;
	}

	/** Centroid of the triangles around v, written to cen[o..o+2]. */
	private fanCentroid(v: number, o: number) {
		const base = v * MAX_FAN;
		const pos = this.pos;
		let x = 0,
			y = 0,
			z = 0,
			n = 0;
		for (let k = 0; k < this.fanN[v]; k++) {
			const t = this.fan[base + k] * 3;
			for (let j = 0; j < 3; j++) {
				const q = this.tri[t + j] * 3;
				x += pos[q];
				y += pos[q + 1];
				z += pos[q + 2];
				n++;
			}
		}
		const i = n ? 1 / n : 0;
		cen[o] = x * i;
		cen[o + 1] = y * i;
		cen[o + 2] = z * i;
	}

	/** Push the two copies of a split point apart along the line between their halves. */
	private separate(v: number, v2: number, speed: number) {
		this.fanCentroid(v, 0);
		this.fanCentroid(v2, 3);
		let dx = cen[3] - cen[0],
			dy = cen[4] - cen[1],
			dz = cen[5] - cen[2];
		const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
		if (l < 1e-9) return;
		dx *= speed / l;
		dy *= speed / l;
		dz *= speed / l;
		const vel = this.vel;
		if (this.im[v2] > 0) {
			vel[v2 * 3] += dx;
			vel[v2 * 3 + 1] += dy;
			vel[v2 * 3 + 2] += dz;
		}
		if (this.im[v] > 0) {
			vel[v * 3] -= dx;
			vel[v * 3 + 1] -= dy;
			vel[v * 3 + 2] -= dz;
		}
	}

	/**
	 * Split v along the line through it with material-space heading (cu, cv): triangles whose
	 * centres lie on the smaller-area side move to a new particle. Returns it, or -1 when the
	 * line does not divide the fan.
	 */
	private splitAlong(v: number, cu: number, cv: number): number {
		const n = this.fanN[v];
		if (n < 2) return -1;
		const base = v * MAX_FAN;
		const uv = this.uv,
			W = this.width,
			H = this.height;
		const ux = uv[v * 2],
			uy = uv[v * 2 + 1];
		let nA = 0,
			nB = 0,
			aA = 0,
			aB = 0;
		for (let k = 0; k < n; k++) {
			const T = this.fan[base + k];
			const a = this.tri[T * 3],
				b = this.tri[T * 3 + 1],
				c = this.tri[T * 3 + 2];
			const rx = ((uv[a * 2] + uv[b * 2] + uv[c * 2]) / 3 - ux) * W,
				ry = ((uv[a * 2 + 1] + uv[b * 2 + 1] + uv[c * 2 + 1]) / 3 - uy) * H;
			if (cu * ry - cv * rx > 0) {
				moveBuf[nA++] = T;
				aA += this.triArea[T];
			} else {
				sideBuf[nB++] = T;
				aB += this.triArea[T];
			}
		}
		if (nA === 0 || nB === 0) return -1;
		let cnt = nA;
		if (aA > aB) {
			for (let k = 0; k < nB; k++) moveBuf[k] = sideBuf[k];
			cnt = nB;
		}
		const v2 = this.cloneParticle(v);
		this.moveTris(v, v2, cnt);
		return v2;
	}

	/** Does any triangle around v use particle u? */
	private fanHas(v: number, u: number) {
		const base = v * MAX_FAN;
		for (let k = 0; k < this.fanN[v]; k++) {
			const t = this.fan[base + k] * 3;
			if (this.tri[t] === u || this.tri[t + 1] === u || this.tri[t + 2] === u) return true;
		}
		return false;
	}

	/** Particles both halves of a fresh split still share: where the crack ends. */
	private crackEnds(v: number, v2: number) {
		let n = 0;
		const base = v2 * MAX_FAN;
		for (let k = 0; k < this.fanN[v2]; k++) {
			const t = this.fan[base + k] * 3;
			for (let j = 0; j < 3; j++) {
				const u = this.tri[t + j];
				if (u === v || u === v2) continue;
				let dup = false;
				for (let m = 0; m < n; m++) if (ends[m] === u) dup = true;
				if (!dup && n < ends.length && this.fanHas(v, u)) ends[n++] = u;
			}
		}
		return n;
	}

	private isBorder(v: number) {
		const base = v * MAX_FAN;
		for (let k = 0; k < this.fanN[v]; k++) {
			const T = this.fan[base + k];
			const kv = this.localIndex(T, v);
			if (this.eT1[this.triE[T * 3 + kv]] < 0 || this.eT1[this.triE[T * 3 + ((kv + 2) % 3)]] < 0)
				return true;
		}
		return false;
	}

	/** Border edges meeting at v: 0 inside the cloth, 2 on a hem or at the end of a slit. */
	private borderEdgeCount(v: number) {
		const base = v * MAX_FAN;
		let n = 0;
		for (let k = 0; k < this.fanN[v]; k++) {
			const T = this.fan[base + k];
			const kv = this.localIndex(T, v);
			if (this.eT1[this.triE[T * 3 + kv]] < 0) n++;
			if (this.eT1[this.triE[T * 3 + ((kv + 2) % 3)]] < 0) n++;
		}
		return n;
	}

	killTri(T: number, frayAmt = 0.6) {
		if (!this.triAlive[T]) return;
		this.triAlive[T] = 0;
		for (let k = 0; k < 3; k++) {
			const e = this.triE[T * 3 + k];
			this.edgeDropTri(e, T);
			if (this.eT0[e] < 0) this.killEdge(e);
		}
		for (let k = 0; k < 3; k++) {
			const v = this.tri[T * 3 + k];
			this.fanRemove(v, T);
			if (this.fanN[v] === 0) this.killParticle(v);
			else {
				this.splitComponents(v, frayAmt);
				this.recomputeMass(v);
			}
		}
		this.topoVersion++;
	}

	private weakenAround(v: number, f: number) {
		const base = v * MAX_FAN;
		for (let k = 0; k < this.fanN[v]; k++) {
			const T = this.fan[base + k];
			for (let j = 0; j < 3; j++) {
				const e = this.triE[T * 3 + j];
				const d = this.eDmg[e] * f;
				this.eDmg[e] = d < 0.12 ? 0.12 : d;
			}
		}
	}

	private addTip(u: number) {
		if (this.tipIn[u] || this.tipN >= TIP_CAP) return;
		this.tipIn[u] = 1;
		this.tipList[this.tipN++] = u;
	}

	/**
	 * A thread has failed: open the crack across it. The crack line is worked out in material
	 * space — perpendicular to the thread, steered by the incoming crack and pulled onto the
	 * grain — so it does not care how the cloth happens to be folded. No triangle is ever
	 * destroyed: a tear only re-homes triangles, so the cloth keeps every bit of its area.
	 */
	private tearEdge(e: number, R: number, tip: number, armLocal: boolean, touch: number): boolean {
		const a = this.ea[e],
			b = this.eb[e];
		if (this.fanN[a] < 2 && this.fanN[b] < 2) return false;
		const f = this.fabric;
		const { uv, pos, tipStr, tipU, tipV, touchStamp } = this;
		const W = this.width,
			H = this.height;
		let gu = (uv[b * 2] - uv[a * 2]) * W,
			gv = (uv[b * 2 + 1] - uv[a * 2 + 1]) * H;
		const gl = Math.sqrt(gu * gu + gv * gv) || 1;
		gu /= gl;
		gv /= gl;
		// the crack runs across the thread that failed
		let cu = -gv,
			cv = gu;
		// which end opens: a crack tip if there is one, else an existing hem (rips start at edges)
		let v: number;
		if (tip === a || tip === b) v = tip;
		else if (tipStr[a] > 0 || tipStr[b] > 0) v = tipStr[a] >= tipStr[b] ? a : b;
		else {
			const ba = this.isBorder(a),
				bb = this.isBorder(b);
			v = ba === bb ? (hash01(e * 31 + this.tearCount) < 0.5 ? a : b) : ba ? a : b;
		}
		// a running crack keeps its heading; a tough weave lets it wander more
		if (tipStr[v] > 0) {
			const tu = tipU[v],
				tv = tipV[v];
			if (cu * tu + cv * tv < 0) {
				cu = -cu;
				cv = -cv;
			}
			const beta = clamp(0.15 + 0.65 * f.rip, 0.2, 0.8);
			cu += (tu - cu) * beta;
			cv += (tv - cv) * beta;
		}
		const jit = (hash01(e * 131 + this.tearCount * 7) - 0.5) * 0.5 * (1 - f.rip);
		if (jit !== 0) {
			const cs = Math.cos(jit),
				sn = Math.sin(jit);
			const ru = cu * cs - cv * sn;
			cv = cu * sn + cv * cs;
			cu = ru;
		}
		// woven cloth runs along its threads; paper and latex just go where they are pulled
		const snap = clamp((f.bias - 1) * 1.1, 0, 0.85);
		if (snap > 0) {
			let au = 0,
				av = 0;
			if (Math.abs(cu) >= Math.abs(cv)) au = cu >= 0 ? 1 : -1;
			else av = cv >= 0 ? 1 : -1;
			cu += (au - cu) * snap;
			cv += (av - cv) * snap;
		}
		const cl = Math.sqrt(cu * cu + cv * cv) || 1;
		cu /= cl;
		cv /= cl;

		const mx = (pos[a * 3] + pos[b * 3]) / 2,
			my = (pos[a * 3 + 1] + pos[b * 3 + 1]) / 2,
			mz = (pos[a * 3 + 2] + pos[b * 3 + 2]) / 2;
		let ex = pos[b * 3] - pos[a * 3],
			ey = pos[b * 3 + 1] - pos[a * 3 + 1],
			ez = pos[b * 3 + 2] - pos[a * 3 + 2];
		const el = Math.sqrt(ex * ex + ey * ey + ez * ez) || 1;
		ex /= el;
		ey /= el;
		ez /= el;
		const fray = f.frayAmt;
		touchStamp[a] = touchStamp[b] = touch;

		let v2 = this.splitAlong(v, cu, cv);
		if (v2 < 0) {
			v = v === a ? b : a;
			v2 = this.splitAlong(v, cu, cv);
		}
		if (v2 < 0) {
			// The fan would not divide along the crack (a sliver, a lone strand): sever the
			// thread itself, and as a last resort unhook one triangle from the strand.
			if (this.eT1[e] >= 0) this.eCut[e] = 1;
			const made = this.splitComponents(a, fray) + this.splitComponents(b, fray);
			if (made === 0) {
				const end = this.fanN[a] > 1 ? a : this.fanN[b] > 1 ? b : -1;
				const T = this.eT0[e];
				if (end < 0 || T < 0) {
					this.eCut[e] = 0;
					this.tipStr[v] = 0;
					return false;
				}
				moveBuf[0] = T;
				const c2 = this.cloneParticle(end);
				this.moveTris(end, c2, 1);
				this.splitComponents(end, fray);
				if (fray > this.fray[c2]) this.fray[c2] = fray;
				touchStamp[c2] = touch;
				v = end;
				v2 = c2;
			}
		} else {
			// where the crack now ends, it runs on: those particles become its tips
			const n = this.crackEnds(v, v2);
			this.splitComponents(v, fray);
			this.splitComponents(v2, fray);
			const cd = (0.055 * (1.15 - 0.9 * f.rip)) / Math.max(0.5, R - 0.65);
			for (let k = 0; k < n; k++) {
				const u = ends[k];
				if (!this.alive[u]) continue;
				touchStamp[u] = touch;
				this.cleanCut[u] = 0;
				if (fray * 0.8 > this.fray[u]) this.fray[u] = fray * 0.8;
				// reaching a hem or another crack completes the separation there
				const made = this.splitComponents(u, fray);
				if (made === 0 && !this.pin[u] && this.borderEdgeCount(u) === 2) {
					const du = (uv[u * 2] - uv[v * 2]) * W,
						dv = (uv[u * 2 + 1] - uv[v * 2 + 1]) * H;
					const sg = du * cu + dv * cv >= 0 ? 1 : -1;
					tipU[u] = cu * sg;
					tipV[u] = cv * sg;
					tipStr[u] = 1;
					this.tipCd[u] = cd;
					this.addTip(u);
				} else tipStr[u] = 0;
			}
		}
		// the old tip is spent; its two lips must not crumble on their own
		tipStr[v] = 0;
		if (v2 >= 0) {
			tipStr[v2] = 0;
			touchStamp[v2] = touch;
			if (fray > this.fray[v2]) this.fray[v2] = fray;
			this.cleanCut[v2] = 0;
			this.separate(v, v2, 0.12 * f.rip);
		}
		touchStamp[v] = touch;
		if (fray > this.fray[v]) this.fray[v] = fray;
		this.cleanCut[v] = 0;
		this.auxVersion++;
		this.tearCount++;
		if (armLocal) {
			this.armTear(v, 0.25);
			if (v2 >= 0) this.armTear(v2, 0.25);
		}
		this.pushEvent(EV_TEAR, mx, my, mz, ex, ey, ez, clamp(R - 0.6, 0.1, 2.5));
		return true;
	}

	// ════════════════════════════════════════════════════════════
	//  simulation
	// ════════════════════════════════════════════════════════════

	/** Refresh effective inverse masses (pins, wetness). */
	refreshMass() {
		const { im, w0, pin, wet, alive } = this;
		let anyWet = false;
		for (let p = 0; p < this.np; p++) {
			if (!alive[p]) continue;
			const wt = wet[p];
			if (wt > 0) anyWet = true;
			im[p] = pin[p] ? 0 : w0[p] / (1 + wt * 1.4);
		}
		this.anyWet = anyWet;
	}

	/**
	 * Per-frame pass: vertex normals and fold occlusion, plus a fresh sample of the breeze on a
	 * small lattice over the cloth (the aerodynamics that use it run inside the substeps).
	 * With `wind === null` the air is still — but still air still drags on moving cloth.
	 */
	prepare(wind: Wind | null) {
		this.acc.fill(0, 0, this.np * 3);
		this.updateNormals();
		this.windRef = wind;
		this.jetOn = wind?.jetOn ?? false;
		const x0 = Number.isFinite(this.bMinX) ? this.bMinX : 0,
			x1 = Number.isFinite(this.bMaxX) ? this.bMaxX : 1,
			y0 = Number.isFinite(this.bMinY) ? this.bMinY : 0,
			y1 = Number.isFinite(this.bMaxY) ? this.bMaxY : 1,
			z0 = Number.isFinite(this.bMinZ) ? this.bMinZ : 0,
			z1 = Number.isFinite(this.bMaxZ) ? this.bMaxZ : 0;
		const dx = Math.max(1e-3, (x1 - x0) / (LX - 1)),
			dy = Math.max(1e-3, (y1 - y0) / (LY - 1));
		this.latX0 = x0;
		this.latY0 = y0;
		this.latIdx = 1 / dx;
		this.latIdy = 1 / dy;
		this.latZ0 = z0;
		const deep = z1 - z0 > 1e-3;
		this.latIdz = deep ? 1 / (z1 - z0) : 0;
		const l0 = this.lat0,
			l1 = this.lat1;
		if (!wind) {
			l0.fill(0);
			l1.fill(0);
			return;
		}
		const w = this.wtmp;
		for (let j = 0; j < LY; j++)
			for (let i = 0; i < LX; i++) {
				const o = (j * LX + i) * 3;
				const x = x0 + i * dx,
					y = y0 + j * dy;
				wind.base(x, y, z0, w);
				l0[o] = w[0];
				l0[o + 1] = w[1];
				l0[o + 2] = w[2];
				if (deep) wind.base(x, y, z1, w);
				l1[o] = w[0];
				l1[o + 1] = w[1];
				l1[o + 2] = w[2];
			}
	}

	/**
	 * Area-weighted vertex normals (a degenerate fan borrows its neighbours'), fold occlusion
	 * for the shader, and the bounds used by raycast() and the wind lattice. prepare() calls
	 * this; it is cheap enough to call again after the frame's substeps for fresh shading.
	 */
	updateNormals() {
		const { pos, vel, nrm, tri, triAlive, alive, fan, fanN, foldAO } = this;
		const np = this.np;
		nrm.fill(0, 0, np * 3);
		for (let t = 0; t < this.nt; t++) {
			if (!triAlive[t]) continue;
			const a = tri[t * 3] * 3,
				b = tri[t * 3 + 1] * 3,
				c = tri[t * 3 + 2] * 3;
			const e1x = pos[b] - pos[a],
				e1y = pos[b + 1] - pos[a + 1],
				e1z = pos[b + 2] - pos[a + 2];
			const e2x = pos[c] - pos[a],
				e2y = pos[c + 1] - pos[a + 1],
				e2z = pos[c + 2] - pos[a + 2];
			// |cross| = twice the area, so summing raw crosses weights each face by its area
			const nx = e1y * e2z - e1z * e2y,
				ny = e1z * e2x - e1x * e2z,
				nz = e1x * e2y - e1y * e2x;
			nrm[a] += nx;
			nrm[a + 1] += ny;
			nrm[a + 2] += nz;
			nrm[b] += nx;
			nrm[b + 1] += ny;
			nrm[b + 2] += nz;
			nrm[c] += nx;
			nrm[c + 1] += ny;
			nrm[c + 2] += nz;
		}
		let x0 = Number.POSITIVE_INFINITY,
			y0 = x0,
			z0 = x0,
			x1 = Number.NEGATIVE_INFINITY,
			y1 = x1,
			z1 = x1,
			v2 = 0,
			degenerate = false;
		for (let p = 0, i = 0; p < np; p++, i += 3) {
			if (!alive[p]) continue;
			const l = Math.sqrt(nrm[i] * nrm[i] + nrm[i + 1] * nrm[i + 1] + nrm[i + 2] * nrm[i + 2]);
			if (l > 1e-12) {
				nrm[i] /= l;
				nrm[i + 1] /= l;
				nrm[i + 2] /= l;
			} else degenerate = true;
			const x = pos[i],
				y = pos[i + 1],
				z = pos[i + 2];
			if (x < x0) x0 = x;
			if (x > x1) x1 = x;
			if (y < y0) y0 = y;
			if (y > y1) y1 = y;
			if (z < z0) z0 = z;
			if (z > z1) z1 = z;
			const s = vel[i] * vel[i] + vel[i + 1] * vel[i + 1] + vel[i + 2] * vel[i + 2];
			if (s > v2) v2 = s;
		}
		if (degenerate) {
			for (let p = 0, i = 0; p < np; p++, i += 3) {
				if (!alive[p] || nrm[i] !== 0 || nrm[i + 1] !== 0 || nrm[i + 2] !== 0) continue;
				let sx = 0,
					sy = 0,
					sz = 0;
				const base = p * MAX_FAN;
				for (let k = 0; k < fanN[p]; k++) {
					const t = fan[base + k] * 3;
					for (let j = 0; j < 3; j++) {
						const q = tri[t + j] * 3;
						sx += nrm[q];
						sy += nrm[q + 1];
						sz += nrm[q + 2];
					}
				}
				const l = Math.sqrt(sx * sx + sy * sy + sz * sz);
				if (l > 1e-9) {
					nrm[i] = sx / l;
					nrm[i + 1] = sy / l;
					nrm[i + 2] = sz / l;
				} else nrm[i + 2] = 1;
			}
		}
		// fold occlusion: how far the 1-ring sits in front of the particle (umbrella Laplacian
		// along the normal) — a valley seen from the front face is shaded in
		const gain = 4 / this.spacing;
		for (let p = 0, i = 0; p < np; p++, i += 3) {
			if (!alive[p]) continue;
			let sx = 0,
				sy = 0,
				sz = 0,
				n = 0;
			const base = p * MAX_FAN;
			for (let k = 0; k < fanN[p]; k++) {
				const t = fan[base + k] * 3;
				for (let j = 0; j < 3; j++) {
					const q = tri[t + j];
					if (q === p) continue;
					sx += pos[q * 3];
					sy += pos[q * 3 + 1];
					sz += pos[q * 3 + 2];
					n++;
				}
			}
			if (n === 0) {
				foldAO[p] = 0;
				continue;
			}
			const h =
				(sx / n - pos[i]) * nrm[i] +
				(sy / n - pos[i + 1]) * nrm[i + 1] +
				(sz / n - pos[i + 2]) * nrm[i + 2];
			foldAO[p] = h <= 0 ? 0 : h * gain >= 1 ? 1 : h * gain;
		}
		if (x0 > x1) x0 = x1 = y0 = y1 = z0 = z1 = 0;
		this.bMinX = x0;
		this.bMinY = y0;
		this.bMinZ = z0;
		this.bMaxX = x1;
		this.bMaxY = y1;
		this.bMaxZ = z1;
		this.vMax = Math.sqrt(v2);
	}

	/** Rebuild the packed solver lists after the mesh changed. */
	private rebuildLists() {
		const { eAlive, eT0, eT1, eBend, eKind, eCut, ea, eb, eO0, eO1, tri, triArea, eRest } = this;
		let na = 0,
			nc = 0,
			nh = 0;
		for (let e = 0; e < this.ne; e++) {
			if (!eAlive[e]) continue;
			this.actE[na++] = e;
			const T1 = eT1[e];
			if (T1 < 0 || !(eBend[e] > 0)) continue;
			if (eKind[e] === 2 && !eCut[e]) this.crsE[nc++] = e;
			// orient the hinge so T0 reads p1 → p2 → p3 (the mesh keeps one winding throughout)
			const T0 = eT0[e];
			const k = this.localIndex(T0, ea[e]);
			const fwd = k >= 0 && tri[T0 * 3 + ((k + 1) % 3)] === eb[e];
			this.hP1[nh] = fwd ? ea[e] : eb[e];
			this.hP2[nh] = fwd ? eb[e] : ea[e];
			this.hP3[nh] = eO0[e];
			this.hP4[nh] = eO1[e];
			this.hE[nh] = e;
			this.hAl[nh] = clamp((triArea[T0] + triArea[T1]) / (eRest[e] * eRest[e]), 0.25, 2);
			nh++;
		}
		this.nAct = na;
		this.nCrs = nc;
		this.nHinge = nh;
		this.listTopo = this.topoVersion;
	}

	/** Spread the latest pointer sample across a frame's remaining substeps.
	 * This preserves the actual speed of a pull at both 30 and 60 Hz. */
	substep(handStepsLeft = 1) {
		if (this.listTopo !== this.topoVersion) this.rebuildLists();
		const dt = DT;
		const { pos, prev, vel, acc, im, alive } = this;
		const np = this.np;
		const g = this.gravity;
		this.time += dt;
		this.stepN++;

		if (this.stepN % AERO_EVERY === 0) this.aero(dt * AERO_EVERY);

		// predict: gravity and a whisper of still-air viscosity (real drag is in aero())
		const damp = Math.exp(-this.fabric.damping * dt);
		for (let p = 0, i = 0; p < np; p++, i += 3) {
			if (!alive[p]) continue;
			if (im[p] === 0) {
				prev[i] = pos[i];
				prev[i + 1] = pos[i + 1];
				prev[i + 2] = pos[i + 2];
				vel[i] = vel[i + 1] = vel[i + 2] = 0;
				continue;
			}
			let vx = (vel[i] + acc[i] * dt) * damp,
				vy = (vel[i + 1] + (acc[i + 1] + g) * dt) * damp,
				vz = (vel[i + 2] + acc[i + 2] * dt) * damp;
			const s2 = vx * vx + vy * vy + vz * vz;
			if (s2 > VMAX * VMAX) {
				const s = VMAX / Math.sqrt(s2);
				vx *= s;
				vy *= s;
				vz *= s;
			}
			prev[i] = pos[i];
			prev[i + 1] = pos[i + 1];
			prev[i + 2] = pos[i + 2];
			pos[i] += vx * dt;
			pos[i + 1] += vy * dt;
			pos[i + 2] += vz * dt;
		}

		if (this.grabs.length) this.hands(dt, Math.max(1, handStepsLeft));
		this.solveStretch();
		const every = Math.max(1, this.bendEvery | 0);
		if (this.bendOn && this.stepN % every === 0) this.solveBending(every);
		this.collide();
		if (this.selfCollide && this.stepN % SELF_EVERY === 0) this.collideSelf();

		// velocities from the corrected positions
		const inv = 1 / dt;
		for (let p = 0, i = 0; p < np; p++, i += 3) {
			if (!alive[p] || im[p] === 0) continue;
			vel[i] = (pos[i] - prev[i]) * inv;
			vel[i + 1] = (pos[i + 1] - prev[i + 1]) * inv;
			vel[i + 2] = (pos[i + 2] - prev[i + 2]) * inv;
		}
		this.dampThreads(dt);

		if (this.gate > 0) this.gate -= dt;
		if (this.blastGate > 0) this.blastGate -= dt;
		if (this.stepN % TEAR_EVERY === 0) this.tearTick();
	}

	/**
	 * Air on every triangle: the relative wind's normal part pushes the face (drag and lift),
	 * its tangential part drags along it (skin friction, what makes a flag stream out).
	 * Each face's mean velocity relaxes toward the air exponentially, so the update can never
	 * overshoot, at any wind speed or fabric weight. Applied to velocities before prediction.
	 */
	private aero(dtA: number) {
		const { pos, vel, im, tri, triAlive } = this;
		const l0 = this.lat0,
			l1 = this.lat1;
		const minX = this.latX0,
			minY = this.latY0,
			idx = this.latIdx,
			idy = this.latIdy,
			z0 = this.latZ0,
			idz = this.latIdz;
		const wind = this.windRef;
		const jet = this.jetOn && wind !== null;
		const w = this.wtmp;
		// effective air density per unit area: 1.8 cell-masses per m/s per cell²
		const rho = (1.8 / (this.spacing * this.spacing)) * this.fabric.drag;
		for (let t = 0; t < this.nt; t++) {
			if (!triAlive[t]) continue;
			const pa = tri[t * 3],
				pb = tri[t * 3 + 1],
				pc = tri[t * 3 + 2];
			const ia = im[pa],
				ib = im[pb],
				ic = im[pc];
			const sIm = ia + ib + ic;
			if (sIm <= 0) continue;
			const a = pa * 3,
				b = pb * 3,
				c = pc * 3;
			const e1x = pos[b] - pos[a],
				e1y = pos[b + 1] - pos[a + 1],
				e1z = pos[b + 2] - pos[a + 2];
			const e2x = pos[c] - pos[a],
				e2y = pos[c + 1] - pos[a + 1],
				e2z = pos[c + 2] - pos[a + 2];
			let nx = e1y * e2z - e1z * e2y,
				ny = e1z * e2x - e1x * e2z,
				nz = e1x * e2y - e1y * e2x;
			const n2 = Math.sqrt(nx * nx + ny * ny + nz * nz);
			if (n2 < 1e-12) continue;
			nx /= n2;
			ny /= n2;
			nz /= n2;
			const area = 0.5 * n2;
			const cx = (pos[a] + pos[b] + pos[c]) / 3,
				cy = (pos[a + 1] + pos[b + 1] + pos[c + 1]) / 3,
				cz = (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3;
			// breeze at the face: bilinear on the lattice, linear between its two depth slices
			const gx = (cx - minX) * idx,
				gy = (cy - minY) * idy;
			let ix = gx > 0 ? gx | 0 : 0,
				iy = gy > 0 ? gy | 0 : 0;
			if (ix > LX - 2) ix = LX - 2;
			if (iy > LY - 2) iy = LY - 2;
			const tx = clamp(gx - ix, 0, 1),
				ty = clamp(gy - iy, 0, 1),
				tz = clamp((cz - z0) * idz, 0, 1);
			const o = (iy * LX + ix) * 3,
				o2 = o + LX * 3;
			let wx = 0,
				wy = 0,
				wz = 0;
			for (let s = 0; s < 2; s++) {
				const L = s === 0 ? l0 : l1;
				const ws = s === 0 ? 1 - tz : tz;
				if (ws === 0) continue;
				const ax = L[o] + (L[o + 3] - L[o]) * tx,
					ay = L[o + 1] + (L[o + 4] - L[o + 1]) * tx,
					az = L[o + 2] + (L[o + 5] - L[o + 2]) * tx;
				const bx = L[o2] + (L[o2 + 3] - L[o2]) * tx,
					by = L[o2 + 1] + (L[o2 + 4] - L[o2 + 1]) * tx,
					bz = L[o2 + 2] + (L[o2 + 5] - L[o2 + 2]) * tx;
				wx += (ax + (bx - ax) * ty) * ws;
				wy += (ay + (by - ay) * ty) * ws;
				wz += (az + (bz - az) * ty) * ws;
			}
			if (jet && wind) {
				wind.jet(cx, cy, cz, w);
				wx += w[0];
				wy += w[1];
				wz += w[2];
			}
			const rx = wx - (vel[a] + vel[b] + vel[c]) / 3,
				ry = wy - (vel[a + 1] + vel[b + 1] + vel[c + 1]) / 3,
				rz = wz - (vel[a + 2] + vel[b + 2] + vel[c + 2]) / 3;
			const vr = Math.sqrt(rx * rx + ry * ry + rz * rz);
			const vn = rx * nx + ry * ny + rz * nz;
			const avgIm = sIm / 3;
			// coupling rate of this face's mean velocity to the air; 0.3 m/s keeps slow motion damped
			const gN = (area * rho * (vr + 0.3) * avgIm) / 3;
			const fn = 1 - Math.exp(-gN * dtA),
				fT = 1 - Math.exp(-0.14 * gN * dtA);
			const dx = fn * vn * nx + fT * (rx - vn * nx),
				dy = fn * vn * ny + fT * (ry - vn * ny),
				dz = fn * vn * nz + fT * (rz - vn * nz);
			// shared out by inverse mass, so the face's momentum changes by exactly its own share
			const sa = ia / avgIm,
				sb = ib / avgIm,
				sc = ic / avgIm;
			vel[a] += dx * sa;
			vel[a + 1] += dy * sa;
			vel[a + 2] += dz * sa;
			vel[b] += dx * sb;
			vel[b + 1] += dy * sb;
			vel[b + 2] += dz * sb;
			vel[c] += dx * sc;
			vel[c + 1] += dy * sc;
			vel[c + 2] += dz * sc;
		}
	}

	/**
	 * Hands: a force-limited pull on the grabbed patch. While the patch keeps up (lag within
	 * `pullThreshold`) the grip is soft and lag-free and never rips anything; once the cloth
	 * goes taut the force ramps up to `handForce`, with a bonus for a fast yank.
	 */
	private hands(dt: number, remaining: number) {
		const { pos, im, alive } = this;
		const d0 = Math.max(1e-3, this.pullThreshold);
		const H = this.handForce;
		const kSp = this.kSpeed;
		for (let gi = 0; gi < this.grabs.length; gi++) {
			const g = this.grabs[gi];
			const hx = (g.tx - g.lx) / remaining,
				hy = (g.ty - g.ly) / remaining,
				hz = (g.tz - g.lz) / remaining;
			g.speed += (Math.sqrt(hx * hx + hy * hy + hz * hz) / dt - g.speed) * kSp;
			g.lx += hx;
			g.ly += hy;
			g.lz += hz;
			// weighted centre of the patch, and of where the hand wants it
			let sw = 0,
				px = 0,
				py = 0,
				pz = 0,
				ox = 0,
				oy = 0,
				oz = 0;
			for (let k = 0; k < g.n; k++) {
				const p = g.idx[k];
				if (!alive[p] || im[p] === 0) continue;
				const w = g.wgt[k];
				sw += w;
				px += pos[p * 3] * w;
				py += pos[p * 3 + 1] * w;
				pz += pos[p * 3 + 2] * w;
				ox += g.off[k * 3] * w;
				oy += g.off[k * 3 + 1] * w;
				oz += g.off[k * 3 + 2] * w;
			}
			if (sw <= 0) {
				g.strain = 0;
				g.pulling = false;
				continue;
			}
			px /= sw;
			py /= sw;
			pz /= sw;
			const lx = g.lx + ox / sw - px,
				ly = g.ly + oy / sw - py,
				lz = g.lz + oz / sw - pz;
			const d = Math.sqrt(lx * lx + ly * ly + lz * lz);
			const F =
				d <= d0
					? H * HAND_Z1 * (0.5 + (0.5 * d) / d0)
					: H *
						(HAND_Z1 +
							HAND_Z2 * smoothstep(d0, d0 + HAND_RAMP, d) +
							HAND_Z3 * Math.min(1, g.speed / HAND_YANK));
			// a slack patch may bunch and turn in the hand instead of holding its first shape
			const relax = d <= d0 ? Math.min(1, 3 * dt) : 0;
			const fdt2 = (F * dt * dt) / sw;
			for (let k = 0; k < g.n; k++) {
				const p = g.idx[k];
				if (!alive[p] || im[p] === 0) continue;
				const i = p * 3,
					k3 = k * 3;
				if (relax > 0) {
					g.off[k3] += (0.6 * (pos[i] - px) - g.off[k3]) * relax;
					g.off[k3 + 1] += (0.6 * (pos[i + 1] - py) - g.off[k3 + 1]) * relax;
					g.off[k3 + 2] += (0.6 * (pos[i + 2] - pz) - g.off[k3 + 2]) * relax;
				}
				const dx = g.lx + g.off[k3] - pos[i],
					dy = g.ly + g.off[k3 + 1] - pos[i + 1],
					dz = g.lz + g.off[k3 + 2] - pos[i + 2];
				const u = Math.sqrt(dx * dx + dy * dy + dz * dz);
				if (u < 1e-7) continue;
				let step = fdt2 * g.wgt[k] * im[p];
				if (step > 0.65 * u) step = 0.65 * u;
				const s = step / u;
				pos[i] += dx * s;
				pos[i + 1] += dy * s;
				pos[i + 2] += dz * s;
			}
			g.strain = d;
			const mx = g.lx - g.sx,
				my = g.ly - g.sy,
				mz = g.lz - g.sz;
			g.pulling = d > d0 && mx * mx + my * my + mz * mz > d0 * d0;
		}
	}

	/** One XPBD distance step on a–b. Returns the tension impulse ΔL it applied (> 0 pulling). */
	private dist(pa: number, pb: number, rest: number, at: number, lam: number): number {
		const im = this.im,
			pos = this.pos;
		const wa = im[pa],
			wb = im[pb];
		const ws = wa + wb;
		if (ws <= 0) return 0;
		const a = pa * 3,
			b = pb * 3;
		const dx = pos[b] - pos[a],
			dy = pos[b + 1] - pos[a + 1],
			dz = pos[b + 2] - pos[a + 2];
		const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
		if (len < 1e-9) return 0;
		const dl = (len - rest - at * lam) / (ws + at);
		const s = dl / len;
		pos[a] += dx * s * wa;
		pos[a + 1] += dy * s * wa;
		pos[a + 2] += dz * s * wa;
		pos[b] -= dx * s * wb;
		pos[b + 1] -= dy * s * wb;
		pos[b + 2] -= dz * s * wb;
		return dl;
	}

	/**
	 * Threads and shear: a forward then a backward XPBD sweep (no directional bias), over the
	 * warp and weft (stretch compliance), the bias diagonals and every quad's other diagonal
	 * (shear compliance) — so the weave shears the same way left and right. The second sweep's
	 * accumulated multipliers are each thread's tension impulse this substep, summed into
	 * eTens over the fracture window.
	 */
	private solveStretch() {
		const { ea, eb, eRest, eKind, eLam, eLamX, eTens, eO0, eO1, eBend } = this;
		const inv = 1 / (DT * DT);
		const aS = this.fabric.stretch * inv,
			aSh = this.fabric.shear * inv;
		const act = this.actE,
			n = this.nAct,
			crs = this.crsE,
			m = this.nCrs;
		for (let i = 0; i < n; i++) {
			const e = act[i];
			eLam[e] = this.dist(ea[e], eb[e], eRest[e], eKind[e] === 2 ? aSh : aS, 0);
		}
		for (let i = 0; i < m; i++) {
			const e = crs[i];
			eLamX[e] = this.dist(eO0[e], eO1[e], eBend[e], aSh, 0);
		}
		for (let i = m - 1; i >= 0; i--) {
			const e = crs[i];
			eLamX[e] += this.dist(eO0[e], eO1[e], eBend[e], aSh, eLamX[e]);
		}
		const fresh = this.stepN % TEAR_EVERY === 1;
		for (let i = n - 1; i >= 0; i--) {
			const e = act[i];
			const l = eLam[e] + this.dist(ea[e], eb[e], eRest[e], eKind[e] === 2 ? aSh : aS, eLam[e]);
			eLam[e] = l;
			eTens[e] = fresh ? l : eTens[e] + l;
		}
	}

	/**
	 * Bending: XPBD on the signed dihedral angle of every interior hinge, with Bridson's
	 * gradients (exact, and well-defined even when the cloth is perfectly flat). T0 = (p1 p2 p3)
	 * and T1 = (p2 p1 p4) share the hinge p1→p2. Paper and leather keep the folds they are given.
	 */
	private solveBending(every: number) {
		const { pos, im, eRestAng, hP1, hP2, hP3, hP4, hE, hAl } = this;
		const f = this.fabric;
		const at = (f.bend * BEND_UNIT * this.spacing * this.spacing) / (every * DT * DT);
		const crease = f.crease;
		for (let h = 0; h < this.nHinge; h++) {
			const q1 = hP1[h],
				q2 = hP2[h],
				q3 = hP3[h],
				q4 = hP4[h];
			const w1 = im[q1],
				w2 = im[q2],
				w3 = im[q3],
				w4 = im[q4];
			if (w1 + w2 + w3 + w4 === 0) continue;
			const i1 = q1 * 3,
				i2 = q2 * 3,
				i3 = q3 * 3,
				i4 = q4 * 3;
			const ex = pos[i2] - pos[i1],
				ey = pos[i2 + 1] - pos[i1 + 1],
				ez = pos[i2 + 2] - pos[i1 + 2];
			const L2 = ex * ex + ey * ey + ez * ez;
			if (L2 < 1e-14) continue;
			const L = Math.sqrt(L2);
			const ax = pos[i3] - pos[i1],
				ay = pos[i3 + 1] - pos[i1 + 1],
				az = pos[i3 + 2] - pos[i1 + 2];
			const bx = pos[i4] - pos[i1],
				by = pos[i4 + 1] - pos[i1 + 1],
				bz = pos[i4 + 2] - pos[i1 + 2];
			// c1 = e × (p3 − p1), c2 = (p4 − p1) × e: the two face normals, |c| = 2·area
			const c1x = ey * az - ez * ay,
				c1y = ez * ax - ex * az,
				c1z = ex * ay - ey * ax;
			const c2x = by * ez - bz * ey,
				c2y = bz * ex - bx * ez,
				c2z = bx * ey - by * ex;
			const c1n = c1x * c1x + c1y * c1y + c1z * c1z,
				c2n = c2x * c2x + c2y * c2y + c2z * c2z;
			if (c1n < 1e-14 || c2n < 1e-14) continue;
			const r1 = 1 / Math.sqrt(c1n),
				r2 = 1 / Math.sqrt(c2n);
			const n1x = c1x * r1,
				n1y = c1y * r1,
				n1z = c1z * r1;
			const n2x = c2x * r2,
				n2y = c2y * r2,
				n2z = c2z * r2;
			const cosT = n1x * n2x + n1y * n2y + n1z * n2z;
			// sin θ = (n̂2 × n̂1) · ê
			const sinT =
				((n2y * n1z - n2z * n1y) * ex +
					(n2z * n1x - n2x * n1z) * ey +
					(n2x * n1y - n2y * n1x) * ez) /
				L;
			const theta = Math.atan2(sinT, cosT);
			// folded flat back on itself: the angle is about to wrap, leave it to collisions
			if (theta > 3 || theta < -3) continue;
			const ei = hE[h];
			let C = theta - eRestAng[ei];
			if (crease > 0 && (C > 0.35 || C < -0.35)) {
				eRestAng[ei] = clamp(eRestAng[ei] + C * crease * 0.04, -1.4, 1.4);
				C = theta - eRestAng[ei];
			}
			// ∂θ/∂p3 = (L/|c1|²) c1, ∂θ/∂p4 = (L/|c2|²) c2; p1 and p2 balance them
			const k3 = L / c1n,
				k4 = L / c2n;
			const g3x = c1x * k3,
				g3y = c1y * k3,
				g3z = c1z * k3;
			const g4x = c2x * k4,
				g4y = c2y * k4,
				g4z = c2z * k4;
			const t3 = (ax * ex + ay * ey + az * ez) / L2,
				t4 = (bx * ex + by * ey + bz * ez) / L2;
			// ((p3 − p2)·e)/L² = t3 − 1
			const s3 = t3 - 1,
				s4 = t4 - 1;
			const g1x = s3 * g3x + s4 * g4x,
				g1y = s3 * g3y + s4 * g4y,
				g1z = s3 * g3z + s4 * g4z;
			const g2x = -t3 * g3x - t4 * g4x,
				g2y = -t3 * g3y - t4 * g4y,
				g2z = -t3 * g3z - t4 * g4z;
			const den =
				w1 * (g1x * g1x + g1y * g1y + g1z * g1z) +
				w2 * (g2x * g2x + g2y * g2y + g2z * g2z) +
				w3 * (g3x * g3x + g3y * g3y + g3z * g3z) +
				w4 * (g4x * g4x + g4y * g4y + g4z * g4z) +
				at * hAl[h];
			if (den < 1e-12) continue;
			const dl = -C / den;
			let s = w1 * dl;
			pos[i1] += g1x * s;
			pos[i1 + 1] += g1y * s;
			pos[i1 + 2] += g1z * s;
			s = w2 * dl;
			pos[i2] += g2x * s;
			pos[i2 + 1] += g2y * s;
			pos[i2 + 2] += g2z * s;
			s = w3 * dl;
			pos[i3] += g3x * s;
			pos[i3 + 1] += g3y * s;
			pos[i3 + 2] += g3z * s;
			s = w4 * dl;
			pos[i4] += g4x * s;
			pos[i4 + 1] += g4y * s;
			pos[i4 + 2] += g4z * s;
		}
	}

	/**
	 * Rayleigh damping along the threads: removes a fraction of each pair's relative velocity
	 * along their thread (momentum-conserving). Kills high-frequency ringing without slowing
	 * the cloth's swing, which involves no stretching.
	 */
	private dampThreads(dt: number) {
		const kd = Math.min(this.fabric.dampInt * 120 * dt, 0.35);
		if (kd <= 0) return;
		const { pos, vel, im, ea, eb, eRest } = this;
		const act = this.actE;
		for (let i = 0; i < this.nAct; i++) {
			const e = act[i];
			const pa = ea[e],
				pb = eb[e];
			const wa = im[pa],
				wb = im[pb];
			const ws = wa + wb;
			if (ws <= 0) continue;
			const a = pa * 3,
				b = pb * 3;
			// inextensible threads stay near rest length, so 1/rest stands in for 1/length
			const ir = 1 / eRest[e];
			const dx = (pos[b] - pos[a]) * ir,
				dy = (pos[b + 1] - pos[a + 1]) * ir,
				dz = (pos[b + 2] - pos[a + 2]) * ir;
			const vr =
				(vel[b] - vel[a]) * dx + (vel[b + 1] - vel[a + 1]) * dy + (vel[b + 2] - vel[a + 2]) * dz;
			const j = (kd * vr) / ws;
			vel[a] += dx * j * wa;
			vel[a + 1] += dy * j * wa;
			vel[a + 2] += dz * j * wa;
			vel[b] -= dx * j * wb;
			vel[b + 1] -= dy * j * wb;
			vel[b + 2] -= dz * j * wb;
		}
	}

	// ════════════════════════════════════════════════════════════
	//  fracture
	// ════════════════════════════════════════════════════════════

	/** Label every particle with its connected piece (live edges), for authorisation. */
	private computeComponents() {
		const comp = this.comp;
		const np = this.np;
		for (let p = 0; p < np; p++) comp[p] = p;
		const { ea, eb, actE } = this;
		for (let i = 0; i < this.nAct; i++) {
			const e = actE[i];
			const ra = this.croot(ea[e]),
				rb = this.croot(eb[e]);
			if (ra !== rb) comp[rb] = ra;
		}
		for (let p = 0; p < np; p++) comp[p] = this.croot(p);
		this.compTopo = this.topoVersion;
	}

	private croot(p: number) {
		const comp = this.comp;
		let r = p;
		while (comp[r] !== r) r = comp[r];
		while (comp[p] !== r) {
			const n = comp[p];
			comp[p] = r;
			p = n;
		}
		return r;
	}

	/**
	 * Who may break edge e: 2 = a hauling hand holds its piece, 1 = it lies on a local
	 * fracture front (a blast, a burn, a running local crack), 0 = nobody. A stressed peg on
	 * an untouched piece can therefore never rip by itself, however hard it is loaded.
	 */
	private authorise(e: number) {
		const a = this.ea[e];
		if (this.nG > 0) {
			const r = this.comp[a];
			for (let gi = 0; gi < this.nG; gi++) if (this.gPull[gi] && this.gRoot[gi] === r) return 2;
		}
		return this.tearUntil[a] > this.time || this.tearUntil[this.eb[e]] > this.time ? 1 : 0;
	}

	/**
	 * Overload ratio of edge e under mean tension T: concentrated load over effective strength.
	 * Strength honours direct edits of eThr, then loses to wetness, scorching (unless soaked)
	 * and accumulated damage. Load concentrates at crack tips — most on threads lying across
	 * the crack's path — and where a hauling grip clamps the cloth.
	 */
	private overload(e: number, T: number, gGen: number) {
		const a = this.ea[e],
			b = this.eb[e];
		const { tipStr, wet, burn } = this;
		const f = this.fabric;
		let K = 1;
		const sa = tipStr[a],
			sb = tipStr[b];
		if (sa > 0 || sb > 0) {
			let gu = (this.uv[b * 2] - this.uv[a * 2]) * this.width,
				gv = (this.uv[b * 2 + 1] - this.uv[a * 2 + 1]) * this.height;
			const gl = Math.sqrt(gu * gu + gv * gv) || 1;
			gu /= gl;
			gv /= gl;
			let best = 0;
			if (sa > 0) best = sa * (0.35 + 0.65 * Math.abs(gu * this.tipV[a] - gv * this.tipU[a]));
			if (sb > 0) {
				const kb = sb * (0.35 + 0.65 * Math.abs(gu * this.tipV[b] - gv * this.tipU[b]));
				if (kb > best) best = kb;
			}
			K += (1.2 + 2.4 * f.rip) * best;
		}
		if ((this.gripStamp[a] === gGen) !== (this.gripStamp[b] === gGen)) K *= GRIP_K;
		const wa = wet[a],
			wb = wet[b];
		// a soaked patch does not scorch
		const ba = wa > 0.3 ? 0 : burn[a],
			bb = wb > 0.3 ? 0 : burn[b];
		const S =
			this.eThr[e] *
			this.strengthScale *
			Math.max(0.05, 1 - f.wetWeak * 0.5 * (wa + wb)) *
			(1 - 0.75 * (ba > bb ? ba : bb)) *
			(0.28 + 0.72 * this.eDmg[e]);
		return S > 1e-9 ? (K * T) / S : 1e9;
	}

	/** Every TEAR_EVERY substeps: crack tips, stress glow, hand tension, then fracture. */
	private tearTick() {
		const dtT = TEAR_EVERY * DT;
		const { alive, tipList, tipStr, tipCd, tipIn } = this;
		let w = 0;
		for (let r = 0; r < this.tipN; r++) {
			const u = tipList[r];
			if (alive[u] && tipStr[u] > 0) {
				tipList[w++] = u;
				if (tipCd[u] > 0) tipCd[u] -= dtT;
			} else tipIn[u] = 0;
		}
		this.tipN = w;
		// stress glow fades unless load keeps it lit
		let change = 0;
		if (this.strainLive) {
			const s = this.strain;
			let live = false;
			for (let p = 0; p < this.np; p++) {
				const v = s[p];
				if (v <= 0) continue;
				const nv = v < 0.02 ? 0 : v * 0.85;
				s[p] = nv;
				if (v - nv > change) change = v - nv;
				if (nv > 0) live = true;
			}
			this.strainLive = live;
		}
		const grabs = this.grabs;
		const ng = Math.min(grabs.length, MAX_GRABS);
		if (ng > 0 && this.compTopo !== this.topoVersion) this.computeComponents();
		const gGen = ++this.gripGen;
		let anyHaul = false;
		for (let gi = 0; gi < ng; gi++) {
			const g = grabs[gi];
			let root = -1;
			for (let k = 0; k < g.n; k++)
				if (alive[g.idx[k]]) {
					root = this.comp[g.idx[k]];
					break;
				}
			this.gRoot[gi] = root;
			this.gMax[gi] = 0;
			if (this.tearOn && g.pulling && root >= 0) anyHaul = true;
		}
		// A hand can only rip what something else holds back — a pin, the floor or a prop, or
		// another hand. Swinging a loose scrap around by one corner must never tear it.
		const aGen = ++this.anchorGen;
		if (anyHaul) {
			const { pin, comp, contactStep, anchorStamp } = this;
			const recent = this.stepN - 2 * TEAR_EVERY;
			for (let p = 0; p < this.np; p++)
				if (alive[p] && (pin[p] || contactStep[p] >= recent)) anchorStamp[comp[p]] = aGen;
		}
		let anyPull = false;
		for (let gi = 0; gi < ng; gi++) {
			const g = grabs[gi];
			const root = this.gRoot[gi];
			let pull = this.tearOn && g.pulling && root >= 0;
			if (pull && this.anchorStamp[root] !== aGen) {
				let others = false;
				for (let gj = 0; gj < ng; gj++) if (gj !== gi && this.gRoot[gj] === root) others = true;
				pull = others;
			}
			this.gPull[gi] = pull ? 1 : 0;
			if (pull) {
				anyPull = true;
				for (let k = 0; k < g.n; k++) this.gripStamp[g.idx[k]] = gGen;
			}
		}
		this.nG = ng;
		if (this.tearOn && (anyPull || this.gate > 0)) {
			const c = this.fracture(gGen);
			if (c > change) change = c;
		}
		for (let gi = 0; gi < ng; gi++) grabs[gi].tension += (this.gMax[gi] - grabs[gi].tension) * 0.35;
		if (change > 0.02) this.auxVersion++;
	}

	/**
	 * Fracture on the window's mean tensions. Each crack front offers the thread at its tip it
	 * most wants to break; a fresh rip may only start while no front is carrying the load.
	 * At most two threads go per pass (four in a blast or for elastic latex) — a tear
	 * unzips at a speed set by how hard it is pulled, and stops when the hand eases off.
	 * Returns the largest change to the stress glow.
	 */
	private fracture(gGen: number) {
		const f = this.fabric;
		const { ea, eb, eAlive, eTens, eDmg, tearUntil, comp, tipStr, strain, alive } = this;
		const time = this.time;
		const invT = 1 / (TEAR_EVERY * DT * DT);
		const dtT = TEAR_EVERY * DT;
		const ng = this.nG;
		let change = 0;
		let loaded = false;
		let nf = 0;
		const fE = this.freshE,
			fR = this.freshR,
			fA = this.freshA;
		for (let i = 0; i < this.nAct; i++) {
			const e = this.actE[i];
			if (!eAlive[e]) continue;
			const a = ea[e],
				b = eb[e];
			const local = tearUntil[a] > time || tearUntil[b] > time;
			let held = -1,
				hand = false;
			if (ng > 0) {
				const r = comp[a];
				for (let gi = 0; gi < ng; gi++)
					if (this.gRoot[gi] === r) {
						if (held < 0) held = gi;
						if (this.gPull[gi]) {
							held = gi;
							hand = true;
							break;
						}
					}
			}
			if (!local && held < 0) continue;
			const T = eTens[e] * invT;
			if (T <= 0) continue;
			const R = this.overload(e, T, gGen);
			if (held >= 0 && R > this.gMax[held]) this.gMax[held] = R;
			const sv = R <= 0.3 ? 0 : R >= 1 ? 1 : (R - 0.3) / 0.7;
			if (sv > strain[a]) {
				if (sv - strain[a] > change) change = sv - strain[a];
				strain[a] = sv;
				this.strainLive = true;
			}
			if (sv > strain[b]) {
				if (sv - strain[b] > change) change = sv - strain[b];
				strain[b] = sv;
				this.strainLive = true;
			}
			if (!local && !hand) continue;
			// fibres held near their limit slowly give up — the creak before the snap
			if (R > YIELD) {
				const d = eDmg[e] - dtT * 1.4 * (R - YIELD) * (R - YIELD);
				eDmg[e] = d > 0 ? d : 0;
			}
			if (R < 1) continue;
			if (tipStr[a] > 0 || tipStr[b] > 0) {
				loaded = true;
				continue;
			}
			// keep the few worst fresh failures, sorted
			let k: number;
			if (nf < FRESH_CAP) k = nf++;
			else if (R > fR[FRESH_CAP - 1]) k = FRESH_CAP - 1;
			else continue;
			while (k > 0 && fR[k - 1] < R) {
				fE[k] = fE[k - 1];
				fR[k] = fR[k - 1];
				fA[k] = fA[k - 1];
				k--;
			}
			fE[k] = e;
			fR[k] = R;
			fA[k] = hand ? 2 : 1;
		}

		// crack fronts: each ready tip offers the thread it most wants to break
		const { candE, candR, candT, candA, fan, fanN, triE } = this;
		let nc = 0;
		for (let t = 0; t < this.tipN; t++) {
			const u = this.tipList[t];
			if (this.tipCd[u] > 0 || !alive[u]) continue;
			let bestE = -1,
				bestR = 1,
				bestA = 0;
			const base = u * MAX_FAN;
			for (let m = 0; m < fanN[u]; m++) {
				const T0 = fan[base + m];
				const kv = this.localIndex(T0, u);
				for (let s = 0; s < 2; s++) {
					const e = triE[T0 * 3 + (s === 0 ? kv : (kv + 2) % 3)];
					if (!eAlive[e]) continue;
					const auth = this.authorise(e);
					if (!auth) continue;
					const T = eTens[e] * invT;
					if (T <= 0) continue;
					const R = this.overload(e, T, gGen);
					if (R >= bestR) {
						bestR = R;
						bestE = e;
						bestA = auth;
					}
				}
			}
			if (bestE >= 0 && nc < candE.length) {
				candE[nc] = bestE;
				candR[nc] = bestR;
				candT[nc] = u;
				candA[nc] = bestA;
				nc++;
			}
		}
		const blast = this.blastGate > 0;
		const maxPass = f.stretch > 5e-6 || blast ? 4 : 2;
		if (!loaded) {
			const nFresh = Math.min(nf, blast ? maxPass : 1);
			for (let k = 0; k < nFresh && nc < candE.length; k++) {
				candE[nc] = fE[k];
				candR[nc] = fR[k];
				candT[nc] = -1;
				candA[nc] = fA[k];
				nc++;
			}
		}
		if (nc === 0) return change;
		// worst first
		for (let i = 1; i < nc; i++) {
			const e = candE[i],
				R = candR[i],
				tp = candT[i],
				au = candA[i];
			let k = i;
			while (k > 0 && candR[k - 1] < R) {
				candE[k] = candE[k - 1];
				candR[k] = candR[k - 1];
				candT[k] = candT[k - 1];
				candA[k] = candA[k - 1];
				k--;
			}
			candE[k] = e;
			candR[k] = R;
			candT[k] = tp;
			candA[k] = au;
		}
		const touch = ++this.touchGen;
		const ts = this.touchStamp;
		let done = 0;
		for (let k = 0; k < nc && done < maxPass; k++) {
			const e = candE[k];
			if (!eAlive[e]) continue;
			const a = ea[e],
				b = eb[e];
			// one thread per front per pass: skip anything an earlier rip already moved
			if (ts[a] === touch || ts[b] === touch) continue;
			const tp = candT[k];
			if (tp >= 0 && tp !== a && tp !== b) continue;
			// a hand drives its own rip; only blasts and burns leave a front running on its own
			if (this.tearEdge(e, candR[k], tp, candA[k] === 1, touch)) done++;
		}
		return change;
	}

	/** Advance one ring of connected triangles, including both lips of a new rip. */
	private armTear(v: number, duration: number) {
		if (!this.alive[v]) return;
		const until = this.time + duration;
		this.tearUntil[v] = Math.max(this.tearUntil[v], until);
		const base = v * MAX_FAN;
		for (let k = 0; k < this.fanN[v]; k++) {
			const t = this.fan[base + k] * 3;
			for (let j = 0; j < 3; j++) {
				const p = this.tri[t + j];
				this.tearUntil[p] = Math.max(this.tearUntil[p], until);
			}
		}
		this.gate = Math.max(this.gate, duration);
	}

	// ════════════════════════════════════════════════════════════
	//  collisions
	// ════════════════════════════════════════════════════════════

	private collide() {
		const { pos, prev, im, alive, floorOff, contactStep } = this;
		const np = this.np;
		const step = this.stepN;
		const fy = this.floorY;
		const wz = this.wallZ + 0.012;
		const mu = this.fabric.friction;
		const keepF = 1 - mu * 0.12;
		const keep = 1 - mu * 0.1;
		const cols = this.colliders;
		const nc = cols.length;
		for (let p = 0, i = 0; p < np; p++, i += 3) {
			if (!alive[p] || im[p] === 0) continue;
			const floor = fy + floorOff[p];
			if (pos[i + 1] < floor) {
				const vy = pos[i + 1] - prev[i + 1];
				pos[i + 1] = floor;
				contactStep[p] = step;
				// friction: cloth on the ground mostly stays where it lands
				pos[i] = prev[i] + (pos[i] - prev[i]) * keepF;
				pos[i + 2] = prev[i + 2] + (pos[i + 2] - prev[i + 2]) * keepF;
				// a landing faster than 1 m/s is worth a sound
				if (vy < -DT) {
					const sp = -vy / DT;
					this.impactN++;
					if (sp > this.impactV) {
						this.impactV = sp;
						this.impactX = pos[i];
						this.impactZ = pos[i + 2];
					}
				}
			}
			if (pos[i + 2] < wz) {
				pos[i + 2] = wz;
				contactStep[p] = step;
				pos[i] = prev[i] + (pos[i] - prev[i]) * 0.94;
				pos[i + 1] = prev[i + 1] + (pos[i + 1] - prev[i + 1]) * 0.94;
			}
			for (let c = 0; c < nc; c++) {
				const col = cols[c];
				let nx = 0,
					ny = 0,
					nz = 0,
					push = 0;
				if (col.kind === "sphere") {
					const dx = pos[i] - col.x,
						dy = pos[i + 1] - col.y,
						dz = pos[i + 2] - col.z;
					const r = col.r + 0.008;
					const d2 = dx * dx + dy * dy + dz * dz;
					if (d2 >= r * r || d2 < 1e-12) continue;
					const d = Math.sqrt(d2);
					nx = dx / d;
					ny = dy / d;
					nz = dz / d;
					push = r - d;
				} else if (col.kind === "box") {
					const dx = pos[i] - col.x,
						dy = pos[i + 1] - col.y,
						dz = pos[i + 2] - col.z;
					const px = col.hx + 0.008 - Math.abs(dx),
						py = col.hy + 0.008 - Math.abs(dy),
						pz = col.hz + 0.008 - Math.abs(dz);
					if (px <= 0 || py <= 0 || pz <= 0) continue;
					if (px < py && px < pz) {
						nx = dx > 0 ? 1 : -1;
						push = px;
					} else if (py < pz) {
						ny = dy > 0 ? 1 : -1;
						push = py;
					} else {
						nz = dz > 0 ? 1 : -1;
						push = pz;
					}
				} else {
					// capsule: out from the closest point on its axis
					const sx = col.bx - col.ax,
						sy = col.by - col.ay,
						sz = col.bz - col.az;
					const qx = pos[i] - col.ax,
						qy = pos[i + 1] - col.ay,
						qz = pos[i + 2] - col.az;
					const l2 = sx * sx + sy * sy + sz * sz;
					const t = l2 > 1e-12 ? clamp((qx * sx + qy * sy + qz * sz) / l2, 0, 1) : 0;
					const dx = qx - sx * t,
						dy = qy - sy * t,
						dz = qz - sz * t;
					const r = col.r + 0.008;
					const d2 = dx * dx + dy * dy + dz * dz;
					if (d2 >= r * r) continue;
					if (d2 < 1e-12) {
						ny = 1;
						push = r;
					} else {
						const d = Math.sqrt(d2);
						nx = dx / d;
						ny = dy / d;
						nz = dz / d;
						push = r - d;
					}
				}
				contactStep[p] = step;
				// displacement this step, with the part driving into the surface removed
				let mx = pos[i] - prev[i],
					my = pos[i + 1] - prev[i + 1],
					mz = pos[i + 2] - prev[i + 2];
				const into = mx * nx + my * ny + mz * nz;
				if (into < 0) {
					mx -= nx * into;
					my -= ny * into;
					mz -= nz * into;
				}
				pos[i] += nx * push;
				pos[i + 1] += ny * push;
				pos[i + 2] += nz * push;
				prev[i] = pos[i] - mx * keep;
				prev[i + 1] = pos[i + 1] - my * keep;
				prev[i + 2] = pos[i + 2] - mz * keep;
			}
		}
	}

	/**
	 * Cloth against itself: particles closer than the cloth's thickness are eased apart
	 * (spatial hash, no allocation). Neighbours in the weave and the two lips of a split are
	 * left alone — only folds and heaps that meet themselves push back.
	 */
	private collideSelf() {
		const { pos, prev, im, alive, fanN, uv, origin } = this;
		const np = this.np;
		const start = this.hStart,
			fill = this.hFill,
			items = this.hItems,
			key = this.hKey,
			blk = this.blk;
		const inv = 1 / HASH_CELL;
		start.fill(0);
		for (let p = 0, i = 0; p < np; p++, i += 3) {
			if (!alive[p] || fanN[p] === 0) {
				key[p] = -1;
				continue;
			}
			const h = hashCell(
				Math.floor(pos[i] * inv),
				Math.floor(pos[i + 1] * inv),
				Math.floor(pos[i + 2] * inv),
			);
			key[p] = h;
			start[h + 1]++;
		}
		for (let h = 0; h < HASH_N; h++) {
			start[h + 1] += start[h];
			fill[h] = start[h];
		}
		for (let p = 0; p < np; p++) {
			const h = key[p];
			if (h >= 0) items[fill[h]++] = p;
		}
		const d2min = SELF_D * SELF_D;
		const W = this.width,
			H = this.height;
		const skip = 1.6 * this.spacing;
		const skip2 = skip * skip;
		for (let p = 0, i = 0; p < np; p++, i += 3) {
			if (key[p] < 0) continue;
			const fx = pos[i] * inv,
				fy = pos[i + 1] * inv,
				fz = pos[i + 2] * inv;
			// the 2×2×2 block of cells nearest the particle covers its whole thickness sphere
			const bx = Math.floor(fx) - (fx - Math.floor(fx) < 0.5 ? 1 : 0),
				by = Math.floor(fy) - (fy - Math.floor(fy) < 0.5 ? 1 : 0),
				bz = Math.floor(fz) - (fz - Math.floor(fz) < 0.5 ? 1 : 0);
			let nb = 0;
			for (let c = 0; c < 8; c++) {
				const h = hashCell(bx + (c & 1), by + ((c >> 1) & 1), bz + ((c >> 2) & 1));
				let dup = false;
				for (let m = 0; m < nb; m++) if (blk[m] === h) dup = true;
				if (!dup) blk[nb++] = h;
			}
			for (let m = 0; m < nb; m++) {
				const h = blk[m];
				for (let s = start[h]; s < start[h + 1]; s++) {
					const q = items[s];
					if (q <= p) continue;
					const j = q * 3;
					const dx = pos[j] - pos[i],
						dy = pos[j + 1] - pos[i + 1],
						dz = pos[j + 2] - pos[i + 2];
					const d2 = dx * dx + dy * dy + dz * dz;
					if (d2 >= d2min || d2 < 1e-14) continue;
					if (origin[p] === origin[q]) continue;
					const du = (uv[q * 2] - uv[p * 2]) * W,
						dv = (uv[q * 2 + 1] - uv[p * 2 + 1]) * H;
					if (du * du + dv * dv < skip2) continue;
					const wp = im[p],
						wq = im[q];
					const ws = wp + wq;
					if (ws <= 0) continue;
					const d = Math.sqrt(d2);
					const nx = dx / d,
						ny = dy / d,
						nz = dz / d;
					const corr = (0.35 * (SELF_D - d)) / ws;
					// relative slide this step, for a touch of friction between the layers
					let rx = pos[j] - prev[j] - (pos[i] - prev[i]),
						ry = pos[j + 1] - prev[j + 1] - (pos[i + 1] - prev[i + 1]),
						rz = pos[j + 2] - prev[j + 2] - (pos[i + 2] - prev[i + 2]);
					const rn = rx * nx + ry * ny + rz * nz;
					rx = (rx - rn * nx) * (0.15 / ws);
					ry = (ry - rn * ny) * (0.15 / ws);
					rz = (rz - rn * nz) * (0.15 / ws);
					pos[i] += (-nx * corr + rx) * wp;
					pos[i + 1] += (-ny * corr + ry) * wp;
					pos[i + 2] += (-nz * corr + rz) * wp;
					pos[j] += (nx * corr - rx) * wq;
					pos[j + 1] += (ny * corr - ry) * wq;
					pos[j + 2] += (nz * corr - rz) * wq;
				}
			}
		}
	}

	// ════════════════════════════════════════════════════════════
	//  fire and water
	// ════════════════════════════════════════════════════════════

	/** Fire, soaking, drying. Call once per frame. */
	updateState(dt: number) {
		const f = this.fabric;
		const { alive, burning, burn, heat, wet, fan, fanN, tri, pos } = this;
		const np = this.np;
		let nBurning = 0;
		let anyHeat = false;
		let needMass = false;
		const flam = f.flammability;
		const rate = dt / f.charTime;
		const sp = this.spacing;
		// cloth caught this frame starts burning next frame, so the fire spreads the same way
		// whatever order the particles happen to be stored in
		const lit = this.litBuf;
		let nLit = 0;
		for (let v = 0; v < np; v++) {
			if (!alive[v]) continue;
			if (wet[v] > 0) {
				wet[v] -= dt * 0.018;
				if (wet[v] <= 0) {
					wet[v] = 0;
					needMass = true;
				}
			}
			if (burning[v]) {
				if (wet[v] > 0.35) {
					burning[v] = 0;
					heat[v] = 0;
					this.pushEvent(EV_STEAM, pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2], 0, 1, 0, 1);
					continue;
				}
				nBurning++;
				burn[v] += rate * (0.75 + hash01(v) * 0.5);
				if (burn[v] > 0.08) {
					const base = v * MAX_FAN;
					const vy = pos[v * 3 + 1];
					for (let k = 0; k < fanN[v]; k++) {
						const T = fan[base + k];
						for (let j = 0; j < 3; j++) {
							const u = tri[T * 3 + j];
							if (u === v || burning[u] || burn[u] > 0) continue;
							// flames climb: cloth above the fire catches far sooner than cloth below
							const up = clamp((pos[u * 3 + 1] - vy) / sp, -0.7, 1);
							const dry = 1 - Math.min(1, wet[u] * 3);
							heat[u] += dt * flam * 1.6 * (1 + 0.85 * up) * dry;
							if (heat[u] >= 1) {
								burn[u] = 0.001;
								lit[nLit++] = u;
							}
						}
					}
				}
				if (burn[v] >= 1) {
					burn[v] = 1;
					burning[v] = 0;
					nBurning--;
					this.charCheck(v);
				}
			} else if (heat[v] > 0) {
				heat[v] -= dt * (burn[v] > 0 ? 1.4 : 0.45);
				if (heat[v] < 0) heat[v] = 0;
				else anyHeat = true;
			}
		}
		for (let k = 0; k < nLit; k++) {
			const u = lit[k];
			if (!alive[u] || burning[u]) continue;
			burning[u] = 1;
			nBurning++;
		}
		this.nBurning = nBurning;
		this.anyHeat = anyHeat || nBurning > 0;
		if (needMass || this.anyWet) this.refreshMass();
	}

	/** Remove triangles around v that have burnt through. */
	private charCheck(v: number) {
		const base = v * MAX_FAN;
		let n = 0;
		for (let k = 0; k < this.fanN[v]; k++) {
			const T = this.fan[base + k];
			const b0 = this.burn[this.tri[T * 3]],
				b1 = this.burn[this.tri[T * 3 + 1]],
				b2 = this.burn[this.tri[T * 3 + 2]];
			const full = (b0 >= 1 ? 1 : 0) + (b1 >= 1 ? 1 : 0) + (b2 >= 1 ? 1 : 0);
			const mn = Math.min(b0, b1, b2);
			if (full === 3 || (full === 2 && mn > 0.55)) ft[n++] = T;
		}
		const px = this.pos[v * 3],
			py = this.pos[v * 3 + 1],
			pz = this.pos[v * 3 + 2];
		for (let k = 0; k < n; k++) {
			const T = ft[k];
			for (let j = 0; j < 3; j++) this.armTear(this.tri[T * 3 + j], 0.6);
			this.burntArea += this.triArea[T];
			this.killTri(T, 0);
		}
		if (n) {
			this.pushEvent(EV_BURN, px, py, pz, 0, 1, 0, n);
		}
	}

	// ════════════════════════════════════════════════════════════
	//  interaction
	// ════════════════════════════════════════════════════════════

	/** Project every particle to screen pixels (for screen-space tools). */
	project(vp: Float32Array, w: number, h: number) {
		const { pos, scr, alive } = this;
		for (let p = 0, i = 0; p < this.np; p++, i += 3) {
			if (!alive[p]) continue;
			const x = pos[i],
				y = pos[i + 1],
				z = pos[i + 2];
			const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
			const cx = vp[0] * x + vp[4] * y + vp[8] * z + vp[12];
			const cy = vp[1] * x + vp[5] * y + vp[9] * z + vp[13];
			scr[p * 2] = (cx / cw + 1) * 0.5 * w;
			scr[p * 2 + 1] = (1 - cy / cw) * 0.5 * h;
		}
	}

	/** Clip the ray against one slab of the bounds; false when it misses. */
	private slab(o: number, d: number, lo: number, hi: number) {
		if (d > -1e-12 && d < 1e-12) return o >= lo && o <= hi;
		let ta = (lo - o) / d,
			tb = (hi - o) / d;
		if (ta > tb) {
			const t = ta;
			ta = tb;
			tb = t;
		}
		if (ta > this.slabT0) this.slabT0 = ta;
		if (tb < this.slabT1) this.slabT1 = tb;
		return this.slabT0 <= this.slabT1;
	}

	/** Nearest ray hit against the cloth. Returns distance along the ray or -1; hit triangle in `hitTri`. */
	raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): number {
		const { pos, tri, triAlive } = this;
		let best = -1;
		this.hitTri = -1;
		// cheap reject against the cloth's bounds, padded for motion since they were taken
		const m = 0.03 + this.vMax * 0.06;
		this.slabT0 = 0;
		this.slabT1 = Number.POSITIVE_INFINITY;
		if (
			!this.slab(ox, dx, this.bMinX - m, this.bMaxX + m) ||
			!this.slab(oy, dy, this.bMinY - m, this.bMaxY + m) ||
			!this.slab(oz, dz, this.bMinZ - m, this.bMaxZ + m)
		)
			return -1;
		for (let t = 0; t < this.nt; t++) {
			if (!triAlive[t]) continue;
			const a = tri[t * 3] * 3,
				b = tri[t * 3 + 1] * 3,
				c = tri[t * 3 + 2] * 3;
			const e1x = pos[b] - pos[a],
				e1y = pos[b + 1] - pos[a + 1],
				e1z = pos[b + 2] - pos[a + 2];
			const e2x = pos[c] - pos[a],
				e2y = pos[c + 1] - pos[a + 1],
				e2z = pos[c + 2] - pos[a + 2];
			const px = dy * e2z - dz * e2y,
				py = dz * e2x - dx * e2z,
				pz = dx * e2y - dy * e2x;
			const det = e1x * px + e1y * py + e1z * pz;
			if (det > -1e-12 && det < 1e-12) continue;
			const inv = 1 / det;
			const tx = ox - pos[a],
				ty = oy - pos[a + 1],
				tz = oz - pos[a + 2];
			const u = (tx * px + ty * py + tz * pz) * inv;
			if (u < 0 || u > 1) continue;
			const qx = ty * e1z - tz * e1y,
				qy = tz * e1x - tx * e1z,
				qz = tx * e1y - ty * e1x;
			const v = (dx * qx + dy * qy + dz * qz) * inv;
			if (v < 0 || u + v > 1) continue;
			const d = (e2x * qx + e2y * qy + e2z * qz) * inv;
			if (d > 1e-5 && (best < 0 || d < best)) {
				best = d;
				this.hitTri = t;
			}
		}
		return best;
	}

	/** Nearest live particle to a screen point, within maxR pixels. */
	pickScreen(x: number, y: number, maxR: number): number {
		const { scr, alive } = this;
		let best = -1,
			bd = maxR * maxR;
		for (let p = 0; p < this.np; p++) {
			if (!alive[p]) continue;
			const dx = scr[p * 2] - x,
				dy = scr[p * 2 + 1] - y;
			const d = dx * dx + dy * dy;
			if (d < bd) {
				bd = d;
				best = p;
			}
		}
		return best;
	}

	/**
	 * Take hold of the cloth around a world point. The patch grows from the touched triangle
	 * (`hitTri`, else the triangle whose centre is nearest) through intact threads only, out to
	 * `radius` — so a grip below a notch or a tear never closes on the cloth across it.
	 * The particle nearest the point is idx[0].
	 */
	grab(x: number, y: number, z: number, radius: number, hitTri = -1): Grab | null {
		const { pos, alive, pin, fan, fanN, tri, triE, triAlive, ea, eb, eAlive, eCut } = this;
		let T = hitTri >= 0 && hitTri < this.nt && triAlive[hitTri] ? hitTri : -1;
		if (T < 0) {
			let bd = Number.POSITIVE_INFINITY;
			for (let t = 0; t < this.nt; t++) {
				if (!triAlive[t]) continue;
				const a = tri[t * 3] * 3,
					b = tri[t * 3 + 1] * 3,
					c = tri[t * 3 + 2] * 3;
				const dx = (pos[a] + pos[b] + pos[c]) / 3 - x,
					dy = (pos[a + 1] + pos[b + 1] + pos[c + 1]) / 3 - y,
					dz = (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3 - z;
				const d = dx * dx + dy * dy + dz * dz;
				if (d < bd) {
					bd = d;
					T = t;
				}
			}
		}
		if (T < 0) return null;
		const g: Grab = {
			n: 0,
			idx: new Int32Array(GRAB_CAP),
			wgt: new Float32Array(GRAB_CAP),
			off: new Float32Array(GRAB_CAP * 3),
			tx: x,
			ty: y,
			tz: z,
			sx: x,
			sy: y,
			sz: z,
			strain: 0,
			tension: 0,
			speed: 0,
			pulling: false,
			lx: x,
			ly: y,
			lz: z,
		};
		const gen = ++this.bfsGen;
		const stamp = this.bfsStamp,
			queue = this.bfsQ;
		let qh = 0,
			qt = 0,
			seed = -1,
			sd = Number.POSITIVE_INFINITY;
		const d2of = (p: number) => {
			const dx = pos[p * 3] - x,
				dy = pos[p * 3 + 1] - y,
				dz = pos[p * 3 + 2] - z;
			return dx * dx + dy * dy + dz * dz;
		};
		for (let k = 0; k < 3; k++) {
			const v = tri[T * 3 + k];
			if (stamp[v] === gen) continue;
			stamp[v] = gen;
			queue[qt++] = v;
			const d = d2of(v);
			if (!pin[v] && d < sd) {
				sd = d;
				seed = v;
			}
		}
		const r2 = radius * radius;
		let nearest = -1,
			nd = Number.POSITIVE_INFINITY;
		while (qh < qt && g.n < GRAB_CAP) {
			const p = queue[qh++];
			const d2 = d2of(p);
			// the nearest corner of the touched triangle is always taken, however small the radius
			if (d2 > r2 && p !== seed) continue;
			if (alive[p] && !pin[p]) {
				const k = g.n++;
				g.idx[k] = p;
				const r = Math.min(1, Math.sqrt(d2) / Math.max(1e-6, radius));
				// smooth falloff (1 − r)²(1 + 2r), never below 0.15 so the rim still holds
				g.wgt[k] = Math.max(0.15, (1 - r) * (1 - r) * (1 + 2 * r));
				g.off[k * 3] = pos[p * 3] - x;
				g.off[k * 3 + 1] = pos[p * 3 + 1] - y;
				g.off[k * 3 + 2] = pos[p * 3 + 2] - z;
				if (d2 < nd) {
					nd = d2;
					nearest = k;
				}
			}
			// Do not flood across an active notch/crack tip onto the opposite lip
			if (this.tipStr[p] > 0 && p !== seed) continue;
			// spread through intact threads only (a pinned point passes the grip on, unheld)
			const base = p * MAX_FAN;
			for (let m = 0; m < fanN[p]; m++) {
				const t = fan[base + m];
				const kv = this.localIndex(t, p);
				for (let s = 0; s < 2; s++) {
					const e = triE[t * 3 + (s === 0 ? kv : (kv + 2) % 3)];
					if (!eAlive[e] || eCut[e]) continue;
					const q = ea[e] === p ? eb[e] : ea[e];
					if (stamp[q] === gen) continue;
					stamp[q] = gen;
					queue[qt++] = q;
				}
			}
		}
		if (g.n === 0) return null;
		// nearest first, then normalise the weights so every grip pulls with the same force
		if (nearest > 0) {
			const swap = (arr: Float32Array | Int32Array, i: number, j: number) => {
				const t = arr[i];
				arr[i] = arr[j];
				arr[j] = t;
			};
			swap(g.idx, 0, nearest);
			swap(g.wgt, 0, nearest);
			for (let c = 0; c < 3; c++) swap(g.off, c, nearest * 3 + c);
		}
		let sw = 0;
		for (let k = 0; k < g.n; k++) sw += g.wgt[k];
		for (let k = 0; k < g.n; k++) g.wgt[k] /= sw;
		this.grabs.push(g);
		return g;
	}

	release(g: Grab) {
		const i = this.grabs.indexOf(g);
		if (i >= 0) this.grabs.splice(i, 1);
	}

	/** Start a new cutting stroke (scissors / blade). */
	beginStroke() {
		this.stroke.fill(0, 0, this.np);
		this.strokeLast = -1;
		this.strokeFirst = -1;
		this.strokeX = Number.NaN;
		this.strokeLength = 0;
	}

	/**
	 * A notch concentrates a later hand pull at its unbroken tip. The tip stays dormant — it
	 * never rips by itself — until a hauling hand loads the piece it belongs to.
	 */
	endStroke() {
		const a = this.strokeFirst,
			b = this.strokeLast;
		if (a === b || a < 0 || b < 0) return;
		const uv = this.uv;
		let cu = (uv[b * 2] - uv[a * 2]) * this.width,
			cv = (uv[b * 2 + 1] - uv[a * 2 + 1]) * this.height;
		const cl = Math.sqrt(cu * cu + cv * cv);
		if (cl < 1e-9) return;
		cu /= cl;
		cv /= cl;
		for (let s = 0; s < 2; s++) {
			const v = s === 0 ? a : b;
			const sg = s === 0 ? -1 : 1;
			// Crack tips are borders too. Exclude the original hem, rather than
			// excluding every new border created by the knife itself.
			if (
				this.alive[v] &&
				!this.pin[v] &&
				uv[v * 2] > 0.02 &&
				uv[v * 2] < 0.98 &&
				uv[v * 2 + 1] > 0.02 &&
				uv[v * 2 + 1] < 0.98
			) {
				this.weakenAround(v, 0.75);
				if (this.tipStr[v] < 0.75) this.tipStr[v] = 0.75;
				this.tipU[v] = cu * sg;
				this.tipV[v] = cv * sg;
				this.tipCd[v] = 0;
				this.addTip(v);
			}
		}
	}

	/**
	 * Cut along a screen-space segment. Mesh vertices are slid onto the blade's path so
	 * the cut is straight at any angle rather than a zig-zag along the grid.
	 * Requires project() to have been called. Returns edges severed.
	 */
	cutSegment(x0: number, y0: number, x1: number, y1: number, frayAmt: number): number {
		const { scr, ea, eb, eAlive, stroke } = this;
		const dx = x1 - x0,
			dy = y1 - y0;
		const len2 = dx * dx + dy * dy;
		if (len2 < 1e-6) return 0;
		if (!Number.isFinite(this.strokeX)) {
			this.strokeX = x0;
			this.strokeY = y0;
		}
		this.strokeLength += Math.sqrt(len2);
		const closing =
			this.strokeFirst >= 0 &&
			this.strokeLength > 24 &&
			Math.hypot(x1 - this.strokeX, y1 - this.strokeY) < 2;
		// Projection is stored in float32. Keep the broad phase at least as tolerant
		// as the intersection test, especially at the two exact fabric hems.
		const epsilon = Math.max(0.001, Math.sqrt(len2) * 1e-4);
		const minx = Math.min(x0, x1) - epsilon,
			maxx = Math.max(x0, x1) + epsilon,
			miny = Math.min(y0, y1) - epsilon,
			maxy = Math.max(y0, y1) + epsilon;

		// 1. every edge the blade crosses, ordered along the stroke
		const hits = this.cutHits,
			hitT = this.cutT,
			ord = this.cutOrd;
		let nh = 0;
		for (let e = 0; e < this.ne; e++) {
			if (!eAlive[e]) continue;
			const a = ea[e] * 2,
				b = eb[e] * 2;
			const ax = scr[a],
				ay = scr[a + 1],
				bx = scr[b],
				by = scr[b + 1];
			if ((ax < minx && bx < minx) || (ax > maxx && bx > maxx)) continue;
			if ((ay < miny && by < miny) || (ay > maxy && by > maxy)) continue;
			const t = this.crossT(x0, y0, dx, dy, ax, ay, bx, by);
			if (t >= 0) {
				hits[nh] = e;
				hitT[nh] = t;
				nh++;
			}
		}
		if (nh === 0 && !closing) return 0;
		for (let i = 0; i < nh; i++) {
			let k = i;
			while (k > 0 && hitT[ord[k - 1]] > hitT[i]) {
				ord[k] = ord[k - 1];
				k--;
			}
			ord[k] = i;
		}

		// 2. walk the crossings; pull the nearer end of each edge onto the blade
		const flagged = this.cutFlag,
			fkey = this.cutKey,
			fstamp = this.flagStamp;
		const fgen = ++this.flagGen;
		let nf = 0;
		for (let oi = 0; oi < nh; oi++) {
			const e = hits[ord[oi]];
			if (!eAlive[e]) continue;
			const pa = ea[e],
				pb = eb[e];
			const ax = scr[pa * 2],
				ay = scr[pa * 2 + 1],
				bx = scr[pb * 2],
				by = scr[pb * 2 + 1];
			const t = this.crossT(x0, y0, dx, dy, ax, ay, bx, by);
			if (t < 0) continue; // an earlier slide already moved this edge off the blade
			const s = this.crossS;
			const near = s < 0.5 ? pa : pb,
				farV = s < 0.5 ? pb : pa;
			let v = -1;
			// the blade runs (near enough) through a mesh point already: use it as is
			if (s < 0.03 || s > 0.97) v = near;
			else if (this.slide(near, e, pa, pb, s)) v = near;
			else if (this.slide(farV, e, pa, pb, s)) v = farV;
			else v = stroke[farV] && !stroke[near] ? farV : near; // can't move it — follow the grid here
			stroke[v] = 1;
			if (fstamp[v] !== fgen) {
				fstamp[v] = fgen;
				flagged[nf++] = v;
			}
		}
		// order the path by where each point actually sits along the blade
		for (let i = 0; i < nf; i++) {
			const v = flagged[i];
			fkey[i] = ((scr[v * 2] - x0) * dx + (scr[v * 2 + 1] - y0) * dy) / len2;
		}
		for (let i = 1; i < nf; i++) {
			const v = flagged[i],
				kv = fkey[i];
			let k = i;
			while (k > 0 && fkey[k - 1] > kv) {
				flagged[k] = flagged[k - 1];
				fkey[k] = fkey[k - 1];
				k--;
			}
			flagged[k] = v;
			fkey[k] = kv;
		}
		if (this.strokeFirst < 0 && nf) this.strokeFirst = flagged[0];
		// The first crossing may have slid away from the contact. Closing a loop should
		// meet that same material point, leaving no invisible thread holding a cutout.
		if (
			closing &&
			this.alive[this.strokeFirst] &&
			(nf === 0 || flagged[nf - 1] !== this.strokeFirst)
		)
			flagged[nf++] = this.strokeFirst;
		const path = this.cutPath;
		let npth = 0;
		if (
			this.strokeLast >= 0 &&
			this.alive[this.strokeLast] &&
			(nf === 0 || flagged[0] !== this.strokeLast)
		)
			path[npth++] = this.strokeLast;
		for (let i = 0; i < nf; i++) path[npth++] = flagged[i];

		// 3. sever the edges joining consecutive points on the path
		let cut = 0;
		const sgen = ++this.splitGen;
		const sstamp = this.splitStamp,
			slist = this.splitList;
		let ns = 0;
		for (let k = 0; k < npth; k++) {
			const v = path[k];
			if (sstamp[v] !== sgen) {
				sstamp[v] = sgen;
				slist[ns++] = v;
			}
		}
		const pos = this.pos;
		for (let k = 1; k < npth; k++) {
			const n = this.strokeEdges(path[k - 1], path[k]);
			for (let q = 0; q < n; q++) {
				const e = this.seBuf[q];
				if (e >= 0 && !this.eCut[e] && this.eT1[e] >= 0) {
					for (let s = 0; s < 2; s++) {
						const v = s === 0 ? ea[e] : eb[e];
						stroke[v] = 1;
						this.cleanCut[v] = 1;
						if (sstamp[v] !== sgen) {
							sstamp[v] = sgen;
							slist[ns++] = v;
						}
					}
					this.eCut[e] = 1;
					cut++;
					const a = ea[e] * 3,
						b = eb[e] * 3;
					this.pushEvent(
						EV_CUT,
						(pos[a] + pos[b]) / 2,
						(pos[a + 1] + pos[b + 1]) / 2,
						(pos[a + 2] + pos[b + 2]) / 2,
						pos[b] - pos[a],
						pos[b + 1] - pos[a + 1],
						pos[b + 2] - pos[a + 2],
						1,
					);
				}
			}
		}
		// 4. let the fans fall apart along the severed edges; a blade leaves a clean edge
		for (let k = 0; k < ns; k++) {
			const v = slist[k];
			if (!this.alive[v]) continue;
			this.splitComponents(v, frayAmt, 0.03);
		}
		if (cut > 0) this.auxVersion++;
		if (npth) this.strokeLast = path[npth - 1];
		this.cutCount += cut;
		return cut;
	}

	/**
	 * Edges joining a and b along the stroke, written to seBuf; returns how many (0..2).
	 * Fills a one-cell corner where sliding was prevented by triangle health checks.
	 */
	private strokeEdges(a: number, b: number): number {
		const direct = this.findStrokeEdge(a, b);
		if (direct >= 0) {
			this.seBuf[0] = direct;
			return 1;
		}
		const base = a * MAX_FAN;
		let score = Number.POSITIVE_INFINITY;
		let found = 0;
		const ax = this.scr[a * 2],
			ay = this.scr[a * 2 + 1];
		const bx = this.scr[b * 2],
			by = this.scr[b * 2 + 1];
		for (let k = 0; k < this.fanN[a]; k++) {
			const t = this.fan[base + k] * 3;
			for (let j = 0; j < 3; j++) {
				const v = this.tri[t + j];
				if (this.origin[v] === this.origin[a] || this.origin[v] === this.origin[b]) continue;
				const e0 = this.findStrokeEdge(a, v),
					e1 = this.findStrokeEdge(v, b);
				if (e0 < 0 || e1 < 0) continue;
				const vx = this.scr[v * 2],
					vy = this.scr[v * 2 + 1];
				const d = Math.hypot(vx - ax, vy - ay) + Math.hypot(vx - bx, vy - by);
				if (d < score) {
					score = d;
					this.seBuf[0] = e0;
					this.seBuf[1] = e1;
					found = 2;
				}
			}
		}
		return found;
	}

	/** A running cut can continue on either lip after the preceding vertex split. */
	private findStrokeEdge(a: number, b: number): number {
		const direct = this.findEdge(a, b);
		if (direct >= 0) return direct;
		for (let side = 0; side < 2; side++) {
			const v = side === 0 ? a : b;
			const other = this.origin[side === 0 ? b : a];
			const base = v * MAX_FAN;
			for (let k = 0; k < this.fanN[v]; k++) {
				const t = this.fan[base + k] * 3;
				for (let j = 0; j < 3; j++) {
					const e = this.triE[t + j];
					if (
						(this.ea[e] === v && this.origin[this.eb[e]] === other) ||
						(this.eb[e] === v && this.origin[this.ea[e]] === other)
					)
						return e;
				}
			}
		}
		return -1;
	}

	/** Proper intersection of stroke (p, d) with segment ab → t along stroke, or -1. Sets crossS. */
	private crossT(
		x0: number,
		y0: number,
		dx: number,
		dy: number,
		ax: number,
		ay: number,
		bx: number,
		by: number,
	) {
		const ex = bx - ax,
			ey = by - ay;
		const den = dx * ey - dy * ex;
		if (den > -1e-9 && den < 1e-9) return -1;
		const t = ((ax - x0) * ey - (ay - y0) * ex) / den;
		const s = ((ax - x0) * dy - (ay - y0) * dx) / den;
		if (t < -1e-4 || t > 1.0001 || s < -1e-4 || s > 1.0001) return -1;
		this.crossS = clamp(s, 0, 1);
		return clamp(t, 0, 1);
	}

	/** Slide particle v along edge (pa,pb) to parameter s, if the surrounding mesh stays healthy. */
	private slide(v: number, e: number, pa: number, pb: number, s: number): boolean {
		if (this.pin[v] || this.stroke[v]) return false;
		// border particles may only travel along their own border
		if (this.eT1[e] >= 0 && this.isBorder(v)) return false;
		const uv = this.uv;
		const nu = uv[pa * 2] + (uv[pb * 2] - uv[pa * 2]) * s,
			nv = uv[pa * 2 + 1] + (uv[pb * 2 + 1] - uv[pa * 2 + 1]) * s;
		// would any triangle collapse or flip?
		const base = v * MAX_FAN;
		for (let k = 0; k < this.fanN[v]; k++) {
			const T = this.fan[base + k];
			const kv = this.localIndex(T, v);
			const q = this.tri[T * 3 + ((kv + 1) % 3)],
				r = this.tri[T * 3 + ((kv + 2) % 3)];
			const before = this.uvArea(
				uv[v * 2],
				uv[v * 2 + 1],
				uv[q * 2],
				uv[q * 2 + 1],
				uv[r * 2],
				uv[r * 2 + 1],
			);
			const after = this.uvArea(nu, nv, uv[q * 2], uv[q * 2 + 1], uv[r * 2], uv[r * 2 + 1]);
			// the two triangles on the edge itself are allowed to shrink; the rest must stay sound
			const onEdge = q === pa || q === pb || r === pa || r === pb;
			const minKeep = onEdge ? 0.12 : 0.3;
			if (after * before <= 0 || Math.abs(after) < Math.abs(before) * minKeep) return false;
		}
		uv[v * 2] = nu;
		uv[v * 2 + 1] = nv;
		const a3 = pa * 3,
			b3 = pb * 3,
			v3 = v * 3;
		const { pos, prev, vel, scr } = this;
		for (let k = 0; k < 3; k++) {
			const np = pos[a3 + k] + (pos[b3 + k] - pos[a3 + k]) * s;
			const nq = prev[a3 + k] + (prev[b3 + k] - prev[a3 + k]) * s;
			const nvl = vel[a3 + k] + (vel[b3 + k] - vel[a3 + k]) * s;
			pos[v3 + k] = np;
			prev[v3 + k] = nq;
			vel[v3 + k] = nvl;
		}
		const sx = scr[pa * 2] + (scr[pb * 2] - scr[pa * 2]) * s,
			sy = scr[pa * 2 + 1] + (scr[pb * 2 + 1] - scr[pa * 2 + 1]) * s;
		scr[v * 2] = sx;
		scr[v * 2 + 1] = sy;
		this.refreshAround(v);
		this.uvVersion++;
		return true;
	}

	/** Live edge joining a and b, or -1. */
	private findEdge(a: number, b: number): number {
		const base = a * MAX_FAN;
		for (let k = 0; k < this.fanN[a]; k++) {
			const T = this.fan[base + k];
			for (let j = 0; j < 3; j++) {
				const e = this.triE[T * 3 + j];
				if ((this.ea[e] === a && this.eb[e] === b) || (this.ea[e] === b && this.eb[e] === a))
					return e;
			}
		}
		return -1;
	}

	/** Toggle a pin on particle p. Returns the new pin state. */
	togglePin(p: number): number {
		if (!this.alive[p]) return PIN_NONE;
		if (this.pin[p]) {
			this.pin[p] = PIN_NONE;
			this.im[p] = this.w0[p] / (1 + this.wet[p] * 1.4);
		} else {
			this.pin[p] = PIN_USER;
			this.im[p] = 0;
		}
		return this.pin[p];
	}

	/** Let go of everything holding the cloth: mounts and user pins alike. */
	unpinAll() {
		for (let p = 0; p < this.np; p++) {
			if (!this.alive[p] || !this.pin[p]) continue;
			this.pin[p] = PIN_NONE;
			this.im[p] = this.w0[p] / (1 + this.wet[p] * 1.4);
		}
	}

	/** Heat (and eventually ignite) cloth inside a screen-space circle. Returns particles newly lit. */
	heatAt(x: number, y: number, r: number, amount: number): number {
		const { scr, alive, burning, burn, heat, wet } = this;
		const flam = this.fabric.flammability;
		const r2 = r * r;
		let lit = 0;
		for (let p = 0; p < this.np; p++) {
			if (!alive[p] || burning[p] || burn[p] > 0) continue;
			const dx = scr[p * 2] - x,
				dy = scr[p * 2 + 1] - y;
			const d2 = dx * dx + dy * dy;
			if (d2 > r2) continue;
			if (wet[p] > 0.3) {
				wet[p] = Math.max(0, wet[p] - amount * 0.25);
				continue;
			}
			const f = 1 - d2 / r2;
			if (flam <= 0) {
				heat[p] = Math.min(1, heat[p] + amount * f * 0.8);
			} else {
				heat[p] += amount * f * (0.4 + flam);
				if (heat[p] >= 1) {
					burning[p] = 1;
					burn[p] = 0.001;
					lit++;
				}
			}
			this.anyHeat = true;
		}
		return lit;
	}

	/** Soak cloth inside a screen-space circle. Returns flames put out. */
	wetAt(x: number, y: number, r: number, amount: number): number {
		const { scr, alive, wet, burning } = this;
		const r2 = r * r;
		let out = 0;
		for (let p = 0; p < this.np; p++) {
			if (!alive[p]) continue;
			const dx = scr[p * 2] - x,
				dy = scr[p * 2 + 1] - y;
			const d2 = dx * dx + dy * dy;
			if (d2 > r2) continue;
			wet[p] = Math.min(1, wet[p] + amount * (1 - d2 / r2));
			if (burning[p] && wet[p] > 0.35) out++;
		}
		this.anyWet = true;
		return out;
	}

	/**
	 * Stitch torn seams near a screen point: copies of the same original particle are
	 * drawn together and, once they meet, merged back into one. Returns merges made.
	 */
	sewAt(x: number, y: number, r: number): number {
		const { scr, alive, origin, pos } = this;
		const r2 = r * r;
		const gen = ++this.orgGen;
		const stamp = this.orgStamp,
			slot = this.orgSlot;
		let merged = 0;
		const mergeDist = this.spacing * 0.75;
		for (let p = 0; p < this.np; p++) {
			if (!alive[p]) continue;
			const dx = scr[p * 2] - x,
				dy = scr[p * 2 + 1] - y;
			if (dx * dx + dy * dy > r2) continue;
			const o = origin[p];
			if (stamp[o] !== gen || !alive[slot[o]]) {
				stamp[o] = gen;
				slot[o] = p;
				continue;
			}
			const q = slot[o];
			if (this.fanN[p] + this.fanN[q] > MAX_FAN) continue;
			const p3 = p * 3,
				q3 = q * 3;
			const ex = pos[p3] - pos[q3],
				ey = pos[p3 + 1] - pos[q3 + 1],
				ez = pos[p3 + 2] - pos[q3 + 2];
			const d = Math.sqrt(ex * ex + ey * ey + ez * ez);
			if (d < mergeDist) {
				this.merge(q, p);
				merged++;
			} else if (d < this.spacing * 6) {
				// draw the two sides of the wound together
				const wp = this.im[p],
					wq = this.im[q];
				const ws = wp + wq;
				if (ws > 0) {
					const s = 0.22 / ws;
					pos[p3] -= ex * s * wp;
					pos[p3 + 1] -= ey * s * wp;
					pos[p3 + 2] -= ez * s * wp;
					pos[q3] += ex * s * wq;
					pos[q3 + 1] += ey * s * wq;
					pos[q3 + 2] += ez * s * wq;
				}
			}
		}
		return merged;
	}

	/** Merge particle v2 into v (both copies of the same original point). */
	private merge(v: number, v2: number) {
		const n = this.fanN[v2];
		const base2 = v2 * MAX_FAN;
		for (let k = 0; k < n; k++) ft[k] = this.fan[base2 + k];
		for (let k = 0; k < n; k++) {
			const T = ft[k];
			const kv = this.localIndex(T, v2);
			this.tri[T * 3 + kv] = v;
			for (let s = 0; s < 2; s++) {
				const le = s === 0 ? kv : (kv + 2) % 3;
				const e = this.triE[T * 3 + le];
				const wv = this.ea[e] === v2 ? this.eb[e] : this.ea[e] === v ? this.eb[e] : this.ea[e];
				const e1 = this.findEdge(v, wv);
				if (e1 >= 0 && e1 !== e && this.eT1[e1] < 0 && this.eT1[e] < 0) {
					// the two lips of the wound become one interior edge again (refreshAround
					// below restores its bending span; hinges re-orient when the lists rebuild)
					this.eT1[e1] = T;
					this.eO1[e1] = this.eO0[e];
					this.eCut[e1] = 0;
					this.eRestAng[e1] = 0;
					this.eDmg[e1] = Math.max(this.eDmg[e1], 0.85);
					this.triE[T * 3 + le] = e1;
					this.killEdge(e);
				} else {
					if (this.ea[e] === v2) this.ea[e] = v;
					else if (this.eb[e] === v2) this.eb[e] = v;
				}
			}
			const eo = this.triE[T * 3 + ((kv + 1) % 3)];
			if (this.eT0[eo] === T) this.eO0[eo] = v;
			else if (this.eT1[eo] === T) this.eO1[eo] = v;
			this.fan[v * MAX_FAN + this.fanN[v]++] = T;
		}
		const a = v * 3,
			b = v2 * 3;
		for (let k = 0; k < 3; k++) {
			this.pos[a + k] = (this.pos[a + k] + this.pos[b + k]) / 2;
			this.prev[a + k] = (this.prev[a + k] + this.prev[b + k]) / 2;
			this.vel[a + k] = (this.vel[a + k] + this.vel[b + k]) / 2;
		}
		if (this.pin[v2] && !this.pin[v]) this.pin[v] = this.pin[v2];
		this.seam[v] = 1;
		this.fray[v] = 0;
		this.cleanCut[v] = 0;
		this.tipStr[v] = 0;
		this.fanN[v2] = 0;
		this.killParticle(v2);
		this.refreshAround(v);
		this.recomputeMass(v);
		// neighbours' seams read better if they fade in together
		const base = v * MAX_FAN;
		for (let k = 0; k < this.fanN[v]; k++) {
			const T = this.fan[base + k];
			for (let j = 0; j < 3; j++) {
				const u = this.tri[T * 3 + j];
				if (this.fray[u] > 0.3) this.fray[u] = 0.3;
			}
		}
		this.auxVersion++;
		this.topoVersion++;
	}

	/** A blast: vaporise the core, shred and scorch around it, and throw everything outward. */
	explode(x: number, y: number, z: number, radius: number, power: number) {
		const { pos, vel, alive, im } = this;
		const r2 = radius * radius;
		const core = radius * 0.3;
		// kill triangles in the core
		for (let t = 0; t < this.nt; t++) {
			if (!this.triAlive[t]) continue;
			const a = this.tri[t * 3] * 3,
				b = this.tri[t * 3 + 1] * 3,
				c = this.tri[t * 3 + 2] * 3;
			const cx = (pos[a] + pos[b] + pos[c]) / 3 - x,
				cy = (pos[a + 1] + pos[b + 1] + pos[c + 1]) / 3 - y,
				cz = (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3 - z;
			if (cx * cx + cy * cy + cz * cz < core * core && this.fabric.strength < 30000) {
				this.burntArea += this.triArea[t];
				this.killTri(t, 1);
			}
		}
		const flam = this.fabric.flammability;
		for (let p = 0, i = 0; p < this.np; p++, i += 3) {
			if (!alive[p]) continue;
			const dx = pos[i] - x,
				dy = pos[i + 1] - y,
				dz = pos[i + 2] - z;
			const d2 = dx * dx + dy * dy + dz * dz;
			if (d2 > r2) continue;
			this.armTear(p, 1.5);
			const d = Math.sqrt(d2) || 1e-4;
			const f = 1 - d / radius;
			if (im[p] > 0) {
				const k = (power * f * f * im[p]) / d;
				vel[i] += dx * k;
				vel[i + 1] += dy * k + power * f * 0.15 * im[p];
				vel[i + 2] += dz * k - power * f * f * 0.5 * im[p];
			}
			if (f > 0.35) {
				this.weakenAround(p, 1 - f * 0.9);
				if (this.fray[p] < f) this.fray[p] = f;
			}
			if (flam > 0 && f > 0.45 && this.wet[p] < 0.3 && !this.burning[p] && this.burn[p] === 0) {
				this.heat[p] += f * 1.2 * (0.3 + flam);
				if (this.heat[p] >= 1) {
					this.burning[p] = 1;
					this.burn[p] = 0.001;
				}
			} else if (f > 0.3) {
				this.heat[p] = Math.min(1, this.heat[p] + f * 0.6);
			}
		}
		this.blastGate = Math.max(this.blastGate, 0.35);
		this.anyHeat = true;
	}

	/** Mark triangles whose centre satisfies `inside(u, v)` as the level's target region. */
	tagRegion(inside: (u: number, v: number) => boolean) {
		this.targetArea = 0;
		for (let t = 0; t < this.nt; t++) {
			const a = this.tri[t * 3],
				b = this.tri[t * 3 + 1],
				c = this.tri[t * 3 + 2];
			const u = (this.uv[a * 2] + this.uv[b * 2] + this.uv[c * 2]) / 3,
				v = (this.uv[a * 2 + 1] + this.uv[b * 2 + 1] + this.uv[c * 2 + 1]) / 3;
			if (inside(u, v)) {
				this.triTag[t] = 1;
				this.targetArea += this.triArea[t];
			} else this.triTag[t] = 0;
		}
	}

	// ════════════════════════════════════════════════════════════
	//  analysis
	// ════════════════════════════════════════════════════════════

	private find(p: number) {
		const parent = this.parent;
		let r = p;
		while (parent[r] !== r) r = parent[r];
		while (parent[p] !== r) {
			const n = parent[p];
			parent[p] = r;
			p = n;
		}
		return r;
	}

	/** Connected pieces, how much still hangs from a pin, how much survives. */
	analyze(minPieceArea = 0) {
		const { parent, compArea, compTag, compPin, alive } = this;
		const np = this.np;
		for (let p = 0; p < np; p++) {
			parent[p] = p;
			compArea[p] = 0;
			compTag[p] = 0;
			compPin[p] = 0;
		}
		for (let e = 0; e < this.ne; e++) {
			if (!this.eAlive[e]) continue;
			const a = this.find(this.ea[e]),
				b = this.find(this.eb[e]);
			if (a !== b) parent[b] = a;
		}
		let total = 0;
		for (let t = 0; t < this.nt; t++) {
			if (!this.triAlive[t]) continue;
			const r = this.find(this.tri[t * 3]);
			const ar = this.triArea[t];
			compArea[r] += ar;
			if (this.triTag[t]) compTag[r] += ar;
			total += ar;
		}
		for (let p = 0; p < np; p++) if (alive[p] && this.pin[p]) compPin[this.find(p)] = 1;
		const minA = minPieceArea || this.spacing * this.spacing * 3;
		let pieces = 0,
			hanging = 0;
		for (let p = 0; p < np; p++) {
			if (!alive[p] || parent[p] !== p) continue;
			if (compArea[p] >= minA) pieces++;
			if (compPin[p]) hanging += compArea[p];
		}
		this.pieces = Math.max(1, pieces);
		this.aliveArea = total;
		this.hangingArea = hanging;
	}

	/** Extra particle copies that sewing could still merge away. */
	countSplits() {
		const gen = ++this.orgGen;
		const stamp = this.orgStamp;
		let live = 0,
			unique = 0;
		for (let p = 0; p < this.np; p++) {
			if (!this.alive[p]) continue;
			live++;
			const o = this.origin[p];
			if (stamp[o] !== gen) {
				stamp[o] = gen;
				unique++;
			}
		}
		return live - unique;
	}

	/** Run the solver for a while with nothing tearing, so a fresh cloth settles into its hang. */
	settle(seconds: number, wind: Wind | null) {
		const steps = Math.round(seconds / DT);
		const tear = this.tearOn;
		this.tearOn = false;
		// heavy damping while settling so it comes to rest quickly (about critical for a
		// metre of hanging cloth), then a short free stretch so it rests in true equilibrium
		const calm = Math.exp(-3.5 * DT);
		const v = this.vel;
		for (let s = 0; s < steps; s++) {
			if (s % 8 === 0) this.prepare(wind);
			this.substep();
			if (s < steps * 0.85) for (let i = 0; i < this.np * 3; i++) v[i] *= calm;
		}
		v.fill(0, 0, this.np * 3);
		this.prev.set(this.pos.subarray(0, this.np * 3));
		this.gate = 0;
		this.blastGate = 0;
		this.tearUntil.fill(0);
		this.eTens.fill(0);
		this.tearOn = tear;
		this.evN = 0;
		this.time = 0;
		this.impactN = 0;
		this.impactV = 0;
		this.updateNormals();
	}
}

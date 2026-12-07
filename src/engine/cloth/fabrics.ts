/**
 * Fabric library — physical behaviour and surface look for every material.
 * Physics units are normalised: cotton has particle mass 1, tension is in mass·m/s².
 */

export type FabricId =
	| "cotton"
	| "linen"
	| "silk"
	| "velvet"
	| "denim"
	| "burlap"
	| "leather"
	| "latex"
	| "paper"
	| "mail";

/** Index into the procedural weave atlas (see gfx/shaders/weave.ts). */
export const WEAVE = {
	plain: 0,
	twill: 1,
	satin: 2,
	velvet: 3,
	leather: 4,
	latex: 5,
	paper: 6,
	mail: 7,
	burlap: 8,
} as const;

export type FabricLook = {
	weave: number;
	/** weave tile repeats per metre of cloth */
	tile: number;
	/** warp / weft thread colours (sRGB hex). Print multiplies on top. */
	warp: string;
	weft: string;
	rough: number;
	spec: number;
	sheen: number;
	sheenTint: string;
	/** anisotropic highlight along the threads (satin / silk) */
	aniso: number;
	/** light bleeding through from behind */
	trans: number;
	metal: number;
	/** strength of the weave normal map */
	bump: number;
	/** strength of mid-scale wrinkles */
	wrinkle: number;
	/** loose thread colour for frayed edges and flying fibres */
	thread: string;
};

export type FabricSound = {
	/** centre frequency of the rip noise band */
	freq: number;
	q: number;
	/** grain length in seconds */
	grain: number;
	/**
	 * How the failure sounds: a woven rip, a silky zip, a heavy twill or hide tear, a rubber
	 * snap, metal rings, or crackling paper.
	 */
	kind: "rip" | "zip" | "heavy" | "snap" | "clink" | "crackle";
};

export type Fabric = {
	id: FabricId;
	name: string;
	blurb: string;
	/** particle mass relative to cotton (per grid cell of cloth) */
	mass: number;
	/** XPBD compliance of the warp and weft threads — 0 is inextensible, larger is stretchier */
	stretch: number;
	/**
	 * XPBD compliance of the bias (both quad diagonals) — how easily the weave shears.
	 * Low values keep a square cell square; higher values let the cloth drape on the bias.
	 */
	shear: number;
	/**
	 * XPBD dihedral bending compliance, per unit cell area (see Cloth.solveBending).
	 * Larger is floppier: mail and silk fold into tiny ripples, paper and leather into broad
	 * curves.
	 */
	bend: number;
	/** still-air velocity damping per second (aerodynamic drag is simulated separately) */
	damping: number;
	/**
	 * Internal (Rayleigh) damping of thread vibration, per second at 120 Hz. Absorbs ringing
	 * along the threads without slowing the cloth's swing.
	 */
	dampInt: number;
	/** how strongly air pushes it around */
	drag: number;
	/** tension (mass·m/s²) one thread survives before it rips */
	strength: number;
	/** 0..1 how readily a tear keeps running once started */
	rip: number;
	/** strength multiplier across the bias (woven cloth rips along its threads) */
	bias: number;
	friction: number;
	/** 0..1 how readily a sharp fold sets into a permanent crease (paper, leather) */
	crease: number;
	/** 0..1 how ragged a torn edge is: 1 frays into loose threads, 0 parts cleanly */
	frayAmt: number;
	/** 0 = fireproof */
	flammability: number;
	/** seconds for a lit point to burn through */
	charTime: number;
	/** fraction of strength lost when soaked */
	wetWeak: number;
	look: FabricLook;
	sound: FabricSound;
};

export const FABRICS: Record<FabricId, Fabric> = {
	cotton: {
		id: "cotton",
		name: "Cotton",
		blurb: "The classic. Tough but fair.",
		mass: 1,
		stretch: 1e-7,
		shear: 4.5e-6,
		bend: 4.5e-4,
		damping: 0.15,
		dampInt: 0.18,
		drag: 1,
		strength: 2600,
		rip: 0.55,
		bias: 1.75,
		friction: 0.6,
		crease: 0,
		frayAmt: 0.9,
		flammability: 0.85,
		charTime: 1.25,
		wetWeak: 0.25,
		look: {
			weave: WEAVE.plain,
			tile: 26,
			warp: "#f3ede2",
			weft: "#e9e1d3",
			rough: 0.92,
			spec: 0.12,
			sheen: 0.35,
			sheenTint: "#fff4e6",
			aniso: 0,
			trans: 0.32,
			metal: 0,
			bump: 0.8,
			wrinkle: 0.55,
			thread: "#f1e9da",
		},
		sound: { freq: 1500, q: 0.9, grain: 0.03, kind: "rip" },
	},
	linen: {
		id: "linen",
		name: "Linen",
		blurb: "Crisp bedsheet. Rips in long runs.",
		mass: 0.85,
		stretch: 0,
		shear: 3.2e-6,
		bend: 2.8e-4,
		damping: 0.14,
		dampInt: 0.16,
		drag: 1.15,
		strength: 2050,
		rip: 0.68,
		bias: 1.95,
		friction: 0.58,
		crease: 0.06,
		frayAmt: 0.85,
		flammability: 0.9,
		charTime: 1.1,
		wetWeak: 0.2,
		look: {
			weave: WEAVE.plain,
			tile: 30,
			warp: "#f5f2ea",
			weft: "#ebe6da",
			rough: 0.95,
			spec: 0.08,
			sheen: 0.3,
			sheenTint: "#ffffff",
			aniso: 0,
			trans: 0.45,
			metal: 0,
			bump: 0.7,
			wrinkle: 0.8,
			thread: "#f4efe3",
		},
		sound: { freq: 1900, q: 0.9, grain: 0.028, kind: "rip" },
	},
	silk: {
		id: "silk",
		name: "Silk",
		blurb: "Feather light. Floats on a breath.",
		mass: 0.42,
		stretch: 0,
		shear: 1.4e-5,
		bend: 0.0055,
		damping: 0.1,
		dampInt: 0.1,
		drag: 1.95,
		strength: 950,
		rip: 0.82,
		bias: 2,
		friction: 0.3,
		crease: 0,
		frayAmt: 0.65,
		flammability: 0.9,
		charTime: 0.75,
		wetWeak: 0.2,
		look: {
			weave: WEAVE.satin,
			tile: 44,
			warp: "#e86a9a",
			weft: "#d95088",
			rough: 0.34,
			spec: 0.75,
			sheen: 0.5,
			sheenTint: "#ffd9e6",
			aniso: 0.85,
			trans: 0.55,
			metal: 0,
			bump: 0.25,
			wrinkle: 0.2,
			thread: "#f4a6c4",
		},
		sound: { freq: 3200, q: 1.2, grain: 0.022, kind: "zip" },
	},
	velvet: {
		id: "velvet",
		name: "Velvet",
		blurb: "Heavy stage curtain. Drinks the light.",
		mass: 1.6,
		stretch: 2e-7,
		shear: 5.5e-6,
		bend: 1.4e-4,
		damping: 0.18,
		dampInt: 0.28,
		drag: 0.8,
		strength: 4100,
		rip: 0.42,
		bias: 1.55,
		friction: 0.82,
		crease: 0,
		frayAmt: 0.95,
		flammability: 0.7,
		charTime: 1.7,
		wetWeak: 0.15,
		look: {
			weave: WEAVE.velvet,
			tile: 20,
			warp: "#7c0f1c",
			weft: "#6a0a16",
			rough: 1,
			spec: 0.02,
			sheen: 1.4,
			sheenTint: "#ff5a6a",
			aniso: 0,
			trans: 0.04,
			metal: 0,
			bump: 0.5,
			wrinkle: 0.25,
			thread: "#a21c2d",
		},
		sound: { freq: 900, q: 0.8, grain: 0.04, kind: "rip" },
	},
	denim: {
		id: "denim",
		name: "Denim",
		blurb: "Heavy twill. Needs a notch to rip.",
		mass: 1.85,
		stretch: 1e-7,
		shear: 2.2e-6,
		bend: 4.5e-5,
		damping: 0.18,
		dampInt: 0.26,
		drag: 0.55,
		strength: 7200,
		rip: 0.45,
		bias: 1.8,
		friction: 0.72,
		crease: 0.04,
		frayAmt: 1,
		flammability: 0.45,
		charTime: 2.5,
		wetWeak: 0.3,
		look: {
			weave: WEAVE.twill,
			tile: 24,
			warp: "#2c4a7c",
			weft: "#c9d3e2",
			rough: 0.9,
			spec: 0.1,
			sheen: 0.25,
			sheenTint: "#9fb6dc",
			aniso: 0,
			trans: 0.06,
			metal: 0,
			bump: 1.1,
			wrinkle: 0.45,
			thread: "#d5dcea",
		},
		sound: { freq: 780, q: 0.8, grain: 0.045, kind: "heavy" },
	},
	burlap: {
		id: "burlap",
		name: "Burlap",
		blurb: "Rough sackcloth. Burns like tinder.",
		mass: 1.25,
		stretch: 3e-7,
		shear: 3.8e-6,
		bend: 1.1e-4,
		damping: 0.16,
		dampInt: 0.24,
		drag: 0.7,
		strength: 2900,
		rip: 0.48,
		bias: 1.65,
		friction: 0.88,
		crease: 0.02,
		frayAmt: 1,
		flammability: 1,
		charTime: 1,
		wetWeak: 0.2,
		look: {
			weave: WEAVE.burlap,
			tile: 13,
			warp: "#b08a56",
			weft: "#9c7745",
			rough: 1,
			spec: 0.03,
			sheen: 0.2,
			sheenTint: "#e6c48e",
			aniso: 0,
			trans: 0.22,
			metal: 0,
			bump: 1.5,
			wrinkle: 0.5,
			thread: "#c9a570",
		},
		sound: { freq: 1100, q: 0.7, grain: 0.04, kind: "heavy" },
	},
	leather: {
		id: "leather",
		name: "Leather",
		blurb: "Tough hide. Laughs at bare hands.",
		mass: 2.2,
		stretch: 4e-7,
		shear: 1.2e-6,
		bend: 1.6e-5,
		damping: 0.2,
		dampInt: 0.32,
		drag: 0.4,
		strength: 16000,
		rip: 0.22,
		bias: 1.05,
		friction: 0.9,
		crease: 0.05,
		frayAmt: 0.3,
		flammability: 0.28,
		charTime: 3,
		wetWeak: 0.1,
		look: {
			weave: WEAVE.leather,
			tile: 9,
			warp: "#7a4a2a",
			weft: "#6a3e22",
			rough: 0.55,
			spec: 0.4,
			sheen: 0.15,
			sheenTint: "#e0a273",
			aniso: 0,
			trans: 0,
			metal: 0,
			bump: 1,
			wrinkle: 0.35,
			thread: "#8d5b37",
		},
		sound: { freq: 520, q: 0.7, grain: 0.05, kind: "heavy" },
	},
	latex: {
		id: "latex",
		name: "Latex",
		blurb: "Stretches and stretches… then SNAP.",
		mass: 1.15,
		stretch: 2.4e-5,
		shear: 2.6e-5,
		bend: 8e-4,
		damping: 0.08,
		dampInt: 0.06,
		drag: 0.6,
		strength: 3300,
		rip: 0.96,
		bias: 1,
		friction: 0.95,
		crease: 0,
		frayAmt: 0.15,
		flammability: 0.4,
		charTime: 1.4,
		wetWeak: 0,
		look: {
			weave: WEAVE.latex,
			tile: 8,
			warp: "#e23b2e",
			weft: "#e23b2e",
			rough: 0.22,
			spec: 0.9,
			sheen: 0.1,
			sheenTint: "#ffb3a8",
			aniso: 0,
			trans: 0.3,
			metal: 0,
			bump: 0.15,
			wrinkle: 0.05,
			thread: "#ef6a5c",
		},
		sound: { freq: 900, q: 2, grain: 0.05, kind: "snap" },
	},
	paper: {
		id: "paper",
		name: "Paper",
		blurb: "Rips dead straight. Burns in seconds.",
		mass: 0.48,
		stretch: 0,
		shear: 4e-7,
		bend: 2.4e-5,
		damping: 0.14,
		dampInt: 0.22,
		drag: 1.75,
		strength: 1050,
		rip: 0.95,
		bias: 1,
		friction: 0.48,
		crease: 0.25,
		frayAmt: 0.18,
		flammability: 1,
		charTime: 0.5,
		wetWeak: 0.75,
		look: {
			weave: WEAVE.paper,
			tile: 6,
			warp: "#f4eedd",
			weft: "#efe7d2",
			rough: 0.88,
			spec: 0.1,
			sheen: 0.1,
			sheenTint: "#ffffff",
			aniso: 0,
			trans: 0.6,
			metal: 0,
			bump: 0.45,
			wrinkle: 0.15,
			thread: "#f6f1e2",
		},
		sound: { freq: 3800, q: 0.7, grain: 0.02, kind: "crackle" },
	},
	mail: {
		id: "mail",
		name: "Chainmail",
		blurb: "Riveted steel rings. Bring bolt cutters.",
		mass: 3.2,
		stretch: 0,
		shear: 2.8e-5,
		bend: 0.02,
		damping: 0.08,
		dampInt: 0.22,
		drag: 0.1,
		strength: 40000,
		rip: 0.05,
		bias: 1,
		friction: 0.5,
		crease: 0,
		frayAmt: 0.05,
		flammability: 0,
		charTime: 1,
		wetWeak: 0,
		look: {
			weave: WEAVE.mail,
			tile: 22,
			warp: "#b9c0cc",
			weft: "#8f97a5",
			rough: 0.36,
			spec: 1,
			sheen: 0,
			sheenTint: "#ffffff",
			aniso: 0,
			trans: 0,
			metal: 1,
			bump: 1.3,
			wrinkle: 0,
			thread: "#c8ced8",
		},
		sound: { freq: 3400, q: 6, grain: 0.09, kind: "clink" },
	},
};

export const FABRIC_ORDER: FabricId[] = [
	"cotton",
	"linen",
	"silk",
	"velvet",
	"denim",
	"burlap",
	"leather",
	"latex",
	"paper",
	"mail",
];

export function getFabric(id: string): Fabric {
	return FABRICS[id as FabricId] ?? FABRICS.cotton;
}

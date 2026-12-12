/** The physical things a cloth hangs from: rods, rings, pegs, ropes, frames. */
import { type Layout, type Mount, bannerCord } from "../cloth/layout";
import { compose, hash01, mat4 } from "../math";
import type { Prop } from "./Renderer";

type RGB = [number, number, number];
const WOOD: RGB = [0.3, 0.16, 0.07];
const WOOD_PALE: RGB = [0.62, 0.45, 0.26];
const BRASS: RGB = [0.83, 0.6, 0.24];
const STEEL: RGB = [0.62, 0.64, 0.68];
const ROPE: RGB = [0.5, 0.4, 0.25];
const IRON: RGB = [0.12, 0.12, 0.13];
const GOLD: RGB = [0.78, 0.55, 0.18];
const HALF_PI = Math.PI / 2;

export type MountInfo = {
	cx: number;
	topY: number;
	z: number;
	w: number;
	h: number;
	wallZ: number;
	/** metal finish reads better in dark rooms, wood outdoors */
	metal: boolean;
};

function prop(
	mesh: Prop["mesh"],
	x: number,
	y: number,
	z: number,
	sx: number,
	sy: number,
	sz: number,
	color: RGB,
	rough: number,
	metal: number,
	kind = 0,
	rotZ = 0,
	rotY = 0,
	rotX = 0,
): Prop {
	return {
		mesh,
		model: compose(mat4(), x, y, z, sx, sy, sz, rotZ, rotY, rotX),
		scale: [sx, sy, sz],
		color,
		rough,
		metal,
		kind,
	};
}

/** A box with softly rounded edges (`r` metres), so every edge catches a highlight. */
function bevel(
	x: number,
	y: number,
	z: number,
	sx: number,
	sy: number,
	sz: number,
	color: RGB,
	rough: number,
	metal: number,
	kind = 0,
	r = 0.004,
): Prop {
	const p = prop("bevel", x, y, z, sx, sy, sz, color, rough, metal, kind);
	p.bevel = r;
	return p;
}

/** A colour nudged by a stable per-item hash, so no two pegs come from the same plank. */
function tint(c: RGB, seed: number, amt: number): RGB {
	const k = 1 + (hash01(seed) - 0.5) * 2 * amt;
	const w = (hash01(seed + 101) - 0.5) * amt * 0.5;
	return [c[0] * k * (1 + w), c[1] * k, c[2] * k * (1 - w)];
}

export function mountProps(mount: Mount, lay: Layout, m: MountInfo): Prop[] {
	const out: Prop[] = [];
	const P = lay.positions;
	const hw = lay.hardware;
	const left = m.cx - m.w / 2;

	if (mount.kind === "rod") {
		const rodY = m.topY + 0.075;
		const span = m.w * mount.gather;
		const len = span + 0.34;
		const finish: RGB = m.metal ? BRASS : WOOD;
		const mt = m.metal ? 1 : 0;
		const kd = m.metal ? 0 : 1;
		out.push(
			prop(
				"cyl",
				m.cx,
				rodY,
				m.z,
				0.016,
				len,
				0.016,
				finish,
				m.metal ? 0.32 : 0.55,
				mt,
				kd,
				HALF_PI,
			),
		);
		for (const s of [-1, 1]) {
			const x = m.cx + (s * len) / 2;
			// a turned finial on each end, pointing outward
			out.push(
				prop("finial", x, rodY, m.z, 0.055, 0.078, 0.055, finish, 0.3, mt, kd, -s * HALF_PI),
			);
			// bracket back to the wall: a cup under the rod, an arm, and a plate on the wall
			const bx = m.cx + s * (len / 2 - 0.06);
			const depth = Math.min(0.5, m.z - m.wallZ);
			out.push(
				bevel(bx, rodY - 0.004, m.z - depth / 2, 0.014, 0.014, depth, IRON, 0.5, 1, 0, 0.003),
			);
			out.push(prop("torus", bx, rodY, m.z, 0.021, 0.021, 0.021, IRON, 0.45, 1, 0, 0, HALF_PI));
			if (m.z - m.wallZ <= 0.5)
				out.push(
					bevel(bx, rodY - 0.004, m.wallZ + 0.005, 0.05, 0.075, 0.01, IRON, 0.5, 1, 0, 0.003),
				);
		}
		for (const p of hw) {
			const x = P[p * 3],
				z = P[p * 3 + 2];
			// rings hang round the rod, square to it
			out.push(
				prop("torus", x, rodY - 0.013, m.z, 0.029, 0.029, 0.029, BRASS, 0.3, 1, 0, 0, HALF_PI),
			);
			// a pinch clip: shank down from the ring, and two jaws on the cloth
			const clipH = rodY - 0.042 - m.topY + 0.014;
			out.push(
				bevel(x, m.topY - 0.007 + clipH / 2, z, 0.006, clipH, 0.004, STEEL, 0.4, 1, 0, 0.0015),
			);
			for (const s of [-1, 1])
				out.push(
					bevel(x, m.topY - 0.004, z + s * 0.0035, 0.014, 0.016, 0.003, STEEL, 0.35, 1, 0, 0.001),
				);
		}
	} else if (mount.kind === "line") {
		if (mount.banner) {
			// A long rope under load bends at each peg. Leave a shallow
			// catenary between them, then lead the ends out of shot.
			const span = P[hw[hw.length - 1] * 3] - P[hw[0] * 3];
			for (const { x0, y0, x1, y1, z, r } of bannerCord(span)) {
				out.push(
					prop(
						"cyl",
						m.cx + (x0 + x1) / 2,
						m.topY + (y0 + y1) / 2,
						m.z + z,
						r,
						Math.hypot(x1 - x0, y1 - y0) + 0.003,
						r,
						[0.44, 0.23, 0.088],
						0.88,
						0,
						2,
						Math.atan2(x0 - x1, y1 - y0),
					),
				);
			}
			for (const s of [-1, 1]) {
				const x = (s * span) / 2;

				const a = -s * 0.14;
				const y = m.topY + 0.023;
				const wood = tint([0.84, 0.43, 0.107], s + 3, 0.09);
				for (const k of [-1, 1]) {
					const z = m.z + k * 0.028;
					const jaw = bevel(x, y, z, 0.055, 0.192, 0.031, wood, 0.52, 0, 1, 0.006);
					jaw.model = compose(mat4(), x, y, z, 0.055, 0.192, 0.031, a, 0, k * 0.09);
					out.push(jaw);
				}
				out.push(
					prop(
						"cyl",
						x,
						y + 0.009,
						m.z + 0.044,
						0.005,
						0.062,
						0.005,
						STEEL,
						0.31,
						0.9,
						0,
						a + HALF_PI,
					),
				);
				for (const side of [-1, 1])
					out.push(
						prop(
							"torus",
							x + side * 0.028,
							y + 0.009,
							m.z,
							0.023,
							0.023,
							0.023,
							STEEL,
							0.28,
							1,
							0,
							0,
							HALF_PI,
						),
					);
			}
			return out;
		}
		const y = m.topY + 0.004;
		const len = m.w + 1.3;
		out.push(prop("cyl", m.cx, y, m.z - 0.006, 0.006, len, 0.006, ROPE, 0.9, 0, 2, HALF_PI));
		for (const s of [-1, 1]) {
			const x = m.cx + s * (m.w / 2 + 0.42);
			const ph = m.topY + 0.3;
			out.push(prop("cyl", x, ph / 2, m.z - 0.006, 0.038, ph, 0.038, WOOD, 0.75, 0, 1));
			out.push(prop("cone", x, ph + 0.02, m.z - 0.006, 0.04, 0.04, 0.04, WOOD, 0.75, 0, 1));
			out.push(bevel(x, m.topY + 0.02, m.z - 0.006, 0.5, 0.05, 0.05, WOOD, 0.75, 0, 1, 0.008));
		}
		for (let i = 0; i < hw.length; i++) {
			const p = hw[i];
			const x = P[p * 3],
				y0 = P[p * 3 + 1],
				z = P[p * 3 + 2];
			// a wooden clothes peg: two shaped prongs sprung shut on the cloth, each a little
			// different — a lean, a shade of wood
			const lean = (hash01(p * 7 + 3) - 0.5) * 0.07;
			const wood = tint(WOOD_PALE, p * 13 + 5, 0.08);
			for (const s of [-1, 1])
				out.push(
					prop(
						"peg",
						x,
						y0 - 0.012,
						z + s * 0.0025,
						0.012,
						0.112,
						0.025,
						wood,
						0.7,
						0,
						1,
						-0.05,
						-s * HALF_PI,
						s * lean,
					),
				);
			// the wire spring coiled round both prongs
			for (const s of [-1, 1])
				out.push(
					prop(
						"torus",
						x + s * 0.0022,
						y0 - 0.0035,
						z,
						0.013,
						0.013,
						0.013,
						STEEL,
						0.35,
						1,
						0,
						0,
						HALF_PI,
					),
				);
		}
	} else if (mount.kind === "corners" || mount.kind === "batten") {
		if (mount.kind === "batten")
			out.push(bevel(m.cx, m.topY + 0.006, m.z, m.w + 0.07, 0.038, 0.024, WOOD, 0.6, 0, 1, 0.005));
		const xs =
			mount.kind === "batten"
				? [m.cx - m.w * 0.36, m.cx + m.w * 0.36]
				: [P[hw[0] * 3], P[hw[hw.length - 1] * 3]];
		for (const x of xs) {
			out.push(prop("cyl", x, m.topY + 1.6, m.z, 0.004, 3.2, 0.004, ROPE, 0.9, 0, 2));
			if (mount.kind === "corners")
				out.push(prop("torus", x, m.topY, m.z + 0.002, 0.014, 0.014, 0.014, BRASS, 0.3, 1));
			else out.push(prop("torus", x, m.topY + 0.03, m.z, 0.01, 0.01, 0.01, BRASS, 0.3, 1));
		}
	} else if (mount.kind === "pole") {
		const x = left - 0.026;
		const ph = m.topY + 0.22;
		out.push(
			prop(
				"cyl",
				x,
				ph / 2,
				m.z,
				0.021,
				ph,
				0.021,
				m.metal ? STEEL : WOOD,
				0.4,
				m.metal ? 1 : 0,
				m.metal ? 0 : 1,
			),
		);
		out.push(prop("finial", x, ph, m.z, 0.075, 0.1, 0.075, BRASS, 0.25, 1));
		// a weighted base: a wide disc with a turned collar
		out.push(prop("cyl", x, 0.02, m.z, 0.14, 0.04, 0.14, IRON, 0.6, 1));
		out.push(prop("cyl", x, 0.05, m.z, 0.05, 0.03, 0.05, IRON, 0.5, 1, 0));
		for (const p of hw)
			out.push(
				prop(
					"torus",
					x + 0.012,
					P[p * 3 + 1],
					m.z,
					0.02,
					0.02,
					0.02,
					BRASS,
					0.3,
					1,
					0,
					0,
					0,
					HALF_PI,
				),
			);
	} else if (mount.kind === "frame") {
		const t = 0.05;
		const cy = m.topY - m.h / 2;
		const fr: RGB = m.metal ? IRON : WOOD;
		const mt = m.metal ? 1 : 0;
		const kd = m.metal ? 0 : 1;
		const r = 0.007;
		out.push(bevel(m.cx, m.topY + t / 2, m.z, m.w + t * 2, t, t, fr, 0.5, mt, kd, r));
		out.push(bevel(m.cx, m.topY - m.h - t / 2, m.z, m.w + t * 2, t, t, fr, 0.5, mt, kd, r));
		for (const s of [-1, 1]) {
			const x = m.cx + s * (m.w / 2 + t / 2);
			out.push(bevel(x, cy, m.z, t, m.h, t, fr, 0.5, mt, kd, r));
			// legs and feet
			const legH = m.topY - m.h - t;
			if (legH > 0.02) {
				out.push(bevel(x, legH / 2, m.z, t * 0.8, legH, t * 0.8, fr, 0.5, mt, kd, r));
				out.push(bevel(x, 0.015, m.z, t * 1.4, 0.03, 0.36, fr, 0.5, mt, kd, 0.01));
			}
		}
	}
	return out;
}

/** Drawing pins the player has pushed in: a red plastic push-pin head on a steel needle. */
export function pinProps(points: number[]): Prop[] {
	const out: Prop[] = [];
	for (let i = 0; i < points.length; i += 3) {
		const x = points[i],
			y = points[i + 1],
			z = points[i + 2];
		const lean = (hash01(i * 31 + 7) - 0.5) * 0.12;
		out.push(
			prop(
				"tack",
				x,
				y,
				z + 0.009,
				0.0095,
				0.017,
				0.0095,
				[0.75, 0.04, 0.03],
				0.22,
				0,
				0,
				lean,
				0,
				HALF_PI,
			),
		);
		out.push(prop("cyl", x, y, z + 0.004, 0.0009, 0.014, 0.0009, STEEL, 0.25, 1, 0, 0, 0, HALF_PI));
	}
	return out;
}

/** An easel-mounted, gilt-framed picture standing just behind the cloth. */
export function artProps(cx: number, cy: number, z: number, w: number, h: number): Prop[] {
	const out: Prop[] = [];
	const t = 0.045;
	// the outer moulding, then a slim raised lip round the picture
	out.push(bevel(cx, cy + h / 2 + t / 2, z, w + t * 2, t, 0.04, GOLD, 0.35, 1, 0, 0.009));
	out.push(bevel(cx, cy - h / 2 - t / 2, z, w + t * 2, t, 0.04, GOLD, 0.35, 1, 0, 0.009));
	out.push(bevel(cx, cy + h / 2 + 0.005, z + 0.012, w + 0.02, 0.01, 0.02, GOLD, 0.28, 1, 0, 0.003));
	out.push(bevel(cx, cy - h / 2 - 0.005, z + 0.012, w + 0.02, 0.01, 0.02, GOLD, 0.28, 1, 0, 0.003));
	for (const s of [-1, 1]) {
		out.push(bevel(cx + s * (w / 2 + t / 2), cy, z, t, h, 0.04, GOLD, 0.35, 1, 0, 0.009));
		out.push(
			bevel(cx + s * (w / 2 + 0.005), cy, z + 0.012, 0.01, h, 0.02, GOLD, 0.28, 1, 0, 0.003),
		);
		// easel legs
		const lx = cx + s * (w / 2 - 0.05);
		const legH = cy - h / 2;
		if (legH > 0.05)
			out.push(bevel(lx, legH / 2, z - 0.03, 0.035, legH, 0.035, WOOD, 0.6, 0, 1, 0.005));
	}
	return out;
}

/**
 * A firecracker stuck to the cloth: a lacquered red tube with gold foil bands and a twisted
 * fuse. `fuse` (0..1) is how much fuse is left; it shortens as it burns.
 */
export function crackerProps(x: number, y: number, z: number, fuse = 1): Prop[] {
	const out: Prop[] = [];
	const RED: RGB = [0.62, 0.035, 0.03];
	const len = 0.05;
	const zc = z + 0.0075;
	out.push(prop("cyl", x, y, zc, 0.0065, len, 0.0065, RED, 0.28, 0, 0));
	for (const s of [-1, 1])
		out.push(prop("cyl", x, y + s * (len / 2 - 0.004), zc, 0.0069, 0.006, 0.0069, GOLD, 0.3, 1, 0));
	const fl = 0.003 + 0.016 * Math.max(0, Math.min(1, fuse));
	out.push(
		prop(
			"cyl",
			x - fl * 0.15,
			y + len / 2 + fl / 2,
			zc,
			0.0011,
			fl,
			0.0011,
			[0.22, 0.2, 0.17],
			0.9,
			0,
			2,
			0.3,
		),
	);
	return out;
}

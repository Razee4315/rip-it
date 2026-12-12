/** How a cloth is hung: where its particles start and which ones are held. */

export type Mount =
	/** curtain rod: `clips` rings along the top, gathered to `gather` of its width into pleats */
	| { kind: "rod"; clips: number; gather: number }
	/** washing line: a few pegs along the top edge */
	| { kind: "line"; pegs: number; gather?: number; banner?: boolean }
	/** two nails through the top corners; the top edge swags between them */
	| { kind: "corners"; gather: number }
	/** flag: the hoist (left edge) is laced to a pole */
	| { kind: "pole" }
	/** stretched drum-tight in a frame, every border point held */
	| { kind: "frame" }
	/** batten: the whole top edge is clamped flat */
	| { kind: "batten" }
	/** nothing holds it — laid over whatever is underneath */
	| { kind: "drape"; tilt: number };

/** Centreline of the hanging rope shared by the render mesh and contact solver. */
export function bannerCord(span: number) {
	const points = [[-span / 2 - 5, 0.69]];
	for (let i = -8; i <= 8; i++) points.push([(i * span) / 16, 0.001 * i * i - 0.067]);
	points.push([span / 2 + 5, 0.69]);
	return points.slice(1).map(([x, y], i) => ({
		x0: points[i][0],
		y0: points[i][1],
		x1: x,
		y1: y,
		z: -0.016,
		r: 0.013,
	}));
}

export type Layout = {
	positions: Float32Array;
	pins: Uint8Array;
	/** grid indices of the held particles that get visible hardware (clips, pegs, nails) */
	hardware: number[];
};

export function buildLayout(
	cols: number,
	rows: number,
	width: number,
	height: number,
	cx: number,
	topY: number,
	z: number,
	mount: Mount,
): Layout {
	const nx = cols + 1,
		ny = rows + 1;
	const positions = new Float32Array(nx * ny * 3);
	const pins = new Uint8Array(nx * ny);
	const hardware: number[] = [];
	const sx = width / cols,
		sy = height / rows;
	const set = (i: number, j: number, x: number, y: number, zz: number) => {
		const p = (j * nx + i) * 3;
		positions[p] = x;
		positions[p + 1] = y;
		positions[p + 2] = zz;
	};
	// A perfectly flat sheet has no preferred way to buckle, so it hangs in unnaturally
	// symmetric folds. A sub-2 mm ripple (fading in over the first rows so the held edge stays
	// on its line) tells the solver which way each fold leans.
	const ripple = (i: number, j: number) =>
		0.0018 * Math.sin(i * 0.8 + j * 0.3) * Math.min(1, j / 3);
	const pinAt = (i: number, j: number, hw = true) => {
		const p = j * nx + i;
		if (!pins[p]) {
			pins[p] = 1;
			if (hw) hardware.push(p);
		}
	};

	if (mount.kind === "rod" || mount.kind === "line" || mount.kind === "corners") {
		const n = mount.kind === "rod" ? mount.clips : mount.kind === "line" ? mount.pegs : 2;
		const g = mount.gather ?? 1;
		const clipCols: number[] = [];
		const inset = mount.kind === "line" && mount.banner ? 1 : 0;
		for (let k = 0; k < n; k++)
			clipCols.push(inset + Math.round((k * (cols - 2 * inset)) / (n - 1)));
		const wG = width * g;
		for (let i = 0; i < nx; i++) {
			// which pair of clips is this column between?
			let k = 0;
			while (k < n - 2 && i > clipCols[k + 1]) k++;
			const c0 = clipCols[k],
				c1 = clipCols[k + 1];
			const t = (i - c0) / Math.max(1, c1 - c0);
			const span = (c1 - c0) * sx * g;
			// pleat depth chosen so the squeezed cloth keeps its true length
			const amp = ((2 * span) / Math.PI) * Math.sqrt(Math.max(0, 1 / g - 1));
			const dir = mount.kind === "rod" ? (k % 2 === 0 ? 1 : -1) : 1;
			const x = cx - wG / 2 + i * sx * g;
			const wave = Math.sin(Math.PI * Math.max(0, Math.min(1, t)));
			for (let j = 0; j < ny; j++) {
				const fall = j * sy;
				if (mount.kind === "rod") {
					set(i, j, x, topY - fall, z + amp * wave * dir);
				} else {
					// swag: slack hangs down between the holds rather than pleating. The forward
					// bulge eases in over three rows; a step straight from the held row to the next
					// would start the cloth with a kink that snaps flat on the first substep.
					const sag = amp * wave * 0.9;
					const bulge = amp * wave * 0.25 * Math.min(1, j / 3);
					const rip = mount.kind === "line" ? ripple(i, j) : 0;
					set(i, j, x, topY - fall - sag, z + bulge + rip);
				}
			}
		}
		for (const c of clipCols) pinAt(c, 0);
	} else if (mount.kind === "pole") {
		for (let j = 0; j < ny; j++)
			for (let i = 0; i < nx; i++) {
				// start mid-flutter so it does not open as a rigid board
				const wob = Math.sin(i * 0.5) * 0.03 * (i / cols);
				set(i, j, cx - width / 2 + i * sx, topY - j * sy - (i / cols) * 0.1, z + wob);
			}
		for (let j = 0; j < ny; j++) pinAt(0, j, j % 3 === 0 || j === rows);
	} else if (mount.kind === "frame") {
		for (let j = 0; j < ny; j++)
			for (let i = 0; i < nx; i++) set(i, j, cx - width / 2 + i * sx, topY - j * sy, z);
		for (let i = 0; i < nx; i++) {
			pinAt(i, 0, false);
			pinAt(i, rows, false);
		}
		for (let j = 0; j < ny; j++) {
			pinAt(0, j, false);
			pinAt(cols, j, false);
		}
	} else if (mount.kind === "batten") {
		for (let j = 0; j < ny; j++)
			for (let i = 0; i < nx; i++)
				set(i, j, cx - width / 2 + i * sx, topY - j * sy, z + ripple(i, j));
		for (let i = 0; i < nx; i++) pinAt(i, 0, i % 4 === 0 || i === cols);
	} else {
		// drape: start as a gently tilted sheet floating above its resting place
		for (let j = 0; j < ny; j++)
			for (let i = 0; i < nx; i++)
				set(
					i,
					j,
					cx - width / 2 + i * sx,
					topY - j * sy * Math.sin(mount.tilt),
					z + height / 2 - j * sy * Math.cos(mount.tilt),
				);
	}
	return { positions, pins, hardware };
}

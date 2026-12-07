import type { GL } from "./gl";

/** CPU copy of a mesh: positions, normals, triangle indices. Kept so static props can be merged. */
export type Geo = { pos: Float32Array; nrm: Float32Array; idx: Uint16Array };

export type Mesh = { vao: WebGLVertexArrayObject; count: number; geo?: Geo };

/**
 * Build a Geo, turning every triangle to face the way its vertex normals point — so generated
 * shapes are always correct under back-face culling whatever order they were listed in.
 */
function geo(pos: number[], nrm: number[], idx: number[]): Geo {
	for (let t = 0; t < idx.length; t += 3) {
		const a = idx[t] * 3,
			b = idx[t + 1] * 3,
			c = idx[t + 2] * 3;
		const ux = pos[b] - pos[a],
			uy = pos[b + 1] - pos[a + 1],
			uz = pos[b + 2] - pos[a + 2];
		const vx = pos[c] - pos[a],
			vy = pos[c + 1] - pos[a + 1],
			vz = pos[c + 2] - pos[a + 2];
		const cx = uy * vz - uz * vy,
			cy = uz * vx - ux * vz,
			cz = ux * vy - uy * vx;
		const nx = nrm[a] + nrm[b] + nrm[c],
			ny = nrm[a + 1] + nrm[b + 1] + nrm[c + 1],
			nz = nrm[a + 2] + nrm[b + 2] + nrm[c + 2];
		if (cx * nx + cy * ny + cz * nz < 0) {
			const s = idx[t + 1];
			idx[t + 1] = idx[t + 2];
			idx[t + 2] = s;
		}
	}
	return { pos: new Float32Array(pos), nrm: new Float32Array(nrm), idx: new Uint16Array(idx) };
}

export function uploadGeo(gl: GL, g: Geo): Mesh {
	const vao = gl.createVertexArray();
	if (!vao) throw new Error("createVertexArray failed");
	gl.bindVertexArray(vao);
	const n = g.pos.length / 3;
	const data = new Float32Array(n * 6);
	for (let i = 0; i < n; i++) {
		data[i * 6] = g.pos[i * 3];
		data[i * 6 + 1] = g.pos[i * 3 + 1];
		data[i * 6 + 2] = g.pos[i * 3 + 2];
		data[i * 6 + 3] = g.nrm[i * 3];
		data[i * 6 + 4] = g.nrm[i * 3 + 1];
		data[i * 6 + 5] = g.nrm[i * 3 + 2];
	}
	const vb = gl.createBuffer();
	gl.bindBuffer(gl.ARRAY_BUFFER, vb);
	gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
	gl.enableVertexAttribArray(0);
	gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
	gl.enableVertexAttribArray(1);
	gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
	const ib = gl.createBuffer();
	gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
	gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, g.idx, gl.STATIC_DRAW);
	gl.bindVertexArray(null);
	return { vao, count: g.idx.length, geo: g };
}

// the six faces of a box: normal, u axis, v axis (u × v = normal)
const FACES: [number[], number[], number[]][] = [
	[
		[1, 0, 0],
		[0, 1, 0],
		[0, 0, 1],
	],
	[
		[-1, 0, 0],
		[0, 1, 0],
		[0, 0, -1],
	],
	[
		[0, 1, 0],
		[0, 0, 1],
		[1, 0, 0],
	],
	[
		[0, -1, 0],
		[0, 0, -1],
		[1, 0, 0],
	],
	[
		[0, 0, 1],
		[1, 0, 0],
		[0, 1, 0],
	],
	[
		[0, 0, -1],
		[-1, 0, 0],
		[0, 1, 0],
	],
];

/** Unit cube centred on the origin. */
export function boxGeo(): Geo {
	const pos: number[] = [],
		nrm: number[] = [],
		idx: number[] = [];
	for (const [n, u, v] of FACES) {
		const b = pos.length / 3;
		for (const [su, sv] of [
			[-1, -1],
			[1, -1],
			[1, 1],
			[-1, 1],
		]) {
			for (let k = 0; k < 3; k++) pos.push(0.5 * (n[k] + su * u[k] + sv * v[k]));
			nrm.push(n[0], n[1], n[2]);
		}
		idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
	}
	return geo(pos, nrm, idx);
}

export function boxMesh(gl: GL): Mesh {
	return uploadGeo(gl, boxGeo());
}

/**
 * A box with rounded (chamfered) edges at its real size, so the bevel stays round however
 * long or thin the piece: frames, battens and brackets catch a crisp highlight on every edge.
 * 108 triangles.
 */
export function bevelBoxGeo(sx: number, sy: number, sz: number, radius: number): Geo {
	const h = [sx / 2, sy / 2, sz / 2];
	const r = Math.max(1e-5, Math.min(radius, h[0] * 0.9, h[1] * 0.9, h[2] * 0.9));
	const pos: number[] = [],
		nrm: number[] = [],
		idx: number[] = [];
	const p = [0, 0, 0],
		c = [0, 0, 0];
	for (const [n, u, v] of FACES) {
		const b = pos.length / 3;
		const ax = (a: number[]) => (a[0] !== 0 ? 0 : a[1] !== 0 ? 1 : 2);
		const hu = h[ax(u)],
			hv = h[ax(v)],
			hn = h[ax(n)];
		const gu = [-hu, -(hu - r), hu - r, hu];
		const gv = [-hv, -(hv - r), hv - r, hv];
		for (let j = 0; j < 4; j++)
			for (let i = 0; i < 4; i++) {
				for (let k = 0; k < 3; k++) p[k] = n[k] * hn + u[k] * gu[i] + v[k] * gv[j];
				// push the point on the cube surface out from its clamped core: a rounded box
				for (let k = 0; k < 3; k++) c[k] = Math.max(-(h[k] - r), Math.min(h[k] - r, p[k]));
				const dx = p[0] - c[0],
					dy = p[1] - c[1],
					dz = p[2] - c[2];
				const l = Math.hypot(dx, dy, dz) || 1;
				pos.push(c[0] + (dx / l) * r, c[1] + (dy / l) * r, c[2] + (dz / l) * r);
				nrm.push(dx / l, dy / l, dz / l);
			}
		for (let j = 0; j < 3; j++)
			for (let i = 0; i < 3; i++) {
				const a = b + j * 4 + i;
				idx.push(a, a + 1, a + 5, a, a + 5, a + 4);
			}
	}
	return geo(pos, nrm, idx);
}

/** Unit box with an 8 % bevel, for props drawn one at a time. */
export function bevelBoxMesh(gl: GL): Mesh {
	return uploadGeo(gl, bevelBoxGeo(1, 1, 1, 0.08));
}

/** Radius 1, height 1 along Y, centred. `top` scales the upper radius (0 → cone). */
export function cylinderGeo(seg = 16, top = 1): Geo {
	const pos: number[] = [],
		nrm: number[] = [],
		idx: number[] = [];
	const slope = 1 - top;
	for (let i = 0; i <= seg; i++) {
		const a = (i / seg) * Math.PI * 2;
		const c = Math.cos(a),
			s = Math.sin(a);
		const l = Math.hypot(1, slope);
		pos.push(c, -0.5, s, c * top, 0.5, s * top);
		nrm.push(c / l, slope / l, s / l, c / l, slope / l, s / l);
	}
	for (let i = 0; i < seg; i++) {
		const a = i * 2;
		idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
	}
	// caps
	for (const y of [-0.5, 0.5]) {
		const r = y > 0 ? top : 1;
		if (r <= 0) continue;
		const c0 = pos.length / 3;
		pos.push(0, y, 0);
		nrm.push(0, Math.sign(y), 0);
		for (let i = 0; i <= seg; i++) {
			const a = (i / seg) * Math.PI * 2;
			pos.push(Math.cos(a) * r, y, Math.sin(a) * r);
			nrm.push(0, Math.sign(y), 0);
		}
		for (let i = 0; i < seg; i++) idx.push(c0, c0 + i + 1, c0 + i + 2);
	}
	return geo(pos, nrm, idx);
}

export function cylinderMesh(gl: GL, seg = 16, top = 1): Mesh {
	return uploadGeo(gl, cylinderGeo(seg, top));
}

/** Unit sphere. */
export function sphereGeo(seg = 16, rings = 10): Geo {
	const pos: number[] = [],
		nrm: number[] = [],
		idx: number[] = [];
	for (let j = 0; j <= rings; j++) {
		const t = (j / rings) * Math.PI;
		for (let i = 0; i <= seg; i++) {
			const a = (i / seg) * Math.PI * 2;
			const x = Math.sin(t) * Math.cos(a),
				y = Math.cos(t),
				z = Math.sin(t) * Math.sin(a);
			pos.push(x, y, z);
			nrm.push(x, y, z);
		}
	}
	for (let j = 0; j < rings; j++)
		for (let i = 0; i < seg; i++) {
			const a = j * (seg + 1) + i,
				b = a + seg + 1;
			idx.push(a, a + 1, b, a + 1, b + 1, b);
		}
	return geo(pos, nrm, idx);
}

export function sphereMesh(gl: GL, seg = 16, rings = 10): Mesh {
	return uploadGeo(gl, sphereGeo(seg, rings));
}

/** Torus in the XY plane: ring radius 1, tube radius `tube`. */
export function torusGeo(tube = 0.16, seg = 20, sides = 8): Geo {
	const pos: number[] = [],
		nrm: number[] = [],
		idx: number[] = [];
	for (let i = 0; i <= seg; i++) {
		const a = (i / seg) * Math.PI * 2;
		const ca = Math.cos(a),
			sa = Math.sin(a);
		for (let j = 0; j <= sides; j++) {
			const b = (j / sides) * Math.PI * 2;
			const cb = Math.cos(b),
				sb = Math.sin(b);
			pos.push((1 + tube * cb) * ca, (1 + tube * cb) * sa, tube * sb);
			nrm.push(cb * ca, cb * sa, sb);
		}
	}
	for (let i = 0; i < seg; i++)
		for (let j = 0; j < sides; j++) {
			const a = i * (sides + 1) + j,
				b = a + sides + 1;
			idx.push(a, b, a + 1, a + 1, b, b + 1);
		}
	return geo(pos, nrm, idx);
}

export function torusMesh(gl: GL, tube = 0.16, seg = 20, sides = 8): Mesh {
	return uploadGeo(gl, torusGeo(tube, seg, sides));
}

/**
 * Turn a profile of (radius, height) points round the Y axis. Repeat a point to make a crisp
 * edge there; a radius of 0 closes the shape at that end.
 */
export function latheGeo(profile: [number, number][], seg = 18): Geo {
	const pos: number[] = [],
		nrm: number[] = [],
		idx: number[] = [];
	const n = profile.length;
	const pn: [number, number][] = [];
	for (let i = 0; i < n; i++) {
		let nr = 0,
			ny = 0;
		for (const j of [i - 1, i]) {
			if (j < 0 || j + 1 >= n) continue;
			const dr = profile[j + 1][0] - profile[j][0],
				dy = profile[j + 1][1] - profile[j][1];
			const l = Math.hypot(dr, dy);
			if (l < 1e-9) continue;
			// outward normal of the segment
			nr += dy / l;
			ny += -dr / l;
		}
		// a sharp corner: take the normal of the side this copy belongs to
		if (i > 0 && i + 1 < n) {
			const prevZero =
				Math.hypot(profile[i][0] - profile[i - 1][0], profile[i][1] - profile[i - 1][1]) < 1e-9;
			const nextZero =
				Math.hypot(profile[i + 1][0] - profile[i][0], profile[i + 1][1] - profile[i][1]) < 1e-9;
			if (prevZero || nextZero) {
				const j = prevZero ? i : i - 1;
				const dr = profile[j + 1][0] - profile[j][0],
					dy = profile[j + 1][1] - profile[j][1];
				const l = Math.hypot(dr, dy) || 1;
				nr = dy / l;
				ny = -dr / l;
			}
		}
		const l = Math.hypot(nr, ny) || 1;
		pn.push([nr / l, ny / l]);
	}
	for (let i = 0; i < n; i++)
		for (let k = 0; k <= seg; k++) {
			const a = (k / seg) * Math.PI * 2;
			const c = Math.cos(a),
				s = Math.sin(a);
			pos.push(profile[i][0] * c, profile[i][1], profile[i][0] * s);
			nrm.push(pn[i][0] * c, pn[i][1], pn[i][0] * s);
		}
	for (let i = 0; i + 1 < n; i++)
		for (let k = 0; k < seg; k++) {
			const a = i * (seg + 1) + k,
				b = a + seg + 1;
			idx.push(a, b, a + 1, a + 1, b, b + 1);
		}
	return geo(pos, nrm, idx);
}

/**
 * Push a flat outline (x, y points) out along Z from -0.5 to 0.5, with crisp edges.
 * The outline may be concave; it is ear-clipped for the two caps.
 */
export function extrudeGeo(outline: [number, number][]): Geo {
	const pts = outline.slice();
	let area = 0;
	for (let i = 0; i < pts.length; i++) {
		const a = pts[i],
			b = pts[(i + 1) % pts.length];
		area += a[0] * b[1] - b[0] * a[1];
	}
	if (area < 0) pts.reverse();
	const n = pts.length;
	const pos: number[] = [],
		nrm: number[] = [],
		idx: number[] = [];
	const tris = earClip(pts);
	for (const z of [0.5, -0.5]) {
		const b = pos.length / 3;
		for (const p of pts) {
			pos.push(p[0], p[1], z);
			nrm.push(0, 0, Math.sign(z));
		}
		for (const t of tris) idx.push(b + t);
	}
	for (let i = 0; i < n; i++) {
		const a = pts[i],
			c = pts[(i + 1) % n];
		const dx = c[0] - a[0],
			dy = c[1] - a[1];
		const l = Math.hypot(dx, dy) || 1;
		const nx = dy / l,
			ny = -dx / l;
		const b = pos.length / 3;
		pos.push(a[0], a[1], 0.5, c[0], c[1], 0.5, c[0], c[1], -0.5, a[0], a[1], -0.5);
		for (let k = 0; k < 4; k++) nrm.push(nx, ny, 0);
		idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
	}
	return geo(pos, nrm, idx);
}

/** Triangulate a counter-clockwise simple polygon by ear clipping. */
function earClip(pts: [number, number][]): number[] {
	const rest = pts.map((_, i) => i);
	const out: number[] = [];
	const cross = (a: number, b: number, c: number) =>
		(pts[b][0] - pts[a][0]) * (pts[c][1] - pts[a][1]) -
		(pts[b][1] - pts[a][1]) * (pts[c][0] - pts[a][0]);
	let guard = 0;
	while (rest.length > 3 && guard++ < 4096) {
		let clipped = false;
		for (let k = 0; k < rest.length; k++) {
			const a = rest[(k + rest.length - 1) % rest.length],
				b = rest[k],
				c = rest[(k + 1) % rest.length];
			if (cross(a, b, c) <= 1e-12) continue;
			let inside = false;
			for (const j of rest) {
				if (j === a || j === b || j === c) continue;
				if (cross(a, b, j) >= 0 && cross(b, c, j) >= 0 && cross(c, a, j) >= 0) {
					inside = true;
					break;
				}
			}
			if (inside) continue;
			out.push(a, b, c);
			rest.splice(k, 1);
			clipped = true;
			break;
		}
		if (!clipped) break;
	}
	if (rest.length >= 3)
		for (let k = 1; k + 1 < rest.length; k++) out.push(rest[0], rest[k], rest[k + 1]);
	return out;
}

/**
 * One prong of a wooden clothes peg, side view: thickness along X (0 = the face that grips the
 * cloth, 1 = the outside), length along Y (-0.5 = jaw, 0.5 = finger grip), width along Z.
 * A tapered jaw with a gripping notch, a round groove for the spring, and a flared grip.
 */
export function pegGeo(): Geo {
	return extrudeGeo([
		[0.4, -0.5],
		[0.75, -0.4],
		[0.86, -0.22],
		[0.84, 0.12],
		[0.9, 0.3],
		[1.0, 0.44],
		[0.86, 0.5],
		[0.3, 0.5],
		[0.14, 0.44],
		[0.0, 0.3],
		[0.0, 0.17],
		[0.22, 0.14],
		[0.3, 0.085],
		[0.22, 0.03],
		[0.0, 0.0],
		[0.0, -0.22],
		[0.18, -0.27],
		[0.0, -0.32],
		[0.06, -0.46],
	]);
}

/** A push-pin head, base at y = 0 and top at y = 1: flange, pinched waist, grip ring, dome. */
export function tackGeo(): Geo {
	return latheGeo(
		[
			[0, 0],
			[1, 0],
			[1, 0],
			[1, 0.1],
			[1, 0.1],
			[0.82, 0.16],
			[0.42, 0.24],
			[0.36, 0.42],
			[0.44, 0.58],
			[0.6, 0.66],
			[0.62, 0.72],
			[0.56, 0.84],
			[0.4, 0.94],
			[0.2, 0.99],
			[0, 1],
		],
		16,
	);
}

/** A turned curtain-rod finial, from the rod end (y = 0) out to its tip (y = 1). */
export function finialGeo(): Geo {
	return latheGeo(
		[
			[0, 0],
			[0.42, 0],
			[0.42, 0],
			[0.42, 0.08],
			[0.5, 0.1],
			[0.5, 0.16],
			[0.36, 0.2],
			[0.29, 0.26],
			[0.45, 0.33],
			[0.58, 0.45],
			[0.6, 0.55],
			[0.55, 0.66],
			[0.4, 0.76],
			[0.25, 0.82],
			[0.3, 0.87],
			[0.22, 0.94],
			[0, 1],
		],
		18,
	);
}

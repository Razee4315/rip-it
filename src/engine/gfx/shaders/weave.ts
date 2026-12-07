import { NOISE } from "./common";

/**
 * Bakes one tiling weave into an RGBA texture:
 *   rg = tangent-space normal, b = thread height (for occlusion between threads),
 *   a  = "warp thread is on top" mask — or, for ring mail, coverage (it has holes).
 *
 * Every periodic term repeats a whole number of times per tile, so the bake tiles seamlessly.
 */
export const WEAVE_FS = `
${NOISE}
in vec2 vUv;
uniform int uKind;
layout(location = 0) out vec4 oA;
const float PI = 3.14159265;
const float TAU = 6.2831853;

// yarn cross-section: round in the middle, but with a bounded slope at the rim so the baked
// normals never spike into bright halos along every thread edge
float prof(float f, float w) {
	float x = clamp(f / w, -1.0, 1.0);
	float x2 = x * x;
	return (1.0 - x2) * (1.0 + 0.6 * x2);
}

// plain (tabby) weave with n threads per tile; w = yarn half-width (0.5 fills the cell)
vec3 plain(vec2 uv, float n, float w, float slub) {
	vec2 p = uv * n;
	vec2 c = floor(p);
	vec2 f = fract(p) - 0.5;
	// each thread dips under its neighbours: one full undulation every two cells
	float ew = cos(PI * (p.y - 0.5) + PI * c.x);
	float ef = -cos(PI * (p.x - 0.5) + PI * c.y);
	float slubW = 1.0 + slub * (tnoise2(vec2(c.x * 3.0, p.y * 0.5), vec2(n * 3.0, n * 0.5)) - 0.5);
	float slubF = 1.0 + slub * (tnoise2(vec2(p.x * 0.5, c.y * 3.0 + 40.0), vec2(n * 0.5, n * 3.0)) - 0.5);
	float hw = prof(f.x, w * slubW) * (0.62 + 0.38 * ew);
	float hf = prof(f.y, w * slubF) * (0.62 + 0.38 * ef);
	// plied fibres twisting along each yarn: five turns per cell
	hw *= 0.9 + 0.1 * sin((p.y + f.x * 1.5) * TAU * 5.0);
	hf *= 0.9 + 0.1 * sin((p.x + f.y * 1.5) * TAU * 5.0);
	return vec3(max(hw, hf), smoothstep(-0.04, 0.04, hw - hf), 1.0);
}

// returns height in x, warp mask in y, coverage in z; ring mail also writes its slope to g
vec3 weave(vec2 uv, out vec2 g) {
	g = vec2(0.0);
	if (uKind == 0) return plain(uv, 8.0, 0.47, 0.32);
	if (uKind == 8) {
		// open burlap: few coarse jute yarns with daylight between them
		vec3 o = plain(uv, 6.0, 0.36, 0.5);
		return vec3(o.x * (0.85 + 0.3 * tnoise(uv * 24.0, 24.0)), o.y, 1.0);
	}
	if (uKind == 1) {
		// 3/1 right-hand twill (denim): the warp floats over three picks, steps one sideways
		float n = 12.0;
		vec2 p = uv * n;
		vec2 c = floor(p);
		vec2 f = fract(p) - 0.5;
		float top = step(mod(c.y - c.x + 400.0, 4.0), 2.5);
		float topUp = step(mod(c.y - 1.0 - c.x + 400.0, 4.0), 2.5);
		float topDn = step(mod(c.y + 1.0 - c.x + 400.0, 4.0), 2.5);
		// warp height eases between neighbouring cells so floats read as long humps
		float along = f.y + 0.5;
		float ew = mix(mix(topUp, top, smoothstep(0.0, 0.5, along)), mix(top, topDn, smoothstep(0.5, 1.0, along)), step(0.5, along));
		// slubby warp: the yarn thickens and thins along its length
		float slub = 0.88 + 0.24 * tnoise2(vec2(c.x * 2.0, p.y * 0.25), vec2(n * 2.0, n * 0.25));
		float hw = prof(f.x, 0.48 * slub) * (0.35 + 0.65 * ew);
		float hf = prof(f.y, 0.46) * (0.9 - 0.55 * top);
		hw *= 0.9 + 0.1 * sin((p.y + f.x) * TAU * 6.0);
		return vec3(max(hw, hf), smoothstep(-0.04, 0.04, hw - hf), 1.0);
	}
	if (uKind == 2) {
		// satin: long warp floats, almost no interlacing visible → smooth, lustrous
		float n = 20.0;
		vec2 p = uv * n;
		vec2 c = floor(p);
		vec2 f = fract(p) - 0.5;
		float bind = 1.0 - step(0.5, mod(2.0 * c.x + c.y + 500.0, 5.0));
		float hw = prof(f.x, 0.5) * (1.0 - 0.5 * bind * prof(f.y, 0.5));
		float hf = prof(f.y, 0.4) * 0.55 * bind;
		return vec3(max(hw, hf) * 0.6 + 0.4, smoothstep(-0.04, 0.04, hw - hf), 1.0);
	}
	if (uKind == 3) {
		// velvet: a combed pile — brushed streaks that wander, over a fine dense nap
		vec2 q = uv;
		q.x += (tnoise2(uv * vec2(3.0, 2.0), vec2(3.0, 2.0)) - 0.5) * 0.05;
		float streak = tnoise2(vec2(q.x * 24.0, q.y * 6.0), vec2(24.0, 6.0));
		float pile = tnoise2(uv * 96.0 + 3.5, vec2(96.0));
		float clump = tnoise2(uv * 16.0 + 1.5, vec2(16.0));
		return vec3(streak * 0.45 + pile * 0.35 + clump * 0.2, 1.0, 1.0);
	}
	if (uKind == 4) {
		// leather: pebbled grain — cells with creases between them, fine pores in each pebble
		float n = 14.0;
		vec2 p = uv * n;
		p += (vec2(tnoise2(uv * 4.0, vec2(4.0)), tnoise2(uv * 4.0 + 2.5, vec2(4.0))) - 0.5) * 0.35;
		vec2 ip = floor(p), fp = fract(p);
		float d1 = 9.0, d2 = 9.0;
		for (int j = -1; j <= 1; j++)
			for (int i = -1; i <= 1; i++) {
				vec2 gg = vec2(float(i), float(j));
				vec2 o = hash22(mod(ip + gg, n));
				vec2 r = gg + 0.15 + o * 0.7 - fp;
				float d = dot(r, r);
				if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }
			}
		float crease = smoothstep(0.0, 0.32, sqrt(d2) - sqrt(d1));
		float micro = tnoise(uv * 28.0, 28.0);
		float pores = tnoise(uv * 90.0, 90.0);
		return vec3(crease * 0.78 + micro * 0.1 + pores * 0.12, 1.0, 1.0);
	}
	if (uKind == 5) {
		// latex: glassy smooth, the faintest orange-peel
		return vec3(0.5 + 0.08 * tnoise(uv * 24.0, 24.0), 1.0, 1.0);
	}
	if (uKind == 6) {
		// paper: matted pulp, with long kozo fibres laid through it
		float h = 0.0;
		h += tnoise2(vec2(uv.x * 96.0, uv.y * 12.0), vec2(96.0, 12.0)) * 0.28;
		h += tnoise2(vec2(uv.x * 14.0 + 5.0, uv.y * 112.0), vec2(14.0, 112.0)) * 0.28;
		h += tnoise((uv.xy + uv.yx * vec2(1.0, -1.0)) * 40.0, 40.0) * 0.22;
		h += tnoise(uv * 180.0, 180.0) * 0.12;
		float fib = 0.0;
		vec2 gp = uv * 6.0;
		vec2 gi = floor(gp);
		for (int j = -1; j <= 1; j++)
			for (int i = -1; i <= 1; i++) {
				vec2 cell = gi + vec2(float(i), float(j));
				vec2 id = mod(cell, 6.0);
				vec2 hh = hash22(id + 17.0);
				float ang = hash21(id + 3.1) * PI;
				vec2 dir = vec2(cos(ang), sin(ang));
				vec2 d = gp - (cell + hh);
				float al = dot(d, dir);
				float ac = dot(d, vec2(-dir.y, dir.x)) + 0.3 * al * al * (hh.x - 0.5);
				float len = 0.55 + 0.45 * hh.y;
				fib = max(fib, (1.0 - smoothstep(0.012, 0.03, abs(ac))) * (1.0 - smoothstep(len * 0.6, len, abs(al))));
			}
		return vec3(h + fib * 0.22, 1.0 - fib * 0.7, 1.0);
	}
	// chainmail: rows of overlapping steel rings, alternate rows leaning opposite ways.
	// The slope is analytic so the ring silhouette never smears into the normal map.
	float n = 6.0;
	vec2 p = uv * vec2(n, n * 2.0);
	float best = 0.0;
	float cov = 0.0;
	float lean = 0.0;
	const float tube = 0.135;
	for (int j = -1; j <= 1; j++)
		for (int i = -1; i <= 1; i++) {
			vec2 cell = floor(p) + vec2(float(i), float(j));
			float odd = mod(cell.y, 2.0);
			vec2 ctr = cell + vec2(0.5 + 0.5 * odd, 0.5);
			vec2 d = p - ctr;
			d.y *= 0.62;
			float r = max(length(d), 1e-4);
			float a = r - 0.56;
			cov = max(cov, 1.0 - smoothstep(tube - 0.02, tube + 0.02, abs(a)));
			if (abs(a) < tube) {
				float s = a / tube;
				float root = sqrt(max(1.0 - s * s, 0.04));
				float side = odd * 2.0 - 1.0;
				float h = root * 0.6 + 0.4 + side * d.x * 0.9;
				if (h > best) {
					best = h;
					lean = odd;
					// d(h)/d(d) then through the 0.62 squash and the uv → p scale
					vec2 gd = (d / r) * (-0.6 * s / (tube * root)) + vec2(side * 0.9, 0.0);
					g = gd * vec2(1.0, 0.62) * vec2(n, n * 2.0);
				}
			}
		}
	return vec3(best, lean, cov);
}

void main() {
	vec2 g;
	vec3 w = weave(vUv, g);
	vec2 n;
	if (uKind == 7) {
		n = clamp(-g * (12.0 / 512.0), -1.0, 1.0);
	} else {
		float e = 1.0 / 512.0;
		vec2 t;
		float hx = weave(vUv + vec2(e, 0.0), t).x - weave(vUv - vec2(e, 0.0), t).x;
		float hy = weave(vUv + vec2(0.0, e), t).x - weave(vUv - vec2(0.0, e), t).x;
		n = clamp(vec2(-hx, -hy) * 6.0, -1.0, 1.0);
	}
	// a carries the warp mask for woven cloth, or coverage for ring mail (which has holes)
	oA = vec4(n * 0.5 + 0.5, clamp(w.x, 0.0, 1.0), uKind == 7 ? w.z : w.y);
}
`;

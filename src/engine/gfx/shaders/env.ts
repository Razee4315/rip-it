import { LIGHTS, NOISE, SHADOW } from "./common";

/**
 * Ray through a pixel → where it lands on the floor (y = 0), the back wall (z = uWallZ) or,
 * when uCove > 0, the curved sweep of paper that joins them.
 */
const RAY = `
uniform mat4 uInvVP;
uniform float uWallZ;
uniform float uCove;   // radius of the floor-to-wall sweep (0 = a sharp corner)
vec3 rayDir(vec2 uv) {
	vec4 a = uInvVP * vec4(uv * 2.0 - 1.0, -1.0, 1.0);
	vec4 b = uInvVP * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
	return normalize(b.xyz / b.w - a.xyz / a.w);
}
vec3 landing(vec3 o, vec3 d, out bool isFloor, out vec3 N) {
	float tf = d.y < -1e-4 ? -o.y / d.y : 1e9;
	float tw = d.z < -1e-4 ? (uWallZ - o.z) / d.z : 1e9;
	isFloor = tf < tw;
	vec3 P = o + d * min(min(tf, tw), 200.0);
	N = isFloor ? vec3(0.0, 1.0, 0.0) : vec3(0.0, 0.0, 1.0);
	if (uCove > 0.0 && P.y < uCove && P.z < uWallZ + uCove) {
		// a quarter cylinder along x: the ray leaves it on the room side
		vec2 c = vec2(uCove, uWallZ + uCove);
		vec2 oc = o.yz - c;
		float a = dot(d.yz, d.yz);
		float b = dot(oc, d.yz);
		float k = b * b - a * (dot(oc, oc) - uCove * uCove);
		if (a > 1e-8 && k > 0.0) {
			P = o + d * ((-b + sqrt(k)) / a);
			vec2 n = c - P.yz;
			N = vec3(0.0, n * inversesqrt(max(dot(n, n), 1e-10)));
			isFloor = N.y > 0.7071;
		}
	}
	return P;
}
`;

/** The two theatre follow-spots, as soft cones of haze against the back drape. Needs uStage. */
const BEAMS = `
float beam(vec2 p, vec2 o, vec2 t, float w0, float w1) {
	vec2 ab = t - o;
	float h = clamp(dot(p - o, ab) / dot(ab, ab), 0.0, 1.0);
	float dist = length(p - o - ab * h);
	float wd = mix(w0, w1, h);
	return exp(-dist * dist / (wd * wd)) * (1.0 - h * 0.55) * smoothstep(0.0, 0.08, h);
}
vec2 theatreBeams(vec2 p) {
	vec2 c = uStage.xy;
	float b1 = beam(p, c + vec2(-uStage.z * 2.4, uStage.w * 2.6), c + vec2(uStage.z * 0.2, -uStage.w * 0.9), 0.1, uStage.z * 0.95);
	float b2 = beam(p, c + vec2(uStage.z * 2.6, uStage.w * 2.5), c + vec2(-uStage.z * 0.3, -uStage.w * 0.8), 0.1, uStage.z * 0.8);
	return vec2(b1, b2);
}
`;

/**
 * Bakes a level's surroundings — every world is painted procedurally, no image files.
 * rgb = lit colour (linear). a packs two 4-bit fractions of that colour:
 *   high nibble: how much comes from the shadow-casting key light (0 for open sky, glowing
 *               paper, the furnace — none of which a cloth shadow can darken)
 *   low nibble:  how much comes from a light that moves (the furnace, the shoji garden)
 */
export const ENV_BAKE_FS = `
${NOISE}
${LIGHTS}
${RAY}
in vec2 vUv;
uniform int uEnv;
uniform vec4 uStage;   // centre x, centre y, half width, half height of the play area
uniform float uSeed;
uniform float uEncode; // 1 → sqrt-encode for 8-bit targets
out vec4 oCol;
const float PI = 3.14159265;
${BEAMS}

struct Surf {
	vec3 albedo;
	vec3 N;
	float rough;
	float spec;
	vec3 emis;
	float ao;
	float keyK;
	float sky;
	vec3 glow;   // light from the furnace (flickers)
	float sheen; // velvet drapes
};

// world-space footprint of this pixel: detail finer than it fades to its average, so grazing
// floors never shimmer into moiré
vec3 gFw;
float aaK(vec3 freq) {
	vec3 f = freq * gFw;
	return 1.0 - smoothstep(0.2, 0.55, max(f.x, max(f.y, f.z)));
}
float vnA(vec2 p, vec3 freq) {
	return mix(0.5, vnoise(p), aaK(freq));
}
// fbm whose octaves drop out as they approach the pixel size (pw = pixel size in p units)
float fbmA(vec2 p, float pw) {
	float a = 0.5, s = 0.0, f = 1.0;
	for (int i = 0; i < 5; i++) {
		s += a * mix(0.5, vnoise(p), 1.0 - smoothstep(0.22, 0.55, f * pw));
		p = p * 2.03 + vec2(17.1, 9.2);
		f *= 2.03;
		a *= 0.5;
	}
	return s;
}
// box-filtered 0/1 stripes (1 where fract(x) > 0.5); w = stripe cycles per pixel
float sqAA(float x, float w) {
	w = max(w, 1e-4);
	float a = x - 0.5 * w, b = x + 0.5 * w;
	float ia = floor(a) * 0.5 + max(fract(a) - 0.5, 0.0);
	float ib = floor(b) * 0.5 + max(fract(b) - 0.5, 0.0);
	return (ib - ia) / w;
}

float corner(vec3 P, bool fl) {
	return fl ? P.z - uWallZ : P.y;
}

// ── 0: studio — one seamless sweep of paper, satin floor curving up into a matte wall ──
void studio(vec3 P, inout Surf s) {
	float up = smoothstep(0.0, uCove * 1.5 + 0.05, P.y);
	float pwF = max(gFw.x, gFw.z), pwW = max(gFw.x, gFw.y);
	float c = fbmA(P.xz * 2.5 + uSeed, 2.5 * pwF);
	float sp = vnA(P.xz * 70.0, vec3(70.0, 0.0, 70.0));
	vec3 floorA = vec3(0.038, 0.085, 0.135) * (0.7 + 0.6 * c) + 0.008 * sp;
	float n = fbmA(P.xy * 1.3 + uSeed, 1.3 * pwW);
	vec3 wallA = vec3(0.046, 0.132, 0.205) * (0.8 + 0.4 * n);
	wallA *= 0.95 + 0.1 * vnA(vec2(P.x * 3.0, P.y * 46.0), vec3(3.0, 46.0, 0.0));
	s.albedo = mix(floorA, wallA, up);
	s.rough = mix(0.3 + 0.3 * c, 0.95, up);
	s.spec = 0.55 * (1.0 - up);
	// the softbox pools light on the sweep behind the subject and falls away to the edges
	vec2 q = (P.xy - uStage.xy - vec2(0.0, uStage.w * 0.15)) / vec2(uStage.z * 1.7, uStage.w * 1.6);
	s.keyK = mix(0.9, mix(0.12, 1.15, exp(-dot(q, q) * 1.1)), up);
	// Oblique light from high studio windows, softened by the sweep.
	float windowX = P.x + 0.56*P.y - 0.36*P.z;
	float pane = smoothstep(0.03,0.21,abs(fract(windowX*0.94)-0.5));
	float pool = exp(-0.55*pow(abs(windowX+0.4),2.0));
	s.keyK *= 0.64 + 0.56*pane*pool;
	s.emis += vec3(0.009,0.036,0.073)*pool*(0.4+pane);
	s.ao = 0.6 + 0.4 * smoothstep(0.0, 0.9, P.y + max(P.z - uWallZ - uCove, 0.0) * 0.7);
}

// ── 1: backyard — washing line, cedar fence, summer sky ─────────
float fenceTop(float x) {
	float w = 0.16;
	float id = floor(x / w);
	float f = fract(x / w) - 0.5;
	return 0.84 + 0.035 * (hash21(vec2(id, 3.0)) - 0.5) - abs(f) * 0.12;
}
void backyard(vec3 P, vec3 d, bool fl, inout Surf s) {
	if (fl) {
		float pw = max(gFw.x, gFw.z);
		float g1 = fbmA(P.xz * 1.6 + uSeed, 1.6 * pw);
		float g2 = fbmA(P.xz * 9.0 + 4.0, 9.0 * pw);
		float blades = vnA(vec2(P.x * 110.0, P.z * 16.0), vec3(110.0, 0.0, 16.0));
		vec3 dark = vec3(0.022, 0.07, 0.01), light = vec3(0.105, 0.24, 0.028);
		s.albedo = mix(dark, light, clamp(g1 * 0.85 + g2 * 0.35 + blades * 0.3 - 0.15, 0.0, 1.0));
		s.albedo = mix(s.albedo, vec3(0.2, 0.22, 0.05), smoothstep(0.6, 0.8, fbmA(P.xz * 0.7 + 9.0, 0.7 * pw)) * 0.45);
		// dappled shade from a tree out of frame
		float dap = smoothstep(0.42, 0.62, fbmA(P.xz * 1.1 + vec2(4.0, 1.0), 1.1 * pw));
		s.keyK = 0.45 + 0.55 * dap;
		s.rough = 1.0;
		s.ao = 0.5 + 0.5 * smoothstep(0.0, 0.7, corner(P, fl));
		return;
	}
	float top = fenceTop(P.x);
	if (P.y > top) {
		s.sky = 1.0;
		float h = clamp(d.y * 1.6 + 0.24, 0.0, 1.0);
		vec3 sky = mix(vec3(0.82, 1.39, 1.64), vec3(0.022, 0.36, 1.34), pow(h, 0.6));
		// a warm glow low in the sky on the sun's side
		vec2 sunP = vec2(uStage.x + uLightDir.x * 6.0, top + 2.4);
		float sunG = exp(-0.4 * length((P.xy - sunP) * vec2(0.55, 1.0)));
		sky += vec3(1.0, 0.74, 0.42) * sunG * 0.55;
		vec2 cp = P.xy * vec2(0.16, 0.42) + vec2(uSeed * 3.0, 0.0);
		float cl = smoothstep(0.48, 0.8, fbm(cp + 3.0));
		float clShade = fbm(cp * 2.0 + 7.0);
		sky = mix(sky, mix(vec3(0.62, 0.68, 0.8), vec3(1.0, 0.99, 0.96) + vec3(0.3, 0.18, 0.05) * sunG, clShade), cl * 0.9);
		// hedge and treetops beyond the fence, a little hazy with distance
		// Distant foothills, then a layer of leaves just behind the fence.
		float ridge = 1.37 + 0.46*fbm(vec2(P.x*1.4+uSeed,2.0)) + 0.17*sin(P.x*3.8);
		sky = mix(vec3(0.14,0.4,0.49),sky,smoothstep(ridge-.05,ridge+.02,P.y));
		float th = .94 + .55 * fbm(vec2(P.x * 1.8 + uSeed, 2.0)) + 0.14 * fbm(vec2(P.x * 9.0, 7.0));
		float edge = 1.0 - smoothstep(th - 0.03, th, P.y);
		float leaf = fbmA(P.xy * 10.0, 10.0 * max(gFw.x, gFw.y));
		float lit = smoothstep(th - 0.7, th, P.y);
		vec3 tree = mix(vec3(0.02, 0.13, 0.047), vec3(0.20, 0.49, 0.071), leaf * (0.35 + 0.65 * lit));
		tree += vec3(0.12, 0.16, 0.03) * smoothstep(0.62, 0.8, leaf) * lit;
		tree = mix(tree, vec3(0.3, 0.42, 0.55), 0.12);
		s.emis = mix(sky, tree, edge);
		s.albedo = vec3(0.0);
		return;
	}
	float w = 0.16;
	float id = floor(P.x / w);
	float f = fract(P.x / w);
	float e = max(0.03, gFw.x / w * 1.5);
	float gap = smoothstep(0.0, e, f) * (1.0 - smoothstep(1.0 - e, 1.0, f));
	float grain = fbmA(vec2(P.x * 60.0 + id * 13.0, P.y * 2.4 + id * 5.0), 60.0 * gFw.x);
	float knot = smoothstep(0.78, 0.92, fbmA(vec2(P.x * 9.0 + id * 3.0, P.y * 5.0), 9.0 * gFw.x));
	vec3 wood = mix(vec3(0.16, 0.08, 0.036), vec3(0.4, 0.23, 0.105), grain) * (0.75 + 0.5 * hash21(vec2(id, 1.0)));
	wood *= 1.0 - 0.55 * knot;
	// weathering: greyer toward the top where rain and sun get at it
	wood = mix(wood, vec3(dot(wood, vec3(0.33))) * 1.1, 0.35 * smoothstep(0.6, 1.7, P.y));
	// Chamfered board edges and a pair of countersunk nails.
	float nail = length(vec2((f-.5)*w, abs(P.y-.4)-.27));
	wood *= 1.0+0.36*(1.0-smoothstep(0.0,.074,f));
	wood = mix(vec3(.054,.039,.024),wood,smoothstep(.005,.01,nail));
	wood += .24*(1.0-smoothstep(.002,.005,nail));
	s.albedo = wood * mix(0.17, 1.0, gap);
	s.N = normalize(vec3((f - 0.5) * (1.0 - gap) * 3.0 + (grain - 0.5) * 0.3, 0.0, 1.0));
	s.rough = 0.85;
	s.keyK = 0.55 + 0.45 * smoothstep(0.35, 0.6, fbm(P.xy * 0.9 + vec2(2.0, 5.0)));
	s.ao = 0.4 + 0.6 * smoothstep(0.0, 0.5, P.y);
}

// ── 2: theatre — boards, drapes, two follow-spots ───────────────
void theatre(vec3 P, bool fl, inout Surf s) {
	if (fl) {
		float w = 0.11;
		float id = floor(P.x / w);
		float f = fract(P.x / w);
		float len = 1.7;
		float off = hash21(vec2(id, 9.0)) * len;
		float seg = floor((P.z + off) / len);
		float fz = fract((P.z + off) / len);
		float ex = max(0.035, gFw.x / w * 1.5);
		float ez = max(0.006, gFw.z / len * 1.5);
		float seam = smoothstep(0.0, ex, f) * (1.0 - smoothstep(1.0 - ex, 1.0, f)) * smoothstep(0.0, ez, fz) * (1.0 - smoothstep(1.0 - ez, 1.0, fz));
		float grain = fbmA(vec2(P.x * 64.0 + id * 7.0, P.z * 3.0 + seg * 3.0), max(64.0 * gFw.x, 3.0 * gFw.z));
		vec3 wood = mix(vec3(0.05, 0.02, 0.01), vec3(0.19, 0.09, 0.04), grain) * (0.7 + 0.6 * hash21(vec2(id, seg)));
		// scuffs where a thousand shoes have been
		wood *= 0.8 + 0.4 * fbmA(P.xz * 3.0 + uSeed, 3.0 * max(gFw.x, gFw.z));
		s.albedo = wood * mix(0.2, 1.0, seam);
		s.rough = 0.22 + 0.3 * grain;
		s.spec = 1.0;
		s.ao = 0.4 + 0.6 * smoothstep(0.0, 0.9, corner(P, fl));
	} else {
		float fx = P.x * 6.5 + fbm(vec2(P.x * 1.4, P.y * 0.3) + uSeed) * 3.2;
		float fold = sin(fx);
		s.albedo = vec3(0.05, 0.011, 0.02) * (0.7 + 0.6 * fbmA(P.xy * 3.0, 3.0 * max(gFw.x, gFw.y)));
		s.N = normalize(vec3(cos(fx) * 1.1 + sin(fx * 2.3 + 1.0) * 0.4, 0.0, 1.0));
		s.ao = (0.3 + 0.7 * (fold * 0.5 + 0.5)) * (0.4 + 0.6 * smoothstep(0.0, 0.7, P.y));
		s.rough = 1.0;
		s.sheen = 1.0;
		// gold fringe along the hem of the drape
		float hem = (1.0 - smoothstep(0.085, 0.1, P.y)) * smoothstep(0.02, 0.035, P.y);
		s.albedo = mix(s.albedo, vec3(0.5, 0.3, 0.05) * (0.5 + 0.5 * sqAA(P.x * 60.0, 60.0 * gFw.x)), hem);
	}
}

// ── 3: forge — brick, flagstones, a furnace out of frame ────────
void forge(vec3 P, bool fl, inout Surf s) {
	if (fl) {
		vec2 p = P.xz * 2.1 + 3.0;
		vec2 ip = floor(p), fp = fract(p);
		float d1 = 9.0, d2 = 9.0;
		vec2 cid = vec2(0.0);
		vec2 r1 = vec2(0.0);
		for (int j = -1; j <= 1; j++)
			for (int i = -1; i <= 1; i++) {
				vec2 g = vec2(float(i), float(j));
				vec2 o = hash22(ip + g);
				vec2 r = g + 0.2 + o * 0.6 - fp;
				float dd = dot(r, r);
				if (dd < d1) { d2 = d1; d1 = dd; cid = ip + g; r1 = r; } else if (dd < d2) { d2 = dd; }
			}
		float ew = max(0.1, 2.1 * max(gFw.x, gFw.z) * 2.0);
		float edge = smoothstep(0.015, ew, sqrt(d2) - sqrt(d1));
		float pw = 8.0 * max(gFw.x, gFw.z);
		float n = fbmA(P.xz * 8.0, pw);
		vec3 stone = mix(vec3(0.05, 0.046, 0.042), vec3(0.15, 0.135, 0.12), n) * (0.65 + 0.7 * hash21(cid));
		s.albedo = stone * mix(0.15, 1.0, edge);
		// each flagstone is bevelled: its rim falls away from the middle into the joints
		vec2 bev = -r1 * (1.0 - smoothstep(0.0, 0.25, sqrt(d2) - sqrt(d1))) * 1.4;
		s.N = normalize(vec3((n - 0.5) * 0.25 + bev.x, 1.0, (fbmA(P.xz * 8.0 + 5.0, pw) - 0.5) * 0.25 + bev.y));
		s.rough = 0.6;
		s.spec = 0.35;
		s.ao = (0.4 + 0.6 * smoothstep(0.0, 0.8, corner(P, fl))) * mix(0.7, 1.0, edge);
	} else {
		vec2 bs = vec2(0.24, 0.078);
		float row = floor(P.y / bs.y);
		float x = P.x + mod(row, 2.0) * bs.x * 0.5;
		vec2 id = vec2(floor(x / bs.x), row);
		vec2 f = vec2(fract(x / bs.x), fract(P.y / bs.y));
		vec2 e = max(vec2(0.045, 0.13), gFw.xy / bs * 1.5);
		float mx = smoothstep(0.0, e.x, f.x) * (1.0 - smoothstep(1.0 - e.x, 1.0, f.x));
		float my = smoothstep(0.0, e.y, f.y) * (1.0 - smoothstep(1.0 - e.y, 1.0, f.y));
		float brick = mx * my;
		float h = hash21(id);
		float n = fbmA(vec2(x, P.y) * 34.0 + id * 3.0, 34.0 * max(gFw.x, gFw.y));
		vec3 bc = mix(vec3(0.17, 0.045, 0.024), vec3(0.4, 0.125, 0.06), h) * (0.65 + 0.6 * n);
		bc = mix(bc, vec3(0.07, 0.06, 0.055), step(0.9, hash21(id + 7.0)) * 0.75);
		vec3 mortar = vec3(0.16, 0.15, 0.135) * (0.6 + 0.5 * vnA(P.xy * 90.0, vec3(90.0, 90.0, 0.0)));
		s.albedo = mix(mortar * 0.5, bc, brick);
		s.N = normalize(vec3((f.x - 0.5) * (1.0 - mx) * 2.6 + (n - 0.5) * 0.4, (f.y - 0.5) * (1.0 - my) * 2.6, 1.0));
		// soot climbs the wall and settles deepest in the recessed mortar
		float soot = smoothstep(0.5, 2.8, P.y + fbm(P.xy * 1.2 + uSeed) * 1.3);
		s.albedo *= mix(1.0, 0.22, soot) * mix(1.0 - soot * 0.5, 1.0, brick);
		s.rough = 0.92;
		s.ao = (0.4 + 0.6 * smoothstep(0.0, 0.5, P.y)) * mix(0.65, 1.0, brick);
	}
	// the furnace: warm light spilling in low from the left
	vec3 lp = vec3(uStage.x - uStage.z * 2.1, 0.45, uWallZ + 0.9);
	vec3 dl = lp - P;
	float d2l = dot(dl, dl);
	float nl = max(dot(s.N, dl * inversesqrt(d2l)), 0.0);
	s.glow = s.albedo * vec3(1.0, 0.36, 0.08) * 9.0 * nl / (1.0 + d2l * 1.6);
	s.keyK = 0.85;
}

// ── 4: dojo — shoji screens, tatami, lantern light ──────────────
void dojo(vec3 P, bool fl, inout Surf s) {
	if (fl) {
		float col = floor(P.x / 0.9);
		float zz = (P.z + mod(col, 2.0) * 0.9) / 1.8;
		vec2 id = vec2(col, floor(zz));
		vec2 f = vec2(fract(P.x / 0.9), fract(zz));
		float bx = min(f.x, 1.0 - f.x) * 0.9;
		float bz = min(f.y, 1.0 - f.y) * 1.8;
		float rush = vnA(vec2(P.x * 5.0 + id.x * 3.0, P.z * 260.0), vec3(5.0, 0.0, 260.0));
		float rush2 = vnA(vec2(P.x * 260.0, P.z * 3.0 + id.y), vec3(260.0, 0.0, 3.0));
		vec3 straw = mix(vec3(0.22, 0.2, 0.075), vec3(0.42, 0.39, 0.17), rush * 0.75 + rush2 * 0.25);
		straw *= 0.8 + 0.4 * hash21(id + 2.0);
		vec3 heri = vec3(0.012, 0.022, 0.03) * (0.7 + 0.6 * sqAA(P.z * 40.0, 40.0 * gFw.z));
		float eb = max(0.002, gFw.x * 1.2);
		float border = 1.0 - smoothstep(0.03 - eb, 0.03 + eb, bx);
		s.albedo = mix(straw, heri, border);
		float eg = max(0.004, max(gFw.x, gFw.z) * 1.2);
		s.albedo *= mix(0.3, 1.0, smoothstep(0.0, eg, min(bx, bz)));
		s.rough = 0.7;
		s.spec = 0.2;
		s.ao = 0.45 + 0.55 * smoothstep(0.0, 0.9, corner(P, fl));
		return;
	}
	float wains = 0.3;
	float kamoi = 2.02;
	vec3 woodD = mix(vec3(0.035, 0.018, 0.01), vec3(0.11, 0.058, 0.03), fbmA(vec2(P.x * 4.0, P.y * 70.0), max(4.0 * gFw.x, 70.0 * gFw.y)));
	if (P.y < wains || P.y > kamoi) {
		s.albedo = woodD * (P.y > kamoi ? 0.8 : 1.0);
		s.rough = 0.5;
		s.ao = 0.5 + 0.5 * smoothstep(0.0, 0.25, P.y);
		return;
	}
	// posts every 0.9 m, fine lattice between
	float ew = max(max(gFw.x, gFw.y), 1e-4);
	float px = abs(fract(P.x / 0.9 + 0.5) - 0.5) * 0.9;
	float post = 1.0 - smoothstep(0.0295 - ew, 0.0295 + ew, px);
	float kx = abs(fract(P.x / 0.225 + 0.5) - 0.5) * 0.225;
	float ky = abs(fract((P.y - wains) / 0.29 + 0.5) - 0.5) * 0.29;
	float el = max(0.001, ew);
	float lat = 1.0 - smoothstep(0.007 - el, 0.007 + el, min(kx, ky));
	float rail = 1.0 - smoothstep(0.0215 - ew, 0.0215 + ew, min(P.y - wains, kamoi - P.y));
	float wood = max(max(post, lat), rail);
	// washi: lit from behind, with the garden's shadows playing on it
	float fib = fbmA(P.xy * vec2(40.0, 14.0), 40.0 * ew) * 0.5 + fbmA(P.xy * 90.0, 90.0 * ew) * 0.5;
	float leafA = smoothstep(0.5, 0.62, fbm(P.xy * 1.7 + vec2(uSeed * 5.0, 1.0)));
	float leafB = smoothstep(0.45, 0.7, fbm(P.xy * 6.0 + 3.0));
	float branch = 1.0 - smoothstep(0.0, 0.035, abs(P.y - 1.25 - 0.22 * sin(P.x * 1.3 + 1.0) - 0.1 * fbm(vec2(P.x * 3.0, 0.0))));
	float shade = clamp(leafA * leafB * 0.75 + branch * 0.5 * leafA, 0.0, 1.0);
	float fall = 0.55 + 0.45 * smoothstep(wains, kamoi, P.y);
	vec3 paper = vec3(1.0, 0.8, 0.52) * (0.62 + 0.14 * fib) * fall * (1.0 - 0.5 * shade);
	// each pane is a touch dimmer near its frame
	paper *= 0.82 + 0.18 * smoothstep(0.0, 0.035, min(kx, ky));
	s.emis = paper * 1.9 * (1.0 - wood);
	s.albedo = mix(vec3(0.5, 0.45, 0.36), woodD, wood);
	s.rough = mix(0.95, 0.5, wood);
	s.keyK = 0.6;
	s.ao = 1.0;
}

void main() {
	vec3 d = rayDir(vUv);
	bool fl;
	vec3 N0;
	vec3 P = landing(uCam, d, fl, N0);
	gFw = fwidth(P);
	Surf s;
	s.albedo = vec3(0.1);
	s.N = N0;
	s.rough = 0.9;
	s.spec = 0.0;
	s.emis = vec3(0.0);
	s.ao = 1.0;
	s.keyK = 1.0;
	s.sky = 0.0;
	s.glow = vec3(0.0);
	s.sheen = 0.0;
	if (uEnv == 0) studio(P, s);
	else if (uEnv == 1) backyard(P, d, fl, s);
	else if (uEnv == 2) theatre(P, fl, s);
	else if (uEnv == 3) forge(P, fl, s);
	else dojo(P, fl, s);

	float cone;
	vec3 L = keyDir(P, cone);
	float ndl = max(dot(s.N, L), 0.0);
	vec3 hemi = mix(uGround, uSky, s.N.y * 0.5 + 0.5);
	vec3 V = normalize(uCam - P);
	float ndv = clamp(dot(s.N, V), 0.0, 1.0);
	vec3 key = s.albedo * uLightCol * (ndl * cone * s.keyK);
	vec3 amb = s.albedo * hemi * s.ao;
	if (s.spec > 0.0) {
		vec3 H = normalize(L + V);
		float ndh = max(dot(s.N, H), 0.0);
		float a = max(s.rough * s.rough, 0.03);
		float a2 = a * a;
		float dd = ndh * ndh * (a2 - 1.0) + 1.0;
		key += uLightCol * ((a2 / (PI * dd * dd)) * 0.02 * s.spec * cone * s.keyK);
		// polished floors pick up a soft mirror of the room behind them (the theatre's, red drapes)
		float fres = 0.04 + 0.96 * pow(1.0 - ndv, 5.0);
		vec3 mirror = uEnv == 2 ? hemi * 0.6 + vec3(0.05, 0.012, 0.02) : hemi;
		amb += mirror * (fres * s.spec * 0.6);
	}
	if (s.sheen > 0.0) {
		// velvet drapes: the ridges of every fold glow where the key grazes them
		key += uLightCol * vec3(0.5, 0.12, 0.18) * (s.sheen * pow(1.0 - ndv, 3.0) * (0.3 + 0.7 * ndl) * cone * s.keyK * 0.25);
	}
	vec3 col = key + amb + s.emis;
	if (uEnv == 2) {
		// haze in the spotlights
		vec2 bb = theatreBeams(P.xy);
		col += (vec3(1.0, 0.82, 0.55) * bb.x + vec3(0.55, 0.7, 1.0) * bb.y * 0.6) * 0.035 * (fl ? 0.4 : 1.0);
	}
	col += s.glow;
	// aerial perspective: the fence sits back in the summer haze, so the cloth stands out
	if (uEnv == 1 && !fl && s.sky < 0.5) col = mix(col, vec3(0.3, 0.4, 0.55) * 0.6, 0.12);
	float tl = dot(col, vec3(0.333)) + 1e-5;
	// shadows darken the key light and some of the room's bounce; never glowing paper, sky or furnace
	float kf = s.sky > 0.5 ? 0.0 : clamp(dot(key + amb * 0.5, vec3(0.333)) / tl, 0.0, 1.0);
	float af = clamp(dot(uEnv == 4 ? s.emis : s.glow, vec3(0.333)) / tl, 0.0, 1.0);
	if (uEncode > 0.5) col = sqrt(clamp(col, 0.0, 4.0) * 0.25);
	oCol = vec4(col, (floor(kf * 15.0 + 0.5) * 16.0 + floor(af * 15.0 + 0.5)) / 255.0);
}
`;

/** Fullscreen triangle on the far plane: drawn after the opaques, so depth rejects covered pixels. */
export const BACKDROP_VS = `
out vec2 vUv;
void main() {
	vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
	vUv = p;
	gl_Position = vec4(p * 2.0 - 1.0, 1.0, 1.0);
}`;

/**
 * Per-frame backdrop: the baked surroundings plus everything that moves — contact-hardening
 * soft shadows, firelight, spotlight dust, the forge's heat and the dojo's garden light.
 */
export const BACKDROP_FS = `
${SHADOW}
${RAY}
in vec2 vUv;
uniform sampler2D uEnvTex;
uniform bool uValley;
uniform highp sampler2D uShadowRaw;  // the same depth map, read without comparison
uniform sampler2D uNoise;
uniform mat4 uLightVP;
uniform vec3 uCam;
uniform vec3 uShadowTint;
uniform vec4 uShadowSoft;  // penumbra texels per metre of gap, min radius, max radius, depth range (m)
uniform float uFlicker;
uniform float uEncode;
uniform vec3 uFirePos;
uniform vec4 uFireCol;
uniform float uFlash;
uniform int uEnv;
uniform vec4 uStage;
uniform float uTime;
out vec4 oCol;
${BEAMS}

// Percentage-closer soft shadows: a short blocker search finds how far the caster hangs in
// front of the wall or floor, and the penumbra widens with that gap — crisp where cloth lies
// on the ground or a frame leg stands, soft and dreamy where it hangs far from the wall.
float softShadow(vec4 sc, float bias) {
	vec3 p;
	if (!shadowProj(sc, p)) return 1.0;
	p.z -= bias;
	vec2 dir = shadowSpin();
	float rs = uShadowSoft.z * uShadowTexel;
	float zs = 0.0, nb = 0.0;
	vec2 e = dir;
	for (int i = 0; i < 6; i++) {
		float z = textureLod(uShadowRaw, p.xy + e * (sqrt((float(i) + 0.5) / 6.0) * rs), 0.0).r;
		if (z < p.z) {
			zs += z;
			nb += 1.0;
		}
		e = GOLDEN * e;
	}
	// nothing nearby: one exact tap still catches a thin cord the search slipped past
	if (nb < 0.5) return textureLod(uShadow, p, 0.0);
	float gap = (p.z - zs / nb) * uShadowSoft.w;
	float r = clamp(gap * uShadowSoft.x, uShadowSoft.y, uShadowSoft.z);
	return shadowPCF(p, r, vec2(-dir.y, dir.x));
}

void main() {
	if (uValley) {
		// Undo the title's highlight roll-off for the already painted sky.
		vec3 paint = texture(uEnvTex, vec2(vUv.x, 1.0-vUv.y)).rgb;
		oCol = vec4(-log(max(1.0-paint,vec3(0.006))) / 1.4, 1.0);
		return;
	}
	vec4 e = texture(uEnvTex, vUv);
	vec3 col = e.rgb;
	if (uEncode > 0.5) col = col * col * 4.0;
	float code = floor(e.a * 255.0 + 0.5);
	float kf = floor(code / 16.0) / 15.0;
	float af = mod(code, 16.0) / 15.0;
	bool fl;
	vec3 N;
	vec3 P = landing(uCam, rayDir(vUv), fl, N);
	if (kf > 0.02) {
		vec4 sc = uLightVP * vec4(P + N * 0.004, 1.0);
		float s = softShadow(sc, 0.0008);
		col *= mix(vec3(1.0), mix(uShadowTint, vec3(1.0), s), kf);
	}
	col *= 1.0 + (uFlicker - 1.0) * af;
	if (uFireCol.a > 0.0) {
		vec3 d = uFirePos - P;
		float d2 = dot(d, d);
		col += (col + 0.01) * uFireCol.rgb * uFireCol.a * 2.5 / (1.0 + d2 * 3.0);
	}
	if (uEnv == 2) {
		// slow dust drifting through the follow-spots
		vec2 bb = theatreBeams(P.xy);
		float dust = textureLod(uNoise, P.xy * 1.9 + vec2(uTime * 0.021, uTime * 0.008), 0.0).r
		           * textureLod(uNoise, P.xy * 5.3 - vec2(uTime * 0.017, -uTime * 0.026), 0.0).g;
		col += (vec3(1.0, 0.82, 0.55) * bb.x + vec3(0.55, 0.7, 1.0) * bb.y * 0.6) * (smoothstep(0.16, 0.5, dust) * 0.05 * (fl ? 0.3 : 1.0));
	} else if (uEnv == 3) {
		// the furnace's heat shimmering low across the floor
		float fx = P.x - (uStage.x - uStage.z * 2.1);
		float heatK = exp(-max(P.y, 0.0) * 2.2) * exp(-fx * fx * 0.15);
		float wav = textureLod(uNoise, vec2(P.x * 0.6 + uTime * 0.05, P.y * 1.4 - uTime * 0.31), 0.0).b;
		col += vec3(0.8, 0.26, 0.06) * (heatK * (0.008 + 0.012 * wav) * uFlicker);
	} else if (uEnv == 4 && af > 0.0) {
		// a breeze stirs the garden: its shadows drift slowly across the paper screens
		float sw = textureLod(uNoise, P.xy * vec2(0.45, 0.3) + vec2(uTime * 0.02, sin(uTime * 0.37) * 0.03), 1.0).r;
		col *= 1.0 + (sw - 0.5) * 0.25 * af;
	}
	col *= 1.0 + uFlash;
	// dither below the small-float step so dark gradients never band
	col *= 1.0 + (shadowIgn(gl_FragCoord.xy + 31.0) - 0.5) * 0.025;
	oCol = vec4(col, 1.0);
}
`;

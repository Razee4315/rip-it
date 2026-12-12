import { BRDF, LIGHTS, NOISE, SHADOW } from "./common";

// ── props: rods, pegs, rings, frames ────────────────────────────
export const PROP_ATTRIBS = ["aPos", "aNrm"];
/** Static props merged into one buffer (compile PROP_VS / PROP_DEPTH_VS with "#define BATCH"). */
export const PROP_BATCH_ATTRIBS = ["aPos", "aNrm", "aObj", "aAxis", "aColor", "aPm"];

export const PROP_VS = `
in vec3 aPos;
in vec3 aNrm;
#ifdef BATCH
in vec3 aObj;     // object-space position (scaled, unrotated) for procedural grain
in vec3 aAxis;    // the prop's own long axis in the world
in vec4 aColor;   // rgb albedo, a = grain axis / 2
in vec4 aPm;      // rough, metal, kind / 3, -
#else
uniform mat4 uModel;
uniform vec3 uScale;
uniform vec3 uColor;
uniform vec4 uPm;
#endif
uniform mat4 uVP;
out vec3 vPos;
out vec3 vNrm;
out vec3 vObj;
out vec3 vAxis;
flat out vec3 vColor;
flat out vec4 vPm;   // rough, metal, kind, grain axis (0 x · 1 y · 2 z)
void main() {
#ifdef BATCH
	vPos = aPos;
	vNrm = aNrm;
	vObj = aObj;
	vAxis = aAxis;
	vColor = aColor.rgb;
	vPm = vec4(aPm.x, aPm.y, floor(aPm.z * 3.0 + 0.5), floor(aColor.a * 2.0 + 0.5));
	gl_Position = uVP * vec4(aPos, 1.0);
#else
	vec4 w = uModel * vec4(aPos, 1.0);
	vPos = w.xyz;
	vNrm = normalize(mat3(uModel) * (aNrm / (uScale * uScale)));
	vObj = aPos * uScale;
	vAxis = normalize(mat3(uModel) * vec3(0.0, 1.0, 0.0));
	vColor = uColor;
	float ax = (uScale.y >= uScale.x && uScale.y >= uScale.z) ? 1.0 : (uScale.x >= uScale.z ? 0.0 : 2.0);
	vPm = vec4(uPm.xyz, ax);
	gl_Position = uVP * w;
#endif
}`;

export const PROP_FS = `
${LIGHTS}
${BRDF}
${SHADOW}
in vec3 vPos;
in vec3 vNrm;
in vec3 vObj;
in vec3 vAxis;
flat in vec3 vColor;
flat in vec4 vPm;
uniform mat4 uLightVP;
uniform sampler2D uNoise;
out vec4 oCol;
void main() {
	vec3 N = normalize(vNrm);
	vec3 V = normalize(uCam - vPos);
	vec3 albedo = vColor;
	float rough = vPm.x;
	float metal = vPm.y;
	float kind = vPm.z;

	// wood: figure along the longest axis, growth rings across it, open pores in relief
	vec3 q = vPm.w < 0.5 ? vObj.xyz : (vPm.w < 1.5 ? vObj.yxz : vObj.zxy);
	vec2 g = vec2(q.x * 0.7, (q.y + q.z) * 9.0);
	float n = texture(uNoise, g).r * 0.6 + texture(uNoise, g * vec2(3.0, 5.0)).g * 0.4;
	float relief = 0.0;
	if (kind > 0.5 && kind < 1.5) {
		float rings = sin(length(q.yz) * 140.0 + n * 6.0) * 0.5 + 0.5;
		float fig = mix(n, rings, 0.35);
		albedo *= 0.62 + 0.75 * fig;
		rough = clamp(rough + (fig - 0.5) * 0.3, 0.05, 1.0);
		relief = fig * 0.0004;
	} else if (kind > 1.5 && kind < 2.5) {
		// rope: three strands twisting round its own axis, whichever way the rope runs
		float tw = sin(vObj.y * 260.0 + atan(vObj.z, vObj.x) * 3.0);
		albedo *= 0.7 + 0.3 * tw;
		N = normalize(N + vAxis * (tw * 0.25));
	}
	// surface-gradient bump from the grain (derivatives in uniform control flow)
	vec3 dpx = dFdx(vPos), dpy = dFdy(vPos);
	float dhx = dFdx(relief), dhy = dFdy(relief);
	vec3 r1 = cross(dpy, N), r2 = cross(N, dpx);
	float det = dot(dpx, r1);
	if (abs(det) > 1e-12) N = normalize(abs(det) * N - sign(det) * (dhx * r1 + dhy * r2));

	float cone;
	vec3 L = keyDir(vPos, cone);
	float ndl = max(dot(N, L), 0.0);
	vec4 sc = uLightVP * vec4(vPos + N * 0.004, 1.0);
	float sh = shadowAt(sc, 1.5, 0.002) * cone;
	vec3 hemi = mix(uGround, uSky, N.y * 0.5 + 0.5);
	float ndv = clamp(dot(N, V), 1e-3, 1.0);
	vec3 H = normalize(L + V);
	float ndh = max(dot(N, H), 0.0);
	float vdh = clamp(dot(V, H), 0.0, 1.0);
	float a = max(rough * rough, 0.003);
	vec3 F0 = mix(vec3(0.04), albedo, metal);
	vec3 F = F0 + (1.0 - F0) * pow(1.0 - vdh, 5.0);
	vec3 kd = albedo * (1.0 - metal);
	vec3 col = kd * (uLightCol * (ndl * sh) + hemi);
	col += F * uLightCol * (D_GGX(ndh, a) * V_Smith(ndv, ndl, a) * ndl * sh);
	// brass, steel and varnish reflect the room
	col += fresnelRough(ndv, F0, rough) * envRefl(reflect(-V, N), rough, L) * (0.35 + 0.65 * metal);
	col += uRimCol * pow(1.0 - ndv, 3.0) * 0.35 * clamp(dot(N, uRimDir) * 0.5 + 0.5, 0.0, 1.0);
	col += (kd + F0 * metal * 0.5) * fireLight(vPos, N);
	oCol = vec4(col, 1.0);
}`;

export const PROP_DEPTH_VS = `
in vec3 aPos;
uniform mat4 uVP;
#ifndef BATCH
uniform mat4 uModel;
#endif
void main() {
#ifdef BATCH
	gl_Position = uVP * vec4(aPos, 1.0);
#else
	gl_Position = uVP * uModel * vec4(aPos, 1.0);
#endif
}`;

export const EMPTY_FS = `
void main() {}`;

// ── framed picture hidden behind the cloth (reveal levels) ──────
export const ART_FS = `
${LIGHTS}
${SHADOW}
in vec3 vPos;
in vec3 vNrm;
in vec3 vObj;
uniform mat4 uLightVP;
uniform sampler2D uArt;
uniform vec3 uScale;
out vec4 oCol;
void main() {
	vec2 uv = vObj.xy / uScale.xy + 0.5;
	uv.y = 1.0 - uv.y;
	vec3 albedo = texture(uArt, uv).rgb;
	vec3 N = normalize(vNrm);
	float face = step(0.5, N.z);
	// impasto: lighter paint stands proud of the canvas, so raking light finds every stroke
	vec2 px = 1.5 / vec2(textureSize(uArt, 0));
	vec3 lw = vec3(0.3, 0.59, 0.11);
	float hx = dot(texture(uArt, uv + vec2(px.x, 0.0)).rgb - texture(uArt, uv - vec2(px.x, 0.0)).rgb, lw);
	float hy = dot(texture(uArt, uv + vec2(0.0, px.y)).rgb - texture(uArt, uv - vec2(0.0, px.y)).rgb, lw);
	// linen canvas tooth, faded out before it can alias
	vec2 cw = vObj.xy * 2094.0;
	float tooth = sin(cw.x) * sin(cw.y) * clamp(1.4 - max(fwidth(cw.x), fwidth(cw.y)) * 0.25, 0.0, 1.0);
	N = normalize(N + face * vec3(-hx * 1.6 + tooth * 0.05, hy * 1.6 + tooth * 0.05, 0.0));
	albedo *= 1.0 + tooth * 0.03 * face;
	float cone;
	vec3 L = keyDir(vPos, cone);
	vec4 sc = uLightVP * vec4(vPos + N * 0.004, 1.0);
	float sh = shadowAt(sc, 2.5, 0.002) * cone;
	vec3 hemi = mix(uGround, uSky, 0.5);
	// varnish: glossier where the paint is thick and smooth
	vec3 V = normalize(uCam - vPos);
	float glossE = mix(30.0, 90.0, clamp(1.0 - length(vec2(hx, hy)) * 6.0, 0.0, 1.0));
	float glint = pow(max(dot(N, normalize(L + V)), 0.0), glossE);
	vec3 col = albedo * (uLightCol * max(dot(N, L), 0.0) * sh * 0.8 + hemi * 1.2) + uLightCol * glint * 0.08 * sh;
	col += albedo * fireLight(vPos, N);
	oCol = vec4(col, 1.0);
}`;

// ── particles: one instanced draw for sparks, smoke, water, fibres, confetti ──
export const PARTICLE_VS = `
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aPosSize;   // xyz, size (negative: lying flat on the floor)
layout(location = 2) in vec4 aVelStretch; // xyz velocity, stretch
layout(location = 3) in vec4 aColor;
layout(location = 4) in vec4 aMisc;      // shape, rotation, additive, aspect
uniform mat4 uView;
uniform mat4 uProj;
out vec2 vUv;
out vec4 vColor;
out vec3 vMisc;
out vec3 vCenter;
void main() {
	vec2 q = aCorner;
	float size = aPosSize.w;
	vUv = q;
	vColor = aColor;
	vMisc = aMisc.xyz;
	vCenter = aPosSize.xyz;
	float cr = cos(aMisc.y), sr = sin(aMisc.y);
	vec2 r = vec2(q.x * aMisc.w, q.y);
	r = vec2(r.x * cr - r.y * sr, r.x * sr + r.y * cr);
	if (size < 0.0) {
		// settled on the floor: lie flat instead of standing up to face the camera
		vec3 w = aPosSize.xyz + vec3(r.x, 0.0, r.y) * -size;
		gl_Position = uProj * (uView * vec4(w, 1.0));
		return;
	}
	vec4 c = uView * vec4(aPosSize.xyz, 1.0);
	vec2 off;
	if (aVelStretch.w > 0.0) {
		// streaks align with their motion on screen
		vec3 v = mat3(uView) * aVelStretch.xyz;
		float sp = length(v.xy);
		vec2 dir = sp > 1e-4 ? v.xy / sp : vec2(0.0, 1.0);
		float len = size * (1.0 + sp * aVelStretch.w);
		off = dir * q.y * len + vec2(-dir.y, dir.x) * q.x * size * aMisc.w;
	} else {
		off = r * size;
	}
	c.xy += off;
	gl_Position = uProj * c;
}`;

export const PARTICLE_FS = `
precision mediump float;
${LIGHTS}
in vec2 vUv;
in vec4 vColor;
in vec3 vMisc;
in highp vec3 vCenter;
uniform sampler2D uNoise;
uniform highp mat4 uView;
uniform highp float uTime;
out vec4 oCol;
void main() {
	vec2 p = vUv;
	float r2 = dot(p, p);
	float a;
	vec3 col = vColor.rgb;
	float shape = vMisc.x;
	bool additive = vMisc.z > 0.5;
	if (shape < 0.5) {
		// soft mote with a faint bokeh rim
		a = exp(-r2 * 3.2) * (1.0 - smoothstep(0.8, 1.0, r2));
		if (additive) a += 0.12 * exp(-(sqrt(r2) - 0.7) * (sqrt(r2) - 0.7) * 40.0) * (1.0 - smoothstep(0.85, 1.0, r2));
	} else if (shape < 1.5) {
		if (additive) {
			// spark: white-hot core, glowing tapering tail
			float core = 1.0 - smoothstep(0.0, 0.4, abs(p.x));
			a = (1.0 - smoothstep(0.0, 1.0, abs(p.x))) * (1.0 - smoothstep(0.2, 1.0, abs(p.y)));
			a *= mix(0.55, 1.0, smoothstep(-1.0, 0.6, p.y));
			float m = max(col.r, max(col.g, col.b));
			col = mix(col, vec3(m), core * 0.55);
		} else {
			// water drop: a round bead leading a tapering tail, with a bright glint
			float w = mix(0.3, 0.95, smoothstep(-1.0, 0.45, p.y));
			float body = 1.0 - smoothstep(w - 0.15, w, abs(p.x));
			a = body * (1.0 - smoothstep(0.75, 1.0, p.y)) * smoothstep(-1.0, -0.6, p.y);
			vec2 hp = p - vec2(-0.28, 0.42);
			col = col * (0.75 + 0.35 * smoothstep(-0.8, 0.6, p.y)) + vec3(1.2) * exp(-dot(hp, hp) * 26.0);
		}
	} else if (shape < 2.5) {
		// confetti / paper scrap: crisp edge, a little shading across the tumbling chip
		a = 1.0 - smoothstep(0.85, 1.0, max(abs(p.x), abs(p.y)));
		col *= 0.88 + 0.12 * p.y;
	} else if (shape < 3.5) {
		// smoke / steam: a billowy, lit puff — shaded by the key, the room and any fire below
		float n = texture(uNoise, p * 0.22 + vMisc.y * 0.31).r;
		a = exp(-r2 * 2.4) * smoothstep(0.15, 0.75, n + 0.35 - r2 * 0.35) * (1.0 - smoothstep(0.75, 1.0, r2));
		vec3 nv = normalize(vec3(p + (n - 0.5) * 0.6, sqrt(max(0.0, 1.0 - r2)) + 0.25));
		vec3 nw = nv * mat3(uView);
		float key = dot(nw, uLightDir) * 0.5 + 0.5;
		vec3 keyTint = uLightCol / max(dot(uLightCol, vec3(0.333)), 1e-3);
		vec3 lit = mix(mix(uGround, uSky, nw.y * 0.5 + 0.5) / max(dot(uSky, vec3(0.333)), 0.02) * 0.45, keyTint * 1.2, key);
		if (uFireCol.a > 0.0) {
			vec3 d = uFirePos - vCenter;
			lit += uFireCol.rgb * (uFireCol.a * 1.5 * (0.6 - 0.4 * nw.y) / (1.0 + dot(d, d) * 5.0));
		}
		col *= lit;
	} else if (shape < 4.5) {
		// a loose thread: thin, curved, fluttering as it tumbles, its edge catching the light
		float bend = 0.32 * sin(p.y * 3.0 + vMisc.y * 2.0);
		float width = 0.5 * (1.0 - p.y * p.y * 0.7);
		float d = abs(p.x - bend);
		a = (1.0 - smoothstep(width * 0.45, width, d)) * (1.0 - smoothstep(0.7, 1.0, abs(p.y)));
		col *= 0.8 + 0.45 * (1.0 - smoothstep(0.0, width * 0.6, d));
	} else if (shape < 5.5) {
		// flame tongue: a teardrop licked sideways by scrolling noise; white-yellow at the
		// root, orange in the body, red where the tip curls away
		float y01 = clamp(p.y * 0.5 + 0.5, 0.0, 1.0);
		float n = texture(uNoise, vec2(p.x * 0.25 + vMisc.y * 0.13, p.y * 0.3 - uTime * 1.6)).r;
		float wob = (n - 0.5) * 0.55 * y01;
		float width = mix(0.85, 0.06, pow(y01, 0.85));
		float d = abs(p.x + wob) / max(width, 1e-3);
		a = (1.0 - smoothstep(0.5, 1.0, d)) * smoothstep(-1.0, -0.55, p.y) * (1.0 - smoothstep(0.72, 1.0, y01 + (n - 0.5) * 0.3));
		float core = (1.0 - smoothstep(0.0, 0.65, d)) * (1.0 - y01);
		col *= mix(vec3(0.85, 0.6, 0.5), vec3(1.15, 1.7, 2.4), core) * (1.0 - y01 * 0.35);
	} else if (shape < 6.5) {
		// blast: a hot core and an expanding shockwave ring
		float r = sqrt(r2);
		float k = (r - 0.78) * 10.0;
		a = (exp(-k * k) + exp(-r2 * 6.0) * 0.45) * (1.0 - smoothstep(0.92, 1.0, r));
	} else {
		// glint: a crisp four-point star off steel or a needle
		vec2 ap = abs(p);
		a = exp(-ap.x * 16.0) * exp(-ap.y * 2.4) + exp(-ap.y * 16.0) * exp(-ap.x * 2.4) + exp(-r2 * 14.0) * 0.9;
		vec2 dp = abs(vec2(p.x + p.y, p.x - p.y)) * 0.7071;
		a += 0.35 * (exp(-dp.x * 20.0) * exp(-dp.y * 5.0) + exp(-dp.y * 20.0) * exp(-dp.x * 5.0));
		a *= 1.0 - smoothstep(0.85, 1.0, r2);
	}
	a = clamp(a, 0.0, 1.0) * vColor.a;
	if (!(a >= 0.003)) discard;
	// premultiplied: additive particles add light, the rest composite over
	oCol = vec4(col * a, a * (1.0 - vMisc.z));
}`;

// ── post ────────────────────────────────────────────────────────
/** First bloom step: Karis-weighted 4-tap average (no fireflies) and a soft-knee threshold. */
export const BRIGHT_FS = `
precision mediump float;
in highp vec2 vUv;
uniform sampler2D uTex;
uniform highp vec2 uTexel;
uniform float uExposure;
out vec4 oCol;
vec3 tap(highp vec2 o, out float w) {
	vec3 c = texture(uTex, vUv + uTexel * o).rgb * uExposure;
	w = 1.0 / (1.0 + max(c.r, max(c.g, c.b)));
	return c * w;
}
void main() {
	float w0, w1, w2, w3;
	vec3 c = tap(vec2(-1.0, -1.0), w0) + tap(vec2(1.0, -1.0), w1) + tap(vec2(-1.0, 1.0), w2) + tap(vec2(1.0, 1.0), w3);
	c /= max(w0 + w1 + w2 + w3, 1e-4);
	float l = max(c.r, max(c.g, c.b));
	// soft knee: lit cloth stays crisp, only flame, sparks and hard glints bloom
	float k = clamp((l - 1.35) / 1.5, 0.0, 1.0);
	oCol = vec4(min(c * k * k, vec3(8.0)), 1.0);
}`;

export const DOWN_FS = `
precision mediump float;
in highp vec2 vUv;
uniform sampler2D uTex;
uniform highp vec2 uTexel;
out vec4 oCol;
void main() {
	vec3 c = texture(uTex, vUv).rgb * 4.0;
	c += texture(uTex, vUv + uTexel * vec2(-1.0, -1.0)).rgb + texture(uTex, vUv + uTexel * vec2(1.0, -1.0)).rgb;
	c += texture(uTex, vUv + uTexel * vec2(-1.0, 1.0)).rgb + texture(uTex, vUv + uTexel * vec2(1.0, 1.0)).rgb;
	oCol = vec4(c * 0.125, 1.0);
}`;

/** 9-tap tent upsample: no hollow ring around sparks and embers. */
export const UP_FS = `
precision mediump float;
in highp vec2 vUv;
uniform sampler2D uTex;
uniform highp vec2 uTexel;
out vec4 oCol;
void main() {
	vec3 c = texture(uTex, vUv).rgb * 4.0;
	c += (texture(uTex, vUv + uTexel * vec2(-1.0, 0.0)).rgb + texture(uTex, vUv + uTexel * vec2(1.0, 0.0)).rgb
	    + texture(uTex, vUv + uTexel * vec2(0.0, -1.0)).rgb + texture(uTex, vUv + uTexel * vec2(0.0, 1.0)).rgb) * 2.0;
	c += texture(uTex, vUv + uTexel * vec2(-1.0, -1.0)).rgb + texture(uTex, vUv + uTexel * vec2(1.0, -1.0)).rgb
	   + texture(uTex, vUv + uTexel * vec2(-1.0, 1.0)).rgb + texture(uTex, vUv + uTexel * vec2(1.0, 1.0)).rgb;
	oCol = vec4(c * 0.0625, 1.0);
}`;

/**
 * Grade to the screen: exposure, bloom, an optional blast shockwave, vignette, AgX filmic
 * tonemapping (saturated reds and oranges roll off to warm white instead of skewing to neon
 * yellow), film grain and triangular dither.
 */
export const COMPOSITE_FS = `
precision mediump float;
in highp vec2 vUv;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform highp vec2 uShake;
uniform bool uValley;
uniform vec4 uGrade;   // exposure, bloom, vignette, grain
uniform vec3 uTint;
uniform float uFade;   // 1 → black
uniform highp float uTime;
uniform float uHasBloom;
uniform highp vec4 uBlast; // screen uv of a detonation, ring radius, strength (0 = none)
uniform highp float uAspect;
out vec4 oCol;
// AgX (Sobotka), minimal fit: inset → log2 → sigmoid → outset
vec3 agx(vec3 v) {
	const mat3 inset = mat3(
		0.842479062253094, 0.0423282422610123, 0.0423756549057051,
		0.0784335999999992, 0.878468636469772, 0.0784336,
		0.0792237451477643, 0.0791661274605434, 0.879142973793104);
	const mat3 outset = mat3(
		1.19687900512017, -0.0528968517574562, -0.0529716355144438,
		-0.0980208811401368, 1.15190312990417, -0.0980434501171241,
		-0.0990297440797205, -0.0989611768448433, 1.15107367264116);
	const float lo = -12.47393;
	const float hi = 4.026069;
	v = inset * v;
	v = clamp(log2(max(v, vec3(1e-4))), lo, hi);
	v = (v - lo) / (hi - lo);
	vec3 v2 = v * v;
	vec3 v4 = v2 * v2;
	v = 15.5 * v4 * v2 - 40.14 * v4 * v + 31.96 * v4 - 6.868 * v2 * v + 0.4298 * v2 + 0.1191 * v - 0.00232;
	// look: a touch of punch and saturation so the grade keeps its contrast
	v = pow(max(v, vec3(0.0)), vec3(1.3));
	float luma = dot(v, vec3(0.2126, 0.7152, 0.0722));
	v = luma + 1.25 * (v - luma);
	return clamp(outset * v, 0.0, 1.0);
}
float h21(highp vec2 p) {
	highp vec3 p3 = fract(vec3(p.xyx) * 0.1031);
	p3 += dot(p3, p3.yzx + 33.33);
	return fract((p3.x + p3.y) * p3.z);
}
float ign(highp vec2 p) {
	return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}
void main() {
	// a hit zooms in a hair so the shake never shows the frame edge
	float z = 1.0 - length(uShake) * 1.5;
	highp vec2 uv = (vUv - 0.5) * z + 0.5 + uShake;
	float split = 0.0;
	highp vec2 dir = vec2(0.0);
	if (uBlast.w > 0.0) {
		// the blast front bends the picture as it passes, with a sliver of colour fringing
		highp vec2 d = (uv - uBlast.xy) * vec2(uAspect, 1.0);
		float r = length(d);
		float k = (r - uBlast.z) * 16.0;
		float ring = exp(-k * k) * uBlast.w;
		dir = d / max(r, 1e-4) * vec2(1.0 / uAspect, 1.0);
		uv -= dir * ring * 0.014;
		split = ring * 0.004;
	}
	vec3 col = texture(uScene, uv).rgb;
	if (split > 0.0005) {
		col.r = texture(uScene, uv + dir * split).r;
		col.b = texture(uScene, uv - dir * split).b;
	}
	col *= uGrade.x;
	if (uHasBloom > 0.5) col += texture(uBloom, uv).rgb * uGrade.y;
	col *= uTint;
	vec2 q = vUv - 0.5;
	col *= 1.0 - uGrade.z * smoothstep(0.25, 1.05, dot(q, q) * 2.4);
	col = uValley ? pow(max(1.0-exp(-1.4*col),vec3(0.0)),vec3(1.0/2.2)) : agx(col * 2.0);
	col += (h21(vUv * 1400.0 + fract(uTime) * 91.0) - 0.5) * uGrade.w;
	// triangular dither of one 8-bit step hides banding in dark gradients
	float t = fract(uTime * 7.31);
	col += (ign(gl_FragCoord.xy + t * 113.0) + ign(gl_FragCoord.xy + 57.0 + t * 71.0) - 1.0) / 255.0;
	col *= 1.0 - uFade;
	oCol = vec4(col, 1.0);
}`;

/** Plain copy, used to blit and to rasterise cloth coverage for "reveal" objectives. */
export const COPY_FS = `
in vec2 vUv;
uniform sampler2D uTex;
out vec4 oCol;
void main() { oCol = texture(uTex, vUv); }`;

/**
 * The shared 256² tiling noise texture, baked on the GPU in one draw: four independent
 * channels of five-octave value noise (periods 4 → 64), contrast-stretched to the full range.
 */
export const NOISE_BAKE_FS = `
${NOISE}
layout(location = 0) out vec4 oA;
float lat(vec2 i, float s) {
	return hash21(i + vec2(s * 37.0 + 11.0, s * 91.0 + 5.0));
}
float tn(vec2 p, float per, float s) {
	vec2 i = floor(p), f = fract(p);
	f = f * f * (3.0 - 2.0 * f);
	vec2 i1 = mod(i + 1.0, per);
	i = mod(i, per);
	return mix(mix(lat(i, s), lat(vec2(i1.x, i.y), s), f.x),
	           mix(lat(vec2(i.x, i1.y), s), lat(i1, s), f.x), f.y);
}
float chan(vec2 uv, float s) {
	float v = 0.0, amp = 0.5, tot = 0.0, per = 4.0;
	for (int i = 0; i < 5; i++) {
		v += amp * tn(uv * per, per, s + float(i) * 7.0);
		tot += amp;
		amp *= 0.55;
		per *= 2.0;
	}
	return clamp((v / tot - 0.5) * 1.9 + 0.5, 0.0, 1.0);
}
void main() {
	vec2 uv = gl_FragCoord.xy / 256.0;
	oA = vec4(chan(uv, 1.0), chan(uv, 2.0), chan(uv, 3.0), chan(uv, 4.0));
}`;

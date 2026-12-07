/** GLSL shared by several programs. */

export const NOISE = `
float hash21(vec2 p) {
	vec3 p3 = fract(vec3(p.xyx) * 0.1031);
	p3 += dot(p3, p3.yzx + 33.33);
	return fract((p3.x + p3.y) * p3.z);
}
vec2 hash22(vec2 p) {
	vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
	p3 += dot(p3, p3.yzx + 33.33);
	return fract((p3.xx + p3.yz) * p3.zy);
}
float vnoise(vec2 p) {
	vec2 i = floor(p), f = fract(p);
	f = f * f * (3.0 - 2.0 * f);
	return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
	           mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) {
	float a = 0.5, s = 0.0;
	for (int i = 0; i < 5; i++) {
		s += a * vnoise(p);
		p = p * 2.03 + vec2(17.1, 9.2);
		a *= 0.5;
	}
	return s;
}
// value noise that repeats every "per" cells on each axis (per must be whole numbers)
float tnoise2(vec2 p, vec2 per) {
	vec2 i = floor(p), f = fract(p);
	f = f * f * (3.0 - 2.0 * f);
	vec2 i1 = mod(i + 1.0, per);
	i = mod(i, per);
	return mix(mix(hash21(i), hash21(vec2(i1.x, i.y)), f.x),
	           mix(hash21(vec2(i.x, i1.y)), hash21(i1), f.x), f.y);
}
float tnoise(vec2 p, float per) {
	return tnoise2(p, vec2(per));
}
`;

/**
 * Shadow-map lookups. Every tap is a 2×2 hardware compare; the taps lie on a Vogel (golden
 * angle) disk rotated per pixel by interleaved gradient noise, so a handful of taps gives a
 * smooth penumbra with no ghost rings or stair steps. Expects uShadow / uShadowTexel /
 * uShadowTaps (4 · 6 · 8 by quality).
 */
export const SHADOW = `
uniform highp sampler2DShadow uShadow;
uniform float uShadowTexel;
uniform int uShadowTaps;
// rotation by the golden angle (2.39996 rad)
const mat2 GOLDEN = mat2(-0.7373688, 0.6754903, -0.6754903, -0.7373688);
float shadowIgn(vec2 p) {
	return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}
vec2 shadowSpin() {
	float a = shadowIgn(gl_FragCoord.xy) * 6.2831853;
	return vec2(cos(a), sin(a));
}
bool shadowProj(vec4 sc, out vec3 p) {
	p = sc.xyz / sc.w * 0.5 + 0.5;
	return p.x >= 0.0 && p.x <= 1.0 && p.y >= 0.0 && p.y <= 1.0 && p.z <= 1.0;
}
float shadowPCF(vec3 p, float rTexels, vec2 dir) {
	int n = clamp(uShadowTaps, 1, 8);
	float inv = 1.0 / float(n);
	float r = rTexels * uShadowTexel;
	float sum = 0.0;
	for (int i = 0; i < 8; i++) {
		if (i >= n) break;
		sum += textureLod(uShadow, vec3(p.xy + dir * (sqrt((float(i) + 0.5) * inv) * r), p.z), 0.0);
		dir = GOLDEN * dir;
	}
	return sum * inv;
}
float shadowAt(vec4 sc, float radius, float bias) {
	vec3 p;
	if (!shadowProj(sc, p)) return 1.0;
	p.z -= bias;
	return shadowPCF(p, radius, shadowSpin());
}
`;

/** Scene lighting uniforms shared by cloth and props. */
export const LIGHTS = `
uniform vec3 uCam;
uniform vec3 uLightDir;   // toward the key light
uniform vec3 uLightCol;
uniform vec3 uSky;
uniform vec3 uGround;
uniform vec3 uRimDir;
uniform vec3 uRimCol;
uniform vec4 uSpot;       // xyz position, w > 0 when the key is a spotlight
uniform vec4 uSpotAim;    // xyz direction it points, w = cos(outer cone)
uniform vec3 uFirePos;
uniform vec4 uFireCol;    // rgb, a = intensity
vec3 keyDir(vec3 P, out float cone) {
	cone = 1.0;
	if (uSpot.w > 0.5) {
		vec3 L = normalize(uSpot.xyz - P);
		float c = dot(-L, uSpotAim.xyz);
		cone = smoothstep(uSpotAim.w, mix(uSpotAim.w, 1.0, 0.45), c);
		return L;
	}
	return uLightDir;
}
vec3 fireLight(vec3 P, vec3 N) {
	if (uFireCol.a <= 0.0) return vec3(0.0);
	vec3 d = uFirePos - P;
	float d2 = dot(d, d);
	float nl = dot(N, d) * inversesqrt(d2 + 1e-5);
	return uFireCol.rgb * uFireCol.a * (0.35 + 0.65 * clamp(nl, 0.0, 1.0)) / (1.0 + d2 * 5.0);
}
// Analytic room reflection: the sky/ground gradient blurred by roughness, plus the key and
// the back light seen as soft area lights (softbox, window, follow-spot) in the reflection.
vec3 envRefl(vec3 R, float rough, vec3 L) {
	float r2 = rough * rough;
	vec3 c = mix(uGround, uSky, smoothstep(-0.45 - r2, 0.6 + r2 * 0.5, R.y)) * 1.25;
	float e = exp2(mix(8.0, 1.0, rough));
	float k = (e + 2.0) * 0.0398;
	c += uLightCol * (pow(max(dot(R, L), 0.0), e) * k * 0.35);
	c += uRimCol * (pow(max(dot(R, uRimDir), 0.0), e) * k * 0.3);
	return c;
}
`;

/** Microfacet and cloth BRDF pieces shared by the cloth and prop shaders. */
export const BRDF = `
const float PI = 3.14159265;
float D_GGX(float ndh, float a) {
	float a2 = a * a;
	float d = ndh * ndh * (a2 - 1.0) + 1.0;
	return a2 / (PI * d * d);
}
// Hammon's fit of height-correlated Smith visibility
float V_Smith(float ndv, float ndl, float a) {
	return 0.5 / max(mix(2.0 * ndl * ndv, ndl + ndv, a), 1e-4);
}
// Estevez & Kulla "Charlie" sheen distribution (sin² floor keeps fp16 GPUs safe)
float D_Charlie(float rough, float ndh) {
	float invR = 1.0 / max(rough, 0.07);
	float sin2h = max(1.0 - ndh * ndh, 0.0078125);
	return (2.0 + invR) * pow(sin2h, invR * 0.5) / (2.0 * PI);
}
// Neubelt & Pettineo cloth visibility
float V_Neubelt(float ndv, float ndl) {
	return 1.0 / max(4.0 * (ndl + ndv - ndl * ndv), 1e-4);
}
// directional albedo of the sheen lobe, used to take its energy out of the diffuse
float E_Sheen(float ndv, float rough) {
	float c = 1.0 - ndv;
	return clamp((0.15 + 0.55 * rough) * c * c + 0.12 * rough, 0.0, 0.95);
}
vec3 fresnelRough(float ndv, vec3 F0, float rough) {
	return F0 + (max(vec3(1.0 - rough), F0) - F0) * pow(max(1.0 - ndv, 0.0), 5.0);
}
// Jimenez et al. multi-bounce occlusion: bright, saturated surfaces keep their colour in creases
vec3 multiBounce(float ao, vec3 albedo) {
	vec3 a = 2.0404 * albedo - 0.3324;
	vec3 b = -4.7951 * albedo + 0.6417;
	vec3 c = 2.7552 * albedo + 0.6903;
	return max(vec3(ao), ((ao * a + b) * ao + c) * ao);
}
`;

import { BRDF, LIGHTS, NOISE, SHADOW } from "./common";

export const CLOTH_ATTRIBS = ["aPos", "aNrm", "aUv", "aAux", "aAux2"];

export const CLOTH_VS = `
in vec3 aPos;
in vec3 aNrm;
in vec2 aUv;
in vec4 aAux;   // burn, wet, fray, heat
in vec4 aAux2;  // seam, clean cut, strain, fold occlusion
uniform mat4 uVP;
out vec3 vPos;
out vec3 vNrm;
out vec2 vUv;
out vec4 vAux;
out vec4 vAux2;
void main() {
	vPos = aPos;
	vNrm = aNrm;
	vUv = aUv;
	vAux = aAux;
	vAux2 = aAux2;
	gl_Position = uVP * vec4(aPos, 1.0);
}`;

/**
 * What is left of the cloth at this fragment: shared by the colour and shadow passes.
 * Every derivative is taken before any per-fragment branch.
 */
const DISSOLVE = `
uniform sampler2D uWeave;
uniform sampler2D uNoise;
uniform vec2 uSize;       // cloth size in metres
uniform float uTile;      // weave repeats per metre
uniform vec4 uWeaveInfo;  // weave kind, yarns per weave tile, 1 = ring-mail cutout, edge style
// edge styles: 0 woven · 1 paper · 2 leather · 3 latex · 4 ring mail

// returns coverage 0..1; outputs the burn-front value, the weave sample and its coordinates
float coverage(vec2 uv, vec4 aux, vec4 aux2, out float b, out vec4 wv, out vec2 wuv, out vec2 m) {
	m = uv * uSize;
	wuv = m * uTile;
	wv = texture(uWeave, wuv);
	vec2 gx = dFdx(m), gy = dFdy(m);
	vec2 tc = wuv * uWeaveInfo.y;
	vec2 tcw = max(fwidth(tc), vec2(1e-4));
	float bw = clamp(fwidth(aux.x) * 2.0 + 0.008, 0.008, 0.04);
	float cov = 1.0;
	if (uWeaveInfo.z > 0.5) {
		// ring silhouettes: sharpened to one pixel up close, the filtered average far away
		float texels = max(length(dFdx(wuv)), length(dFdy(wuv))) * 512.0;
		float sharp = clamp((wv.a - 0.5) / max(fwidth(wv.a), 0.02) + 0.5, 0.0, 1.0);
		cov = mix(sharp, smoothstep(0.3, 0.62, wv.a), smoothstep(1.5, 4.0, texels));
	}
	// fire eats an irregular edge: noise decides which fibres go first
	b = aux.x;
	if (aux.x > 0.002) {
		float n = textureGrad(uNoise, m * 2.3, gx * 2.3, gy * 2.3).r * 0.62
		        + textureGrad(uNoise, m * 9.0, gx * 9.0, gy * 9.0).g * 0.38;
		b = aux.x + (n - 0.5) * 0.55 * smoothstep(0.0, 0.25, aux.x);
		cov *= 1.0 - smoothstep(0.88 - bw, 0.88 + bw, b);
	}
	// torn edges: a clean scissor or blade cut never frays
	float t = clamp((aux.z * (1.0 - 0.92 * aux2.y) - 0.7) / 0.3, 0.0, 1.0);
	if (t > 0.0) {
		int es = int(uWeaveInfo.w + 0.5);
		if (es == 0 && uWeaveInfo.y > 0.5) {
			// woven: the cross yarns slip out first, leaving a fringe of individual warp and
			// weft yarns, each letting go at its own distance from the edge. Even a sliver that
			// is torn on every side keeps a third of its yarns, so thin strips never vanish.
			vec2 cell = floor(tc);
			vec2 f = abs(fract(tc) - 0.5);
			float reachW = hash21(vec2(cell.x, 11.0)) * 0.75 + 0.25 * hash21(vec2(cell.x, floor(tc.y * 0.125)));
			float reachF = hash21(vec2(17.0, cell.y)) * 0.75 + 0.25 * hash21(vec2(floor(tc.x * 0.125), cell.y));
			float onW = 1.0 - smoothstep(0.3 - tcw.x, 0.3 + tcw.x, f.x);
			float onF = 1.0 - smoothstep(0.3 - tcw.y, 0.3 + tcw.y, f.y);
			float keep = max(onW * smoothstep(t - 0.1, t + 0.1, reachW * 1.5),
			                 onF * smoothstep(t - 0.1, t + 0.1, reachF * 1.5));
			float body = 1.0 - smoothstep(0.05, 0.35, t);
			// yarns finer than a pixel fade to their average instead of shimmering
			float fine = smoothstep(0.35, 0.9, max(tcw.x, tcw.y));
			cov *= mix(max(body, keep), max(body, 1.0 - t * 0.58), fine);
		} else if (es == 4) {
			// ring mail sheds whole rings, never half a ring
			vec2 cell = floor(wuv * vec2(6.0, 12.0));
			float lim = 0.38 + 0.72 * hash21(cell + 3.0);
			cov *= 1.0 - smoothstep(lim - 0.05, lim + 0.05, t);
		} else if (es != 3) {
			// paper and leather: a fibrous, deckled break (latex snaps clean)
			float k = es == 1 ? 160.0 : 70.0;
			float n = vnoise(m * k) * 0.55 + vnoise(m * k * 0.27 + 7.0) * 0.45;
			float lim = 0.4 + 0.75 * n;
			cov *= 1.0 - smoothstep(lim - 0.06, lim + 0.06, t);
		}
	}
	return cov;
}
`;

export const CLOTH_FS = `
${NOISE}
${LIGHTS}
${BRDF}
${SHADOW}
${DISSOLVE}
in vec3 vPos;
in vec3 vNrm;
in vec2 vUv;
in vec4 vAux;
in vec4 vAux2;
uniform mat4 uLightVP;
uniform sampler2D uPrint;
uniform vec3 uWarp;
uniform vec3 uWeft;
uniform vec4 uMat;    // rough, spec, sheen, aniso
uniform vec4 uMat2;   // trans, metal, bump, wrinkle
uniform vec4 uMat3;   // sheen roughness, hem width (m), gold mending thread, bounce fill
uniform vec3 uSheenTint;
uniform vec3 uThread;
uniform float uA2C;
uniform float uTime;
out vec4 oCol;

// height of a folded, stitched hem across its width (1 = one extra layer of cloth)
float hemH(float d, float w) {
	float layer = 1.0 - smoothstep(w - 0.0025, w + 0.0025, d);
	float roll = 1.0 - smoothstep(0.0, 0.006, d);
	float s = (d - w * 0.78) / 0.0012;
	return layer + roll * 0.6 - exp(-s * s) * 0.5;
}

void main() {
	float b;
	vec4 wv;
	vec2 wuv;
	vec2 m;
	float cov = coverage(vUv, vAux, vAux2, b, wv, wuv, m);

	// derivatives first: everything below may branch per fragment; defer discard until
	// after implicit-derivative texture/dFdx calls so 2×2 helper pixels stay valid
	vec3 dp1 = dFdx(vPos), dp2 = dFdy(vPos);
	vec2 dm1 = dFdx(m), dm2 = dFdy(m);
	float stitchW = max(fwidth(m.x + m.y) / 0.007, 1e-3);
	bool kill = cov < (uA2C > 0.5 ? 0.02 : 0.5);

	bool front = gl_FrontFacing;
	vec3 V = normalize(uCam - vPos);
	// face normal from the screen derivatives: always toward the viewer
	vec3 Nf = cross(dp1, dp2);
	float nf2 = dot(Nf, Nf);
	Nf = nf2 > 1e-30 ? Nf * inversesqrt(nf2) : V;
	// vertex normal, with the face normal standing in where a split or fold left it degenerate
	float nl2 = dot(vNrm, vNrm);
	vec3 Ng = nl2 > 1e-8 ? vNrm * inversesqrt(nl2) : (front ? Nf : -Nf);
	if (!front) Ng = -Ng;
	// a smoothed normal can tip past the silhouette of a tight fold: keep it facing us
	float gv = dot(Ng, V);
	if (gv < 0.05) Ng = normalize(Ng + V * (0.05 - gv));

	// tangent frame from the metric (not normalised) uv, so non-square cloth keeps unit axes:
	// T runs along u (the weft), B along v (the warp) on either face
	vec3 dp2p = cross(dp2, Ng), dp1p = cross(Ng, dp1);
	vec3 T = dp2p * dm1.x + dp1p * dm2.x;
	vec3 B = dp2p * dm1.y + dp1p * dm2.y;
	T *= inversesqrt(max(dot(T, T), 1e-30));
	B *= inversesqrt(max(dot(B, B), 1e-30));

	float kind = uWeaveInfo.x;
	bool isTwill = abs(kind - 1.0) < 0.5;
	bool isSatin = abs(kind - 2.0) < 0.5;
	bool isVelvet = abs(kind - 3.0) < 0.5;
	bool isLeather = abs(kind - 4.0) < 0.5;
	bool isPaper = abs(kind - 6.0) < 0.5;
	bool isMail = uWeaveInfo.z > 0.5;
	float metal = uMat2.y;
	float heat = vAux.w;

	// ── surface relief ──
	float bump = uMat2.z * (!front && isLeather ? 0.45 : 1.0);
	vec2 nm = (wv.rg - 0.5) * 2.0 * bump;
	vec4 wr = texture(uNoise, m * 1.7);
	vec4 wr2 = texture(uNoise, m * 5.3 + 0.37);
	nm += ((wr.rg - 0.5) * 0.64 + (wr2.ba - 0.5) * 0.36) * uMat2.w;

	// Bundles of yarn show up after the individual fibres have dropped
	// below a pixel. Filter each direction separately on foreshortened folds.
	float textile = 1.0 - step(0.5, uWeaveInfo.w);
	vec2 pitch = vec2(isTwill ? 128.0 : 111.0, 97.0);
	vec2 filtered = 1.0 - smoothstep(vec2(0.22),vec2(0.62),pitch*(abs(dm1)+abs(dm2)));
	vec2 loom = m*pitch + 0.19*(wr.rg-0.5);
	if(isTwill) loom.y += loom.x*0.65;
	vec2 rib = cos(6.2831853*loom)*filtered;
	float yarn = textile * (isSatin ? 0.25 : isVelvet ? 0.14 : 1.0);
	nm += sin(6.2831853*loom)*filtered*(0.064*yarn);

	// Smaller gathers running into a crease, smoothed out as tension rises.
	float relaxed = textile*(1.0-smoothstep(0.18,0.8,vAux2.z));
	float phase = m.x*39.0 + 2.4*sin(m.y*5.7+m.x*6.2) + 1.7*wr.r;
	float biasFold = sin(phase)*0.072 + sin(phase*1.9+wr.g)*0.035;
	nm += relaxed * vec2(biasFold, biasFold*0.29 + 0.026*sin(m.y*61.0+phase*0.4));

	// water wicks unevenly along the yarns and pools in the valleys between them
	float wetMask = 0.0, film = 0.0, tide = 0.0;
	if (vAux.y > 0.004) {
		float wick = (wr.r - 0.5) * 0.26 + (wr2.g - 0.5) * 0.12 + (0.5 - wv.b) * 0.14;
		float wf = vAux.y + wick * smoothstep(0.0, 0.25, vAux.y);
		float soak = 1.0 - metal;
		wetMask = smoothstep(0.08, 0.42, wf) * soak;
		tide = smoothstep(0.04, 0.16, wf) * (1.0 - smoothstep(0.16, 0.36, wf)) * soak;
		film = smoothstep(0.5, 0.92, wf) * soak;
		nm *= 1.0 - 0.42 * film;
	}

	// folded hem along the original borders: a raised double layer, stitched down
	float hemW = uMat3.y;
	float hemT = 0.0;
	float hemCrease = 0.0;
	if (hemW > 0.0) {
		float bd = m.x;
		vec2 dir = vec2(1.0, 0.0);
		if (uSize.x - m.x < bd) { bd = uSize.x - m.x; dir = vec2(-1.0, 0.0); }
		if (m.y < bd) { bd = m.y; dir = vec2(0.0, 1.0); }
		if (uSize.y - m.y < bd) { bd = uSize.y - m.y; dir = vec2(0.0, -1.0); }
		if (bd < hemW + 0.006) {
			hemT = 1.0 - smoothstep(hemW - 0.0015, hemW + 0.0015, bd);
			float slope = (hemH(bd + 0.0008, hemW) - hemH(bd - 0.0008, hemW)) / 0.0016;
			nm -= dir * slope * 0.0007;
			float c1 = (bd - hemW) / 0.002;
			float c2 = (bd - hemW * 0.78) / 0.0012;
			hemCrease = exp(-c1 * c1) * 0.6 + exp(-c2 * c2) * 0.4;
		}
	}

	// visible mending: crisp cross-stitches, a fixed 7 mm across every fabric
	float seam = smoothstep(0.5, 0.92, vAux2.x);
	float stitch = 0.0;
	if (seam > 0.001) {
		vec2 q = m / 0.007;
		vec2 f = fract(q) - 0.5;
		float arm = min(abs(f.x - f.y), abs(f.x + f.y)) * 0.7071;
		float inside = 1.0 - smoothstep(0.36, 0.44, max(abs(f.x), abs(f.y)));
		stitch = (1.0 - smoothstep(0.075 - stitchW, 0.075 + stitchW, arm)) * inside * seam;
		nm *= 1.0 - stitch * 0.6;
	}

	// scorch blisters around the char line
	float charK = smoothstep(0.3, 0.7, b);
	nm += (wr2.rg - 0.5) * 1.4 * charK;

	vec3 N = normalize(Ng + T * nm.x + B * nm.y);
	vec3 tOrtho = T - N * dot(T, N);
	vec3 Ta = dot(tOrtho, tOrtho) > 1e-12
		? normalize(tOrtho)
		: normalize(cross(N, abs(N.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
	vec3 Ba = cross(N, Ta);

	// ── material ──
	float mask = isMail ? 0.5 : wv.a;
	vec4 pr = texture(uPrint, vUv);
	vec3 albedo = mix(uWeft, uWarp, mask) * pr.rgb;
	float rough = uMat.x;
	float specK = uMat.y;
	float sheenK = uMat.z;
	float aniso = uMat.w;
	float sheenR = uMat3.x;
	if (!front) {
		// the reverse: the under-yarns face out, and thin cloth lets the print bleed through
		float bleed = clamp(uMat2.x * 1.35, 0.08, 0.9);
		albedo = mix(uWeft, uWarp, 1.0 - mask) * mix(vec3(1.0), pr.rgb, bleed);
		if (isTwill) rough = min(1.0, rough + 0.08);
		else if (isLeather) {
			// raw suede: a warm, matte, napped flesh side
			albedo *= vec3(1.15, 1.05, 0.92);
			albedo = mix(albedo, vec3(dot(albedo, vec3(0.333))), 0.25);
			rough = 0.96;
			specK *= 0.12;
			sheenK = max(sheenK, 0.65);
			sheenR = 0.75;
		} else if (isVelvet) {
			// the woven ground behind the pile
			sheenK *= 0.18;
			albedo *= 0.85;
		} else if (isSatin) {
			// crêpe back
			rough = min(1.0, rough + 0.25);
			aniso *= 0.35;
			specK *= 0.5;
		}
	} else if (isLeather) {
		// glossy pebble crowns, matte creases
		rough *= mix(1.22, 0.85, wv.b);
	}
	if (!isLeather && !isMail) rough = clamp(rough + (0.5 - wv.b) * 0.18, 0.05, 1.0);
	// slubs and uneven dye
	albedo *= (0.93 + 0.14 * wr.b) * (1.0 + yarn*(0.065*rib.x + 0.048*rib.y + 0.045*rib.x*rib.y));

	// occlusion between the yarns, and in the macro folds (the front face's valleys)
	float occ = (0.55 + 0.45 * wv.b) * (front ? 1.0 - vAux2.w * 0.62 : 1.0);
	occ *= 1.0 - hemCrease * 0.3;

	// tension: yarn crowns whiten and the weave opens just before a thread gives
	float st = smoothstep(0.3, 0.98, vAux2.z) * (1.0 - charK);
	float strainOpen = 0.0;
	if (st > 0.001) {
		float craze = st * st * (0.6 + 0.4 * wv.b);
		vec3 pale = metal > 0.5 ? albedo * 1.12 : mix(albedo, max(uThread * 1.12, vec3(0.6)), 0.5);
		albedo = mix(albedo, pale, craze * 0.38);
		sheenK += st * st * 0.25;
		rough = max(0.08, rough - st * 0.1);
		strainOpen = st * st;
	}

	// torn edges: loose fibres catch the light; paper shows white pulp, leather its tan core.
	// A clean cut leaves a crisp, faintly brighter lip instead.
	float cut = vAux2.y;
	float frayE = smoothstep(0.35, 0.75, vAux.z) * (1.0 - cut);
	vec3 frayCol = isPaper ? vec3(0.95, 0.93, 0.88) : (isLeather ? vec3(0.42, 0.26, 0.14) : uThread * 1.1);
	albedo = mix(albedo, frayCol, frayE * (isPaper ? 0.6 : 0.45));
	sheenK += frayE * 0.4 * (1.0 - metal);
	float lip = smoothstep(0.85, 1.0, cut);
	albedo = mix(albedo, mix(albedo, uThread, 0.5), lip * 0.22);

	// mending thread: contrasting cotton, or gold where the dojo mends in kintsugi
	float mtl = metal;
	if (stitch > 0.0) {
		float lum = dot(albedo, vec3(0.3, 0.59, 0.11));
		vec3 sc = lum > 0.18 ? uThread * 0.22 : max(uThread * 1.4, vec3(0.55, 0.5, 0.42));
		sc = mix(sc, vec3(1.0, 0.71, 0.29), uMat3.z);
		albedo = mix(albedo, sc, stitch * 0.92);
		rough = mix(rough, mix(0.45, 0.3, uMat3.z), stitch);
		specK = mix(specK, 0.6, stitch);
		mtl = max(mtl, stitch * uMat3.z);
		occ *= 1.0 - 0.25 * seam * (1.0 - stitch);
	}

	// water darkens (and deepens) the dye, flattens the nap and leaves a glossy film
	if (wetMask > 0.0) {
		vec3 wetAlb = pow(max(albedo, vec3(1e-4)), vec3(1.0 + 0.5 * wetMask)) * mix(1.0, 0.6, wetMask);
		albedo = mix(albedo, wetAlb, wetMask) * (1.0 - tide * 0.12);
		rough = mix(rough, max(0.1, rough * 0.4), wetMask);
		sheenK *= 1.0 - wetMask * 0.78;
	}

	// heat → scorch → char; a pale ash lip once the fire has gone out
	float live = smoothstep(0.05, 0.6, heat) * (1.0 - wetMask);
	float toast = smoothstep(0.25, 0.95, heat) * (1.0 - metal) * (1.0 - wetMask);
	albedo = mix(albedo, albedo * vec3(0.62, 0.45, 0.3), toast * 0.4);
	float scorch = smoothstep(0.02, 0.4, b);
	albedo = mix(albedo, albedo * vec3(0.45, 0.3, 0.2), scorch * 0.8);
	albedo = mix(albedo, vec3(0.012, 0.01, 0.009), charK);
	float ash = smoothstep(0.8, 0.86, b) * (1.0 - live) * (1.0 - metal);
	albedo = mix(albedo, vec3(0.2, 0.19, 0.175), ash * 0.85);
	rough = mix(rough, 1.0, charK);
	specK *= 1.0 - charK;
	sheenK *= 1.0 - charK;
	aniso *= 1.0 - charK;

	// subpixel weave highlights soften instead of sparkling as the cloth moves
	float variance = max(dot(dFdx(N), dFdx(N)), dot(dFdy(N), dFdy(N)));
	if (kill) discard;
	rough = min(1.0, sqrt(rough * rough + min(0.3, variance * 0.4)));

	// ── lighting ──
	float ndv = clamp(dot(N, V), 1e-3, 1.0);
	// velvet pile drinks light head-on and glows along the fold crests
	if (isVelvet && front) albedo *= mix(0.62, 1.0, pow(1.0 - ndv, 1.4));
	float cone;
	vec3 L = keyDir(vPos, cone);
	float ndl = dot(N, L);
	float ndlP = max(ndl, 0.0);
	// shadow lookup pushed off the face toward the light, with a slope-scaled bias
	float ngl = dot(Ng, L);
	vec3 Ns = ngl >= 0.0 ? Ng : -Ng;
	vec4 sc4 = uLightVP * vec4(vPos + Ns * 0.006 + L * 0.002, 1.0);
	float sh = mix(shadowAt(sc4, 1.6, 0.001 + 0.0012 * (1.0 - abs(ngl))), 1.0, uMat3.w) * cone;

	vec3 dif = albedo * (1.0 - mtl);
	vec3 hemi = mix(uGround, uSky, N.y * 0.5 + 0.5);
	vec3 aoC = multiBounce(occ, albedo);
	float foldDirect = mix(1.0, front ? 1.0 - vAux2.w * 0.82 : 1.0, 0.58);

	// dyed fibres carry their own colour round the terminator
	float wrapK = 0.3 * (1.0 - mtl);
	vec3 hue = albedo / max(max(albedo.r, max(albedo.g, albedo.b)), 1e-4);
	vec3 wrapC = wrapK * mix(vec3(0.7), vec3(1.3), hue);
	vec3 diffC = clamp((vec3(ndl) + wrapC) / (1.0 + wrapC), 0.0, 1.0);

	// cloth sheen (Charlie + Neubelt), its energy taken from the diffuse
	vec3 sheenCol = sheenK * mix(uSheenTint, uSheenTint * sqrt(max(albedo, vec3(0.02))), 0.35);
	float eSh = E_Sheen(ndv, sheenR);
	float diffScale = 1.0 - min(max(sheenCol.r, max(sheenCol.g, sheenCol.b)) * eSh, 0.6);

	vec3 H = normalize(L + V);
	float ndh = max(dot(N, H), 0.0);
	float vdh = clamp(dot(V, H), 0.0, 1.0);
	float sheenD = D_Charlie(sheenR, ndh) * V_Neubelt(ndv, ndlP);

	// specular: anisotropic GGX along the yarns for satin, isotropic otherwise
	float a = max(rough * rough, 0.0025);
	float D;
	if (aniso > 0.01) {
		float dirA = clamp(aniso * mix(-0.65, 1.0, mask) * 0.8, -0.9, 0.9);
		float at = max(a * (1.0 + dirA), 0.004);
		float ab = max(a * (1.0 - dirA), 0.004);
		float tdh = dot(Ta, H) / at;
		float bdh = dot(Ba, H) / ab;
		float d = tdh * tdh + bdh * bdh + ndh * ndh;
		D = 1.0 / (PI * at * ab * d * d);
	} else {
		D = D_GGX(ndh, a);
	}
	vec3 F0 = mix(vec3(0.04), albedo, mtl);
	vec3 F = F0 + (1.0 - F0) * pow(1.0 - vdh, 5.0);
	// shot silk: warp and weft colours trade places along the ribbon highlight
	if (aniso > 0.01) F = mix(F, F * mix(uWarp, uWeft, clamp(abs(dot(Ba, H)) * 1.4, 0.0, 1.0)) * 2.2, aniso * 0.35);
	vec3 spec = F * (D * V_Smith(ndv, ndlP, a)) * specK;

	vec3 col = dif * diffScale * (uLightCol * diffC * (sh * foldDirect) + hemi * aoC);
	col += uLightCol * ((spec * 3.0 + sheenCol * sheenD) * (ndlP * sh * foldDirect));
	col += sheenCol * hemi * (eSh * aoC);
	// back light combing through the nap
	vec3 Hr = normalize(uRimDir + V);
	float ndlr = max(dot(N, uRimDir), 0.0);
	col += uRimCol * sheenCol * (D_Charlie(sheenR, max(dot(N, Hr), 0.0)) * V_Neubelt(ndv, ndlr) * ndlr * 0.85);
	float rim = pow(1.0 - ndv, 2.5) * clamp(dot(N, uRimDir) * 0.5 + 0.5, 0.0, 1.0);
	col += uRimCol * rim * (albedo * 0.45 + 0.02);

	// the room in reflection: latex, satin, wet cloth, mail, gold thread
	vec3 R = reflect(-V, N);
	col += fresnelRough(ndv, F0, rough) * envRefl(R, rough, L) * (specK * mix(0.6, 1.0, mtl) * occ);

	// a film of water: a tight clear-coat over everything
	if (film > 0.01) {
		vec3 Nc = normalize(mix(N, Ng, 0.6));
		float ndvc = clamp(dot(Nc, V), 1e-3, 1.0);
		float ndlc = max(dot(Nc, L), 0.0);
		float Fc = 0.02 + 0.98 * pow(1.0 - vdh, 5.0);
		col += uLightCol * (Fc * D_GGX(max(dot(Nc, H), 0.0), 0.04) * V_Smith(ndvc, ndlc, 0.04) * ndlc * sh * film * 3.0);
		col += envRefl(reflect(-V, Nc), 0.2, L) * (fresnelRough(ndvc, vec3(0.02), 0.2) * film);
	}

	// light through thin cloth: forward scattering toward the eye, plus diffuse back-wrap,
	// saturated by passing through the dye; more through yarn gaps, less through a hem
	float transK = clamp(uMat2.x * (1.0 + wetMask * 0.9) + strainOpen * 0.2 * min(uMat2.x * 4.0, 1.0), 0.0, 0.92) * (1.0 - charK);
	if (transK > 0.0) {
		vec3 transTint = mix(dif, dif * sqrt(max(albedo, vec3(0.01))) * 1.45, 0.65);
		float gap = mix(1.32, 0.72, wv.b) * mix(1.0, 0.55, hemT);
		float wrapL = clamp(-ngl * 0.75 + 0.25, 0.0, 1.0);
		float viewL = pow(clamp(dot(V, -normalize(L + Ng * 0.35)), 0.0, 1.0), 3.0) * 0.85;
		float wrapR = clamp(-dot(Ng, uRimDir) * 0.75 + 0.25, 0.0, 1.0);
		float viewR = pow(clamp(dot(V, -normalize(uRimDir + Ng * 0.3)), 0.0, 1.0), 2.5) * 0.9;
		vec3 through = uLightCol * ((wrapL * 0.55 + viewL) * sh * 0.9) + uRimCol * ((wrapR * 0.5 + viewR) * 0.6);
		if (uFireCol.a > 0.0) {
			vec3 fd = uFirePos - vPos;
			float fd2 = dot(fd, fd);
			float fBack = clamp(-dot(Ng, fd * inversesqrt(fd2 + 1e-5)) * 0.7 + 0.3, 0.0, 1.0);
			through += uFireCol.rgb * (uFireCol.a / (1.0 + fd2 * 5.0) * fBack * 1.1);
		}
		col += transTint * through * (gap * transK);
	}

	// fire nearby
	col += (dif + F0 * mtl) * fireLight(vPos, N);

	// embers: a filament at the burn front while it is hot — white-yellow, then orange,
	// then dull cherry as it cools. Cold or wet char is matte black.
	if (b > 0.25 && live > 0.001) {
		float flick = 0.6 + 0.55 * textureLod(uNoise, m * 5.0 - vec2(0.0, uTime * 1.6), 1.0).r;
		float front1 = smoothstep(0.5, 0.86, b) * (1.0 - smoothstep(0.86, 0.9, b));
		vec3 hot = mix(vec3(0.8, 0.08, 0.01), mix(vec3(2.4, 0.45, 0.05), vec3(5.5, 2.2, 0.35), smoothstep(0.6, 1.0, live)), smoothstep(0.0, 0.6, live));
		col += hot * (front1 * front1 * flick * 1.3 * live);
		float glow = smoothstep(0.25, 0.5, b) * (1.0 - smoothstep(0.5, 0.86, b));
		col += vec3(0.9, 0.12, 0.02) * (glow * 0.5 * flick * live);
	}
	// heated steel runs a blackbody ramp: cherry → orange → yellow-white
	if (metal > 0.5 && heat > 0.01) {
		float hg = heat * (1.0 - step(0.001, vAux.x));
		vec3 bb = mix(vec3(0.5, 0.02, 0.0), vec3(2.6, 0.5, 0.06), smoothstep(0.3, 0.7, hg));
		bb = mix(bb, vec3(4.0, 2.6, 1.2), smoothstep(0.75, 1.0, hg));
		col += bb * (smoothstep(0.2, 0.5, hg) * hg * 1.2 * (1.0 - wetMask));
	}

	oCol = vec4(col, uA2C > 0.5 ? cov : 1.0);
}`;

export const CLOTH_DEPTH_VS = `
in vec3 aPos;
in vec2 aUv;
in vec4 aAux;
in vec4 aAux2;
uniform mat4 uVP;
out vec2 vUv;
out vec4 vAux;
out vec4 vAux2;
void main() {
	vUv = aUv;
	vAux = aAux;
	vAux2 = aAux2;
	gl_Position = uVP * vec4(aPos, 1.0);
}`;

export const CLOTH_DEPTH_FS = `
${NOISE}
${DISSOLVE}
in vec2 vUv;
in vec4 vAux;
in vec4 vAux2;
void main() {
	float b;
	vec4 wv;
	vec2 wuv;
	vec2 m;
	if (coverage(vUv, vAux, vAux2, b, wv, wuv, m) < 0.5) discard;
}`;

/** Shadow pass for cloth that is still whole: no discard, so the GPU keeps early depth. */
export const CLOTH_DEPTH_OPAQUE_VS = `
in vec3 aPos;
uniform mat4 uVP;
void main() {
	gl_Position = uVP * vec4(aPos, 1.0);
}`;

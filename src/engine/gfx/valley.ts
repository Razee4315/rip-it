import { hash01 } from "../math";

/** A painted alpine lake. Recompose the view at each aspect ratio so both
 * shores frame the controls, even on phones. Baked once per viewport. */
export function paintValley(width: number, height: number) {
	const canvas = document.createElement("canvas");
	const scale = Math.min(1, 2048 / Math.max(width, height));
	canvas.width = Math.round(width * scale);
	canvas.height = Math.round(height * scale);
	const c = canvas.getContext("2d", { alpha: false });
	if (!c) return canvas;
	const w = (width / height) * 900;
	c.scale(canvas.width / w, canvas.height / 900);
	let seed = 482;
	const rand = () => hash01(++seed);
	const gradient = (y: number, end: number, ...colors: string[]) => {
		const g = c.createLinearGradient(0, y, 0, end);
		colors.forEach((col, i) => g.addColorStop(i / (colors.length - 1), col));
		return g;
	};
	const oval = (x: number, y: number, rx: number, ry: number) => {
		c.beginPath();
		c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
		c.fill();
	};
	c.fillStyle = gradient(0, 596, "#1979c5", "#48b9e5", "#9fe4ec", "#ffefb6");
	c.fillRect(0, 0, w, 900);
	const sx = w * 0.17;
	const glow = c.createRadialGradient(sx, 365, 38, sx, 365, 456);
	glow.addColorStop(0, "#fff9cce0");
	glow.addColorStop(0.38, "#ffeeb770");
	glow.addColorStop(1, "#fff6c000");
	c.fillStyle = glow;
	c.fillRect(0, 0, w, 600);
	c.fillStyle = "#fffde3";
	oval(sx, 365, 47, 47);
	// Long, sunlit banks of cumulus, with a cool shelf under each crown.
	const cloud = (x: number, y: number, r: number) => {
		c.save();
		c.translate(x, y);
		c.scale(r, r);
		const lobes = [
			[-147, 0, 88, 14],
			[-100, -14, 48, 31],
			[-57, -42, 52, 48],
			[0, -56, 65, 68],
			[53, -20, 50, 36],
			[102, -9, 42, 19],
			[145, 1, 72, 9],
		];
		for (const l of lobes) l[1] += rand() * 10;
		for (const layer of [0, 1]) {
			c.fillStyle =
				layer === 0
					? gradient(-90, 20, "#fffef1", "#fff9df", "#ffe3bc")
					: gradient(-60, 19, "#fff3da", "#ffe7ca", "#e9d6c9");
			for (const [a, b, rx, ry] of lobes)
				oval(a + layer * 9, b + layer * 12, rx, ry * (1 - layer * 0.22));
		}
		c.fillStyle = "#fff2d7";
		for (let i = 0; i < 10; i++)
			oval((rand() - 0.5) * 450, rand() * 28 + 10, rand() * 54 + 13, rand() * 4 + 1);
		c.restore();
	};
	cloud(-w * 0.018, 268, 1.12);
	cloud(w * 0.28, 326, 0.53);
	cloud(w * 0.93, 289, 1.26);
	cloud(w * 0.73, 359, 0.67);
	for (let i = 0; i < 12; i++) cloud(rand() * w, 422 + rand() * 84, 0.32 + rand() * 0.65);
	// Snow-capped peaks. A broken ridgeline separates the warm and blue faces.
	const peak = (x: number, y: number, span: number, near: boolean) => {
		c.save();
		c.translate(x, y);
		c.scale(span / 300, (645 - y) / 260);
		const ridge = [0, 0, -20, 47, -15, 53, -53, 115, -88, 139, -115, 200, -160, 260];
		const face = (points: number[], fill: string | CanvasGradient) => {
			c.fillStyle = fill;
			c.beginPath();
			for (let i = 0; i < points.length; i += 2) c.lineTo(points[i], points[i + 1]);
			c.closePath();
			c.fill();
		};
		face(
			[-365, 260, -180, 151, -127, 97, -110, 103, -64, 48, -51, 49, ...ridge],
			gradient(0, 225, near ? "#7cb3ce" : "#a3ccda", "#c0dddc"),
		);
		face(
			[...ridge, 377, 260, 228, 168, 163, 101, 140, 108, 74, 61, 48, 30, 31, 28],
			gradient(0, 240, near ? "#497eac" : "#8bb4cc", "#9bc9d2"),
		);
		face(
			[-122, 95, -64, 48, -51, 49, 0, 0, -20, 47, -15, 53, -83, 137, -57, 78, -81, 85, -72, 68],
			"#fff6df",
		);
		face(
			[
				0, 0, 31, 28, 48, 30, 74, 61, 112, 87, 58, 69, 33, 52, 48, 84, 14, 52, 12, 77, -15, 53, -20,
				47,
			],
			"#d3e7eb",
		);
		face([18, 89, 95, 147, 72, 140, 135, 209, 53, 150, 68, 156], "#c3e2e540");
		face([-123, 120, -98, 100, -168, 194, -159, 170, -217, 204], "#e6f5df66");
		c.restore();
	};
	for (let i = 0; i < 8; i++) peak((w * i) / 7, 404 + rand() * 91, 286, false);
	peak(w * 0.045, 386, 330, true);
	peak(w * 0.86, 371, 348, true);
	peak(w * 0.98, 425, 215, true);
	// Birds are small tapered brush strokes.
	c.fillStyle = "#255a77";
	for (const [x, y, s] of [
		[0.096, 316, 0.63],
		[0.13, 300, 0.94],
		[0.16, 310, 0.47],
		[0.859, 212, 0.78],
		[0.896, 195, 0.51],
	]) {
		c.save();
		c.translate(x * w, y);
		c.scale(s, s);
		c.fill(new Path2D("M-17 -7 Q-5 -7 0 -1 Q7 -10 19 -9 Q7 -6 0 4 Q-6 -3 -17 -7"));
		c.restore();
	}
	// Shrinking branch whorls leave gaps between neighbouring trees.
	const fir = (x: number, y: number, h: number) => {
		c.beginPath();
		c.moveTo(x, y - h);
		for (let i = 1; i <= 17; i++) {
			const a = i / 17,
				d = h * a * 0.21 * (0.7 + rand() * 0.35);
			const yy = y - h + a * h * 0.92;
			c.lineTo(x + d, yy);
			c.lineTo(x + d * 0.49, yy - h * 0.012);
		}
		c.lineTo(x + h * 0.02, y);
		c.lineTo(x - h * 0.02, y);
		for (let i = 17; i >= 1; i--) {
			const a = i / 17,
				d = h * a * 0.21 * (0.7 + rand() * 0.35);
			const yy = y - h + a * h * 0.92;
			c.lineTo(x - d * 0.49, yy);
			c.lineTo(x - d, yy + h * 0.014);
		}
		c.fill();
	};
	const shore = (
		depth: number,
		edge: number,
		variation: number,
		tree: number,
		fill: CanvasGradient,
	) => {
		c.fillStyle = fill;
		const at = (x: number) =>
			depth -
			edge * Math.abs((2 * x) / w - 1) ** 1.6 +
			variation * (Math.sin(0.011 * x + tree) + 0.35 * Math.cos(0.034 * x));
		c.beginPath();
		c.moveTo(-5, 920);
		for (let x = -5; x < w + 8; x += 5) c.lineTo(x, at(x));
		c.lineTo(w + 6, 920);
		c.fill();
		for (let x = 0; x < w; x += tree * 0.12)
			fir(x, at(x) + tree * 0.14, tree * (0.25 + 0.75 * rand()));
	};
	shore(588, 83, 22, 18, gradient(448, 631, "#3f8b9f", "#a2d5cb"));
	shore(637, 94, 15, 38, gradient(482, 635, "#1d6579", "#66b7ac"));
	c.fillStyle = gradient(622, 900, "#9ee4de", "#4db7c4", "#2283a8", "#12537e");
	c.fillRect(0, 622, w, 278);
	for (let i = 0; i < 430; i++) {
		const x = rand() * w,
			y = 624 + rand() * 276;
		c.fillStyle =
			Math.abs(x - sx) < rand() * 220 ? "#fffac5aa" : rand() < 0.63 ? "#cefcf547" : "#0d669a32";
		oval(x, y, rand() * 43 + 2, 0.5 + rand() * 1.75);
	}
	shore(858, 268, 27, 67, gradient(485, 745, "#195977", "#237f80"));
	shore(1050, 405, 29, 105, gradient(516, 875, "#17495e", "#10354e"));
	c.fillStyle = gradient(360, 900, "#125468", "#09243c");
	for (const side of [-1, 1]) {
		for (let i = 0; i < 11; i++) {
			const x = rand();
			fir((side === 1 ? w : 0) - side * w * x * 0.21, 955, (1 - x * 0.76) * (340 + rand() * 260));
		}
	}
	// A fringe of meadow grass and little sunlit blooms in the foreground.
	const ground = (x: number) =>
		887 - 111 * Math.abs((x / w) * 2 - 1) ** 2 + 12 * Math.cos(x * 0.018);
	c.fillStyle = "#0a273b";
	for (let x = 0; x < w + 4; x += 3) {
		const y = ground(x);
		c.fillRect(x, y, 4, Math.max(0, 902 - y));
		c.beginPath();
		c.moveTo(x, y + 4);
		c.lineTo(x + rand() * 32 - 14, y - rand() * 35);
		c.lineTo(x + 7, y + 5);
		c.fill();
	}
	for (let i = 0; i < 100; i++) {
		const x = rand() * w,
			y = ground(x) - rand() * 48;
		c.fillStyle = rand() < 0.5 ? "#ffd465" : "#fffbcb";
		c.globalAlpha = 0.25 + rand() * 0.72;
		oval(x, y, 1 + rand() * 3, 1 + rand() * 2.6);
	}
	return canvas;
}

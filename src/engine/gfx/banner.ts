import { hash01 } from "../math";

// Hand-cut block lettering. All the ink, including the shadows and stitching,
// lives in cloth UVs so a pull can split a letter anywhere.
const glyphs = [
	"M0 0H88Q146 0 146 65Q146 109 111 121L156 211H91L60 137H54V211H0ZM54 44V94H68Q90 94 90 68Q90 44 69 44Z",
	"M162 4H220V210H162Z",
	"M237 0H311Q389 0 389 70Q389 146 311 146H293V210H237ZM293 45V100H307Q333 100 333 71Q333 45 307 45Z",
	"M488 3H546V211H488Z",
	"M558 0H726V52H672V211H611V52H558Z",
	"M736 -8H807L793 139H748ZM741 182Q741 150 773 150Q805 150 805 182Q805 214 773 214Q741 214 741 182Z",
];

export function paintBanner(c: CanvasRenderingContext2D, w: number, h: number) {
	const red = c.createLinearGradient(0, 0, 0, h);
	red.addColorStop(0, "#ba0c22");
	red.addColorStop(0.17, "#ed2024");
	red.addColorStop(0.52, "#e91825");
	red.addColorStop(1, "#b80721");
	c.fillStyle = red;
	c.fillRect(0, 0, w, h);
	const edge = h * 0.046;
	c.lineJoin = "round";
	c.lineCap = "round";
	c.lineWidth = edge * 1.75;
	c.strokeStyle = "#62091b51";
	c.strokeRect(0, 0, w, h);
	c.lineWidth = h * 0.004;
	c.strokeStyle = "#ff986280";
	c.strokeRect(edge * 0.86, edge * 0.86, w - edge * 1.72, h - edge * 1.72);
	c.setLineDash([h * 0.024, h * 0.018]);
	for (const d of [1, 0]) {
		c.lineWidth = h * (d ? 0.009 : 0.0055);
		c.strokeStyle = d ? "#8b071a" : "#ffd7a0";
		c.strokeRect(edge * 0.5, edge * 0.5 + d * 2, w - edge, h - edge);
	}
	c.setLineDash([]);
	c.save();
	c.translate(w * 0.5, h * 0.49);
	c.scale(w / 1020, h / 397);
	c.transform(1, -0.022, -0.074, 1, 0, 0);
	c.translate(-403, -105);
	const letters = new Path2D(glyphs.join(" "));
	const bolt = new Path2D("M446 -28L402 113L433 105L398 240L475 72L446 81L485 -28Z");
	const ink = (path: Path2D, fill: string | CanvasGradient) => {
		c.save();
		for (let i = 13; i >= 0; i -= 1) {
			c.save();
			c.translate(i * 0.65, i);
			c.fillStyle = c.strokeStyle = i > 4 ? "#6d0016" : "#b31b19";
			c.lineWidth = 7;
			c.stroke(path);
			c.fill(path, "evenodd");
			c.restore();
		}
		c.fillStyle = fill;
		c.fill(path, "evenodd");
		c.restore();
	};
	const cream = c.createLinearGradient(0, 0, 0, 220);
	cream.addColorStop(0, "#fffef0");
	cream.addColorStop(0.7, "#fff5d9");
	cream.addColorStop(1, "#ffc382");
	ink(letters, cream);
	ink(bolt, "#ffb20b");
	c.fillStyle = "#ffbd21";
	c.fill(
		new Path2D(
			"M-24 66L-73 34L-78 49ZM-22 102L-80 94L-79 112ZM-24 135L-70 161L-65 174ZM827 69L872 39L878 54ZM826 102L889 95L885 114ZM821 135L872 156L863 171Z",
		),
	);
	c.restore();
	// Little gaps in the ink where the screen skipped a fibre.
	c.fillStyle = "#8f112044";
	for (let i = 0; i < 2900; i++)
		c.fillRect(hash01(i * 17) * w, hash01(i * 29 + 2) * h, hash01(i * 3) * 3.6, 0.9);
}

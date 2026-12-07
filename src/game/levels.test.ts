import { FABRICS } from "@/engine/cloth/fabrics";
import { ENVS } from "@/engine/gfx/environments";
import { ALL_TOOLS, TOOLS } from "@/engine/tools";
import { describe, expect, it } from "vitest";
import { LEVELS, WORLDS, levelById, levelsOfWorld, nextLevel } from "./levels";
import { TOTAL_STARS } from "./progress";
import { DEFAULT_SANDBOX, SANDBOX_PRESETS, type SandboxPrint, sandboxLevel } from "./sandbox";
import type { ArtKind, RunStats } from "./types";

const ART_KINDS: readonly ArtKind[] = ["sunset", "night", "wave"];

const PERFECT_RUN: RunStats = {
	time: 0,
	strokes: 0,
	tears: 0,
	quality: 1,
	pieces: 20,
	burnt: 1,
	used: {},
};

const WORST_RUN: RunStats = {
	time: 999,
	strokes: 99,
	tears: 999,
	quality: 0,
	pieces: 1,
	burnt: 0,
	used: Object.fromEntries(ALL_TOOLS.map((t) => [t, 99])),
};

describe("campaign levels", () => {
	it("contains 24 uniquely identified levels across 4 worlds", () => {
		expect(WORLDS).toHaveLength(4);
		expect(LEVELS).toHaveLength(24);
		expect(TOTAL_STARS).toBe(LEVELS.length * 3);

		const ids = new Set(LEVELS.map((l) => l.id));
		expect(ids.size).toBe(LEVELS.length);

		for (const w of WORLDS) {
			expect(ENVS[w.env]).toBeDefined();
			const wl = levelsOfWorld(w.n);
			expect(wl).toHaveLength(6);
			expect(wl.map((l) => l.n)).toEqual([1, 2, 3, 4, 5, 6]);
			for (const l of wl) {
				expect(l.id).toBe(`${w.n}-${l.n}`);
				expect(levelById(l.id)).toBe(l);
			}
		}

		for (let i = 0; i < LEVELS.length - 1; i++) {
			expect(nextLevel(LEVELS[i].id)).toBe(LEVELS[i + 1]);
		}
		expect(nextLevel(LEVELS[LEVELS.length - 1].id)).toBeUndefined();
		expect(nextLevel("missing")).toBeUndefined();
	});

	it.each(LEVELS)("level $id ($name) has valid fabric, env, tools and objective setup", (lv) => {
		expect(FABRICS[lv.cloth.fabric]).toBeDefined();
		expect(ENVS[lv.env]).toBeDefined();
		expect(lv.cloth.w).toBeGreaterThan(0);
		expect(lv.cloth.h).toBeGreaterThan(0);
		if (lv.cloth.tall) {
			expect(lv.cloth.tall.w).toBeGreaterThan(0);
			expect(lv.cloth.tall.h).toBeGreaterThan(0);
		}
		expect(lv.tools.length).toBeGreaterThan(0);
		for (const t of lv.tools) expect(TOOLS[t]).toBeDefined();
		if (lv.limits) {
			for (const [tool, cap] of Object.entries(lv.limits)) {
				expect(lv.tools).toContain(tool);
				expect(cap).toBeGreaterThan(0);
			}
		}
		if (lv.timeLimit !== undefined) expect(lv.timeLimit).toBeGreaterThan(0);
		if (lv.wind !== undefined) expect(lv.wind).toBeGreaterThan(0);

		if (lv.objective.type === "cutout" || lv.objective.type === "protect") {
			expect(lv.cloth.target).toBeDefined();
		}
		if (lv.objective.type === "reveal") {
			expect(lv.art).toBeDefined();
			expect(ART_KINDS).toContain(lv.art);
		}
		if (lv.objective.type === "mend") {
			expect(lv.pre?.some((op) => op.op === "cut")).toBe(true);
		}
	});

	it.each(LEVELS)("level $id has reachable, monotonic star thresholds", (lv) => {
		const [s2, s3] = lv.stars;
		expect(s2.label.length).toBeGreaterThan(0);
		expect(s3.label.length).toBeGreaterThan(0);
		expect(s2.test(PERFECT_RUN)).toBe(true);
		expect(s3.test(PERFECT_RUN)).toBe(true);
		expect(s2.test(WORST_RUN)).toBe(false);
		expect(s3.test(WORST_RUN)).toBe(false);

		// When both stars gate the same metric, 3-star must be strictly stricter than 2-star.
		const axes: Array<(v: number) => RunStats> = [
			(time) => ({ ...PERFECT_RUN, time }),
			(strokes) => ({ ...PERFECT_RUN, strokes }),
			(quality) => ({ ...PERFECT_RUN, quality }),
			...ALL_TOOLS.map(
				(tool) =>
					(used: number): RunStats => ({
						...PERFECT_RUN,
						used: { [tool]: used },
					}),
			),
		];
		const samples = [
			0, 0.2, 0.5, 0.65, 0.7, 0.72, 0.75, 0.8, 0.82, 0.85, 0.9, 0.93, 0.96, 1, 1.5, 2, 2.5, 3, 4, 5,
			6, 8, 10, 12, 15, 18, 20, 22, 25, 30, 35, 40, 50,
		];
		for (const make of axes) {
			const s2Varies = samples.some((v) => !s2.test(make(v)));
			const s3Varies = samples.some((v) => !s3.test(make(v)));
			if (s2Varies && s3Varies) {
				let s2Only = false;
				for (const v of samples) {
					const r = make(v);
					if (s3.test(r)) expect(s2.test(r)).toBe(true);
					if (s2.test(r) && !s3.test(r)) s2Only = true;
				}
				expect(s2Only).toBe(true);
			}
		}
	});

	it("gives Kintsugi (4-5) live wind so pinning flaps matters", () => {
		const kintsugi = levelById("4-5");
		expect(kintsugi?.wind).toBeGreaterThan(1);
	});
});

describe("sandbox presets and prints", () => {
	it("provides 6 valid curated presets with unique ids", () => {
		expect(SANDBOX_PRESETS).toHaveLength(6);
		const ids = new Set(SANDBOX_PRESETS.map((p) => p.id));
		expect(ids.size).toBe(SANDBOX_PRESETS.length);
		for (const preset of SANDBOX_PRESETS) {
			expect(FABRICS[preset.opts.fabric]).toBeDefined();
			expect(ENVS[preset.opts.env]).toBeDefined();
			const lv = sandboxLevel(preset.opts);
			expect(lv.objective.type).toBe("sandbox");
			expect(lv.cloth.fabric).toBe(preset.opts.fabric);
			expect(lv.env).toBe(preset.opts.env);
		}
	});

	it("honors every SandboxPrint option in sandboxLevel()", () => {
		const prints: SandboxPrint[] = [
			"default",
			"plain",
			"gingham",
			"stripes",
			"ruled",
			"heart",
			"star",
		];
		for (const print of prints) {
			const lv = sandboxLevel({ ...DEFAULT_SANDBOX, print });
			expect(lv.cloth.print).toBeDefined();
			if (print === "plain") expect(lv.cloth.print).toEqual({});
			if (print === "gingham") expect(lv.cloth.print.pattern?.kind).toBe("gingham");
			if (print === "stripes") expect(lv.cloth.print.pattern?.kind).toBe("stripes");
			if (print === "ruled") expect(lv.cloth.print.pattern?.kind).toBe("ruled");
			if (print === "heart") expect(lv.cloth.print.emblem?.shape.kind).toBe("heart");
			if (print === "star") expect(lv.cloth.print.emblem?.shape.kind).toBe("star");
		}
	});
});

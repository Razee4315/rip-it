import { afterEach, describe, expect, it, vi } from "vitest";
import { LEVELS, levelById } from "./levels";
import {
	DEFAULT_SAVE,
	WORLD_GATE,
	doneInWorld,
	isLevelOpen,
	isWorldOpen,
	normalizeSave,
	normalizeSettings,
	resumeLevel,
	starsInWorld,
	totalStars,
	withResult,
} from "./progress";
import type { LevelResult } from "./types";

function makeResult(levelId: string, stars: number, time: number): LevelResult {
	return {
		levelId,
		stars,
		earned: [true, stars >= 2, stars >= 3] as [boolean, boolean, boolean],
		stats: { time, strokes: 1, tears: 2, quality: 1, pieces: 2, burnt: 0, used: {} },
	};
}

describe("settings compatibility", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("preserves existing preferences and fills in new controls", () => {
		expect(normalizeSettings({ sound: false, haptics: false, quality: "high" })).toEqual({
			...DEFAULT_SAVE.settings,
			sound: false,
			haptics: false,
			quality: "high",
		});
	});
	it("validates volume without losing independent audio preferences", () => {
		expect(normalizeSettings({ volume: 9, music: true, ambience: false })).toMatchObject({
			volume: 1,
			music: true,
			ambience: false,
		});
		expect(normalizeSettings({ volume: -1 }).volume).toBe(0);
		for (const volume of [Number.NaN, Number.POSITIVE_INFINITY, "0.5", null])
			expect(normalizeSettings({ volume }).volume).toBe(DEFAULT_SAVE.settings.volume);
	});
	it("recovers from invalid saved settings", () => {
		expect(normalizeSettings({ quality: "ultra", sound: "no", haptics: null })).toEqual(
			DEFAULT_SAVE.settings,
		);
		expect(normalizeSettings(null)).toEqual(DEFAULT_SAVE.settings);
	});
	it("respects OS prefers-reduced-motion on fresh saves while keeping explicit saved values", () => {
		vi.stubGlobal("window", {
			matchMedia: vi.fn((query: string) => ({
				matches: query === "(prefers-reduced-motion: reduce)",
			})),
		});
		expect(normalizeSettings(null).reducedMotion).toBe(true);
		expect(normalizeSave(null).settings.reducedMotion).toBe(true);
		expect(normalizeSettings({ sound: false }).reducedMotion).toBe(true);
		expect(normalizeSettings({ reducedMotion: false }).reducedMotion).toBe(false);
	});
});

describe("saved campaign progress", () => {
	it("keeps good results while rejecting corrupt counts and times", () => {
		const save = normalizeSave({
			stars: { "1-1": 3, "1-2": "two", "1-3": Number.NaN, "1-4": 9, "1-5": -1, removed: 3 },
			best: { "1-1": 4.5, "1-2": -8, "1-3": Number.POSITIVE_INFINITY, "1-4": "fast" },
			settings: { music: true },
		});
		expect(save.stars).toEqual({ "1-1": 3, "1-4": 3, "1-5": 0 });
		expect(save.best).toEqual({ "1-1": 4.5 });
		expect(totalStars(save)).toBe(6);
		expect(save.settings.music).toBe(true);
	});
	it.each([null, "broken", [], { stars: "bad", best: [12] }])(
		"recovers a malformed save: %j",
		(value) => {
			expect(normalizeSave(value)).toEqual(DEFAULT_SAVE);
		},
	);
	it("withResult records max stars and fastest time without mutating prior save", () => {
		const s1 = withResult(DEFAULT_SAVE, makeResult("1-1", 2, 9.4));
		expect(DEFAULT_SAVE.stars).toEqual({});
		expect(s1.stars["1-1"]).toBe(2);
		expect(s1.best["1-1"]).toBe(9.4);

		// Slower replay with more stars keeps higher stars and earlier faster time
		const s2 = withResult(s1, makeResult("1-1", 3, 11.2));
		expect(s2.stars["1-1"]).toBe(3);
		expect(s2.best["1-1"]).toBe(9.4);

		// Faster replay with fewer stars keeps 3 stars and updates best time
		const s3 = withResult(s2, makeResult("1-1", 1, 5.1));
		expect(s3.stars["1-1"]).toBe(3);
		expect(s3.best["1-1"]).toBe(5.1);
		expect(starsInWorld(s3, 1)).toBe(3);
		expect(doneInWorld(s3, 1)).toBe(1);
	});
	it("isWorldOpen unlocks each next world once WORLD_GATE levels are cleared", () => {
		expect(isWorldOpen(DEFAULT_SAVE, 1)).toBe(true);
		expect(isWorldOpen(DEFAULT_SAVE, 2)).toBe(false);

		let save = DEFAULT_SAVE;
		for (let i = 1; i < WORLD_GATE; i++) {
			save = withResult(save, makeResult(`1-${i}`, 1, 10));
		}
		expect(doneInWorld(save, 1)).toBe(WORLD_GATE - 1);
		expect(isWorldOpen(save, 2)).toBe(false);

		save = withResult(save, makeResult(`1-${WORLD_GATE}`, 2, 8));
		expect(doneInWorld(save, 1)).toBe(WORLD_GATE);
		expect(isWorldOpen(save, 2)).toBe(true);
		expect(isWorldOpen(save, 3)).toBe(false);
	});
	it("isLevelOpen keeps two unfinished levels ahead playable in open worlds", () => {
		expect(isLevelOpen(DEFAULT_SAVE, levelById("1-1")!)).toBe(true);
		expect(isLevelOpen(DEFAULT_SAVE, levelById("1-2")!)).toBe(true);
		expect(isLevelOpen(DEFAULT_SAVE, levelById("1-3")!)).toBe(false);
		expect(isLevelOpen(DEFAULT_SAVE, levelById("2-1")!)).toBe(false);

		// Completing 1-1 unlocks 1-3
		const afterOne = withResult(DEFAULT_SAVE, makeResult("1-1", 3, 4));
		expect(isLevelOpen(afterOne, levelById("1-1")!)).toBe(true);
		expect(isLevelOpen(afterOne, levelById("1-2")!)).toBe(true);
		expect(isLevelOpen(afterOne, levelById("1-3")!)).toBe(true);
		expect(isLevelOpen(afterOne, levelById("1-4")!)).toBe(false);
	});
	it("resumeLevel picks the first unfinished open level and wraps to 1-1 when all cleared", () => {
		expect(resumeLevel(DEFAULT_SAVE).id).toBe("1-1");
		const afterFirst = withResult(DEFAULT_SAVE, makeResult("1-1", 2, 7));
		expect(resumeLevel(afterFirst).id).toBe("1-2");

		let allDone = DEFAULT_SAVE;
		for (const lv of LEVELS) allDone = withResult(allDone, makeResult(lv.id, 3, 5));
		expect(resumeLevel(allDone).id).toBe("1-1");
	});
});

export type HapticPriority = "low" | "medium" | "high";

const COOLDOWN_MS: Record<HapticPriority, number> = {
	low: 45,
	medium: 24,
	high: 0,
};

const RANK: Record<HapticPriority, number> = {
	low: 0,
	medium: 1,
	high: 2,
};

let lastAt = Number.NEGATIVE_INFINITY;
let lastRank = -1;
let busyUntil = Number.NEGATIVE_INFINITY;

function patternDuration(pattern: number | number[]): number {
	if (typeof pattern === "number") return Math.max(0, pattern);
	let total = 0;
	for (let i = 0; i < pattern.length; i++) total += Math.max(0, pattern[i]);
	return total;
}

/**
 * Light haptic feedback via the Vibration API — no-op on desktop / unsupported WebViews.
 * Uses a lightweight cooldown + priority dispatcher so rapid low-priority tear ticks
 * never drown out higher-priority piece-detachment, snip, or explosion haptics.
 */
export function haptic(pattern: number | number[], priority: HapticPriority = "low"): boolean {
	try {
		if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") {
			return false;
		}
		const now = typeof performance !== "undefined" ? performance.now() : Date.now();
		const rank = RANK[priority];
		if (rank < lastRank && now < busyUntil) {
			return false;
		}
		if (rank <= lastRank && now - lastAt < COOLDOWN_MS[priority]) {
			return false;
		}
		const ok = navigator.vibrate(pattern);
		lastAt = now;
		lastRank = rank;
		busyUntil = now + patternDuration(pattern);
		return ok !== false;
	} catch {
		return false;
	}
}

/** Reset internal haptic cooldown/priority state (for tests or scene resets). */
export function resetHaptics() {
	lastAt = Number.NEGATIVE_INFINITY;
	lastRank = -1;
	busyUntil = Number.NEGATIVE_INFINITY;
}

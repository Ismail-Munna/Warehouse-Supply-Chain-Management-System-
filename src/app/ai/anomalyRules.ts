/**
 * The statistics and policy behind anomaly detection, kept free of database
 * access so they can be tested on their own.
 */

export const Z_THRESHOLD = 3.5;

export const median = (values: number[]) => {
	if (values.length === 0) return 0;
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2
		? sorted[middle]
		: (sorted[middle - 1] + sorted[middle]) / 2;
};

/**
 * Robust z-score of `current` against `history`. With a flat history (MAD of
 * zero) it falls back to a scale of half the mean, or 1, so a sudden jump from
 * a quiet baseline still scores high. `minScale` keeps money-valued series
 * (BDT) from producing huge scores when the history is all zeros.
 */
export const robustZ = (current: number, history: number[], minScale = 1) => {
	const med = median(history);
	const mad = median(history.map((value) => Math.abs(value - med)));
	if (mad > 0) return (0.6745 * (current - med)) / mad;
	const mean =
		history.reduce((sum, value) => sum + value, 0) / (history.length || 1);
	return (current - med) / Math.max(mean * 0.5, minScale);
};

/** One-sided binomial z-test of an observed rate against an expected rate. */
export const rateZ = (
	observedRate: number,
	expectedRate: number,
	trials: number,
) => {
	const p = Math.min(Math.max(expectedRate, 0.01), 0.99);
	return (observedRate - p) / Math.sqrt((p * (1 - p)) / Math.max(trials, 1));
};

/** "TYPE:subject:7d:2026-12-26" → "TYPE:subject". The subject may hold colons. */
export const subjectOf = (dedupeKey: string) =>
	dedupeKey.replace(/:\d+d:\d{4}-\d{2}-\d{2}(#\d+)?$/, "");

type Size = { valueAtStake: number; score: number };

/** A reviewed anomaly only comes back when it has at least doubled in size. */
export const hasWorsened = (before: Size, now: Size) =>
	before.valueAtStake > 0
		? now.valueAtStake >= 2 * before.valueAtStake
		: now.score >= 2 * before.score;

export type ScanDecision = "create" | "update" | "skip";

/** What to do with a finding, given the last anomaly about the same subject. */
export const decide = (
	previous:
		| (Size & {
				status: "OPEN" | "CONFIRMED" | "FALSE_ALARM";
				windowEnd: Date;
		  })
		| undefined,
	now: Size,
	windowStart: Date,
	/** One event that can never happen again, such as a single transfer. */
	oneOff = false,
): ScanDecision => {
	if (!previous) return "create";
	const sameEvent = oneOff || previous.windowEnd >= windowStart;
	if (!sameEvent) return "create";
	if (previous.status === "OPEN") return "update";
	return !oneOff && hasWorsened(previous, now) ? "create" : "skip";
};

/**
 * Learns from reviews. Each false alarm about a subject raises the score its
 * next flag needs; each confirmed problem cancels out two false alarms. Large
 * losses are never muted beyond a mild 1.5x.
 */
export const feedbackFactor = (
	reviews: { falseAlarms: number; confirmed: number },
	highValue: boolean,
) => {
	const net = Math.max(0, reviews.falseAlarms - 2 * reviews.confirmed);
	return Math.min(highValue ? 1.5 : 4, 1.5 ** net);
};

import { median } from "../ai/anomalyRules.js";

/**
 * Demand forecasting for one product in one warehouse. Everything here is
 * plain arithmetic on weekly sales, so it can be tested and explained.
 *
 * Series run from the oldest week to the latest complete week.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const YEAR_WEEKS = 52;
/** Fewer weeks than this is too little to forecast from. */
export const MIN_WEEKS = 4;
const TEST_WEEKS = 4;

export type ForecastMethod = "average" | "trend" | "seasonal" | "occasional";
export type Confidence = "high" | "medium" | "low";

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const mean = (values: number[]) =>
	values.length ? sum(values) / values.length : 0;
const clamp = (value: number, min: number, max: number) =>
	Math.min(max, Math.max(min, value));

const hijri = new Intl.DateTimeFormat("en-u-ca-islamic-umalqura", {
	month: "numeric",
	timeZone: "Asia/Dhaka",
});

/** Ramadan is the ninth month of the Islamic calendar. */
export const isRamadan = (date: Date) =>
	hijri.formatToParts(date).find((part) => part.type === "month")?.value ===
	"9";

/** How much of the week starting at this moment falls in Ramadan, 0 to 1. */
export const ramadanShare = (weekStart: number) => {
	let days = 0;
	for (let day = 0; day < 7; day++) {
		if (isRamadan(new Date(weekStart + day * DAY_MS + DAY_MS / 2))) days++;
	}
	return days / 7;
};

/** A single bulk order should not set the forecast for every later month. */
export const capOutliers = (series: number[]) => {
	const sold = series.filter((value) => value > 0);
	if (sold.length < 6) return series;
	const middle = median(sold);
	const spread = median(sold.map((value) => Math.abs(value - middle)));
	const limit = Math.max(middle * 3, middle + 6 * spread);
	return series.map((value, index) => {
		const neighbours = [series[index - 1] ?? 0, series[index + 1] ?? 0];
		// Two high weeks in a row are a real change, not a one-off.
		const isolated = neighbours.every((other) => other <= limit);
		// The latest week has no week after it to confirm it either way.
		return value > limit && isolated ? limit : value;
	});
};

/**
 * How much Ramadan changes demand, measured from past Ramadans against the
 * eight normal weeks before each. Returns 1 when there is no past Ramadan.
 */
export const ramadanFactor = (series: number[], shares: number[]) => {
	const ratios: number[] = [];
	let index = 0;
	while (index < series.length) {
		if ((shares[index] ?? 0) < 0.5) {
			index++;
			continue;
		}
		const start = index;
		while (index < series.length && (shares[index] ?? 0) >= 0.5) index++;
		const before = series
			.slice(Math.max(0, start - 8), start)
			.filter((_, offset) => {
				const week = Math.max(0, start - 8) + offset;
				return (shares[week] ?? 0) === 0;
			});
		const normal = mean(before);
		if (before.length >= 4 && index - start >= 3 && normal > 0) {
			ratios.push(mean(series.slice(start, index)) / normal);
		}
	}
	return ratios.length ? clamp(mean(ratios), 0.4, 3) : 1;
};

type Model = (history: number[], weeks: number) => number[];

const average: Model = (history, weeks) =>
	Array(weeks).fill(mean(history.slice(-13)));

const occasional: Model = (history, weeks) =>
	Array(weeks).fill(mean(history.slice(-26)));

/** Level plus a trend that fades out, so growth is never drawn on forever. */
const trend: Model = (history, weeks) => {
	const alpha = 0.3;
	const beta = 0.1;
	const fade = 0.9;
	const half = Math.max(2, Math.floor(Math.min(history.length, 12) / 2));
	let level = mean(history.slice(0, half));
	let slope = (mean(history.slice(half, half * 2)) - level) / half;
	for (const value of history) {
		const previous = level;
		level = alpha * value + (1 - alpha) * (level + fade * slope);
		slope = beta * (level - previous) + (1 - beta) * fade * slope;
	}
	let reach = 0;
	return Array.from({ length: weeks }, (_, step) => {
		reach += fade ** (step + 1);
		return Math.max(0, level + reach * slope);
	});
};

/** The same weeks last year, scaled by growth since then. */
const seasonal: Model = (history, weeks) => {
	const recent = sum(history.slice(-8));
	const lastYear = sum(
		history.slice(-8 - YEAR_WEEKS, history.length - YEAR_WEEKS),
	);
	const growth = lastYear > 0 ? clamp(recent / lastYear, 0.33, 3) : 1;
	return Array.from({ length: weeks }, (_, step) => {
		const at = history.length - YEAR_WEEKS + (step % YEAR_WEEKS);
		// Three weeks around the same week, so one odd week matters less.
		const around = [at - 1, at, at + 1]
			.map((index) => history[index])
			.filter((value): value is number => value !== undefined);
		return mean(around) * growth;
	});
};

const MODELS: Record<ForecastMethod, { run: Model; weeks: number }> = {
	average: { run: average, weeks: MIN_WEEKS },
	occasional: { run: occasional, weeks: MIN_WEEKS },
	trend: { run: trend, weeks: 12 },
	seasonal: { run: seasonal, weeks: YEAR_WEEKS + 8 },
};

/** Average miss over past four-week periods, as a share of real sales. */
const backtest = (method: ForecastMethod, history: number[]) => {
	const { run, weeks } = MODELS[method];
	let missed = 0;
	let sold = 0;
	let rounds = 0;
	for (let back = TEST_WEEKS; back <= TEST_WEEKS + 10; back += 2) {
		const known = history.slice(0, history.length - back);
		if (known.length < weeks) break;
		const real = sum(history.slice(known.length, known.length + TEST_WEEKS));
		missed += Math.abs(sum(run(known, TEST_WEEKS)) - real);
		sold += real;
		rounds++;
	}
	return rounds
		? { error: sold > 0 ? missed / sold : missed ? 1 : 0, rounds }
		: null;
};

export type ForecastInput = {
	/** Units sold per week, oldest first. */
	weekly: number[];
	/** Start of the day after the last complete week. */
	end: number;
};

export type DemandForecast = {
	method: ForecastMethod;
	confidence: Confidence;
	/** Typical miss in past four-week tests, 0.2 = 20%. Null if untested. */
	error: number | null;
	/** Change from the previous eight weeks to the latest eight, 0.1 = +10%. */
	change: number | null;
	/** Ramadan effect applied to the coming weeks, 1 = none. */
	ramadan: number;
	/** Expected units for the next N days. */
	demand: (days: number) => number;
};

export const forecastDemand = ({
	weekly,
	end,
}: ForecastInput): DemandForecast | null => {
	if (weekly.length < MIN_WEEKS) return null;

	const capped = capOutliers(weekly);
	const shares = capped.map((_, index) =>
		ramadanShare(end - (capped.length - index) * WEEK_MS),
	);
	const effect = ramadanFactor(capped, shares);
	// Take Ramadan out before measuring level and trend; put it back after.
	const history = capped.map(
		(value, index) => value / (1 + (effect - 1) * (shares[index] ?? 0)),
	);

	const recent = history.slice(-26);
	const quiet = recent.filter((value) => value === 0).length / recent.length;
	const base: ForecastMethod = quiet > 0.5 ? "occasional" : "average";
	let method: ForecastMethod = base;
	let result = backtest(base, history);
	if (base === "average") {
		for (const other of ["trend", "seasonal"] as const) {
			const score = backtest(other, history);
			// A more complex method has to be clearly better to be used.
			if (score && result && score.error < result.error * 0.9) {
				method = other;
				result = score;
			}
		}
	}

	const error = result?.error ?? null;
	const confidence: Confidence =
		error === null || (result?.rounds ?? 0) < 3 || method === "occasional"
			? "low"
			: error <= 0.2
				? "high"
				: error <= 0.45
					? "medium"
					: "low";

	const latest = sum(history.slice(-8));
	const previous = sum(history.slice(-16, -8));
	const change =
		history.length >= 16 && previous > 0 ? latest / previous - 1 : null;

	const cache = MODELS[method].run(history, YEAR_WEEKS);
	const factorAt = (week: number) =>
		1 + (effect - 1) * (effect === 1 ? 0 : ramadanShare(end + week * WEEK_MS));

	return {
		method,
		confidence,
		error,
		change,
		ramadan: [0, 1, 2, 3, 4].some((week) => factorAt(week) !== 1) ? effect : 1,
		demand: (days) => {
			let total = 0;
			for (let week = 0; week * 7 < days; week++) {
				const share = Math.min(7, days - week * 7) / 7;
				total +=
					(cache[Math.min(week, cache.length - 1)] ?? 0) *
					factorAt(week) *
					share;
			}
			return total;
		},
	};
};

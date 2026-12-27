import assert from "node:assert/strict";
import { test } from "node:test";
import {
	capOutliers,
	forecastDemand,
	isRamadan,
	ramadanFactor,
	ramadanShare,
} from "../src/app/utils/forecast.js";

const WEEK = 7 * 24 * 60 * 60 * 1000;
// Far from Ramadan in both directions of the forecast.
const end = Date.parse("2026-09-01T00:00:00+06:00");
const near = (actual: number, expected: number, share = 0.05) =>
	assert.ok(
		Math.abs(actual - expected) <= expected * share,
		`${actual} is not close to ${expected}`,
	);

test("steady sales forecast the same pace", () => {
	const result = forecastDemand({ weekly: Array(20).fill(70), end });
	assert.equal(result?.method, "average");
	assert.equal(result?.confidence, "high");
	near(result?.demand(30) ?? 0, 300);
	near(result?.demand(0) ?? 0, 0);
});

test("growing sales use the trend and forecast above the average", () => {
	const weekly = Array.from({ length: 24 }, (_, week) => 20 + week * 5);
	const result = forecastDemand({ weekly, end });
	assert.equal(result?.method, "trend");
	assert.ok((result?.demand(7) ?? 0) > 120);
	assert.ok((result?.change ?? 0) > 0.2);
});

test("a yearly season is found from last year", () => {
	const weekly = Array.from({ length: 100 }, (_, week) =>
		Math.round(100 + 80 * Math.sin((2 * Math.PI * week) / 52)),
	);
	const result = forecastDemand({ weekly, end });
	assert.equal(result?.method, "seasonal");
	const next = 100 + 80 * Math.sin((2 * Math.PI * 100) / 52);
	near(result?.demand(7) ?? 0, next, 0.15);
});

test("a single bulk order does not raise the forecast much", () => {
	const weekly = Array(20)
		.fill(50)
		.map((value, week) => value + (week % 3));
	weekly[15] = 1000;
	assert.ok(Math.max(...capOutliers(weekly)) < 200);
	const result = forecastDemand({ weekly, end });
	assert.ok((result?.demand(28) ?? 999) < 260);
});

test("two high weeks in a row are kept as a real change", () => {
	const weekly = [...Array(12).fill(50), 400, 420];
	assert.deepEqual(capOutliers(weekly).slice(-2), [400, 420]);
});

test("products that rarely sell use the long average with low confidence", () => {
	const weekly = Array.from({ length: 26 }, (_, week) => (week % 5 ? 0 : 10));
	const result = forecastDemand({ weekly, end });
	assert.equal(result?.method, "occasional");
	assert.equal(result?.confidence, "low");
});

test("less than four weeks is not enough data", () => {
	assert.equal(forecastDemand({ weekly: [5, 5, 5], end }), null);
});

test("no sales forecasts zero, not an error", () => {
	assert.equal(
		forecastDemand({ weekly: Array(20).fill(0), end })?.demand(30),
		0,
	);
});

test("Ramadan 2026 is recognised in Dhaka", () => {
	assert.equal(isRamadan(new Date("2026-03-01T12:00:00+06:00")), true);
	assert.equal(isRamadan(new Date("2026-05-01T12:00:00+06:00")), false);
});

test("Ramadan demand is learned from last year and applied to the next", () => {
	const before = Date.parse("2027-02-06T00:00:00+06:00");
	const weekly = Array.from({ length: 56 }, (_, index) => {
		const share = ramadanShare(before - (56 - index) * WEEK);
		return 100 * (1 + share);
	});
	const shares = weekly.map((_, index) =>
		ramadanShare(before - (56 - index) * WEEK),
	);
	near(ramadanFactor(weekly, shares), 2, 0.1);
	const result = forecastDemand({ weekly, end: before });
	assert.ok((result?.ramadan ?? 1) > 1.8);
	near(result?.demand(28) ?? 0, 800, 0.15);
});

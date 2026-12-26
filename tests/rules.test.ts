import assert from "node:assert/strict";
import { test } from "node:test";
import {
	dhakaDate,
	dhakaDayEnd,
	dhakaDayStart,
} from "../src/app/utils/dhaka.js";
import { availableQuantity } from "../src/app/utils/inventory.js";
import { binPaths, walkingOrder } from "../src/app/utils/walkingRoute.js";

process.env.DATABASE_URL ??= "postgresql://unused:unused@localhost:1/unused";
for (const name of [
	"JWT_ACCESS_SECRET",
	"JWT_REFRESH_SECRET",
	"JWT_RESET_SECRET",
])
	process.env[name] ??= "test-secret-that-is-long-enough-123456";

test("damaged units beside good stock do not reduce what can be sold", () => {
	const row = { quantityOnHand: 10, quantityReserved: 2, quantityDamaged: 5 };
	assert.equal(availableQuantity(row), 8);
	assert.equal(availableQuantity(row, new Date("2020-01-01")), 0);
	assert.equal(
		availableQuantity({ quantityOnHand: 1, quantityReserved: 3 }),
		0,
	);
});

test("the day changes at midnight in Dhaka", () => {
	assert.equal(dhakaDate(new Date("2026-12-25T17:59:59Z")), "2026-12-25");
	assert.equal(dhakaDate(new Date("2026-12-25T18:00:00Z")), "2026-12-26");
	assert.equal(
		dhakaDayStart("2026-12-26").toISOString(),
		"2026-12-25T18:00:00.000Z",
	);
	assert.equal(dhakaDate(dhakaDayEnd("2026-12-26")), "2026-12-26");
});

const path = (rack: string, shelf: string, bin: string) => ({
	zone: "Z1",
	rack,
	shelf,
	bin,
});

test("the route goes up one rack and down the next", () => {
	const stops = [
		path("R2", "S1", "B1"),
		path("R1", "S2", "B1"),
		path("R10", "S1", "B1"),
		path("R2", "S3", "B1"),
		path("R1", "S1", "B2"),
	].map((value) => ({ path: value }));
	assert.deepEqual(
		walkingOrder(stops).map(({ path: p }) => `${p.rack}-${p.shelf}`),
		["R1-S1", "R1-S2", "R2-S3", "R2-S1", "R10-S1"],
	);
	// The direction of a rack does not depend on which racks the order needs.
	const only = [path("R2", "S1", "B1"), path("R2", "S3", "B1")].map(
		(value) => ({ path: value }),
	);
	assert.deepEqual(
		walkingOrder(
			only,
			stops.map((stop) => stop.path),
		).map((stop) => stop.path.shelf),
		["S3", "S1"],
	);
});

test("bins without a full path still get a place", () => {
	const paths = binPaths([
		{ id: "b", code: "LOOSE", type: "BIN", parentId: null },
	]);
	assert.deepEqual(paths.get("b"), {
		zone: "",
		rack: "",
		shelf: "",
		bin: "LOOSE",
	});
});

test("changes from other websites are blocked", async () => {
	const { isForeignRequest } = await import(
		"../src/app/middleware/originCheck.js"
	);
	const app = "https://app.example.com";
	assert.equal(
		isForeignRequest({ method: "POST", origin: "https://evil.example" }, app),
		true,
	);
	assert.equal(isForeignRequest({ method: "POST", origin: "null" }, app), true);
	assert.equal(
		isForeignRequest({ method: "POST", fetchSite: "cross-site" }, app),
		true,
	);
	assert.equal(isForeignRequest({ method: "POST", origin: app }, app), false);
	assert.equal(
		isForeignRequest({ method: "GET", origin: "https://evil.example" }, app),
		false,
	);
	// Stripe and other servers send neither header.
	assert.equal(isForeignRequest({ method: "POST" }, app), false);
});

test("the activity log names what changed", async () => {
	const { describeChange } = await import("../src/app/middleware/audit.js");
	const id = "0b1f7e4a-1111-4222-8333-444455556666";
	assert.deepEqual(describeChange("PATCH", `/sales-orders/${id}/confirm`), {
		entity: "sales-orders",
		entityId: id,
		action: "confirm",
	});
	assert.deepEqual(describeChange("PATCH", `/products/${id}`), {
		entity: "products",
		entityId: id,
		action: "update",
	});
	assert.deepEqual(describeChange("POST", "/products"), {
		entity: "products",
		entityId: null,
		action: "create",
	});
});

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { ChatOpenAI } from "@langchain/openai";
import * as z from "zod";
import {
	decide,
	feedbackFactor,
	hasWorsened,
	robustZ,
	subjectOf,
} from "../src/app/ai/anomalyRules.js";
import { fitResult } from "../src/app/ai/fitResult.js";

process.env.DATABASE_URL ??= "postgresql://unused:unused@localhost:1/unused";
for (const name of [
	"JWT_ACCESS_SECRET",
	"JWT_REFRESH_SECRET",
	"JWT_RESET_SECRET",
])
	process.env[name] ??= "test-secret-that-is-long-enough-123456";

test("small results are sent whole", () => {
	assert.equal(fitResult({ a: 1 }), '{"a":1}');
	assert.equal(fitResult(undefined), "null");
});

test("large results stay valid JSON and say what was left out", () => {
	const rows = Array.from({ length: 900 }, (_, id) => ({
		id,
		name: "x".repeat(40),
	}));
	const text = fitResult({ count: 900, rows });
	assert.ok(text.length <= 12000);
	const parsed = JSON.parse(text);
	assert.equal(parsed.result.count, 900);
	assert.equal(parsed.result.rows.length + parsed.omittedRows, 900);
});

test("one huge value is refused instead of cut in half", () => {
	assert.ok(JSON.parse(fitResult({ text: "x".repeat(20000) })).error);
});

const start = new Date("2026-12-20");
const past = {
	status: "FALSE_ALARM",
	windowEnd: new Date("2026-12-25"),
	valueAtStake: 100,
	score: 5,
} as const;

test("a reviewed anomaly does not come back the next day", () => {
	assert.equal(decide(past, { valueAtStake: 110, score: 5 }, start), "skip");
	assert.equal(
		decide(
			{ ...past, status: "CONFIRMED" },
			{ valueAtStake: 110, score: 5 },
			start,
		),
		"skip",
	);
});
test("it does come back when it doubles, or in a new period", () => {
	assert.equal(decide(past, { valueAtStake: 200, score: 5 }, start), "create");
	assert.equal(
		decide(
			{ ...past, windowEnd: new Date("2026-12-01") },
			{ valueAtStake: 100, score: 5 },
			start,
		),
		"create",
	);
	assert.equal(
		decide(
			{ ...past, windowEnd: new Date("2026-12-01") },
			{ valueAtStake: 900, score: 5 },
			start,
			true,
		),
		"skip",
	);
});
test("an open anomaly is updated, not duplicated", () => {
	assert.equal(
		decide({ ...past, status: "OPEN" }, { valueAtStake: 100, score: 5 }, start),
		"update",
	);
	assert.equal(
		decide(undefined, { valueAtStake: 1, score: 5 }, start),
		"create",
	);
});
test("false alarms raise the bar, confirmations lower it, big losses stay visible", () => {
	assert.equal(feedbackFactor({ falseAlarms: 0, confirmed: 0 }, false), 1);
	assert.ok(feedbackFactor({ falseAlarms: 2, confirmed: 0 }, false) > 2);
	assert.equal(feedbackFactor({ falseAlarms: 2, confirmed: 1 }, false), 1);
	assert.equal(feedbackFactor({ falseAlarms: 9, confirmed: 0 }, false), 4);
	assert.equal(feedbackFactor({ falseAlarms: 9, confirmed: 0 }, true), 1.5);
});
test("small helpers", () => {
	assert.equal(subjectOf("AFTER_HOURS:a:b:7d:2026-12-26"), "AFTER_HOURS:a:b");
	assert.equal(
		hasWorsened({ valueAtStake: 0, score: 4 }, { valueAtStake: 0, score: 8 }),
		true,
	);
	assert.ok(robustZ(100, [10, 11, 9, 10, 12]) > 3.5);
});

/* The tool loop, against a small local copy of a chat completions API. */
type Reply = { text?: string; call?: { name: string; args: unknown } };
let replies: Reply[] = [];
let requests: Array<{ messages: Array<{ role: string; content: string }> }> =
	[];
const server = createServer((req, res) => {
	let body = "";
	req.on("data", (chunk) => {
		body += chunk;
	});
	req.on("end", () => {
		requests.push(JSON.parse(body));
		const reply = replies.shift() ?? { text: "done" };
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		const send = (delta: unknown, finish: string | null = null) =>
			res.write(
				`data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
			);
		if (reply.call) {
			send({
				role: "assistant",
				tool_calls: [
					{
						index: 0,
						id: "c1",
						type: "function",
						function: {
							name: reply.call.name,
							arguments: JSON.stringify(reply.call.args),
						},
					},
				],
			});
			send({}, "tool_calls");
		} else {
			for (const word of (reply.text ?? "").split(/(?<= )/))
				send({ role: "assistant", content: word });
			send({}, "stop");
		}
		res.write(
			`data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`,
		);
		res.end("data: [DONE]\n\n");
	});
});
let model: ChatOpenAI;
before(async () => {
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	model = new ChatOpenAI({
		model: "test",
		apiKey: "test",
		maxRetries: 0,
		configuration: {
			baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
		},
	});
});
after(() => server.close());

test("streams the answer, runs tools and counts tokens", async () => {
	const { defineTool, runToolLoop } = await import("../src/app/ai/llm.js");
	requests = [];
	replies = [
		{ call: { name: "stock", args: { sku: "A" } } },
		{ text: "There are 42 left." },
	];
	const tokens: string[] = [];
	const started: string[] = [];
	const result = await runToolLoop({
		system: "s",
		userMessage: "How many?",
		maxToolCalls: 3,
		model,
		onToken: (text) => tokens.push(text),
		onToolStart: (tool) => started.push(tool),
		tools: [
			defineTool({
				name: "stock",
				description: "",
				parameters: { type: "object", properties: {} },
				schema: z.object({ sku: z.string() }),
				run: async () => ({ units: 42 }),
				block: () => ({
					type: "records",
					kind: "products",
					title: "Stock",
					total: 1,
					rows: [{ id: "1", title: "A" }],
				}),
			}),
		],
	});
	assert.equal(result.finalText, "There are 42 left.");
	assert.ok(tokens.length > 1);
	assert.deepEqual(started, ["stock"]);
	assert.equal(result.trace[0].block?.type, "records");
	assert.deepEqual(result.usage, { promptTokens: 20, completionTokens: 10 });
	assert.equal(requests[1].messages.at(-1)?.content, '{"units":42}');
});

test("bad arguments go back to the model and the budget ends the loop", async () => {
	const { defineTool, runToolLoop } = await import("../src/app/ai/llm.js");
	requests = [];
	replies = [{ call: { name: "stock", args: { sku: 5 } } }, { text: "Sorry." }];
	let ran = 0;
	const result = await runToolLoop({
		system: "s",
		userMessage: "x",
		maxToolCalls: 1,
		model,
		onToken: () => undefined,
		tools: [
			defineTool({
				name: "stock",
				description: "",
				parameters: { type: "object", properties: {} },
				schema: z.object({ sku: z.string() }),
				run: async () => {
					ran++;
					return null;
				},
			}),
		],
	});
	assert.equal(ran, 0);
	assert.equal(result.trace[0].ok, false);
	assert.equal(result.finalText, "Sorry.");
	assert.equal(requests.length, 2);
});

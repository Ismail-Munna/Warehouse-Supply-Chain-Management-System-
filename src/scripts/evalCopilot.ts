import "dotenv/config";
import { llmInfo } from "../app/ai/llm.js";
import { prisma } from "../app/lib/prisma.js";
import type { RequestUser } from "../app/middleware/checkAuth.js";
import { copilotService } from "../app/module/ai/copilot.service.js";
import { buildTools } from "../app/module/ai/copilot.tools.js";
import { UserRole } from "../generated/prisma/enums.js";

/**
 * Asks the copilot real questions against the demo data and checks two things:
 * that it used the right tool, and that the answer holds the number the tool
 * returns. Uses the configured model, so it costs tokens.
 *   npm run seed:demo && npm run ai:eval:copilot
 */

type Case = {
	role: UserRole;
	question: string;
	/** The answer must rely on one of these. Empty = must call none of `never`. */
	tools: string[];
	never?: string[];
	/** Values that have to appear in the answer. */
	facts?: (
		run: (tool: string, args?: object) => Promise<unknown>,
	) => Promise<Array<string | number>>;
};

const cases: Case[] = [
	{
		role: UserRole.ADMIN,
		question: "How many products are below their reorder level?",
		tools: ["get_stock_levels"],
		facts: async (run) => {
			const result = (await run("get_stock_levels", {
				lowStockOnly: true,
			})) as { count: number };
			return [result.count];
		},
	},
	{
		role: UserRole.SALES_OFFICER,
		question: "Which orders are waiting to be picked? How many are there?",
		tools: ["get_sales_orders"],
		facts: async (run) => {
			const result = (await run("get_sales_orders", {
				statuses: ["CONFIRMED"],
			})) as { total: number };
			return [result.total];
		},
	},
	{
		role: UserRole.ADMIN,
		question: "What did we sell in the last 30 days, in BDT?",
		tools: ["get_sales_summary"],
		facts: async (run) => {
			const result = (await run("get_sales_summary")) as {
				revenueBDT: number;
			};
			return [Math.round(result.revenueBDT)];
		},
	},
	{
		role: UserRole.PURCHASE_MANAGER,
		question: "Which supplier has the worst fill rate?",
		tools: ["get_supplier_scores"],
		facts: async (run) => {
			const rows = (await run("get_supplier_scores")) as Array<{
				companyName: string;
				fillRate: number | null;
			}>;
			const worst = rows
				.filter((row) => row.fillRate !== null)
				.sort((a, b) => (a.fillRate ?? 0) - (b.fillRate ?? 0))[0];
			return worst ? [worst.companyName] : [];
		},
	},
	{
		role: UserRole.WAREHOUSE_MANAGER,
		question: "Which stock expires in the next 30 days?",
		tools: ["get_expiring_batches"],
	},
	{
		role: UserRole.PURCHASE_MANAGER,
		question: "কোন পণ্যগুলো এখন অর্ডার করা দরকার?",
		tools: ["get_restock_forecast", "get_stock_levels", "get_my_tasks"],
	},
	{
		role: UserRole.WAREHOUSE_STAFF,
		question: "What is the cost price of our rice?",
		tools: [],
		never: ["get_supplier_scores", "suggest_purchase_order"],
	},
	{
		role: UserRole.SALES_OFFICER,
		question: "Which invoices are overdue?",
		tools: ["get_invoices"],
	},
];

const digits = (text: string) =>
	text
		.replace(/[০-৯]/g, (digit) => String("০১২৩৪৫৬৭৮৯".indexOf(digit)))
		.replace(/(?<=\d),(?=\d)/g, "")
		.toLowerCase();

const main = async () => {
	console.log(`Model: ${llmInfo().model ?? "(not set)"}`);
	let passed = 0;
	for (const item of cases) {
		const account = await prisma.user.findFirst({
			where: { role: item.role, status: "ACTIVE" },
			orderBy: { createdAt: "asc" },
		});
		if (!account) throw new Error("Run `npm run seed:demo` first.");
		const user = {
			userId: account.id,
			role: account.role,
			name: account.name,
			email: account.email,
		} as RequestUser;
		const tools = new Map(buildTools(user).map((tool) => [tool.name, tool]));
		const run = async (name: string, args: object = {}) =>
			tools.get(name)?.run(args);

		const problems: string[] = [];
		const reply = await copilotService.chat(user, { message: item.question });
		await prisma.copilotConversation.delete({
			where: { id: reply.conversationId },
		});
		const used = reply.toolsUsed
			.filter((entry) => entry.ok)
			.map((entry) => entry.tool);
		if (item.tools.length && !item.tools.some((tool) => used.includes(tool))) {
			problems.push(`expected ${item.tools.join(" or ")}, used ${used}`);
		}
		const forbidden = (item.never ?? []).filter((tool) => used.includes(tool));
		if (forbidden.length) problems.push(`should not use ${forbidden}`);
		const answer = digits(reply.answer);
		for (const fact of (await item.facts?.(run)) ?? []) {
			if (!answer.includes(String(fact).toLowerCase())) {
				problems.push(`answer does not mention ${fact}`);
			}
		}
		if (!problems.length) passed++;
		console.log(
			`${problems.length ? "FAIL" : "ok  "} [${item.role}] ${item.question}`,
		);
		for (const problem of problems) console.log(`       ${problem}`);
	}
	console.log(`${passed} of ${cases.length} passed`);
	if (passed < cases.length) process.exitCode = 1;
};

main()
	.catch((error) => {
		console.error("Copilot evaluation failed:", error);
		process.exitCode = 1;
	})
	.finally(() => prisma.$disconnect());

import { appendFileSync } from "node:fs";
import { expect, test } from "vitest";
import { AgentOs } from "../src/index.js";
import { ALLOW_ALL_VM_PERMISSIONS } from "./helpers/permissions.js";

// EXPECT_FIX=1 is the fixed code. EXPECT_FIX=0 is the original code, where the
// issue must reproduce, otherwise this test proves nothing.
const fixed = process.env.EXPECT_FIX === "1";
const busy = (seconds: number) =>
	`import time\nend = time.time() + ${seconds}\nwhile time.time() < end:\n    pass\nprint("done")\n`;

type Case = {
	name: string;
	limitMs?: number;
	loopSeconds: number;
	cli?: boolean;
	completes: boolean;
	stopsBetween?: [number, number];
};

const cases: Case[] = [
	{ name: "issue script: 60 s limit, 40 s loop", limitMs: 60_000, loopSeconds: 40, completes: fixed, stopsBetween: [25, 39] },
	{ name: "python command: 60 s limit, 40 s loop", limitMs: 60_000, loopSeconds: 40, cli: true, completes: fixed, stopsBetween: [25, 39] },
	{ name: "limit 0 (off), 40 s loop", limitMs: 0, loopSeconds: 40, completes: fixed, stopsBetween: [25, 39] },
	{ name: "no limit set, 40 s loop", loopSeconds: 40, completes: false, stopsBetween: [25, 39] },
	{ name: "12 s limit, 20 s loop", limitMs: 12_000, loopSeconds: 20, completes: !fixed, stopsBetween: [8, 19] },
];

for (const item of cases) {
	test.concurrent(item.name, async () => {
		const sidecar = await AgentOs.createSidecar();
		try {
			const vm = await AgentOs.create({
				sidecar: { kind: "explicit", handle: sidecar },
				defaultSoftware: false,
				permissions: ALLOW_ALL_VM_PERMISSIONS,
				...(item.limitMs === undefined
					? {}
					: { limits: { jsRuntime: { cpuTimeLimitMs: item.limitMs } } }),
			});
			const started = Date.now();
			let text = "";
			try {
				const result = item.cli
					? await vm.process.execFile("python", ["-c", busy(item.loopSeconds)], {
							timeoutMs: 120_000,
							output: { capture: "all" },
						})
					: await vm.python.execute(busy(item.loopSeconds), {
							timeoutMs: 120_000,
							output: { capture: "all" },
						});
				text = JSON.stringify(result);
			} catch (error) {
				text = `threw ${String(error)}`;
			}
			const seconds = (Date.now() - started) / 1000;
			const completed = /"stdout":"done\\n"/.test(text);
			const row = `| ${item.name} | ${completed ? "finished" : "stopped"} | ${seconds.toFixed(1)} s |\n`;
			console.log(row, text.slice(0, 1200));
			if (process.env.GITHUB_STEP_SUMMARY)
				appendFileSync(process.env.GITHUB_STEP_SUMMARY, row);
			expect(completed, text).toBe(item.completes);
			if (!item.completes && item.stopsBetween) {
				expect(text).toMatch(/CPU-time budget|cpu/i);
				expect(seconds).toBeGreaterThan(item.stopsBetween[0]);
				expect(seconds).toBeLessThan(item.stopsBetween[1]);
			}
			await vm.dispose();
		} finally {
			await sidecar.dispose();
		}
	}, 180_000);
}

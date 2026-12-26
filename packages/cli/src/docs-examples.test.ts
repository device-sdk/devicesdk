import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// The documentation is what people and agents copy from: every complete script
// must compile and every command must exist.

const srcDir = path.dirname(fileURLToPath(import.meta.url));
const docsDir = path.resolve(srcDir, "../../../apps/docs/src/content/docs");

interface Example {
	/** Page and line, as in `guides/alerts.md:12`. */
	where: string;
	language: string;
	code: string;
}

function readExamples(): Example[] {
	const examples: Example[] = [];
	for (const file of fs.readdirSync(docsDir, { recursive: true })) {
		const page = String(file);
		if (!page.endsWith(".md") || page === "changelog.md") continue;
		const lines = fs.readFileSync(path.join(docsDir, page), "utf8").split("\n");
		let open: { language: string; line: number; indent: number } | null = null;
		lines.forEach((line, index) => {
			const fence = /^(\s*)```(\w*)/.exec(line);
			if (!fence) return;
			if (!open) {
				open = {
					language: fence[2],
					line: index + 1,
					indent: fence[1].length,
				};
				return;
			}
			const { language, line: start, indent } = open;
			examples.push({
				where: `${page}:${start}`,
				language,
				code: lines
					.slice(start, index)
					.map((text) => text.slice(indent))
					.join("\n"),
			});
			open = null;
		});
	}
	return examples;
}

const examples = readExamples();

/** The options of each command, read from index.ts. */
function readCommands(): Map<string, Set<string>> {
	const source = fs.readFileSync(path.join(srcDir, "index.ts"), "utf8");
	// `const envCmd = program.command("env")` makes `envCmd.command("set")` a child.
	const groups = new Map(
		[...source.matchAll(/const (\w+) = program\s*\.command\("([\w-]+)/g)].map(
			(match) => [match[1], `${match[2]} `] as const,
		),
	);
	const commands = new Map<string, Set<string>>();
	for (const part of source.split(/(?=\b\w+\s*\.command\()/)) {
		const head = /^(\w+)\s*\.command\(\s*"([\w-]+)/.exec(part);
		if (!head) continue;
		const options = new Set(["--help", "-h"]);
		for (const match of part.matchAll(/ption\(\s*"(?:(-\w), )?(--[a-z-]+)/g)) {
			for (const flag of match.slice(1)) if (flag) options.add(flag);
		}
		commands.set(`${groups.get(head[1]) ?? ""}${head[2]}`, options);
	}
	return commands;
}

describe("documentation examples", () => {
	it("compiles every complete TypeScript example", () => {
		const root = path.join(srcDir, "__docs__");
		const files = new Map<string, Example>();
		examples.forEach((example, index) => {
			if (example.language !== "typescript") return;
			if (!/^(import|}) .*from "@devicesdk\//m.test(example.code)) return;
			files.set(path.join(root, `example-${index}.ts`), example);
		});
		expect(files.size).toBeGreaterThan(40);

		const options: ts.CompilerOptions = {
			strict: true,
			noEmit: true,
			skipLibCheck: true,
			target: ts.ScriptTarget.ES2022,
			module: ts.ModuleKind.ESNext,
			moduleResolution: ts.ModuleResolutionKind.Bundler,
			moduleDetection: ts.ModuleDetectionKind.Force,
			lib: ["lib.es2023.d.ts", "lib.dom.d.ts"],
			types: ["node"],
		};
		const host = ts.createCompilerHost(options);
		const { readFile, fileExists, getSourceFile } = host;
		host.fileExists = (name) => files.has(name) || fileExists(name);
		host.readFile = (name) => files.get(name)?.code ?? readFile(name);
		host.getSourceFile = (name, language, ...rest) => {
			const example = files.get(name);
			return example
				? ts.createSourceFile(name, example.code, language)
				: getSourceFile(name, language, ...rest);
		};
		const program = ts.createProgram([...files.keys()], options, host);
		const errors = ts
			.getPreEmitDiagnostics(program)
			.map((d) => {
				const text = ts.flattenDiagnosticMessageText(d.messageText, " ");
				const example = d.file && files.get(d.file.fileName);
				if (!example || !d.file) return text;
				const { line } = d.file.getLineAndCharacterOfPosition(d.start ?? 0);
				return `${example.where} (+${line + 1}): ${text}`;
			})
			// Files that a project has and an example cannot.
			.filter((text) => !/Cannot find module '\.{1,2}\//.test(text));
		expect(errors).toEqual([]);
	}, 60_000);

	it("uses only commands and options that the CLI has", () => {
		const commands = readCommands();
		expect(commands.get("deploy")).toContain("--dry-run");
		expect(commands.get("env set")).toContain("--secret");

		const problems: string[] = [];
		for (const { where, language, code } of examples) {
			if (language !== "bash") continue;
			for (const line of code.replace(/\\\n/g, " ").split("\n")) {
				const call =
					/(?:^|\s|\()(?:npx (?:-y )?@devicesdk\/cli(?:@\w+)?|devicesdk) ([a-z][\w-]*(?=\s|$)[^#|;&)]*)/.exec(
						line.replace(/^\s*#.*/, "").replace(/\$\([^)]*\)/g, ""),
					);
				if (!call) continue;
				const words = call[1].trim().split(/\s+/);
				const name = commands.has(`${words[0]} ${words[1]}`)
					? `${words[0]} ${words[1]}`
					: words[0];
				const options = commands.get(name);
				if (!options) {
					problems.push(`${where}: no command "${name}"`);
					continue;
				}
				for (const word of words) {
					const flag = /^(--?[a-z][a-z-]*)/.exec(word)?.[1];
					if (flag && !options.has(flag)) {
						problems.push(`${where}: "${name}" has no ${flag}`);
					}
				}
			}
		}
		expect(problems).toEqual([]);
	});
});

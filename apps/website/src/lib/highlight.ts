const TOKENS =
	/(?<comment>\/\/.*|\/\*.*?\*\/)|(?<string>"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)|(?<keyword>\b(?:import|from|export|default|class|extends|const|let|async|await|return|if|else|new|private|type|this|true|false|throw|try|catch)\b)/g;

function escape(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** One line of TypeScript as HTML. */
function highlightLine(line: string): string {
	// A long call can break after its bracket.
	const plain = (text: string) => escape(text).replaceAll("(", "(<wbr>");
	let html = "";
	let end = 0;
	for (const match of line.matchAll(TOKENS)) {
		const kind = Object.entries(match.groups ?? {}).find(([, text]) => text)?.[0];
		html += `${plain(line.slice(end, match.index))}<span class="${kind}">${escape(match[0])}</span>`;
		end = match.index + match[0].length;
	}
	return html + plain(line.slice(end));
}

export interface CodeLine {
	indent: number;
	html: string;
}

/** A blank line keeps its height. `plain` is for shell commands and YAML. */
export function codeLines(source: string, plain = false): CodeLine[] {
	return source
		.trimEnd()
		.split("\n")
		.map((line) => {
			const text = line.trimStart();
			return {
				indent: line.length - text.length,
				html: (plain ? escape(text) : highlightLine(text)) || " ",
			};
		});
}

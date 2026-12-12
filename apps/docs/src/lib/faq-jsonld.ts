/**
 * Build FAQPage JSON-LD from the docs FAQ markdown.
 *
 * The FAQ source uses `### Question` headings with answer paragraphs under
 * `## Section` groups. This keeps the structured data derived from the same
 * file as the rendered page, so the two cannot drift.
 */
export interface FaqItem {
	question: string;
	answer: string;
}

const MAX_ANSWER_CHARS = 500;

function plainText(markdown: string): string {
	return markdown
		.replace(/```[\s\S]*?```/g, " ")
		.replace(/`([^`]+)`/g, "$1")
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/^[ \t]*[-*+] +/gm, "")
		.replace(/^[ \t]*>[ \t]?/gm, "")
		.replace(/[*_~]+/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

export function parseFaq(markdown: string): FaqItem[] {
	const items: FaqItem[] = [];
	let question: string | null = null;
	let answerLines: string[] = [];

	const flush = () => {
		if (!question) return;
		const answer = plainText(answerLines.join("\n")).slice(0, MAX_ANSWER_CHARS);
		if (answer) items.push({ question: plainText(question), answer });
	};

	for (const line of markdown.split("\n")) {
		if (line.startsWith("### ")) {
			flush();
			question = line.slice(4).trim();
			answerLines = [];
			continue;
		}
		// A higher-level heading ends the current question's answer.
		if (question && /^##? /.test(line)) {
			flush();
			question = null;
			answerLines = [];
			continue;
		}
		if (question) answerLines.push(line);
	}
	flush();

	return items;
}

export function faqPageJsonLd(items: FaqItem[]): Record<string, unknown> {
	return {
		"@context": "https://schema.org",
		"@type": "FAQPage",
		mainEntity: items.map(({ question, answer }) => ({
			"@type": "Question",
			name: question,
			acceptedAnswer: {
				"@type": "Answer",
				text: answer,
			},
		})),
	};
}

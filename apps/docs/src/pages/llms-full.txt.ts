// Full-corpus markdown for AI agents - every published page in one
// document. Scope and collation live in the framework helper; reshape or
// delete this route to change the site's corpus policy.
import { renderCorpusMarkdown } from "@cloudflare/nimbus-docs";
import { config } from "virtual:nimbus/config";
import { llmsIntro } from "../lib/llms-intro";

export const prerender = true;

export async function GET() {
  const corpus = await renderCorpusMarkdown();
  const preamble = [...llmsIntro(config.site), "---", ""].join("\n");
  return new Response(preamble + corpus, {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}

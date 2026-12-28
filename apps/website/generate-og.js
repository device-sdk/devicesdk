#!/usr/bin/env node
// Draws the social image of each page (1200x630) with Playwright.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { glob } from "glob";
import matter from "gray-matter";
import { chromium } from "playwright";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const CONTENT = path.join(ROOT, "content");
const OUTPUT = path.join(ROOT, "static", "og-images");

/** The same words as the headline of the page. Others use their title. */
const HEADLINES = {
	index: "Run your house on TypeScript",
	product: "The script lives on your server, not on the board",
	examples: "What is in your drawer?",
	about: "A lamp should still work in five years",
};

const font = fs.readFileSync(path.join(ROOT, "static/fonts/recursive-display.woff2")).toString("base64");
const logo = fs.readFileSync(path.join(ROOT, "static/logo.svg"), "utf8");

const template = (headline) => `<!DOCTYPE html>
<style>
	@font-face { font-family: Display; font-weight: 850; src: url(data:font/woff2;base64,${font}) format("woff2"); }
	* { box-sizing: border-box; margin: 0; }
	body { position: relative; width: 1200px; height: 630px; overflow: hidden; background: #f6bacb; color: #16205a; font: 850 40px/1 Display; }
	header { position: absolute; left: 72px; top: 60px; display: flex; align-items: center; gap: 18px; letter-spacing: -0.02em; }
	header svg { width: 64px; height: 64px; }
	h1 { position: absolute; left: 72px; top: 176px; width: 690px; font-size: ${headline.length > 40 ? 72 : 92}px; line-height: 1.02; letter-spacing: -0.03em; text-wrap: balance; }
	.house { position: absolute; right: 0; bottom: 0; }
</style>
<header>${logo}DeviceSDK</header>
<h1>${headline}</h1>
<svg class="house" width="1200" height="630">
	<rect y="572" width="1200" height="58" fill="#16205a"/>
	<path d="M962 170 770 310v18h384v-18Z" fill="#2f49d1"/>
	<path d="M962 206 822 308h280Z" fill="#fbdbe5"/>
	<rect x="925" y="268" width="74" height="34" rx="6" fill="#16205a"/>
	<circle cx="984" cy="281" r="4.5" fill="#ffcb3d"/><circle cx="971" cy="281" r="4.5" fill="#ffcb3d"/>
	<rect x="782" y="324" width="360" height="250" fill="#fff"/>
	<rect x="794" y="336" width="162" height="108" fill="#ffe493"/>
	<path d="M875 380 812 444h126Z" fill="#fff3c4"/>
	<path d="M875 336v22" stroke="#16205a" stroke-width="3"/><path d="M864 358h22l10 18h-42Z" fill="#ec7f9f"/>
	<rect x="812" y="406" width="92" height="28" rx="8" fill="#2f49d1"/>
	<rect x="968" y="336" width="162" height="108" fill="#1f2c7d"/>
	<rect x="1078" y="362" width="38" height="82" rx="4" fill="#6c7ae0"/><path d="M1078 390h38M1084 372v10M1084 398v16" stroke="#141d55" stroke-width="3"/>
	<rect x="984" y="404" width="76" height="40" fill="#3141a6"/><rect x="980" y="398" width="84" height="7" fill="#6c7ae0"/>
	<rect x="794" y="456" width="336" height="116" fill="#1f2c7d"/>
	<rect x="812" y="490" width="46" height="82" fill="#3141a6"/>
	<g transform="translate(1020 571)" fill="#fff" stroke-linecap="round">
		<path d="M-30-22c-16-2-20-16-13-27M-24-18v15M-15-18v15M13-18v15M22-18v15" fill="none" stroke="#fff" stroke-width="7"/>
		<rect x="-34" y="-36" width="62" height="23" rx="11.5"/>
		<path d="M14-34c0-10 2-13 3-22l9 7h9l9-7c1 9 2 12 2 20 0 10-7 15-16 15S14-26 14-34Z"/>
		<circle cx="28" cy="-38" r="2" fill="#16205a"/><circle cx="38" cy="-38" r="2" fill="#16205a"/>
	</g>
</svg>`;

fs.rmSync(OUTPUT, { recursive: true, force: true });
fs.mkdirSync(OUTPUT, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
for (const file of await glob("**/_index.md", { cwd: CONTENT })) {
	const name = path.dirname(file) === "." ? "index" : path.dirname(file);
	const { data } = matter(fs.readFileSync(path.join(CONTENT, file), "utf8"));
	if (data.social_image !== `/og-images/${name}.png`) {
		throw new Error(`content/${file}: social_image must be /og-images/${name}.png`);
	}
	await page.setContent(template(HEADLINES[name] ?? data.title));
	await page.evaluate(() => document.fonts.ready);
	await page.screenshot({ path: path.join(OUTPUT, `${name}.png`) });
	console.log(`Generated og-images/${name}.png`);
}
await browser.close();

export const SITE_URL = "https://devicesdk.com";
export const SITE_TITLE = "DeviceSDK - Run your house on TypeScript";
export const SITE_DESCRIPTION =
	"Free, open-source, self-hosted IoT platform. Write a TypeScript class for each ESP32 or Raspberry Pi Pico board, and run it on your own server at home.";
export const DOCS_URL = "https://docs.devicesdk.com";
export const QUICKSTART_URL = `${DOCS_URL}/quickstart/`;
export const GITHUB_URL = "https://github.com/device-sdk/devicesdk";
export const DISCORD_URL = "https://discord.gg/WuNhbXGsBy";
export const TWITTER_URL = "https://x.com/devicesdk";

export interface MenuItem {
	name: string;
	url: string;
}

export const MAIN_MENU: MenuItem[] = [
	{ name: "How it works", url: "/product/" },
	{ name: "Automations", url: "/examples/" },
	{ name: "Docs", url: `${DOCS_URL}/` },
	{ name: "GitHub", url: GITHUB_URL },
];

export const FOOTER_MENU: MenuItem[][] = [
	[
		{ name: "Quickstart", url: QUICKSTART_URL },
		{ name: "How it works", url: "/product/" },
		{ name: "Automations", url: "/examples/" },
		{ name: "Documentation", url: `${DOCS_URL}/` },
		{ name: "API reference", url: "/api/" },
	],
	[
		{ name: "GitHub", url: GITHUB_URL },
		{ name: "Discord", url: DISCORD_URL },
		{ name: "X", url: TWITTER_URL },
		{ name: "Changelog", url: `${DOCS_URL}/changelog/` },
	],
	[
		{ name: "About", url: "/about/" },
		{ name: "Terms of service", url: "/terms/" },
		{ name: "Privacy policy", url: "/privacy/" },
	],
];

<template>
	<a class="button skip" href="#content">Skip to the content</a>
	<SiteHeader />
	<main id="content">
		<router-view />
	</main>
	<SiteFooter />
	<WebMcp />
</template>

<script setup lang="ts">
import { useHead } from "@unhead/vue";
import SiteFooter from "@/components/SiteFooter.vue";
import SiteHeader from "@/components/SiteHeader.vue";
import WebMcp from "@/components/WebMcp.vue";
import { SITE_TITLE } from "@/config";

useHead({
	titleTemplate: (title) =>
		title && title !== SITE_TITLE ? `${title} | DeviceSDK` : SITE_TITLE,
	meta: [
		{ property: "og:site_name", content: "DeviceSDK" },
		{ property: "og:locale", content: "en_US" },
		{ name: "twitter:card", content: "summary_large_image" },
		{ name: "twitter:site", content: "@devicesdk" },
	],
});
</script>

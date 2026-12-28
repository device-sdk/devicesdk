// The API reference at /api/ uses Swagger UI from this site, not from a CDN.
import { copyFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const source = dirname(createRequire(import.meta.url).resolve("swagger-ui-dist/package.json"));
for (const file of ["swagger-ui.css", "swagger-ui-bundle.js"]) {
	copyFileSync(join(source, file), join("static/api", file));
}

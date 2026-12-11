import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { openApiText } from "./openapi.js";

/** Writes the docs site's /openapi.json source: `npm run openapi -w @jade/api`. */
export const OPENAPI_FILE = fileURLToPath(new URL("../../../web/content/openapi.json", import.meta.url));

writeFileSync(OPENAPI_FILE, openApiText());
console.log(`wrote ${OPENAPI_FILE}`);

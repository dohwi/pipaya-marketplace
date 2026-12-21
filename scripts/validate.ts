import { CANARY_FILE, LISTING_FILE, type Listings, type PreviewPins, previewListings, readJson, validateListings } from "./lib.ts";

const src = readJson<Listings>(LISTING_FILE);
const errs = validateListings(src);
if (!errs.length) previewListings(src, readJson<PreviewPins>(CANARY_FILE), errs);
if (errs.length) { console.error(errs.map((e) => `- ${e}`).join("\n")); process.exit(1); }
console.log("marketplace.json and canary.json ok");

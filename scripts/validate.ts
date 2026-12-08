import { CANARY_FILE, LISTING_FILE, type Listings, type Overlay, canaryListings, readJson, validateListings } from "./lib.ts";

const src = readJson<Listings>(LISTING_FILE);
const errs = validateListings(src);
const overlay: string[] = [];
const canary = canaryListings(src, readJson<Overlay>(CANARY_FILE), overlay);
errs.push(...overlay, ...validateListings(canary).map((e) => `canary: ${e}`));
if (errs.length) { console.error(errs.map((e) => `- ${e}`).join("\n")); process.exit(1); }
console.log("marketplace.json and canary.json ok");

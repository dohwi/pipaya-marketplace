import { readFileSync } from "node:fs";
import { join } from "node:path";

export const ROOT = join(import.meta.dir, "..");
export const LISTING_FILE = join(ROOT, "marketplace.json");
export const INDEX_FILE = join(ROOT, "index.json");
/** Explicit preview pins and the legacy URL for the same index. */
export const CANARY_FILE = join(ROOT, "canary.json");
export const CANARY_INDEX_FILE = join(ROOT, "canary-index.json");

/** What a maintainer writes: only where the extension lives. Everything else is read from the source. */
export type Listing = {
	id: string; kind?: "server" | "client"; repo: string; dir?: string; ref: string; sha256?: string; commit?: string;
	/** Retired: why, in a line (shown on the card). Still installable, offered after the live ones. */
	deprecated?: string;
	/** Id of the listing that takes its place (must be in this catalog); the app points there. */
	replacedBy?: string;
};
export type Listings = { name: string; description?: string; extensions: Listing[] };

/** What the app and the CLI read (generated into index.json). */
export type Source = { type: "url"; url: string; sha256: string } | { type: "git"; repo: string; dir?: string; ref: string; commit: string };
export type Entry = {
	id: string; kind: "server" | "client"; name: string; description: string; descriptions?: Record<string, string>; version: string;
	author?: string; license?: string; homepage?: string; source: Source;
	/** Server only: id of the client extension it needs (`pipaya.companion`); the app offers to install both. */
	companion?: string;
	/** Copied from the listing: retired, and why. */
	deprecated?: string;
	/** Copied from the listing: the id that replaces it. */
	replacedBy?: string;
};
export type Catalog = { name: string; description?: string; extensions: Entry[]; previews?: Entry[] };

export const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const REPO = /^[\w.-]+\/[\w.-]+$/;
export const REF = /^[\w][\w./-]*$/;
/** A folder inside the repository: relative, no "..", no leading slash. */
export const DIR = /^(?!.*(^|\/)\.\.?(\/|$))[\w.-]+(\/[\w.-]+)*$/;
export const HEX64 = /^[0-9a-f]{64}$/;
export const HEX40 = /^[0-9a-f]{40}$/;

export const readJson = <T>(file: string): T => JSON.parse(readFileSync(file, "utf8"));
export const sha256Hex = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");

/** Problems in the hand-written file; empty = valid. Works offline. */
export function validateListings(c: Listings, root = ROOT): string[] {
	const errs: string[] = [];
	const seen = new Set<string>();
	if (!c.name) errs.push("name is required");
	if (!Array.isArray(c.extensions)) return [...errs, "extensions must be an array"];
	const ids = new Set(c.extensions.map((e) => e?.id));
	for (const e of c.extensions) {
		const at = `extension "${e.id}"`;
		if (e.deprecated !== undefined && (typeof e.deprecated !== "string" || !e.deprecated.trim() || e.deprecated.length > 300)) errs.push(`${at}: deprecated must be a reason of 1-300 characters`);
		if (e.replacedBy !== undefined) {
			if (e.deprecated === undefined) errs.push(`${at}: replacedBy needs deprecated`);
			if (typeof e.replacedBy !== "string" || !ids.has(e.replacedBy) || e.replacedBy === e.id) errs.push(`${at}: replacedBy must name another extension of this catalog`);
		}
		if (!ID.test(e.id ?? "")) errs.push(`${at}: id must be lowercase letters, digits and dashes`);
		if (seen.has(e.id)) errs.push(`${at}: duplicate id`);
		seen.add(e.id);
		if (!e.repo) { errs.push(`${at}: "repo" is required`); continue; }
		if (!REPO.test(e.repo!)) errs.push(`${at}: repo must be owner/name`);
		if (e.dir !== undefined && !DIR.test(e.dir)) errs.push(`${at}: dir must be a folder inside the repo (no "..", no leading "/")`);
		if (!e.ref || !REF.test(e.ref) || e.ref === "main" || e.ref === "master") errs.push(`${at}: ref must be a tag or commit, not a branch`);
		if (e.kind === "server") {
			// A server extension is the repository itself: pin the exact commit the tag points to.
			if (!HEX40.test(e.commit ?? "")) errs.push(`${at}: commit must be 40 lowercase hex characters (run scripts/pin.ts)`);
		} else if (!HEX64.test(e.sha256 ?? "")) errs.push(`${at}: sha256 must be 64 lowercase hex characters (run scripts/pin.ts)`);
	}
	return errs;
}

export type PreviewPins = { extensions: Pick<Listing, "id" | "ref" | "sha256" | "commit">[] };

/** Pipaya versions use safe integers without leading zeroes. */
export function versionParts(v: string, preview = false): number[] | null {
	const pattern = preview ? /^(\d+)\.(\d+)\.(\d+)-canary\.(\d+)$/ : /^(\d+)\.(\d+)\.(\d+)$/;
	const parts = pattern.exec(v)?.slice(1);
	return parts?.every((p) => Number.isSafeInteger(Number(p)) && String(Number(p)) === p) ? parts.map(Number) : null;
}

/** Compare release cores only: a canary of the same core always precedes stable. */
export const compareCore = (a: number[], b: number[]) => a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!;

/** Only a new ref and its own pin may differ. Never inherit a stable pin. */
export function previewListings(stable: Listings, pins: PreviewPins, errs: string[]): Listing[] {
	const previews: Listing[] = [];
	if (!Array.isArray(pins?.extensions)) { errs.push("canary.json: extensions must be an array"); return previews; }
	const seen = new Set<string>();
	for (const p of pins.extensions) {
		const at = `canary.json: "${p?.id}"`;
		const base = stable.extensions.find((l) => l.id === p?.id);
		if (!base) { errs.push(`${at}: must name an existing extension`); continue; }
		if (seen.has(p.id)) errs.push(`${at}: duplicate id`);
		seen.add(p.id);
		const pin = base.kind === "server" ? "commit" : "sha256";
		for (const k of Object.keys(p)) if (!["id", "ref", pin].includes(k)) errs.push(`${at}: unexpected field "${k}"`);
		const prefix = `${base.id}-v`;
		if (typeof p.ref !== "string" || !p.ref.startsWith(prefix) || !versionParts(p.ref.slice(prefix.length), true)) errs.push(`${at}: expected ${prefix}X.Y.Z-canary.N`);
		const hash = p[pin];
		if (typeof hash !== "string" || !(pin === "commit" ? HEX40 : HEX64).test(hash)) errs.push(`${at}: invalid ${pin}`);
		previews.push({ ...base, ref: p.ref, [pin]: hash });
	}
	return previews;
}

export function loadIndex(): Catalog {
	return readJson<Catalog>(INDEX_FILE);
}

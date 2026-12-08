import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const ROOT = join(import.meta.dir, "..");
export const LISTING_FILE = join(ROOT, "marketplace.json");
export const INDEX_FILE = join(ROOT, "index.json");
/** Canary channel: changes on top of marketplace.json, built into canary-index.json. */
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
export type Catalog = { name: string; description?: string; extensions: Entry[] };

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

/**
 * canary.json: each entry changes the stable listing of the same id (fields merged over it), drops it (`"removed": true`)
 * or, for a new id, adds a full listing at the end.
 */
const LISTING_KEYS = new Set(["id", "kind", "repo", "dir", "ref", "sha256", "commit", "deprecated", "replacedBy", "removed"]);
export type Overlay = { extensions: (Partial<Listing> & { id: string; removed?: true })[] };

/** The canary listings: stable ones with the overlay applied. Problems with the overlay itself go to `errs`. */
export function canaryListings(stable: Listings, overlay: Overlay, errs: string[] = []): Listings {
	if (!overlay || !Array.isArray(overlay.extensions)) { errs.push("canary.json: extensions must be an array"); return stable; }
	const extensions = stable.extensions.map((l) => ({ ...l }));
	const seen = new Set<string>();
	for (const o of overlay.extensions) {
		if (typeof o?.id !== "string" || !o.id) { errs.push("canary.json: every entry needs an id"); continue; }
		if (seen.has(o.id)) errs.push(`canary.json: duplicate id "${o.id}"`);
		for (const k of Object.keys(o)) if (!LISTING_KEYS.has(k)) errs.push(`canary.json: "${o.id}" has unknown field "${k}"`);
		seen.add(o.id);
		const i = extensions.findIndex((l) => l.id === o.id);
		if ("removed" in o) {
			if (o.removed !== true || Object.keys(o).length !== 2) errs.push(`canary.json: "${o.id}" removed must be true and stand alone`);
			else if (i < 0) errs.push(`canary.json: "${o.id}" is removed but not listed in marketplace.json`);
			else extensions.splice(i, 1);
			continue;
		}
		if (i >= 0) extensions[i] = { ...extensions[i]!, ...o };
		else extensions.push({ ...o } as Listing);
	}
	return { ...stable, extensions };
}

export function loadIndex(): Catalog {
	return readJson<Catalog>(INDEX_FILE);
}

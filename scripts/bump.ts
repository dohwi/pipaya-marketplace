#!/usr/bin/env bun
// Usage: bun scripts/bump.ts   move every listing to the newest `<id>-v<version>` tag of its repo, then rebuild index.json and canary-index.json
//
// The release of an extension is its tag: once `<id>-v1.2.3` exists, this pins it (commit or sha256, same as pin.ts)
// and the catalog follows. CI runs it on a timer, so a maintainer only bumps the version in the extension's package.json.
import { writeFileSync } from "node:fs";
import { type Listing, type Listings, LISTING_FILE, compareCore, versionParts, readJson, sha256Hex } from "./lib.ts";
import { buildBoth } from "./build-index.ts";

/** The newest release tag of `id` among `tags` (`<id>-v<x.y.z>`), or undefined. */
export function latestTag(id: string, tags: string[]): string | undefined {
	let best: { tag: string; v: number[] } | undefined;
	for (const tag of tags) {
		if (!tag.startsWith(`${id}-v`)) continue;
		const v = versionParts(tag.slice(id.length + 2));
		if (v && (!best || compareCore(v, best.v) > 0)) best = { tag, v };
	}
	return best?.tag;
}

/** The version a listing's ref names, when it is a release tag of its id. */
const refVersion = (l: Listing) => (l.ref.startsWith(`${l.id}-v`) ? versionParts(l.ref.slice(l.id.length + 2)) : null);

type Get = typeof fetch;

async function tagsOf(repo: string, id: string, get: Get, headers: Record<string, string>): Promise<string[]> {
	const r = await get(`https://api.github.com/repos/${repo}/git/matching-refs/tags/${id}-v`, { headers });
	if (!r.ok) throw new Error(`${id}: cannot list tags of ${repo} (${r.status})`);
	return ((await r.json()) as { ref: string }[]).map((t) => t.ref.replace(/^refs\/tags\//, ""));
}

/** Move each listing to its newest tag. Returns what moved (`id old -> new`); `src` is changed in place. */
export async function bump(src: Listings, o: { fetch?: Get; token?: string } = {}): Promise<string[]> {
	const get = o.fetch ?? fetch;
	const headers: Record<string, string> = { Accept: "application/vnd.github+json", ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}) };
	const moved: string[] = [];
	for (const l of src.extensions) {
		const tag = latestTag(l.id, await tagsOf(l.repo, l.id, get, headers));
		const have = refVersion(l);
		const want = tag ? versionParts(tag.slice(l.id.length + 2)) : null;
		// Never move back, and leave a listing pinned to something other than a release tag alone.
		if (!tag || !want || !have || compareCore(want, have) <= 0) continue;
		if (l.kind === "server") {
			const r = await get(`https://api.github.com/repos/${l.repo}/commits/${tag}`, { headers });
			const sha = r.ok ? ((await r.json()) as { sha?: string }).sha : undefined;
			if (!sha) throw new Error(`${l.id}: cannot resolve ${l.repo}@${tag} (${r.status})`);
			l.commit = sha;
		} else {
			const url = `https://raw.githubusercontent.com/${l.repo}/${tag}/${l.dir ? `${l.dir}/` : ""}dist/${l.id}.json`;
			const r = await get(url);
			if (!r.ok) throw new Error(`${l.id}: cannot download ${url} (${r.status})`);
			l.sha256 = sha256Hex(await r.text());
		}
		moved.push(`${l.id} ${l.ref} -> ${tag}`);
		l.ref = tag;
	}
	return moved;
}

if (import.meta.main) {
	const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
	const src = readJson<Listings>(LISTING_FILE);
	const moved = await bump(src, { token });
	if (!moved.length) { console.log("every listing is on its newest tag"); process.exit(0); }
	// Build first: a tag whose package does not read stops here, before anything is written.
	// Re-evaluate preview eligibility against the new stable versions without editing canary.json.
	const out = await buildBoth(src, { token });
	writeFileSync(LISTING_FILE, JSON.stringify(src, null, 2) + "\n");
	for (const [file, text] of out) writeFileSync(file, text);
	console.log(moved.join("\n"));
}

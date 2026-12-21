#!/usr/bin/env bun
// Build one catalog from stable listings and optional preview pins; mirror it at the legacy URL.
//   bun scripts/build-index.ts           write index.json and canary-index.json
//   bun scripts/build-index.ts --check   exit 1 when either is stale (CI)
// Name, version and description come from the extension (package.json or the client package's manifest);
// the license comes from the GitHub repository. Set GITHUB_TOKEN to avoid API rate limits.
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { CANARY_FILE, CANARY_INDEX_FILE, type Catalog, type Entry, ID, INDEX_FILE, LISTING_FILE, type Listing, type Listings, type PreviewPins, compareCore, versionParts, ROOT, previewListings, readJson, sha256Hex, validateListings } from "./lib.ts";

/** `pipaya.descriptions` of package.json: `{ "ko": "...", "en": "..." }`; anything malformed is dropped. */
const translations = (pkg: any): { descriptions?: Record<string, string> } => {
	const raw = pkg?.pipaya?.descriptions;
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const d = Object.fromEntries(Object.entries(raw).filter(([k, v]) => /^[A-Za-z]{2,3}(-[A-Za-z0-9]+)*$/.test(k) && typeof v === "string" && v.length > 0 && v.length <= 500));
	return Object.keys(d).length ? { descriptions: d as Record<string, string> } : {};
};

const authorName = (a: unknown) => (typeof a === "string" ? a : (a as { name?: string } | undefined)?.name);

type Options = { root?: string; fetch?: typeof fetch; token?: string; pins?: PreviewPins };

async function buildEntries(listings: Listing[], o: Options, preview = false): Promise<Entry[]> {
	const get = o.fetch ?? fetch;
	const extensions: Entry[] = [];
	const retired = (l: Listing) => ({ ...(l.deprecated ? { deprecated: l.deprecated.trim() } : {}), ...(l.replacedBy ? { replacedBy: l.replacedBy } : {}) });
	for (const l of listings) {
		const headers: Record<string, string> = { Accept: "application/vnd.github+json", ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}) };
		if (l.kind === "server") {
			const at0 = l.dir ? `${l.dir}/` : "";
			const raw = await get(`https://raw.githubusercontent.com/${l.repo}/${l.ref}/${at0}package.json`);
			if (preview && raw.status === 404) continue;
			if (!raw.ok) throw new Error(`${l.id}: cannot read ${at0}package.json of ${l.repo}@${l.ref} (${raw.status})`);
			const pkg = JSON.parse(await raw.text());
			const at = await get(`https://api.github.com/repos/${l.repo}/commits/${l.ref}`, { headers });
			if (preview && at.status === 404) continue;
			const sha = at.ok ? ((await at.json()) as { sha?: string }).sha : undefined;
			if (sha !== l.commit) throw new Error(`${l.id}: ${l.ref} points to ${sha ?? "an unknown commit"}, listed ${l.commit} (run scripts/pin.ts)`);
			extensions.push({
				id: l.id, kind: "server", name: pkg.pipaya?.title ?? pkg.name ?? l.id, description: pkg.description ?? "", ...translations(pkg), version: pkg.version,
				...(typeof pkg.pipaya?.companion === "string" && ID.test(pkg.pipaya.companion) && pkg.pipaya.companion.length <= 80 ? { companion: pkg.pipaya.companion } : {}),
				author: authorName(pkg.author) ?? l.repo!.split("/")[0], ...(pkg.license ? { license: pkg.license } : {}),
				homepage: `https://github.com/${l.repo}${l.dir ? `/tree/${l.ref}/${l.dir}` : ""}`, source: { type: "git", repo: l.repo!, ...(l.dir ? { dir: l.dir } : {}), ref: l.ref!, commit: l.commit! },
				...retired(l),
			});
			continue;
		}
		const url = `https://raw.githubusercontent.com/${l.repo}/${l.ref}/${l.dir ? `${l.dir}/` : ""}dist/${l.id}.json`;
		const res = await get(url);
		if (preview && res.status === 404) continue;
		if (!res.ok) throw new Error(`${l.id}: cannot download ${url} (${res.status})`);
		const text = await res.text();
		const got = sha256Hex(text);
		if (got !== l.sha256) throw new Error(`${l.id}: sha256 mismatch (listed ${l.sha256}, got ${got})`);
		const m = JSON.parse(text).manifest;
		if (m?.id !== l.id) throw new Error(`${l.id}: package id is "${m?.id}"`);
		const pr = await get(`https://raw.githubusercontent.com/${l.repo}/${l.ref}/${l.dir ? `${l.dir}/` : ""}package.json`);
		let pkgJson: unknown;
		try { pkgJson = pr.ok ? JSON.parse(await pr.text()) : undefined; } catch { /* optional */ }
		const lr = await get(`https://api.github.com/repos/${l.repo}/license?ref=${l.ref}`, { headers });
		const spdx = lr.ok ? ((await lr.json()) as { license?: { spdx_id?: string } }).license?.spdx_id : undefined;
		extensions.push({
			id: l.id, kind: "client", name: m.name, description: m.description ?? "", ...translations(pkgJson), version: m.version,
			author: l.repo!.split("/")[0], ...(spdx && spdx !== "NOASSERTION" ? { license: spdx } : {}),
			homepage: `https://github.com/${l.repo}${l.dir ? `/tree/${l.ref}/${l.dir}` : ""}`, source: { type: "url", url, sha256: l.sha256! },
			...retired(l),
		});
	}
	return extensions;
}

export async function buildIndex(src: Listings, o: Options = {}): Promise<Catalog> {
	const errs = validateListings(src, o.root ?? ROOT);
	const candidates = errs.length ? [] : previewListings(src, o.pins === undefined ? { extensions: [] } : o.pins, errs);
	if (errs.length) throw new Error(errs.join("\n"));
	const extensions = await buildEntries(src.extensions, o);
	const cores = new Map<string, number[]>();
	for (const e of extensions) {
		const core = typeof e.version === "string" && versionParts(e.version);
		if (!core) throw new Error(`${e.id}: expected a stable X.Y.Z version`);
		cores.set(e.id, core);
	}
	// Do not fetch superseded tags. A withdrawn preview (404) is also omitted.
	const active = candidates.filter((l) => compareCore(versionParts(l.ref.slice(l.id.length + 2), true)!, cores.get(l.id)!) > 0);
	const previews = await buildEntries(active, o, true);
	for (const e of previews) {
		const ref = active.find((l) => l.id === e.id)!.ref;
		if (typeof e.version !== "string" || ref !== `${e.id}-v${e.version}`) throw new Error(`${e.id}: preview version must match ${ref}`);
	}
	return { name: src.name, ...(src.description ? { description: src.description } : {}), extensions, ...(previews.length ? { previews } : {}) };
}

export async function buildBoth(src: Listings, o: Options = {}): Promise<[string, string][]> {
	const pins = o.pins ?? readJson<PreviewPins>(CANARY_FILE);
	const text = JSON.stringify(await buildIndex(src, { ...o, pins }), null, 2) + "\n";
	return [[INDEX_FILE, text], [CANARY_INDEX_FILE, text]];
}

if (import.meta.main) {
	const out = await buildBoth(readJson<Listings>(LISTING_FILE), { token: process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN });
	let stale = false;
	for (const [file, next] of out) {
		const name = basename(file);
		if (process.argv.includes("--check")) {
			let cur = "";
			try { cur = readFileSync(file, "utf8"); } catch { /* missing */ }
			if (cur !== next) { console.error(`${name} is stale: run \`bun scripts/build-index.ts\` and commit it`); stale = true; } else console.log(`${name} up to date`);
		} else {
			writeFileSync(file, next);
			console.log(`wrote ${name}`);
		}
	}
	if (stale) process.exit(1);
}

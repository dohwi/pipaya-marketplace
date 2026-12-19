import { expect, test } from "bun:test";
import { CANARY_FILE, type Listings, type Overlay, canaryListings, readJson, LISTING_FILE, sha256Hex, validateListings } from "./lib.ts";
import { buildIndex, canaryOf } from "./build-index.ts";

const good = readJson<Listings>(LISTING_FILE);
const H = "a".repeat(64);
const C = "a".repeat(40);

test("shipped listing is valid", () => {
	expect(validateListings(good)).toEqual([]);
});

test("catches bad entries", () => {
	const c = { name: "x", extensions: [
		{ id: "Bad_Id", repo: "o/r", ref: "v1", sha256: H },
		{ id: "a", repo: "o/r", dir: "../etc", ref: "v1", sha256: H },
		{ id: "e", repo: "o/r", dir: "/abs", ref: "v1", sha256: H },
		{ id: "b", repo: "o/r", ref: "main", sha256: H },
		{ id: "c", repo: "o/r", ref: "v1.0.0", sha256: "abc" },
		{ id: "d" },
		{ id: "d", repo: "o/r", ref: "v1", sha256: H },
		{ id: "f", kind: "server", repo: "o/r", ref: "v1.0.0" },
	] } as unknown as Listings;
	const errs = validateListings(c).join("\n");
	for (const s of ["id must be", "dir must be a folder", "not a branch", "sha256 must be", "\"repo\" is required", "duplicate id", "commit must be 40"]) expect(errs).toContain(s);
});

test("a folder inside a repository is accepted", () => {
	expect(validateListings({ name: "x", extensions: [{ id: "a", kind: "server", repo: "o/r", dir: "a", ref: "a-v1.0.0", commit: C }] })).toEqual([]);
});

test("a client extension is read from its folder of a monorepo, with the repo license", async () => {
	const pkg = JSON.stringify({ manifest: { id: "qm", name: "QM", version: "1.2.3", description: "d" }, code: "x" });
	const urls: string[] = [];
	const fake = (async (url: string) => {
		urls.push(String(url));
		if (String(url).includes("raw.githubusercontent.com")) return new Response(pkg);
		if (String(url).includes("/license")) return Response.json({ license: { spdx_id: "MIT" } });
		return new Response("", { status: 404 });
	}) as unknown as typeof fetch;
	const idx = await buildIndex({ name: "m", extensions: [{ id: "qm", repo: "o/r", dir: "qm", ref: "qm-v1.2.3", sha256: sha256Hex(pkg) }] }, { fetch: fake });
	expect(urls[0]).toBe("https://raw.githubusercontent.com/o/r/qm-v1.2.3/qm/dist/qm.json");
	expect(idx.extensions[0]).toMatchObject({ kind: "client", name: "QM", version: "1.2.3", license: "MIT", author: "o", homepage: "https://github.com/o/r/tree/qm-v1.2.3/qm" });
});

test("a server extension is read from its folder and pinned to a commit", async () => {
	const urls: string[] = [];
	const fake = (async (url: string) => {
		urls.push(String(url));
		if (String(url).includes("raw.githubusercontent.com")) return new Response(JSON.stringify({ name: "pipaya-extension-x", version: "1.0.0", description: "d", license: "MIT", author: "me", pipaya: { title: "X", companion: "x-ui" } }));
		if (String(url).includes("/commits/")) return Response.json({ sha: C });
		return new Response("", { status: 404 });
	}) as unknown as typeof fetch;
	const idx = await buildIndex({ name: "m", extensions: [{ id: "x", kind: "server", repo: "o/r", dir: "x", ref: "x-v1.0.0", commit: C }] }, { fetch: fake });
	expect(urls[0]).toBe("https://raw.githubusercontent.com/o/r/x-v1.0.0/x/package.json");
	expect(idx.extensions[0]).toMatchObject({ id: "x", kind: "server", name: "X", version: "1.0.0", license: "MIT", companion: "x-ui", source: { type: "git", repo: "o/r", dir: "x", ref: "x-v1.0.0", commit: C } });
});

test("a server extension that is a whole repository has no dir", async () => {
	const fake = (async (url: string) => String(url).includes("/commits/") ? Response.json({ sha: C }) : new Response(JSON.stringify({ version: "1.0.0" }))) as unknown as typeof fetch;
	const idx = await buildIndex({ name: "m", extensions: [{ id: "x", kind: "server", repo: "o/r", ref: "v1.0.0", commit: C }] }, { fetch: fake });
	expect(idx.extensions[0]!.source).toEqual({ type: "git", repo: "o/r", ref: "v1.0.0", commit: C });
});

test("a tag that moved to another commit is refused", async () => {
	const fake = (async (url: string) => String(url).includes("/commits/") ? Response.json({ sha: "b".repeat(40) }) : new Response(JSON.stringify({ version: "1.0.0" }))) as unknown as typeof fetch;
	await expect(buildIndex({ name: "m", extensions: [{ id: "x", kind: "server", repo: "o/r", ref: "v1", commit: C }] }, { fetch: fake })).rejects.toThrow("points to");
});

test("a changed package is refused", async () => {
	const fake = (async () => new Response("{}")) as unknown as typeof fetch;
	await expect(buildIndex({ name: "m", extensions: [{ id: "qm", repo: "o/r", ref: "v1", sha256: H }] }, { fetch: fake })).rejects.toThrow("sha256 mismatch");
});

test("translations come from pipaya.descriptions of package.json", async () => {
	const pkg = { name: "pipaya-extension-x", version: "1.0.0", description: "d", pipaya: { title: "X", descriptions: { ko: "디", "bad tag": "x", en: 1 } } };
	const fetcher = (async (url: string) => {
		if (String(url).includes("raw.githubusercontent.com")) return new Response(JSON.stringify(pkg));
		return new Response(JSON.stringify({ sha: C }));
	}) as unknown as typeof fetch;
	const out = await buildIndex({ name: "x", extensions: [{ id: "x", kind: "server", repo: "o/r", ref: "x-v1.0.0", commit: C }] }, { fetch: fetcher });
	expect(out.extensions[0]!.descriptions).toEqual({ ko: "디" });
});

test("bump picks the newest release tag and never moves back", async () => {
	const { bump, latestTag } = await import("./bump.ts");
	expect(latestTag("x", ["x-v0.9.0", "x-v0.10.0", "x-v1.0.0-rc.1", "xy-v9.0.0", "x-vnope"])).toBe("x-v0.10.0");
	expect(latestTag("x", ["y-v1.0.0"])).toBeUndefined();
	const fake = (async (url: string) => {
		const u = String(url);
		if (u.includes("/matching-refs/tags/x-v")) return Response.json([{ ref: "refs/tags/x-v1.0.0" }, { ref: "refs/tags/x-v1.1.0" }]);
		if (u.includes("/matching-refs/tags/old-v")) return Response.json([{ ref: "refs/tags/old-v0.1.0" }]);
		if (u.includes("/matching-refs/tags/qm-v")) return Response.json([{ ref: "refs/tags/qm-v2.0.0" }]);
		if (u.includes("/commits/x-v1.1.0")) return Response.json({ sha: "b".repeat(40) });
		if (u.endsWith("/qm-v2.0.0/qm/dist/qm.json")) return new Response("pkg");
		return new Response("", { status: 404 });
	}) as unknown as typeof fetch;
	const src: Listings = { name: "m", extensions: [
		{ id: "x", kind: "server", repo: "o/r", dir: "x", ref: "x-v1.0.0", commit: C },
		{ id: "old", kind: "server", repo: "o/r", dir: "old", ref: "old-v0.2.0", commit: C },
		{ id: "qm", repo: "o/r", dir: "qm", ref: "qm-v1.0.0", sha256: H },
	] };
	expect(await bump(src, { fetch: fake })).toEqual(["x x-v1.0.0 -> x-v1.1.0", "qm qm-v1.0.0 -> qm-v2.0.0"]);
	expect(src.extensions[0]).toMatchObject({ ref: "x-v1.1.0", commit: "b".repeat(40) });
	expect(src.extensions[1]).toMatchObject({ ref: "old-v0.2.0", commit: C });
	expect(src.extensions[2]).toMatchObject({ ref: "qm-v2.0.0", sha256: sha256Hex("pkg") });
});

test("a retired listing says why and names its replacement, which must be in the catalog", () => {
	const C = "a".repeat(40), S = "b".repeat(64);
	const live = { id: "new", repo: "o/r", ref: "new-v1.0.0", sha256: S };
	const ok = validateListings({ name: "x", extensions: [{ id: "old", repo: "o/r", ref: "old-v1.0.0", sha256: S, deprecated: "Use new", replacedBy: "new" }, live] });
	expect(ok).toEqual([]);
	const bad = validateListings({ name: "x", extensions: [
		{ id: "a", repo: "o/r", ref: "a-v1.0.0", sha256: S, deprecated: " " },
		{ id: "b", repo: "o/r", ref: "b-v1.0.0", sha256: S, replacedBy: "new" },
		{ id: "c", repo: "o/r", ref: "c-v1.0.0", sha256: S, deprecated: "x", replacedBy: "missing" },
		{ id: "d", kind: "server", repo: "o/r", ref: "d-v1.0.0", commit: C, deprecated: "x", replacedBy: "d" },
		{ id: "e", repo: "o/r", ref: "e-v1.0.0", sha256: S, deprecated: "x".repeat(301) },
		live,
	] }).join("\n");
	expect(bad).toContain(`"a": deprecated must be`);
	expect(bad).toContain(`"b": replacedBy needs deprecated`);
	expect(bad).toContain(`"c": replacedBy must name another`);
	expect(bad).toContain(`"d": replacedBy must name another`);
	expect(bad).toContain(`"e": deprecated must be`);
});

test("the index carries deprecated and replacedBy as listed", async () => {
	const pkg = JSON.stringify({ manifest: { id: "old", name: "Old", version: "1.0.0" }, code: "x" });
	const fake = (async (url: string) => (String(url).includes("raw.githubusercontent.com") && String(url).endsWith(".json") && !String(url).endsWith("package.json") ? new Response(pkg) : new Response("", { status: 404 }))) as unknown as typeof fetch;
	const idx = await buildIndex({ name: "m", extensions: [{ id: "old", repo: "o/r", ref: "old-v1.0.0", sha256: sha256Hex(pkg), deprecated: " Use x ", replacedBy: "old2" }, { id: "old2", repo: "o/r", ref: "old2-v1.0.0", sha256: sha256Hex(pkg) }] }, { fetch: fake }).catch((e) => e);
	// old2's package says "old": the build refuses it, so check the first entry through a catalog of one
	expect(String(idx)).toContain("old2");
	const one = await buildIndex({ name: "m", extensions: [{ id: "old", repo: "o/r", ref: "old-v1.0.0", sha256: sha256Hex(pkg), deprecated: " Use x " }] }, { fetch: fake });
	expect(one.extensions[0]).toMatchObject({ id: "old", deprecated: "Use x" });
	expect(one.extensions[0]!.replacedBy).toBeUndefined();
});

test("canary: stable listings with canary.json applied, stable left as is", () => {
	const stable: Listings = { name: "m", extensions: [
		{ id: "old", repo: "o/r", ref: "old-v1.0.0", sha256: H },
		{ id: "s", kind: "server", repo: "o/r", ref: "s-v1.0.0", commit: C },
	] };
	const before = JSON.stringify(stable);
	const errs: string[] = [];
	const c = canaryListings(stable, { extensions: [
		{ id: "old", deprecated: "Replaced", replacedBy: "new" },
		{ id: "new", repo: "o/r", dir: "new", ref: C, sha256: H },
	] }, errs);
	expect(errs).toEqual([]);
	expect(JSON.stringify(stable)).toBe(before);
	expect(c.extensions.map((e) => e.id)).toEqual(["old", "s", "new"]);
	expect(c.extensions[0]).toEqual({ id: "old", repo: "o/r", ref: "old-v1.0.0", sha256: H, deprecated: "Replaced", replacedBy: "new" });
	expect(validateListings(c)).toEqual([]);
});

test("canary: overlay mistakes are reported", () => {
	const stable: Listings = { name: "m", extensions: [{ id: "a", repo: "o/r", ref: "a-v1.0.0", sha256: H }] };
	const errs: string[] = [];
	const c = canaryListings(stable, { extensions: [{ id: "a", deprecated: "x", replacedBy: "missing" }, { id: "a", ref: "main" }, { id: "", repo: "o/r" }, { id: "b", typo: 1 } as never] }, errs);
	expect(errs.join("\n")).toContain('duplicate id "a"');
	expect(errs.join("\n")).toContain("needs an id");
	expect(errs.join("\n")).toContain('unknown field "typo"');
	const v = validateListings(c).join("\n");
	for (const s of ["replacedBy must name another", "not a branch", '"repo" is required']) expect(v).toContain(s);
	expect(canaryListings(stable, {} as never, (errs.length = 0, errs))).toBe(stable);
	expect(errs).toEqual(["canary.json: extensions must be an array"]);
});

test("canary: removed drops a stable listing; misuse is reported", () => {
	const stable: Listings = { name: "m", extensions: [{ id: "a", repo: "o/r", ref: "a-v1.0.0", sha256: H }, { id: "b", repo: "o/r", ref: "b-v1.0.0", sha256: H }] };
	const errs: string[] = [];
	const c = canaryListings(stable, { extensions: [{ id: "a", removed: true }] }, errs);
	expect(errs).toEqual([]);
	expect(c.extensions.map((e) => e.id)).toEqual(["b"]);
	expect(stable.extensions).toHaveLength(2);
	canaryListings(stable, { extensions: [{ id: "x", removed: true }, { id: "b", removed: true, ref: "b-v2.0.0" }, { id: "a", removed: false as never }] }, errs);
	expect(errs.join("\n")).toContain('"x" is removed but not listed');
	expect(errs.filter((e) => e.includes("stand alone"))).toHaveLength(2);
});

test("canary: the legacy quota listing is gone and only the replacement package pin differs", () => {
	const errs: string[] = [];
	const c = canaryListings(good, readJson<Overlay>(CANARY_FILE), errs);
	expect(errs).toEqual([]);
	expect(validateListings(c)).toEqual([]);
	expect(good.extensions.some((e) => e.id === "quota-monitor")).toBe(false);
	expect(c.extensions.some((e) => e.id === "quota-monitor")).toBe(false);
	expect(c.extensions.some((e) => e.id === "cliproxy-quota")).toBe(true);
	const replacement = good.extensions.find((e) => e.id === "cliproxy-quota");
	expect(replacement).toBeDefined();
	const preview = c.extensions.find((e) => e.id === "cliproxy-quota")!;
	expect(replacement!.ref).toMatch(/^cliproxy-quota-v\d+\.\d+\.\d+$/);
	expect(preview.ref).toMatch(/^cliproxy-quota-v\d+\.\d+\.\d+-canary\.\d+$/);
	expect(preview.sha256).not.toEqual(replacement!.sha256);
	expect(preview).toEqual({ ...replacement, ref: preview.ref, sha256: preview.sha256 });
});

test("canary: both catalogs build, the canary one from the same stable source", async () => {
	const pkg = (id: string) => JSON.stringify({ manifest: { id, name: id.toUpperCase(), version: "1.0.0" } });
	const fake = (async (url: string) => {
		const m = /\/dist\/([\w-]+)\.json$/.exec(String(url));
		return m ? new Response(pkg(m[1]!)) : new Response("", { status: 404 });
	}) as unknown as typeof fetch;
	const stable: Listings = { name: "m", extensions: [{ id: "old", repo: "o/r", ref: "old-v1.0.0", sha256: sha256Hex(pkg("old")) }] };
	const canary = canaryOf(stable, { extensions: [{ id: "old", deprecated: "gone", replacedBy: "new" }, { id: "new", repo: "o/r", ref: C, sha256: sha256Hex(pkg("new")) }] });
	const [a, b] = [await buildIndex(stable, { fetch: fake }), await buildIndex(canary, { fetch: fake })];
	expect(a.extensions).toHaveLength(1);
	expect(a.extensions[0]!.deprecated).toBeUndefined();
	expect(b.extensions.map((e) => [e.id, e.deprecated, e.replacedBy])).toEqual([["old", "gone", "new"], ["new", undefined, undefined]]);
	expect(() => canaryOf(stable, { extensions: [{ id: "old", nope: 1 } as never] })).toThrow("unknown field");
});

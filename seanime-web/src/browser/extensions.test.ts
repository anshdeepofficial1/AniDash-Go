import { describe, expect, it, vi } from "vitest"
import {
    BUILTIN_EXTENSIONS, EXTENSION_PREFIX, clearExtensionClientCache, defaultExtension, extensionState, extensionStreamUrl,
    normalizeExtension, parseExtensionCatalog, parseExtensionResult, resolveExtension
} from "./extensions"

const catalog = { version: 1, extensions: BUILTIN_EXTENSIONS }

describe("server extensions", () => {
    it("accepts native server adapters and rejects browser code manifests", () => {
        const ext = normalizeExtension(BUILTIN_EXTENSIONS[0])
        expect(ext.id).toBe("megaplay")
        expect(ext.runtime).toBe("server")
        expect(parseExtensionCatalog(catalog).map(item => item.id)).toEqual(["megaplay", "zoko", "miruro"])
        for (const bad of [
            { ...BUILTIN_EXTENSIONS[0], runtime: "browser" },
            { ...BUILTIN_EXTENSIONS[0], id: "Bad Id!" },
            { ...BUILTIN_EXTENSIONS[0], name: "" },
            null
        ]) expect(() => normalizeExtension(bad)).toThrow()
        expect(() => parseExtensionCatalog({ version: 1 })).toThrow("Invalid extension catalog")
    })

    it("installs the direct server adapters by default without stored state", () => {
        const state = extensionState()
        expect(state.catalog.some(ext => ext.id === "miruro")).toBe(true)
        expect(state.installed.miruro?.enabled).toBe(true)
        expect(state.installed.megaplay?.enabled).toBe(true)
        expect(state.installed.zoko?.enabled).toBe(true)
        expect(defaultExtension(state)?.id).toBe("megaplay")
    })

    it("builds same-origin extension requests and validates stream responses", () => {
        const url = extensionStreamUrl({ id: "miruro" }, { anilistId: 151807, malId: 52299, episode: 1, title: "Solo Leveling", alt: "Ore dake Level Up na Ken" }, "sub")
        expect(url.startsWith("/api/justanime?")).toBe(true)
        const params = new URL(url, "https://anidash.example").searchParams
        expect(params.get("action")).toBe("extension")
        expect(params.get("ext")).toBe("miruro")
        expect(params.get("id")).toBe("151807")
        expect(params.get("malId")).toBe("52299")
        expect(params.get("category")).toBe("sub")
        const result = parseExtensionResult("miruro", {
            category: "sub",
            requestedCategory: "dub",
            audioFallback: true,
            sources: [
                { url: "/api/media?url=x&hls=1", server: "Miruro · MegaPlay", isDub: false, audioLanguage: "ja" },
                { url: "/api/media?url=video.mp4&hls=0", server: "AnimeGG", type: "mp4", isM3U8: false, isDub: false },
                { url: "http://insecure.example/a.m3u8", server: "Bad" },
                { url: "javascript:alert(1)" }
            ],
            tracks: [{ url: "/api/media?url=sub.vtt", label: "English", kind: "captions" }, { url: "http://bad.example/sub.vtt", label: "Bad" }],
            intro: { start: 0, end: 0 },
            outro: { start: 1300, end: 1400 }
        })
        expect(result.sources).toHaveLength(2)
        expect(result.sources[0].serverId).toBe(EXTENSION_PREFIX + "miruro")
        expect(result.sources[0].isM3U8).toBe(true)
        expect(result.sources[0].type).toBe("hls")
        expect(result.sources[0].audioLanguage).toBe("ja")
        expect(result.sources[1].type).toBe("mp4")
        expect(result.sources[1].isM3U8).toBe(false)
        expect(result.category).toBe("sub")
        expect(result.requestedCategory).toBe("dub")
        expect(result.audioFallback).toBe(true)
        expect(result.tracks).toHaveLength(1)
        expect(result.intro).toBeNull()
        expect(result.outro).toEqual({ start: 1300, end: 1400 })
        expect(() => parseExtensionResult("miruro", { nope: true })).toThrow("invalid stream response")
    })

    it("resolves through the extension endpoint and reports server errors", async () => {
        clearExtensionClientCache()
        const fetchMock = vi.fn()
            .mockResolvedValueOnce(new Response(JSON.stringify({
                category: "dub",
                requestedCategory: "dub",
                audioFallback: false,
                sources: [{ url: "/api/media?url=x&hls=1", server: "Miruro · MegaPlay", isDub: true, audioLanguage: "en" }],
                tracks: [], outro: { start: 1300, end: 1400 }
            }), { status: 200, headers: { "content-type": "application/json" } }))
            .mockResolvedValueOnce(new Response(JSON.stringify({ error: "Miruro could not find this anime" }), { status: 502, headers: { "content-type": "application/json" } }))
        vi.stubGlobal("fetch", fetchMock)
        try {
            const result = await resolveExtension({ id: "miruro" }, { anilistId: 151807, malId: 52299, episode: 1 }, "dub")
            expect(result.sources).toHaveLength(1)
            expect(result.sources[0].isDub).toBe(true)
            expect(result.sources[0].audioLanguage).toBe("en")
            expect(result.category).toBe("dub")
            await expect(resolveExtension({ id: "miruro" }, { anilistId: 151807, episode: 1 }, "sub")).rejects.toThrow("Miruro could not find this anime")
            expect(fetchMock).toHaveBeenCalledTimes(2)
        } finally {
            vi.unstubAllGlobals()
            clearExtensionClientCache()
        }
    })

    it("deduplicates concurrent lookups and reuses fallback-audio responses", async () => {
        clearExtensionClientCache()
        const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
            category: "sub",
            requestedCategory: "dub",
            audioFallback: true,
            sources: [{ url: "/api/media?url=x&hls=1", server: "Miruro · MegaPlay", isDub: false, audioLanguage: "ja" }],
            tracks: []
        }), { status: 200, headers: { "content-type": "application/json" } }))
        vi.stubGlobal("fetch", fetchMock)
        try {
            const media = { anilistId: 42, malId: 4242, episode: 1 }
            const [first, second] = await Promise.all([
                resolveExtension({ id: "miruro" }, media, "dub"),
                resolveExtension({ id: "miruro" }, media, "dub")
            ])
            expect(fetchMock).toHaveBeenCalledTimes(1)
            expect(first.audioFallback).toBe(true)
            expect(second.category).toBe("sub")
            const sub = await resolveExtension({ id: "miruro" }, media, "sub")
            expect(sub.category).toBe("sub")
            expect(sub.audioFallback).not.toBe(true)
            expect(sub.sources[0].audioLanguage).toBe("ja")
            expect(fetchMock).toHaveBeenCalledTimes(1)
        } finally {
            vi.unstubAllGlobals()
            clearExtensionClientCache()
        }
    })
})

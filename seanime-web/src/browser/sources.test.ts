import { describe, expect, it } from "vitest"
import { BUILTIN_PLAYBACK_TEST, CLASSICS_SOURCE, availableBrowserSources, BROWSER_SOURCE_PREFIX, isHlsEpisode, matchingBrowserEpisodes, parseSource } from "./sources"

const json = (episodes: unknown[], id = "licensed") => JSON.stringify({ version: 1, id, name: "Licensed test", episodes })
const item = { mediaId: 101, episode: 2, audio: "dub", url: "https://media.example/ep2.mp4" }

describe("browser sources", () => {
    it("validates and matches exact AniList ID, episode and audio", () => {
        const source = parseSource(json([item, { ...item, audio: "sub", url: "https://media.example/sub.m3u8" }]))
        expect(matchingBrowserEpisodes([source], 101, 2, "dub")).toEqual([{ ...item, sourceId: "licensed", sourceName: "Licensed test", serverId: BROWSER_SOURCE_PREFIX + "licensed" }])
        expect(matchingBrowserEpisodes([source], 101, 3)).toEqual([])
        expect(matchingBrowserEpisodes([source], 102, 2)).toEqual([])
        expect(matchingBrowserEpisodes([source], 101, 2)).toHaveLength(2)
    })
    it("identifies HLS by format or URL", () => {
        expect(isHlsEpisode({url:"https://media.example/ep.m3u8?token=abc"})).toBe(true)
        expect(isHlsEpisode({url:"https://media.example/opaque",format:"hls"})).toBe(true)
        expect(isHlsEpisode({url:"https://media.example/ep.mp4"})).toBe(false)
    })
    it("rejects native extension manifests and unsafe URLs", () => {
        expect(() => parseSource(JSON.stringify({ id: "anime-kai", type: "onlinestream-provider" }))).toThrow("Invalid browser source manifest")
        for (const url of ["http://media.example/ep.mp4", "javascript:alert(1)", "https://user:pass@media.example/ep.mp4"]) {
            expect(() => parseSource(json([{ ...item, url }]))).toThrow()
        }
        expect(() => parseSource(json([null]))).toThrow("Invalid episode record")
        expect(() => parseSource(json([{ ...item, audio: "other" }]))).toThrow()
        expect(() => parseSource(json([]))).toThrow("Manifest contains no episodes")
    })
    it("includes a curated public-domain anime only for its exact media ID", () => {
        expect(matchingBrowserEpisodes(availableBrowserSources(), 6654, 1, "sub")[0]?.sourceId).toBe(CLASSICS_SOURCE.id)
        expect(matchingBrowserEpisodes(availableBrowserSources(), 6654, 2)).toEqual([])
        expect(matchingBrowserEpisodes(availableBrowserSources(), 6654, 1, "dub")).toEqual([])
    })
    it("reserves the diagnostic source and cannot map it to an anime", () => {
        expect(() => parseSource(json([item], BUILTIN_PLAYBACK_TEST.id))).toThrow()
        expect(matchingBrowserEpisodes([], 101, 2)).toEqual([])
        expect(() => parseSource(json([item], CLASSICS_SOURCE.id))).toThrow()
    })
})

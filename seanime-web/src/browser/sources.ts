// SPDX-License-Identifier: GPL-3.0-only
// Browser sources are data only. No third-party executable code or relay.
export type SourceEpisode = { mediaId: number; episode: number; audio: "dub" | "sub"; url: string; format?: "mp4" | "hls" | "webm" }
export type BrowserSource = { id: string; name: string; episodes: SourceEpisode[] }
export const BROWSER_SOURCES_STORAGE_KEY = "anidash.browser.sources.v1"
const KEY = BROWSER_SOURCES_STORAGE_KEY
export const BROWSER_SOURCE_PREFIX = "browser:"
export const BUILTIN_PLAYBACK_TEST = {
    id: "anidash-playback-test",
    name: "AniDash Playback Test",
    url: "/media/anidash-playback-test-v1.mp4",
} as const
// Curated public-domain film; verified AniList identity and Wikimedia Commons license.
export const CLASSICS_SOURCE: BrowserSource = {
    id: "anidash-classics",
    name: "AniDash Classics",
    episodes: [{ mediaId: 6654, episode: 1, audio: "sub", format: "webm", url: "https://upload.wikimedia.org/wikipedia/commons/b/bf/Kouichi_Jun%27ichi_-_Namakura_Gatana_%281917%29_-_4-minute_restored_version.webm" }]
}
export const CLASSICS_FILM = {
    title: "Namakura Gatana (1917)",
    credit: "Jun'ichi Kōuchi · Restored silent film · Public domain",
    licenseUrl: "https://commons.wikimedia.org/wiki/File:Kouichi_Jun%27ichi_-_Namakura_Gatana_(1917)_-_4-minute_restored_version.webm"
} as const
export const ANDROID_SOURCES = ["AniKoto","AnimeKai","AnimeOnsen","AnimePahe","HiAnime","Kaido","AniZone","Gojo","JustAnime"] as const

function https(raw: unknown) {
    if (typeof raw !== "string") throw Error("Invalid media URL")
    const u = new URL(raw)
    if (u.protocol !== "https:" || u.username || u.password) throw Error("Only HTTPS media URLs without credentials are allowed")
    return u.href
}

export function isHlsEpisode(episode: Pick<SourceEpisode, "url" | "format">) {
    return episode.format ? episode.format === "hls" : /\.m3u8(?:$|[?#])/i.test(episode.url)
}

export function parseSource(raw: string): BrowserSource {
    const x = JSON.parse(raw)
    if (!x || x.version !== 1 || !Array.isArray(x.episodes)) {
        throw Error("Invalid browser source manifest: expected version 1 and an episodes array. Seanime scripts and Android extensions are not browser manifests.")
    }
    if (typeof x.id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(x.id) ||
        [BUILTIN_PLAYBACK_TEST.id, CLASSICS_SOURCE.id].includes(x.id) || typeof x.name !== "string" || !x.name.trim() ||
        x.name.length > 100 || x.episodes.length > 10000) throw Error("Invalid browser source manifest: check id, name and episode count.")
    const episodes: SourceEpisode[] = x.episodes.map((e: any) => {
        if (!e || !Number.isSafeInteger(e.mediaId) || e.mediaId <= 0 || !Number.isSafeInteger(e.episode) ||
            e.episode <= 0 || !["dub","sub"].includes(e.audio) ||
            (e.format !== undefined && !["mp4","hls","webm"].includes(e.format))) throw Error("Invalid episode record")
        return { mediaId: e.mediaId, episode: e.episode, audio: e.audio, url: https(e.url),
            ...(e.format ? { format: e.format } : {}) }
    })
    if (!episodes.length) throw Error("Manifest contains no episodes")
    return { id: x.id, name: x.name.trim(), episodes }
}

export function installedSources(): BrowserSource[] {
    try {
        const a = JSON.parse(localStorage.getItem(KEY) || "[]")
        if (!Array.isArray(a)) return []
        // Revalidate saved data, including older manifests that stored no version.
        return a.flatMap(value => {
            try { return [parseSource(JSON.stringify({ ...value, version: 1 }))] } catch { return [] }
        })
    } catch { return [] }
}

export function availableBrowserSources(): BrowserSource[] {
    return [CLASSICS_SOURCE, ...installedSources()]
}

export function installSource(source: BrowserSource) {
    const checked = parseSource(JSON.stringify({ ...source, version: 1 }))
    localStorage.setItem(KEY, JSON.stringify([...installedSources().filter(s => s.id !== checked.id), checked]))
    window.dispatchEvent(new Event("anidash-sources"))
}
export function removeSource(id: string) {
    localStorage.setItem(KEY, JSON.stringify(installedSources().filter(s => s.id !== id)))
    window.dispatchEvent(new Event("anidash-sources"))
}

// Match exact AniList media/episode/audio IDs; never map a sample clip to a real anime.
export function matchingBrowserEpisodes(sources: BrowserSource[], mediaId: number, episode: number, audio?: SourceEpisode["audio"]) {
    return sources.flatMap(source => source.episodes
        .filter(e => e.mediaId === mediaId && e.episode === episode && (!audio || e.audio === audio))
        .map(e => ({ ...e, sourceId: source.id, sourceName: source.name, serverId: BROWSER_SOURCE_PREFIX + source.id })))
}

export function officialLinks(media:any):{title:string;site:string;url:string}[]{return (Array.isArray(media?.streamingEpisodes)?media.streamingEpisodes:[]).flatMap((e:any)=>{try{const url=https(e.url),h=new URL(url).hostname.toLowerCase();if(!["crunchyroll.com","netflix.com","hulu.com","hidive.com","amazon.com","primevideo.com","disneyplus.com","youtube.com","youtu.be","bilibili.tv","tubitv.com","retrocrush.tv"].some(d=>h===d||h.endsWith("."+d)))return [];return [{title:String(e.title||"Watch on provider"),site:String(e.site||h),url}]}catch{return []}})}

export function officialSeriesLinks(media:any):{title:string;site:string;url:string}[]{return officialLinks({streamingEpisodes:(Array.isArray(media?.externalLinks)?media.externalLinks:[]).filter((x:any)=>x.type==="STREAMING").map((x:any)=>({...x,title:"Open series on "+x.site}))})}

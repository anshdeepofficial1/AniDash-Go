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



// HTTP addons use a data-only, browser-ready subset of the Stremio protocol.
export const HTTP_ADDON_STORAGE_KEY = "anidash.http.addons.v1"
export const HTTP_ADDON_PREFIX = "addon:"
export const OPEN_ADDON_PATH = "/addons/anidash-open/manifest.json"
export const OPEN_ADDON_ID = "org.anidash.open"
type AddonKind = "movie" | "series" | "anime"
export type HttpAddon = {id:string; name:string; manifestUrl:string; version:string; types:AddonKind[]; prefixes:string[]}
export type AddonStream = {url:string; format:"mp4"|"webm"|"hls"; audio:"sub"|"dub"|"unknown"}
type AddonState = {addons:HttpAddon[]; defaultId:string|null}
function publicHttps(raw:unknown) {
    const u = new URL(https(raw)), host = u.hostname.toLowerCase()
    if (u.port || !host.includes(".") || /\.(localhost|local|internal)$/.test(host) || /^\d+(\.\d+){3}$/.test(host) || host.includes(":")) throw Error("Use a public HTTPS host.")
    return u
}
export function normalizeHttpManifest(raw:string) {
    const u = publicHttps(raw.trim().replace(/^stremio:\/\//i,"https://"))
    if (u.hash) throw Error("Manifest URL must not contain a fragment.")
    return u.href
}
export function parseHttpAddon(x:any, rawUrl:string):HttpAddon {
    const manifestUrl = normalizeHttpManifest(rawUrl)
    if (!new URL(manifestUrl).pathname.endsWith("/manifest.json")) throw Error("Use an HTTP addon manifest.json URL.")
    if (!x || typeof x.id !== "string" || !/^[a-zA-Z0-9_.-]{1,128}$/.test(x.id) || typeof x.name !== "string" || !x.name.trim() || x.name.length > 100 || typeof x.version !== "string" || !/^\d+\.\d+\.\d+([-+][a-zA-Z0-9.-]+)?$/.test(x.version)) throw Error("Invalid HTTP addon manifest.")
    const resource = Array.isArray(x.resources) && x.resources.find((r:any)=>r === "stream" || r?.name === "stream")
    if (!resource) throw Error("This addon has no stream resource.")
    if(x.behaviorHints?.configurationRequired) throw Error("Configure the addon before installing.")
    const selectedTypes = (typeof resource === "object" ? resource.types : undefined) || x.types
    const types:AddonKind[] = Array.isArray(selectedTypes) ? [...new Set<AddonKind>(selectedTypes.filter((t:any)=>["movie","series","anime"].includes(t)))] : []
    if(!types.length) throw Error("No compatible anime, series or movie stream type.")
    const prefixes = (typeof resource === "object" ? resource.idPrefixes : undefined) ?? x.idPrefixes ?? []
    if(!Array.isArray(prefixes) || prefixes.some((p:any)=>typeof p !== "string" || !p.length || p.length>64)) throw Error("Invalid stream ID prefixes.")
    if(prefixes.length && !prefixes.some((p:string)=>["anilist:","mal:","kitsu:","tt"].some(k=>k.startsWith(p)||p.startsWith(k)))) throw Error("Addon does not support AniList, MAL, Kitsu or IMDb IDs.")
    return {id:x.id,name:x.name.trim(),version:x.version,manifestUrl,types,prefixes:[...new Set<string>(prefixes)]}
}
function validateAddon(a:any) {return parseHttpAddon({id:a.id,name:a.name,version:a.version,resources:[{name:"stream",types:a.types,idPrefixes:a.prefixes}]},a.manifestUrl)}
export function httpAddonState():AddonState {
    try {const x=JSON.parse(localStorage.getItem(HTTP_ADDON_STORAGE_KEY)||"{}");const addons:HttpAddon[]=Array.isArray(x.addons)?x.addons.slice(0,50).flatMap((a:any)=>{try{return [validateAddon(a)]}catch{return []}}):[];return {addons,defaultId:addons.some(a=>a.id===x.defaultId)?x.defaultId:null}} catch{return {addons:[],defaultId:null}}
}
function saveAddons(s:AddonState){localStorage.setItem(HTTP_ADDON_STORAGE_KEY,JSON.stringify(s));window.dispatchEvent(new Event("anidash-sources"))}
export function installHttpAddon(a:HttpAddon){const v=validateAddon(a),s=httpAddonState();const addons=[...s.addons.filter(x=>x.id!==v.id),v];if(addons.length>50)throw Error("Maximum 50 addons.");saveAddons({...s,addons})}
export function removeHttpAddon(id:string){const s=httpAddonState();saveAddons({addons:s.addons.filter(a=>a.id!==id),defaultId:s.defaultId===id?null:s.defaultId})}
export function defaultHttpAddon(id:string|null){const s=httpAddonState();if(id&&!s.addons.some(a=>a.id===id))throw Error("Addon not installed.");saveAddons({...s,defaultId:id})}
export async function readAddonJson(url:string,signal?:AbortSignal,limit=2_000_000):Promise<any>{
    const r=await fetch(url,{credentials:"omit",referrerPolicy:"no-referrer",redirect:"error",signal:signal?AbortSignal.any([signal,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000),headers:{Accept:"application/json"}})
    if(!r.ok) throw Error("Provider HTTP "+r.status)
    if(Number(r.headers.get("content-length"))>limit || !r.body) throw Error("Invalid or oversized response.")
    const reader=r.body.getReader(),decoder=new TextDecoder();let size=0,body=""
    try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>limit){await reader.cancel();throw Error("Provider response too large.")}body+=decoder.decode(value,{stream:true})}}finally{reader.releaseLock()}
    return JSON.parse(body+decoder.decode())
}
export function addonStreamUrl(addon:HttpAddon,type:AddonKind,id:string){const u=new URL(addon.manifestUrl);u.pathname=u.pathname.slice(0,-13)+"stream/"+type+"/"+encodeURIComponent(id).replace(/%3A/g,":")+".json";return u.href}
export function parseHttpStreams(x:any):AddonStream[]{
    if(!Array.isArray(x?.streams))throw Error("Invalid addon stream response.")
    const out:AddonStream[]=[];const seen=new Set<string>()
    for(const s of x.streams.slice(0,100)){
        if(!s || s.infoHash || s.ytId || s.externalUrl || s.behaviorHints?.notWebReady || s.behaviorHints?.proxyHeaders)continue
        try {const url=publicHttps(s.url).href;if(seen.has(url))continue;const hint=String(s.format||s.type||"")+" "+String(s.behaviorHints?.filename||"")+" "+new URL(url).pathname;const format=/m3u8|\bhls\b|mpegurl/i.test(hint)?"hls":/webm/i.test(hint)?"webm":"mp4";const label=[s.name,s.title,s.description].filter(t=>typeof t==="string").join(" ");const sub=/\bsub(?:bed)?\b/i.test(label),dub=/\bdub(?:bed)?\b/i.test(label);const audio:AddonStream["audio"]=s.audio==="sub"||s.audio==="dub"?s.audio:sub!==dub?sub?"sub":"dub":"unknown";out.push({url,format,audio});seen.add(url)}catch{}
    }return out
}
export async function resolveHttpAddon(addon:HttpAddon,media:{anilistId:number;malId?:number|null;format?:string|null;episode:number},audio:"sub"|"dub",signal?:AbortSignal){
    if(!Number.isSafeInteger(media.anilistId)||media.anilistId<=0||!Number.isSafeInteger(media.episode)||media.episode<=0)return []
    const movie=media.format==="MOVIE";if(movie&&media.episode!==1)return []
    const control=signal?AbortSignal.any([signal,AbortSignal.timeout(24000)]):AbortSignal.timeout(24000)
    const kinds=addon.types.filter(t=>movie||t!=="movie").sort((a,b)=>Number(b==="movie")-Number(a==="movie"))
    const seen=new Set<string>();let answered=false,error:unknown
    async function probe(ids:string[]){for(const type of kinds)for(const base of ids){if(base.startsWith("tt")&&type!=="movie") continue;const id=type==="movie"?base:base+":"+media.episode;if(addon.prefixes.length&&!addon.prefixes.some(p=>id.startsWith(p)))continue;const url=addonStreamUrl(addon,type,id);if(seen.has(url))continue;seen.add(url);if(control.aborted)throw Error("Addon request canceled or timed out.");try{const streams=parseHttpStreams(await readAddonJson(url,control,512_000));answered=true;const matches=streams.filter(s=>s.audio===audio||s.audio==="unknown");if(matches.length)return matches.sort((a,b)=>Number(a.audio==="unknown")-Number(b.audio==="unknown"))}catch(e){error=e}}return []}
    const ids=["anilist:"+media.anilistId];if(media.malId&&Number.isSafeInteger(media.malId))ids.push("mal:"+media.malId)
    const direct=await probe(ids);if(direct.length)return direct
    if(!control.aborted&&(!addon.prefixes.length||addon.prefixes.some(p=>"kitsu:".startsWith(p)||p.startsWith("kitsu:")||(movie&&("tt".startsWith(p)||p.startsWith("tt")))))){
        try{const mapping=await readAddonJson("/api/episode-map?ids=1&anilistId="+media.anilistId,control,100_000);if(Number(mapping.anilistId)===media.anilistId){const mapped:string[]=[];if(Number.isSafeInteger(mapping.kitsuId)&&mapping.kitsuId>0)mapped.push("kitsu:"+mapping.kitsuId);if(movie&&typeof mapping.imdbId==="string"&&/^tt\d+$/.test(mapping.imdbId))mapped.push(mapping.imdbId);const found=await probe(mapped);if(found.length)return found}}catch(e){error=e}
    }
    if(!answered&&error)throw error instanceof TypeError?Error("Addon could not be reached. Check HTTPS and browser CORS support."):error
    return []
}

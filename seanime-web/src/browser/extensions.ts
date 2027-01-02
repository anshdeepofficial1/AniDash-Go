// SPDX-License-Identifier: GPL-3.0-only
// Server-backed extensions are native, reviewed AniDash adapters. The browser
// only stores catalog metadata and calls the same-origin API. It never executes
// third-party code, and no remote script is loaded into the page.
export const EXTENSION_STORAGE_KEY = "anidash.extensions.v1"
export const EXTENSION_PREFIX = "ext:"

export type ServerExtension = {
    id: string
    name: string
    version: string
    runtime: "server"
    description: string
    providers: string[]
    audio: ("sub" | "dub")[]
    defaultEnabled: boolean
    defaultSource: boolean
}
export type InstalledExtension = ServerExtension & { enabled: boolean }
type StoredInstall = { enabled: boolean; installedAt: number }
export type ExtensionState = {
    catalog: ServerExtension[]
    installed: Record<string, StoredInstall>
    defaultId: string | null
    removed: string[]
}
export type ExtensionStream = {
    url: string
    originalUrl?: string
    quality?: string
    server: string
    serverId: string
    type: "hls" | "mp4"
    isM3U8: boolean
    isDub: boolean
    audioLanguage?: string
}
export type ExtensionTrack = { url: string; label: string; kind: string; default?: boolean }
export type ExtensionResult = {
    extension: string
    category?: "sub" | "dub"
    requestedCategory?: "sub" | "dub"
    audioFallback?: boolean
    sources: ExtensionStream[]
    tracks: ExtensionTrack[]
    intro: { start: number; end: number } | null
    outro: { start: number; end: number } | null
}
export type ExtensionMedia = { anilistId: number; malId?: number | string | null; episode: number; title?: string; alt?: string }

// Mirrors the server catalog so the extension works out of the box, even before
// the catalog request finishes or when the site is opened from a cached shell.
export const BUILTIN_EXTENSIONS: ServerExtension[] = [
    {
        id: "megaplay",
        name: "MegaPlay",
        version: "1.0.0",
        runtime: "server",
        description: "Direct MegaPlay lookup by AniList or MAL ID. Resolves the episode's CDN-signed HLS master straight from the source.",
        providers: ["MegaPlay"],
        audio: ["sub", "dub"],
        defaultEnabled: true,
        defaultSource: true
    },
    {
        id: "zoko",
        name: "ZokoAnime",
        version: "1.0.0",
        runtime: "server",
        description: "Direct ZokoAnime lookup with multi-quality HLS, soft subtitles and intro/outro markers.",
        providers: ["ZokoAnime"],
        audio: ["sub", "dub"],
        defaultEnabled: true,
        defaultSource: false
    },
    {
        id: "miruro",
        name: "Miruro",
        version: "1.0.0",
        runtime: "server",
        description: "Resolves AniKoto streams through MegaPlay and VidPlay on AniDash's server.",
        providers: ["AniKoto", "MegaPlay", "VidPlay"],
        audio: ["sub", "dub"],
        defaultEnabled: true,
        defaultSource: false
    }
]

const EXT_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/

export function normalizeExtension(raw: unknown): ServerExtension {
    const x = raw as Record<string, unknown> | null
    if (!x || typeof x !== "object" || Array.isArray(x)) throw Error("Invalid extension metadata.")
    const id = String(x.id || "").trim().toLowerCase()
    if (!EXT_ID.test(id)) throw Error("Invalid extension id.")
    const name = typeof x.name === "string" ? x.name.trim() : ""
    if (!name || name.length > 80) throw Error("Invalid extension name.")
    const version = typeof x.version === "string" && /^[0-9A-Za-z.+-]{1,32}$/.test(x.version) ? x.version : "1.0.0"
    if (x.runtime !== "server") throw Error("Only AniDash server extensions are supported in the browser.")
    const description = typeof x.description === "string" ? x.description.trim().slice(0, 300) : ""
    const providers = Array.isArray(x.providers)
        ? [...new Set(x.providers.filter((p): p is string => typeof p === "string" && !!p.trim()).map(p => p.trim().slice(0, 40)))].slice(0, 10)
        : []
    const audio = Array.isArray(x.audio)
        ? [...new Set(x.audio.filter((a): a is "sub" | "dub" => a === "sub" || a === "dub"))]
        : []
    return {
        id, name, version, runtime: "server", description, providers,
        audio: audio.length ? audio : ["sub", "dub"],
        defaultEnabled: x.defaultEnabled === true,
        defaultSource: x.defaultSource === true
    }
}

export function parseExtensionCatalog(raw: unknown): ServerExtension[] {
    const list = Array.isArray(raw) ? raw : (raw && typeof raw === "object" && Array.isArray((raw as any).extensions) ? (raw as any).extensions : null)
    if (!list) throw Error("Invalid extension catalog.")
    const out: ServerExtension[] = []
    for (const item of list.slice(0, 50)) {
        try {
            const ext = normalizeExtension(item)
            if (!out.some(existing => existing.id === ext.id)) out.push(ext)
        } catch { /* skip invalid catalog entries */ }
    }
    return out
}

function mergeCatalog(primary: ServerExtension[], incoming: ServerExtension[]) {
    const map = new Map<string, ServerExtension>()
    for (const ext of primary) map.set(ext.id, ext)
    for (const ext of incoming) map.set(ext.id, ext)
    return [...map.values()]
}

function freshState(): ExtensionState {
    const catalog = BUILTIN_EXTENSIONS.map(ext => ({ ...ext }))
    const installed: Record<string, StoredInstall> = {}
    for (const ext of catalog) if (ext.defaultEnabled) installed[ext.id] = { enabled: true, installedAt: 0 }
    const defaultId = catalog.find(ext => ext.defaultSource && installed[ext.id]?.enabled)?.id || null
    return { catalog, installed, defaultId, removed: [] }
}

function hasStorage() {
    try { return typeof localStorage !== "undefined" } catch { return false }
}

function dispatchSourcesChanged() {
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(new Event("anidash-sources"))
    }
}

function saveState(state: ExtensionState) {
    if (!hasStorage()) return
    localStorage.setItem(EXTENSION_STORAGE_KEY, JSON.stringify({
        version: 1,
        catalog: state.catalog,
        installed: state.installed,
        defaultId: state.defaultId,
        removed: state.removed
    }))
    dispatchSourcesChanged()
}

export function extensionState(): ExtensionState {
    if (!hasStorage()) return freshState()
    try {
        const rawText = localStorage.getItem(EXTENSION_STORAGE_KEY)
        if (!rawText) return freshState()
        const raw: any = JSON.parse(rawText)
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return freshState()
        let previousCatalog: ServerExtension[] = []
        try { previousCatalog = parseExtensionCatalog(raw.catalog) } catch { previousCatalog = [] }
        const before = new Set(previousCatalog.map(ext => ext.id))
        const catalog = mergeCatalog(BUILTIN_EXTENSIONS, previousCatalog)
        const removed: string[] = Array.isArray(raw.removed)
            ? [...new Set<string>(raw.removed.filter((id: unknown): id is string => typeof id === "string" && EXT_ID.test(id)))]
            : []
        const installed: Record<string, StoredInstall> = {}
        if (raw.installed && typeof raw.installed === "object" && !Array.isArray(raw.installed)) {
            for (const [rawId, row] of Object.entries(raw.installed as Record<string, unknown>)) {
                const id = rawId.toLowerCase()
                if (!EXT_ID.test(id) || !catalog.some(ext => ext.id === id) || !row || typeof row !== "object") continue
                const record = row as Record<string, unknown>
                installed[id] = {
                    enabled: record.enabled !== false,
                    installedAt: Number.isFinite(Number(record.installedAt)) ? Number(record.installedAt) : 0
                }
            }
        }
        // First run, or newly added built-ins, are installed once unless the
        // viewer removed them. A stored installed map is always respected.
        if (!raw.installed || typeof raw.installed !== "object" || Array.isArray(raw.installed)) {
            for (const ext of catalog) {
                if (ext.defaultEnabled && !removed.includes(ext.id)) installed[ext.id] = { enabled: true, installedAt: 0 }
            }
        } else {
            for (const ext of catalog) {
                if (!before.has(ext.id) && ext.defaultEnabled && !installed[ext.id] && !removed.includes(ext.id)) {
                    installed[ext.id] = { enabled: true, installedAt: 0 }
                }
            }
        }
        const candidate = typeof raw.defaultId === "string" ? raw.defaultId.toLowerCase() : null
        const defaultId = candidate && installed[candidate]?.enabled && catalog.some(ext => ext.id === candidate) ? candidate : null
        return { catalog, installed, defaultId, removed }
    } catch { return freshState() }
}

export function installedExtensions(state: ExtensionState = extensionState()): InstalledExtension[] {
    return state.catalog.filter(ext => !!state.installed[ext.id]).map(ext => ({ ...ext, enabled: state.installed[ext.id].enabled }))
}

export function availableExtensions(state: ExtensionState = extensionState()): InstalledExtension[] {
    return installedExtensions(state).filter(ext => ext.enabled)
}

export function defaultExtension(state: ExtensionState = extensionState()): InstalledExtension | null {
    if (!state.defaultId) return null
    return availableExtensions(state).find(ext => ext.id === state.defaultId) || null
}

export function installExtension(raw: unknown) {
    const ext = normalizeExtension(raw)
    const state = extensionState()
    const catalog = mergeCatalog(state.catalog, [ext])
    const installed = { ...state.installed, [ext.id]: { enabled: true, installedAt: Date.now() } }
    saveState({ ...state, catalog, installed, removed: state.removed.filter(id => id !== ext.id) })
}

export function removeExtension(id: string) {
    const state = extensionState()
    const key = String(id || "").toLowerCase()
    if (!EXT_ID.test(key)) throw Error("Invalid extension id.")
    if (BUILTIN_EXTENSIONS.some(ext => ext.id === key)) throw Error("Built-in extensions can be disabled, not uninstalled.")
    const installed = { ...state.installed }
    delete installed[key]
    saveState({
        ...state,
        installed,
        defaultId: state.defaultId === key ? null : state.defaultId,
        removed: state.removed.includes(key) ? state.removed : [...state.removed, key]
    })
}

export function setExtensionEnabled(id: string, enabled: boolean) {
    const state = extensionState()
    const key = String(id || "").toLowerCase()
    if (!state.catalog.some(ext => ext.id === key)) throw Error("Extension is not in the catalog.")
    const installed = { ...state.installed, [key]: { enabled: !!enabled, installedAt: state.installed[key]?.installedAt || Date.now() } }
    saveState({ ...state, installed, defaultId: !enabled && state.defaultId === key ? null : state.defaultId })
}

export function setDefaultExtension(id: string | null) {
    const state = extensionState()
    if (id === null) { saveState({ ...state, defaultId: null }); return }
    const key = String(id).toLowerCase()
    if (!state.installed[key]?.enabled) throw Error("Enable the extension before making it the default source.")
    saveState({ ...state, defaultId: key })
}

export async function refreshExtensionCatalog(signal?: AbortSignal): Promise<ServerExtension[]> {
    const control = signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000)
    let response: Response
    try {
        response = await fetch("/api/justanime?action=extensions", { signal: control, credentials: "same-origin", headers: { Accept: "application/json" } })
    } catch (error) {
        if (signal?.aborted) throw error
        throw Error("Extension catalog could not be loaded.")
    }
    if (!response.ok) throw Error("Extension catalog request failed (HTTP " + response.status + ").")
    const incoming = parseExtensionCatalog(await response.json())
    if (!incoming.length) throw Error("The extension catalog is empty.")
    const state = extensionState()
    const before = new Set(state.catalog.map(ext => ext.id))
    const catalog = mergeCatalog(state.catalog, incoming)
    const installed = { ...state.installed }
    for (const ext of catalog) {
        if (!before.has(ext.id) && ext.defaultEnabled && !installed[ext.id] && !state.removed.includes(ext.id)) {
            installed[ext.id] = { enabled: true, installedAt: Date.now() }
        }
    }
    const defaultId = state.defaultId && installed[state.defaultId]?.enabled ? state.defaultId : null
    const next: ExtensionState = { ...state, catalog, installed: Object.fromEntries(Object.entries(installed).filter(([id]) => catalog.some(ext => ext.id === id))), defaultId }
    if (JSON.stringify(next) !== JSON.stringify(state)) saveState(next)
    return catalog
}

function safePlaybackUrl(raw: unknown): string | null {
    if (typeof raw !== "string" || !raw || raw.length > 4000) return null
    try {
        const origin = typeof window !== "undefined" && window.location ? window.location.origin : "https://anidash.local"
        const base = /^https?:\/\//i.test(origin) ? origin : "https://anidash.local"
        const url = new URL(raw, base)
        if (url.username || url.password) return null
        const sameOrigin = url.origin === base
        if (url.protocol !== "https:" && !(sameOrigin && url.protocol === "http:")) return null
        return raw.startsWith("/") ? url.pathname + url.search + url.hash : url.href
    } catch { return null }
}

function skipInterval(value: unknown): { start: number; end: number } | null {
    if (!value || typeof value !== "object") return null
    const start = Number((value as any).start), end = Number((value as any).end)
    return Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start ? { start, end } : null
}

export function extensionStreamUrl(extension: Pick<ServerExtension, "id">, media: ExtensionMedia, audio: "sub" | "dub") {
    const params = new URLSearchParams({
        action: "extension",
        ext: extension.id,
        id: String(media.anilistId),
        episode: String(media.episode),
        category: audio
    })
    const mal = Number(media.malId)
    if (Number.isSafeInteger(mal) && mal > 0) params.set("malId", String(mal))
    if (media.title) params.set("title", media.title.slice(0, 140))
    if (media.alt) params.set("alt", media.alt.slice(0, 140))
    return "/api/justanime?" + params.toString()
}

export function parseExtensionResult(extensionId: string, raw: unknown): ExtensionResult {
    const data = raw as Record<string, any> | null
    if (!data || typeof data !== "object" || !Array.isArray(data.sources)) throw Error("Extension returned an invalid stream response.")
    const id = String(extensionId).toLowerCase()
    const seen = new Set<string>()
    const sources: ExtensionStream[] = []
    const sourceRows = data.sources.slice(0, 20) as any[]
    for (const item of sourceRows) {
        const url = safePlaybackUrl(item?.url)
        if (!url || seen.has(url)) continue
        seen.add(url)
        const audioLanguage = typeof item?.audioLanguage === "string" && /^[a-z]{2,3}(?:[-_][a-z0-9]+)?$/i.test(item.audioLanguage)
            ? item.audioLanguage.toLowerCase()
            : undefined
        const isHls = item?.type !== "mp4" && item?.isM3U8 !== false
        sources.push({
            url,
            originalUrl: typeof item?.originalUrl === "string" && /^https:\/\//i.test(item.originalUrl) ? item.originalUrl : undefined,
            quality: typeof item?.quality === "string" && item.quality.trim() ? item.quality.trim().slice(0, 40) : "Auto",
            server: typeof item?.server === "string" && item.server.trim() ? item.server.trim().slice(0, 80) : "Extension",
            serverId: EXTENSION_PREFIX + id,
            type: isHls ? "hls" : "mp4",
            isM3U8: isHls,
            isDub: item?.isDub === true,
            ...(audioLanguage ? { audioLanguage } : {})
        })
    }
    const tracks: ExtensionTrack[] = []
    const trackRows = (Array.isArray(data.tracks) ? data.tracks.slice(0, 40) : []) as any[]
    for (const item of trackRows) {
        const url = safePlaybackUrl(item?.url)
        const label = typeof item?.label === "string" && item.label.trim() ? item.label.trim().slice(0, 120) : "Subtitle"
        if (!url || !/\.(?:vtt|srt)(?:$|[?#])/i.test(url) && !/caption|subtitle/i.test(String(item?.kind || ""))) continue
        tracks.push({ url, label, kind: "captions", ...(item?.default === true ? { default: true } : {}) })
    }
    const category = data.category === "dub" ? "dub" : data.category === "sub" ? "sub" : undefined
    const requestedCategory = data.requestedCategory === "dub" ? "dub" : data.requestedCategory === "sub" ? "sub" : undefined
    return {
        extension: id,
        ...(category ? { category } : {}),
        ...(requestedCategory ? { requestedCategory } : {}),
        ...(data.audioFallback === true ? { audioFallback: true } : {}),
        sources,
        tracks,
        intro: skipInterval(data.intro),
        outro: skipInterval(data.outro)
    }
}

const EXTENSION_RESULT_TTL = 60_000
const resultCache = new Map<string, { at: number; value: ExtensionResult }>()
const inflight = new Map<string, Promise<ExtensionResult>>()

export function clearExtensionClientCache() {
    resultCache.clear()
    inflight.clear()
}

function rememberExtensionResult(url: string, value: ExtensionResult) {
    resultCache.set(url, { at: Date.now(), value })
    while (resultCache.size > 80) {
        const oldest = resultCache.keys().next().value
        if (oldest === undefined) break
        resultCache.delete(oldest)
    }
}

function waitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return promise
    if (signal.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"))
    return new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(new DOMException("Aborted", "AbortError"))
        signal.addEventListener("abort", onAbort, { once: true })
        promise.then(
            value => { signal.removeEventListener("abort", onAbort); resolve(value) },
            error => { signal.removeEventListener("abort", onAbort); reject(error) }
        )
    })
}

export async function resolveExtension(extension: Pick<ServerExtension, "id">, media: ExtensionMedia, audio: "sub" | "dub", signal?: AbortSignal): Promise<ExtensionResult> {
    const id = String(extension?.id || "").toLowerCase()
    if (!EXT_ID.test(id)) throw Error("Invalid extension id.")
    if (!Number.isSafeInteger(media.anilistId) || media.anilistId <= 0 || !Number.isSafeInteger(media.episode) || media.episode <= 0) {
        return { extension: id, sources: [], tracks: [], intro: null, outro: null }
    }
    const url = extensionStreamUrl({ id }, media, audio)
    const hit = resultCache.get(url)
    if (hit && Date.now() - hit.at < EXTENSION_RESULT_TTL) {
        return waitWithSignal(Promise.resolve(hit.value), signal)
    }
    let request = inflight.get(url)
    if (!request) {
        const control = AbortSignal.timeout(29000)
        const pending = (async () => {
            let response: Response
            try {
                response = await fetch(url, {
                    signal: control,
                    credentials: "same-origin",
                    headers: { Accept: "application/json" }
                })
            } catch (error) {
                if ((error as Error)?.name === "TimeoutError" || control.aborted) throw Error("The extension took too long to answer.")
                throw Error("The extension could not be reached.")
            }
            let body: unknown = null
            try { body = await response.json() } catch { body = null }
            if (!response.ok) {
                throw Error(String((body as any)?.error || "Extension request failed (HTTP " + response.status + ").").slice(0, 240))
            }
            const value = parseExtensionResult(id, body)
            rememberExtensionResult(url, value)
            if (value.audioFallback && value.category && value.category !== audio) {
                const fallbackUrl = extensionStreamUrl({ id }, media, value.category)
                if (!resultCache.has(fallbackUrl)) {
                    // The same streams answer a direct request for the fallback category.
                    rememberExtensionResult(fallbackUrl, {
                        ...value,
                        requestedCategory: value.category,
                        audioFallback: false
                    })
                }
            }
            return value
        })()
        request = pending
        inflight.set(url, pending)
        pending.then(
            () => { if (inflight.get(url) === pending) inflight.delete(url) },
            () => { if (inflight.get(url) === pending) inflight.delete(url) }
        )
    }
    return waitWithSignal(request, signal)
}

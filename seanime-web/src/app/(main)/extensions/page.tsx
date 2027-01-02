import React from "react"
import Hls from "hls.js"
import { CustomLibraryBanner } from "@/app/(main)/_features/anime-library/_containers/custom-library-banner"
import { PageWrapper } from "@/components/shared/page-wrapper"
import { StaticTabs } from "@/components/ui/tabs"
import { Button } from "@/components/ui/button"
import { RepositoriesPanel } from "./repositories-panel"
import { LuPackageCheck, LuShoppingBasket, LuPlay, LuServer, LuCircleCheck, LuCircleAlert, LuX, LuExternalLink, LuShieldCheck, LuPlug } from "react-icons/lu"
import { ANDROID_SOURCES, BUILTIN_PLAYBACK_TEST, CLASSICS_SOURCE, CLASSICS_FILM, BROWSER_SOURCES_STORAGE_KEY, installedSources, parseSource, installSource, removeSource, isHlsEpisode, type BrowserSource, HTTP_ADDON_STORAGE_KEY, OPEN_ADDON_ID, OPEN_ADDON_PATH, httpAddonState, installHttpAddon, removeHttpAddon, defaultHttpAddon, parseHttpAddon, normalizeHttpManifest, readAddonJson } from "@/browser/sources"
import { EXTENSION_STORAGE_KEY, extensionState, refreshExtensionCatalog, resolveExtension, setDefaultExtension, setExtensionEnabled, type ExtensionResult, type ServerExtension } from "@/browser/extensions"


function PlaybackPreview({ url, hls, title }: { url: string; hls: boolean; title: string }) {
    const player = React.useRef<HTMLVideoElement>(null)
    const [status, setStatus] = React.useState("Loading video…")
    const [played, setPlayed] = React.useState(false)
    React.useEffect(() => {
        const video = player.current
        if (!video) return
        setStatus("Loading video…")
        setPlayed(false)
        let engine: Hls | undefined
        let live = true
        const timer = window.setTimeout(() => {
            if (live && video.readyState < 2) setStatus("Video is taking too long to load. Check the media host and CORS.")
        }, 15000)
        const ready = () => { if (live) { clearTimeout(timer); setStatus("Ready. Press play to verify playback.") } }
        const fail = () => { if (live) { clearTimeout(timer); setStatus("Playback failed. Check the URL, browser support and media host permissions.") } }
        video.addEventListener("loadeddata", ready)
        video.addEventListener("error", fail)
        if (hls && Hls.isSupported()) {
            engine = new Hls()
            engine.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) fail() })
            engine.loadSource(url)
            engine.attachMedia(video)
        } else {
            video.src = url
            video.load()
        }
        return () => {
            live = false
            clearTimeout(timer)
            video.removeEventListener("loadeddata", ready)
            video.removeEventListener("error", fail)
            engine?.destroy()
            video.pause()
            video.removeAttribute("src")
            video.load()
        }
    }, [url, hls])
    return <div className="space-y-2">
        <video ref={player} controls playsInline preload="metadata" className="w-full max-h-[420px] aspect-video bg-black rounded-lg"
            aria-label={title} onTimeUpdate={e => {
                if (e.currentTarget.currentTime > 0.3 && !e.currentTarget.error && !played) {
                    setPlayed(true)
                    setStatus("Playback verified: video time advanced.")
                }
            }}/>
        <p role="status" className="text-sm text-[--muted]">{status}</p>
    </div>
}


function InstalledCard({ source, onRemove }: { source: BrowserSource; onRemove: () => void }) {
    const [index, setIndex] = React.useState(0)
    const [preview, setPreview] = React.useState(false)
    const episode = source.episodes[index] || source.episodes[0]
    if (!episode) return null
    return <div className="border bg-[--paper] rounded-xl p-4 space-y-3">
        <div className="flex justify-between items-center gap-4">
            <div><h3 className="font-semibold">{source.name}</h3><p className="text-[--muted] text-sm">{source.episodes.length} episode records</p></div>
            <Button size="sm" intent="gray-outline" onClick={onRemove}>Uninstall</Button>
        </div>
        <div className="flex flex-wrap gap-2 items-center">
            <select aria-label={"Episode from " + source.name} className="border rounded-lg p-2 bg-[--background] max-w-full text-sm" value={index}
                onChange={e => { setIndex(Number(e.target.value)); setPreview(false) }}>
                {source.episodes.map((e, i) => <option key={i} value={i}>AniList {e.mediaId} · Episode {e.episode} · {e.audio.toUpperCase()}</option>)}
            </select>
            <Button size="sm" intent="gray-outline" onClick={() => setPreview(v => !v)}>{preview ? "Close preview" : "Test playback"}</Button>
            <a className="text-sm text-sky-300 underline underline-offset-4 hover:text-sky-200" href={"/entry?id=" + episode.mediaId + "&episode=" + episode.episode + "&browserSource=" + encodeURIComponent(source.id) + "&audio=" + episode.audio}>Open episode player</a>
        </div>
        {preview && <PlaybackPreview key={episode.url} url={episode.url} hls={isHlsEpisode(episode)} title={source.name + " playback preview"}/>}
        <p className="text-xs text-[--muted]">Open the episode player to use this exact source, or select it under Installed browser sources.</p>
    </div>
}


export default function Page() {
    const [page,setPage] = React.useState<"installed"|"marketplace">("marketplace")
    const [sources,setSources] = React.useState(installedSources)
    const [addons,setAddons]=React.useState(httpAddonState)
    const [extensionConfig,setExtensionConfig]=React.useState(extensionState)
    const [extensionCatalogError,setExtensionCatalogError]=React.useState("")
    const [extensionTest,setExtensionTest]=React.useState<{ id: string; status: string; result?: ExtensionResult } | null>(null)
    const [message,setMessage] = React.useState("")
    const [consent,setConsent] = React.useState(false)
    const [url,setUrl] = React.useState("")
    const [busy,setBusy] = React.useState(false)
    const [testOpen,setTestOpen] = React.useState(false)
    const [classicOpen,setClassicOpen] = React.useState(false)
    const classic = CLASSICS_SOURCE.episodes[0]
    React.useEffect(() => {
        const update = () => {setSources(installedSources());setAddons(httpAddonState());setExtensionConfig(extensionState())}
        window.addEventListener("anidash-sources", update)
        const onStorage = (event: StorageEvent) => { if (event.key === BROWSER_SOURCES_STORAGE_KEY || event.key === HTTP_ADDON_STORAGE_KEY || event.key === EXTENSION_STORAGE_KEY || event.key === null) update() }
        window.addEventListener("storage", onStorage)
        return () => { window.removeEventListener("anidash-sources", update); window.removeEventListener("storage", onStorage) }
    }, [])
    React.useEffect(() => {
        const controller = new AbortController()
        void refreshExtensionCatalog(controller.signal).then(() => {
            if (!controller.signal.aborted) { setExtensionConfig(extensionState()); setExtensionCatalogError("") }
        }).catch(error => {
            if (!controller.signal.aborted) setExtensionCatalogError(error instanceof Error ? error.message : "Extension catalog could not be loaded.")
        })
        return () => controller.abort()
    }, [])
    async function testExtension(ext: ServerExtension) {
        setExtensionTest({ id: ext.id, status: "Resolving a live stream through AniDash's server..." })
        try {
            const result = await resolveExtension(ext, { anilistId: 151807, malId: 52299, episode: 1, title: "Solo Leveling", alt: "Ore dake Level Up na Ken" }, "sub")
            if (!result.sources.length) throw Error("No streams were returned for the test episode.")
            setExtensionTest({ id: ext.id, status: "Resolved " + result.sources.length + " stream(s) and " + result.tracks.length + " subtitle track(s). Press play to verify playback.", result })
        } catch (error) {
            setExtensionTest({ id: ext.id, status: error instanceof Error ? error.message : "Extension test failed." })
        }
    }
    function saveManifest(raw: string) {
        const source = parseSource(raw)
        installSource(source)
        setSources(installedSources())
        setMessage(source.name + " installed")
        setPage("installed")
    }
    async function importFile(file: File | undefined) {
        if (!file) return
        try {
            if (!consent) throw Error("Confirm that you have permission to use this media.")
            if (file.size > 2_000_000) throw Error("Manifest exceeds 2 MB")
            saveManifest(await file.text())
        } catch (e) { setMessage(e instanceof Error ? e.message : "Import failed") }
    }
    async function importUrl() {
        try {
            if (!consent) throw Error("Confirm you have permission first.")
            const manifestUrl=normalizeHttpManifest(url)
            setBusy(true)
            const raw=await readAddonJson(manifestUrl)
            if(raw?.version===1 && Array.isArray(raw.episodes))saveManifest(JSON.stringify(raw))
            else {const addon=parseHttpAddon(raw,manifestUrl);installHttpAddon(addon);setAddons(httpAddonState());setMessage(addon.name+" installed. Select it in the episode player or make it the default source.");setPage("installed")}
            setUrl("")
        } catch(e) { setMessage(e instanceof TypeError ? "Manifest could not be loaded. Check HTTPS and CORS permissions." : e instanceof Error ? e.message : "Manifest could not be loaded.") }
        finally { setBusy(false) }
    }
    return <><CustomLibraryBanner discrete/><PageWrapper className="mx-auto w-full max-w-6xl p-4 sm:p-6 lg:p-8 space-y-6">
        <StaticTabs className="w-fit border rounded-full mx-auto py-0" triggerClass="px-4 py-1 text-md h-full rounded-full" pillClass="rounded-full border-transparent" items={[
            {name:"Installed",isCurrent:page==="installed",onClick:()=>setPage("installed"),iconType:LuPackageCheck},
            {name:"Marketplace",isCurrent:page==="marketplace",onClick:()=>setPage("marketplace"),iconType:LuShoppingBasket}
        ]}/>
        {message && <p role="status" className="flex items-center gap-2 rounded-xl border bg-[--paper] px-4 py-3 text-sm"><LuCircleCheck className="size-4 shrink-0 text-emerald-400"/>{message}</p>}
        <section className="border rounded-2xl p-5 sm:p-6 space-y-3 bg-[--paper]" aria-label="Dynamic HTTP addons">
            <div className="space-y-1">
                <h2 className="flex items-center gap-2 text-lg font-semibold"><LuPlug className="size-5 text-[--muted]"/>Dynamic HTTP addons</h2>
                <p className="text-sm text-[--muted]">Install a browser-ready stream addon once. The player requests each selected AniList, MAL or Kitsu episode on demand. Available content depends on the provider's authorized catalog.</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" intent="gray-outline" onClick={()=>{setPage(addons.addons.some(a=>a.id===OPEN_ADDON_ID)?"installed":"marketplace");setUrl(window.location.origin+OPEN_ADDON_PATH)}}>{addons.addons.some(a=>a.id===OPEN_ADDON_ID)?"Manage AniDash Open":"Use AniDash Open manifest"}</Button>
                <a className="inline-flex items-center gap-1 text-sm text-sky-300 underline underline-offset-4 hover:text-sky-200" href={OPEN_ADDON_PATH} target="_blank" rel="noreferrer">View manifest JSON<LuExternalLink className="size-3.5"/></a>
            </div>
            <p className="text-xs text-[--muted]">AniDash Open is a reference addon with one public-domain Japanese film. It tests exact-ID lookup, not commercial anime catalog coverage.</p>
        </section>
        <section className="space-y-4 border rounded-2xl p-5 sm:p-6 bg-[--paper]" aria-label="Server extensions">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                    <h2 className="flex items-center gap-2 text-lg font-semibold"><LuServer className="size-5 text-[--muted]"/>Server extensions</h2>
                    <p className="max-w-3xl text-sm text-[--muted]">First-party native adapters that resolve streams on AniDash's server. They run no remote scripts in your browser: the player only calls AniDash's own API and relays media with the headers each CDN requires.</p>
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs text-[--muted]"><LuShieldCheck className="size-3.5"/>{extensionConfig.catalog.length} built in</span>
            </div>
            {extensionCatalogError && <p role="status" className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"><LuCircleAlert className="size-4 shrink-0"/>Using the built-in catalog. {extensionCatalogError}</p>}
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {extensionConfig.catalog.map(ext => {
                    const enabled = !!extensionConfig.installed[ext.id]?.enabled
                    const isDefault = extensionConfig.defaultId === ext.id && enabled
                    const testing = extensionTest?.id === ext.id
                    const resolving = testing && /Resolving/.test(extensionTest?.status || "")
                    return <article key={ext.id} className={"flex h-full flex-col gap-3 rounded-xl border p-4 transition " + (isDefault ? "border-white/40 bg-white/[0.04]" : "bg-[--background]/40")}>
                        <div className="flex items-start justify-between gap-3">
                            <div className="flex min-w-0 items-center gap-3">
                                <span className={"grid size-10 shrink-0 place-items-center rounded-xl border text-xs font-bold uppercase " + (enabled ? "bg-[--subtle] text-white" : "text-[--muted]")}>{ext.name.slice(0, 2)}</span>
                                <div className="min-w-0">
                                    <h3 className="truncate text-base font-semibold">{ext.name}</h3>
                                    <p className="text-xs text-[--muted]">Server adapter · v{ext.version}</p>
                                </div>
                            </div>
                            <span className={"shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-medium " + (!enabled ? "text-[--muted]" : isDefault ? "border-white/40 bg-white/10 text-white" : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300")}>{enabled ? (isDefault ? "Default source" : "Enabled") : "Disabled"}</span>
                        </div>
                        <p className="text-sm leading-relaxed text-[--muted]">{ext.description}</p>
                        <div className="flex flex-wrap gap-1.5 text-[11px] text-[--muted]">
                            {ext.providers.map(provider => <span key={provider} className="rounded-md border px-2 py-0.5">{provider}</span>)}
                            {ext.audio.map(channel => <span key={channel} className="rounded-md bg-[--subtle] px-2 py-0.5 font-medium uppercase">{channel}</span>)}
                        </div>
                        <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
                            <Button size="sm" intent={enabled ? "gray-outline" : "white"} onClick={() => { setExtensionEnabled(ext.id, !enabled); setExtensionConfig(extensionState()) }}>{enabled ? "Disable" : "Enable"}</Button>
                            <Button size="sm" intent="gray-outline" disabled={!enabled} onClick={() => { setDefaultExtension(isDefault ? null : ext.id); setExtensionConfig(extensionState()) }}>{isDefault ? "Remove default" : "Use as default"}</Button>
                            <Button size="sm" intent="gray-outline" disabled={resolving} onClick={() => void testExtension(ext)}>{resolving ? "Testing…" : "Test extension"}</Button>
                            <a className="inline-flex items-center gap-1 text-xs font-medium text-sky-300 underline underline-offset-4 hover:text-sky-200" href={"/entry?id=151807&episode=1&extensionSource=" + encodeURIComponent(ext.id) + "&audio=sub"}>Open test episode<LuExternalLink className="size-3.5"/></a>
                        </div>
                    </article>
                })}
            </div>
            {extensionTest && (() => {
                const ext = extensionConfig.catalog.find(item => item.id === extensionTest.id)
                const preview = extensionTest.result?.sources[0]
                return <div className="space-y-3 rounded-xl border bg-[--background]/50 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                            {extensionTest.result ? <LuCircleCheck className="size-5 text-emerald-400"/> : <LuCircleAlert className="size-5 text-[--muted]"/>}
                            <h3 className="text-sm font-semibold">{ext?.name || extensionTest.id} test</h3>
                        </div>
                        <button type="button" aria-label="Close extension test" className="grid size-7 place-items-center rounded-md text-[--muted] hover:bg-[--subtle] hover:text-white" onClick={() => setExtensionTest(null)}><LuX className="size-4"/></button>
                    </div>
                    <p role="status" className="text-sm text-[--muted]">{extensionTest.status}</p>
                    {preview && <PlaybackPreview key={preview.url} url={preview.url} hls={preview.isM3U8} title={(ext?.name || extensionTest.id) + " playback preview"}/>}
                    {extensionTest.result && <p className="text-xs text-[--muted]">Subtitles are relayed with the required playback headers. Open the episode player to test subtitles, audio selection and episode changes.</p>}
                </div>
            })()}
            <p className="text-xs text-[--muted]">When a server extension is the default source, the episode player opens it first. Disable it or remove the default to return to AniDash's built-in servers.</p>
        </section>
        <section className="space-y-4 border rounded-2xl p-5 sm:p-6 bg-[--paper]" aria-label="AniDash Classics built-in source">
            <div className="flex flex-wrap justify-between items-start gap-3">
                <div>
                    <h2 className="text-lg font-semibold">{CLASSICS_SOURCE.name}</h2>
                    <p className="text-sm text-[--muted]">Built in · Public-domain anime</p>
                </div>
                <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">Installed</span>
            </div>
            <div className="space-y-1">
                <h3 className="font-semibold">{CLASSICS_FILM.title}</h3>
                <p className="text-sm text-[--muted]">{CLASSICS_FILM.credit}</p>
            </div>
            <div className="flex flex-wrap gap-3 items-center">
                <Button onClick={() => setClassicOpen(v => !v)}><LuPlay className="size-4 mr-2"/>{classicOpen ? "Close preview" : "Play anime"}</Button>
                <a className="text-sm text-sky-300 underline underline-offset-4 hover:text-sky-200" href={"/entry?id=" + classic.mediaId + "&episode=" + classic.episode + "&browserSource=" + CLASSICS_SOURCE.id + "&audio=" + classic.audio}>Open episode player</a>
                <a className="inline-flex items-center gap-1 text-sm text-[--muted] underline underline-offset-4 hover:text-white" href={CLASSICS_FILM.licenseUrl} target="_blank" rel="noreferrer">Source &amp; license<LuExternalLink className="size-3.5"/></a>
            </div>
            {classicOpen && <PlaybackPreview url={classic.url} hls={false} title={CLASSICS_FILM.title}/>}
            <p className="text-xs text-[--muted]">The curated source includes one complete historical Japanese anime, not a current commercial anime catalog.</p>
        </section>
        <section className="space-y-3 border rounded-2xl p-5 sm:p-6 bg-[--paper]" aria-label="Built-in browser source">
            <div className="flex flex-wrap justify-between items-center gap-3">
                <div>
                    <h2 className="text-lg font-semibold">{BUILTIN_PLAYBACK_TEST.name}</h2>
                    <p className="text-sm text-[--muted]">Built in · Original silent animation · No external host or account required</p>
                </div>
                <Button intent="gray-outline" onClick={() => setTestOpen(v => !v)}><LuPlay className="size-4 mr-2"/>{testOpen ? "Close test" : "Test playback"}</Button>
            </div>
            {testOpen && <PlaybackPreview url={BUILTIN_PLAYBACK_TEST.url} hls={false} title="AniDash Go built-in playback test"/>}
            <p className="text-xs text-[--muted]">This diagnostic video is separate from anime episodes and never changes your watch history.</p>
        </section>
        {page === "installed" ? <section className="space-y-6">
            <div className="space-y-3">
                <h2 className="text-lg font-semibold">Installed HTTP addons</h2>
                {addons.addons.length ? <div className="grid gap-3 md:grid-cols-2">{addons.addons.map(a => <article key={a.id} className="rounded-xl border bg-[--paper] p-4 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                        <div><h3 className="font-semibold">{a.name}</h3><p className="text-sm text-[--muted]">HTTP stream addon · {a.version} · {addons.defaultId === a.id ? "Default source" : new URL(a.manifestUrl).hostname}</p></div>
                        {addons.defaultId === a.id && <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-300">Default source</span>}
                    </div>
                    <div className="flex flex-wrap gap-2 items-center">
                        <Button size="sm" intent="gray-outline" onClick={() => { defaultHttpAddon(addons.defaultId === a.id ? null : a.id); setAddons(httpAddonState()) }}>{addons.defaultId === a.id ? "Remove default" : "Use as default"}</Button>
                        <Button size="sm" intent="gray-outline" onClick={() => { removeHttpAddon(a.id); setAddons(httpAddonState()) }}>Uninstall</Button>
                        {a.id === OPEN_ADDON_ID && <a className="text-sm text-sky-300 underline underline-offset-4 hover:text-sky-200" href={"/entry?id=6654&episode=1&addonSource=" + encodeURIComponent(a.id) + "&audio=sub"}>Play Namakura Gatana</a>}
                    </div>
                </article>)}</div> : <p className="rounded-xl border border-dashed p-4 text-sm text-[--muted]">No HTTP addons installed yet. Switch to Marketplace to install one.</p>}
            </div>
            <div className="space-y-3">
                <h2 className="text-lg font-semibold">Installed browser sources</h2>
                {sources.length ? <div className="space-y-3">{sources.map(s => <InstalledCard key={s.id} source={s} onRemove={() => { removeSource(s.id); setSources(installedSources()) }}/>)}</div> : <p className="rounded-xl border border-dashed p-4 text-sm text-[--muted]">No custom sources installed. AniDash Classics and the playback test above are built in.</p>}
            </div>
        </section> : <>
            <section className="border rounded-2xl p-5 sm:p-6 space-y-4 bg-[--paper]">
                <div className="space-y-1">
                    <h2 className="text-lg font-semibold">Install browser source</h2>
                    <p className="text-sm text-[--muted]">Install an HTTPS Stremio-style HTTP addon manifest, or import a static JSON file. Compatible providers return browser-ready MP4, WebM or HLS streams you have permission to play. No executable scripts, torrents or proxy headers.</p>
                </div>
                <label className="flex gap-2.5 items-start rounded-xl border bg-[--background]/40 p-3 text-sm cursor-pointer"><input type="checkbox" className="mt-0.5" checked={consent} onChange={e => setConsent(e.target.checked)}/><span>I have permission to access and play the media. The selected addon receives anime and episode IDs.</span></label>
                <div className="flex flex-wrap gap-2 items-center">
                    <label className="text-xs text-[--muted]">Static JSON file</label>
                    <input type="file" accept=".json,application/json" disabled={!consent || busy} className="text-sm file:mr-3 file:rounded-lg file:border file:border-neutral-700 file:bg-[--subtle] file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-white" onChange={e => { void importFile(e.target.files?.[0]); e.target.value = "" }}/>
                </div>
                <div className="flex flex-wrap gap-2">
                    <input type="url" aria-label="Addon manifest URL" className="min-w-0 flex-1 rounded-xl border bg-[--background] px-3 py-2 text-sm outline-none focus:border-white/50" value={url} onChange={e => setUrl(e.target.value)} placeholder="HTTPS addon manifest.json URL"/>
                    <Button disabled={!consent || !url.trim() || busy} onClick={() => void importUrl()}>{busy ? "Installing…" : "Install from URL"}</Button>
                </div>
                <details className="rounded-xl border bg-[--background]/40 p-3 text-sm">
                    <summary className="cursor-pointer font-medium">Static JSON manifest format</summary>
                    <pre className="mt-3 overflow-auto rounded-lg bg-[--subtle] p-3 text-xs">{JSON.stringify({ version: 1, id: "my-licensed-source", name: "My licensed media", episodes: [{ mediaId: 12345, episode: 1, audio: "dub", format: "mp4", url: "https://your-authorized-host.example/episode.mp4" }] }, null, 2)}</pre>
                    <p className="mt-2 text-xs text-[--muted]">Use the exact AniList media ID. Format is optional; use “hls” for HLS URLs without a .m3u8 extension, or “webm” for WebM media.</p>
                </details>
            </section>
            <RepositoriesPanel onInstalled={() => setSources(installedSources())}/>
            <section className="space-y-4">
                <div className="space-y-1"><h2 className="text-lg font-semibold">Android-only extensions</h2><p className="text-sm text-[--muted]">These require their native Android/Dart extension runtime. They cannot be installed in a browser.</p></div>
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{ANDROID_SOURCES.map(name => <div key={name} className="rounded-xl border bg-[--paper] p-4"><h3 className="font-semibold">{name}</h3><p className="text-sm text-[--muted]">Android only · Not available on web</p></div>)}</div>
            </section>
        </>}
    </PageWrapper></>
}

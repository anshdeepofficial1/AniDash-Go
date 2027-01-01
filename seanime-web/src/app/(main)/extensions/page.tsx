import React from "react"
import Hls from "hls.js"
import { CustomLibraryBanner } from "@/app/(main)/_features/anime-library/_containers/custom-library-banner"
import { PageWrapper } from "@/components/shared/page-wrapper"
import { StaticTabs } from "@/components/ui/tabs"
import { Button } from "@/components/ui/button"
import { RepositoriesPanel } from "./repositories-panel"
import { LuPackageCheck, LuShoppingBasket, LuPlay } from "react-icons/lu"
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
    return <div className="border rounded-xl p-4 space-y-3">
        <div className="flex justify-between items-center gap-4">
            <div><h3>{source.name}</h3><p className="text-[--muted] text-sm">{source.episodes.length} episode records</p></div>
            <Button intent="gray-outline" onClick={onRemove}>Uninstall</Button>
        </div>
        <div className="flex flex-wrap gap-2 items-center">
            <select aria-label={"Episode from " + source.name} className="border rounded-lg p-2 bg-[--paper] max-w-full" value={index}
                onChange={e => { setIndex(Number(e.target.value)); setPreview(false) }}>
                {source.episodes.map((e, i) => <option key={i} value={i}>AniList {e.mediaId} · Episode {e.episode} · {e.audio.toUpperCase()}</option>)}
            </select>
            <Button intent="gray-outline" onClick={() => setPreview(v => !v)}>{preview ? "Close preview" : "Test playback"}</Button>
            <a className="text-sm underline" href={"/entry?id=" + episode.mediaId + "&episode=" + episode.episode + "&browserSource=" + encodeURIComponent(source.id) + "&audio=" + episode.audio}>Open episode player</a>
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
    return <><CustomLibraryBanner discrete/><PageWrapper className="p-4 sm:p-8 space-y-6">
        <StaticTabs className="w-fit border rounded-full mx-auto py-0" triggerClass="px-4 py-1 text-md h-full rounded-full" pillClass="rounded-full border-transparent" items={[
            {name:"Installed",isCurrent:page==="installed",onClick:()=>setPage("installed"),iconType:LuPackageCheck},
            {name:"Marketplace",isCurrent:page==="marketplace",onClick:()=>setPage("marketplace"),iconType:LuShoppingBasket}
        ]}/>
        {message && <p role="status" className="border rounded-lg p-3">{message}</p>}
        <section className="border rounded-xl p-5 space-y-3 bg-[--paper]">
            <h2>Dynamic HTTP addons</h2>
            <p className="text-sm text-[--muted]">Install a browser-ready stream addon once. The player requests each selected AniList, MAL or Kitsu episode on demand. Available content depends on the provider's authorized catalog.</p>
            <div className="flex flex-wrap items-center gap-2"><Button intent="gray-outline" onClick={()=>{setPage(addons.addons.some(a=>a.id===OPEN_ADDON_ID)?"installed":"marketplace");setUrl(window.location.origin+OPEN_ADDON_PATH)}}>{addons.addons.some(a=>a.id===OPEN_ADDON_ID)?"Manage AniDash Open":"Use AniDash Open manifest"}</Button><a className="text-sm underline" href={OPEN_ADDON_PATH} target="_blank" rel="noreferrer">View manifest JSON</a></div>
            <p className="text-xs text-[--muted]">AniDash Open is a reference addon with one public-domain Japanese film. It tests exact-ID lookup, not commercial anime catalog coverage.</p>
        </section>
        <section className="space-y-4 border rounded-xl p-5 bg-[--paper]" aria-label="Server extensions">
            <div>
                <h2>Server extensions</h2>
                <p className="text-sm text-[--muted]">First-party native adapters that resolve streams on AniDash's server. They run no remote scripts in your browser: the player only calls AniDash's own API and relays media with the headers each CDN requires.</p>
            </div>
            {extensionCatalogError && <p className="text-xs text-[--muted]" role="status">Using the built-in catalog. {extensionCatalogError}</p>}
            <div className="space-y-3">
                {extensionConfig.catalog.map(ext => {
                    const enabled = !!extensionConfig.installed[ext.id]?.enabled
                    const isDefault = extensionConfig.defaultId === ext.id && enabled
                    const testing = extensionTest?.id === ext.id
                    return <article key={ext.id} className="border rounded-xl p-4 space-y-2">
                        <div className="flex flex-wrap justify-between items-start gap-3">
                            <div>
                                <h3>{ext.name}</h3>
                                <p className="text-sm text-[--muted]">{ext.description}</p>
                            </div>
                            <span className="rounded-full border px-3 py-1 text-xs">{enabled ? (isDefault ? "Default source" : "Enabled") : "Disabled"}</span>
                        </div>
                        <p className="text-xs text-[--muted]">Server extension · v{ext.version} · Providers: {ext.providers.join(", ") || "None listed"} · Audio: {ext.audio.map(channel => channel.toUpperCase()).join(" / ")}</p>
                        <div className="flex flex-wrap gap-2 items-center">
                            <Button intent="gray-outline" onClick={() => { setExtensionEnabled(ext.id, !enabled); setExtensionConfig(extensionState()) }}>{enabled ? "Disable" : "Enable"}</Button>
                            <Button intent="gray-outline" disabled={!enabled} onClick={() => { setDefaultExtension(isDefault ? null : ext.id); setExtensionConfig(extensionState()) }}>{isDefault ? "Remove default" : "Use as default"}</Button>
                            <Button intent="gray-outline" disabled={testing && /Resolving/.test(extensionTest?.status || "")} onClick={() => void testExtension(ext)}>Test extension</Button>
                            <a className="text-sm underline" href={"/entry?id=151807&episode=1&extensionSource=" + encodeURIComponent(ext.id) + "&audio=sub"}>Open test episode</a>
                        </div>
                        {testing && <div className="space-y-2">
                            <p role="status" className="text-sm text-[--muted]">{extensionTest?.status}</p>
                            {extensionTest?.result?.sources[0] && <PlaybackPreview key={extensionTest.result.sources[0].url} url={extensionTest.result.sources[0].url} hls title={ext.name + " playback preview"}/>}
                            {extensionTest?.result && <p className="text-xs text-[--muted]">Subtitles are relayed with the required playback headers. Open the episode player to test subtitles, audio selection and episode changes.</p>}
                        </div>}
                    </article>
                })}
            </div>
            <p className="text-xs text-[--muted]">When a server extension is the default source, the episode player opens it first. Disable it or remove the default to return to AniDash's built-in servers.</p>
        </section>
        <section className="space-y-4 border rounded-xl p-5 bg-[--paper]" aria-label="AniDash Classics built-in source">
            <div className="flex flex-wrap justify-between items-start gap-3">
                <div>
                    <h2>{CLASSICS_SOURCE.name}</h2>
                    <p className="text-sm text-[--muted]">Built in · Public-domain anime</p>
                </div>
                <span className="rounded-full border px-3 py-1 text-sm">Installed</span>
            </div>
            <div className="space-y-1">
                <h3>{CLASSICS_FILM.title}</h3>
                <p className="text-sm text-[--muted]">{CLASSICS_FILM.credit}</p>
            </div>
            <div className="flex flex-wrap gap-3 items-center">
                <Button onClick={() => setClassicOpen(v => !v)}><LuPlay className="size-4 mr-2"/>{classicOpen ? "Close preview" : "Play anime"}</Button>
                <a className="text-sm underline" href={"/entry?id=" + classic.mediaId + "&episode=" + classic.episode + "&browserSource=" + CLASSICS_SOURCE.id + "&audio=" + classic.audio}>Open episode player</a>
                <a className="text-sm underline text-[--muted]" href={CLASSICS_FILM.licenseUrl} target="_blank" rel="noreferrer">Source &amp; license</a>
            </div>
            {classicOpen && <PlaybackPreview url={classic.url} hls={false} title={CLASSICS_FILM.title}/>}
            <p className="text-xs text-[--muted]">The curated source includes one complete historical Japanese anime, not a current commercial anime catalog.</p>
        </section>
        <section className="space-y-3 border rounded-xl p-5 bg-[--paper]" aria-label="Built-in browser source">
            <div className="flex flex-wrap justify-between items-center gap-3">
                <div>
                    <h2>{BUILTIN_PLAYBACK_TEST.name}</h2>
                    <p className="text-sm text-[--muted]">Built in · Original silent animation · No external host or account required</p>
                </div>
                <Button onClick={() => setTestOpen(v => !v)}><LuPlay className="size-4 mr-2"/>{testOpen ? "Close test" : "Test playback"}</Button>
            </div>
            {testOpen && <PlaybackPreview url={BUILTIN_PLAYBACK_TEST.url} hls={false} title="AniDash Go built-in playback test"/>}
            <p className="text-xs text-[--muted]">This diagnostic video is separate from anime episodes and never changes your watch history.</p>
        </section>
        {page === "installed" ? <section className="space-y-4">
            <h2>Installed HTTP addons</h2>
            {addons.addons.length?addons.addons.map(a=><article key={a.id} className="border rounded-xl p-4 space-y-2"><h3>{a.name}</h3><p className="text-sm text-[--muted]">HTTP stream addon · {a.version} · {addons.defaultId===a.id?"Default source":new URL(a.manifestUrl).hostname}</p><div className="flex flex-wrap gap-2 items-center"><Button intent="gray-outline" onClick={()=>{defaultHttpAddon(addons.defaultId===a.id?null:a.id);setAddons(httpAddonState())}}>{addons.defaultId===a.id?"Remove default":"Use as default"}</Button><Button intent="gray-outline" onClick={()=>{removeHttpAddon(a.id);setAddons(httpAddonState())}}>Uninstall</Button>{a.id===OPEN_ADDON_ID&&<a className="text-sm underline" href={"/entry?id=6654&episode=1&addonSource="+encodeURIComponent(a.id)+"&audio=sub"}>Play Namakura Gatana</a>}</div></article>):<p className="text-sm text-[--muted]">No HTTP addons installed yet.</p>}
            <h2>Installed browser sources</h2>
            {sources.length ? sources.map(s => <InstalledCard key={s.id} source={s} onRemove={() => { removeSource(s.id); setSources(installedSources()) }}/>) : <p>No custom sources installed. AniDash Classics and the playback test above are built in.</p>}
        </section> : <>
            <section className="border rounded-xl p-5 space-y-4">
                <h2>Install browser source</h2>
                <p className="text-sm text-[--muted]">Install an HTTPS Stremio-style HTTP addon manifest, or import a static JSON file. Compatible providers return browser-ready MP4, WebM or HLS streams you have permission to play. No executable scripts, torrents or proxy headers.</p>
                <label className="flex gap-2 items-center"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/> I have permission to access and play the media. The selected addon receives anime and episode IDs.</label>
                <input type="file" accept=".json,application/json" disabled={!consent || busy} onChange={e=>{void importFile(e.target.files?.[0]);e.target.value=""}}/>
                <div className="flex flex-wrap gap-2"><input type="url" className="border rounded-lg p-2 flex-1 bg-[--paper]" value={url} onChange={e=>setUrl(e.target.value)} placeholder="HTTPS addon manifest.json URL"/>
                    <Button disabled={!consent || !url.trim() || busy} onClick={()=>void importUrl()}>{busy ? "Installing…" : "Install from URL"}</Button></div>
                <details className="text-sm"><summary>Static JSON manifest format</summary><pre className="overflow-auto p-3 rounded bg-[--subtle]">{JSON.stringify({version:1,id:"my-licensed-source",name:"My licensed media",episodes:[{mediaId:12345,episode:1,audio:"dub",format:"mp4",url:"https://your-authorized-host.example/episode.mp4"}]},null,2)}</pre>
                    <p>Use the exact AniList media ID. Format is optional; use “hls” for HLS URLs without a .m3u8 extension, or “webm” for WebM media.</p></details>
            </section>
            <RepositoriesPanel onInstalled={() => setSources(installedSources())}/>
            <section className="space-y-4">
                <h2>Android-only extensions</h2>
                <p className="text-[--muted]">These require their native Android/Dart extension runtime. They cannot be installed in a browser.</p>
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{ANDROID_SOURCES.map(name=><div key={name} className="border rounded-xl p-4 bg-[--paper]"><h3>{name}</h3><p className="text-sm text-[--muted]">Android only · Not available on web</p></div>)}</div>
            </section>
        </>}
    </PageWrapper></>
}

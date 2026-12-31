import React from "react"
import { Button } from "@/components/ui/button"
import { installRepositoryPackage, packageState, refreshRepository, removeRepository, repositories, type Repository } from "@/browser/repositories"

const LABEL = { install: "Install", update: "Update", installed: "Installed", older: "Older version" } as const

// Repositories are plain HTTPS JSON indexes of data-only manifests, each pinned by SHA-256. Nothing is executed.
export function RepositoriesPanel({ onInstalled }: { onInstalled: () => void }) {
    const [repos, setRepos] = React.useState<Repository[]>(repositories)
    const [url, setUrl] = React.useState("")
    const [busy, setBusy] = React.useState("")
    const [message, setMessage] = React.useState("")
    const reload = () => setRepos(repositories())
    async function run(key: string, job: () => Promise<string | void>) {
        setBusy(key); setMessage("")
        try { const done = await job(); if (done) setMessage(done) } catch (e) { setMessage(e instanceof Error ? e.message : "Request failed") } finally { setBusy(""); reload() }
    }
    return <section className="border rounded-xl p-5 space-y-4" aria-label="Source repositories">
        <h2>Repositories</h2>
        <p className="text-sm text-[--muted]">Add an HTTPS repository index to get a list of installable manifests with update checks. Every package is verified against its SHA-256 before install. Only add repositories you trust and that you have permission to use.</p>
        <div className="flex flex-wrap gap-2">
            <input type="url" className="border rounded-lg p-2 flex-1 bg-[--paper]" value={url} onChange={e => setUrl(e.target.value)} placeholder="HTTPS repository index URL (…/index.json)"/>
            <Button disabled={!url.trim() || !!busy} onClick={() => void run("add", async () => { const r = await refreshRepository(url.trim()); setUrl(""); return r.name + " added (" + r.packages.length + " packages)" })}>{busy === "add" ? "Adding…" : "Add repository"}</Button>
        </div>
        {message && <p role="status" className="text-sm">{message}</p>}
        {repos.map(repo => <div key={repo.url} className="border rounded-lg p-3 space-y-2">
            <div className="flex flex-wrap justify-between items-center gap-2">
                <div><h3>{repo.name}</h3><p className="text-xs text-[--muted] break-all">{repo.url}</p></div>
                <div className="flex gap-2">
                    <Button size="sm" intent="gray-outline" disabled={!!busy} onClick={() => void run("r" + repo.url, async () => { await refreshRepository(repo.url); return "Refreshed" })}>Refresh</Button>
                    <Button size="sm" intent="gray-outline" disabled={!!busy} onClick={() => { removeRepository(repo.url); reload() }}>Remove</Button>
                </div>
            </div>
            {repo.packages.map(p => {
                const state = packageState(repo, p)
                return <div key={p.id} className="flex flex-wrap justify-between items-center gap-2 text-sm">
                    <span>{p.name} <span className="text-[--muted]">v{p.version}</span></span>
                    <Button size="sm" intent={state === "update" ? "primary" : "gray-outline"} disabled={!!busy || state === "installed" || state === "older"}
                        onClick={() => void run(repo.url + p.id, async () => { const name = await installRepositoryPackage(repo.url, p.id); onInstalled(); return name + " installed" })}>
                        {busy === repo.url + p.id ? "Working…" : LABEL[state]}
                    </Button>
                </div>
            })}
        </div>)}
    </section>
}

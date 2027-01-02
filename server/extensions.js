// Server-backed stream extensions.
//
// Extensions in this registry are first-party, native server adapters. They run
// as ordinary reviewed AniDash code (no third-party scripts, no remote code
// execution) and resolve streams on demand through the existing serverless API.
//   MegaPlay  - AniList/MAL identity -> /stream/{mal|ani}/... -> data-id ->
//               getSources (AES-encrypted `enc` blob) -> signed HLS master.
//   ZokoAnime - AniList/MAL identity -> /stream/mal/... -> window.__P
//               (base64url XOR payload) -> HLS master, subtitles and skip ranges.
//   Miruro    - AniList/MAL identity -> AniKoto search -> episode server list ->
//               MegaPlay (and VidPlay) -> getSources -> signed HLS master.
import { createDecipheriv, createHmac } from "node:crypto";

const DEFAULT_ANIKOTO_BASE = "https://anikototv.bz";
const ANILIST_GRAPHQL = "https://graphql.anilist.co";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36";

const MEGAPLAY_BASE = "https://megaplay.buzz";
const MEGAPLAY_REFERER = "https://megaplay.buzz/";
const ZOKO_BASE = "https://zokoanime.video";
const ZOKO_REFERER = "https://zokoanime.video/";
const ZOKO_PAYLOAD_KEY = "otaku-embed-v1";

const MEGAPLAY_ENC_KEY = "i?LMTAx0Q6,:}50U";
const MEGAPLAY_ENC_IV = "W0;27ToaUpl_P%'c";
const MEGAPLAY_CDN_SECRET = "MpCdnT0k3n!9f2K#xQ7vL5mR8wN1pY4s";
const MEGAPLAY_TOKEN_TTL = 21600;

const ENTRY_CACHE_TTL_MS = 10 * 60 * 1000;
const ENTRY_CACHE_MAX = 200;
const entryCache = new Map();
const metaCache = new Map();

export const SERVER_EXTENSIONS = Object.freeze([
  Object.freeze({
    id: "megaplay",
    name: "MegaPlay",
    version: "1.0.0",
    runtime: "server",
    description: "Direct MegaPlay lookup by AniList or MAL ID. Resolves the episode's CDN-signed HLS master straight from the source.",
    providers: Object.freeze(["MegaPlay"]),
    audio: Object.freeze(["sub", "dub"]),
    defaultEnabled: true,
    defaultSource: true
  }),
  Object.freeze({
    id: "zoko",
    name: "ZokoAnime",
    version: "1.0.0",
    runtime: "server",
    description: "Direct ZokoAnime lookup with multi-quality HLS, soft subtitles and intro/outro markers.",
    providers: Object.freeze(["ZokoAnime"]),
    audio: Object.freeze(["sub", "dub"]),
    defaultEnabled: true,
    defaultSource: false
  }),
  Object.freeze({
    id: "miruro",
    name: "Miruro",
    version: "1.0.0",
    runtime: "server",
    description: "Resolves AniKoto streams through MegaPlay and VidPlay. Server-side adapter with no remote code execution.",
    providers: Object.freeze(["AniKoto", "MegaPlay", "VidPlay"]),
    audio: Object.freeze(["sub", "dub"]),
    defaultEnabled: true,
    defaultSource: false
  })
]);

export function listExtensions() {
  return SERVER_EXTENSIONS.map(extension => ({ ...extension }));
}

export function extensionById(id) {
  const key = String(id || "").trim().toLowerCase();
  return SERVER_EXTENSIONS.find(extension => extension.id === key) || null;
}

function anikotoBase(env = process.env) {
  return String(env?.ANIKOTO_SITE_URL || DEFAULT_ANIKOTO_BASE).replace(/\/+$/, "");
}

function timeoutSignal(signal, ms) {
  const timeout = AbortSignal.timeout(ms);
  return signal && typeof AbortSignal.any === "function" ? AbortSignal.any([signal, timeout]) : timeout;
}

function attr(tag, name) {
  const escaped = String(name).replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
  const match = String(tag || "").match(new RegExp("\\b" + escaped + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", "i"));
  return match ? (match[1] ?? match[2] ?? match[3] ?? "") : "";
}

function stripTags(value) {
  return String(value || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function titleSlug(title) {
  return String(title || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function normalizeTitle(value) {
  return stripTags(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function filterRows(html) {
  const body = String(html || "");
  const start = body.search(/id\s*=\s*["']list-items["']/i);
  const section = start >= 0 ? body.slice(start) : body;
  const seen = new Set();
  const named = [];
  const all = [];
  for (const match of section.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = attr(match[1], "href");
    const slug = (href.match(/\/watch\/([^/?#]+)/) || [])[1];
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    const row = { slug, label: stripTags(match[2]) };
    all.push(row);
    if (/\b(?:name|d-title)\b/i.test(attr(match[1], "class"))) named.push(row);
  }
  return named.length ? named : all;
}

function rankFilterRows(rows, title = "") {
  const wanted = titleSlug(title);
  if (!wanted) return rows.slice(0, 8);
  const wantedLabel = normalizeTitle(title);
  const tokens = wanted.split("-").filter(Boolean);
  const score = (row, index) => {
    const slug = row.slug;
    const label = normalizeTitle(row.label);
    const baseSlug = slug.replace(/-[a-z0-9]{5}$/i, "");
    if (slug === wanted || baseSlug === wanted || label === wantedLabel) return [0, 0, index];
    if (slug.startsWith(wanted + "-")) {
      const rest = slug.slice(wanted.length + 1);
      return [/^[a-z0-9]{5}$/.test(rest) ? 1 : 3, rest.length, index];
    }
    if (label.startsWith(wantedLabel)) return [2, label.length, index];
    const hits = tokens.filter(token => slug.includes(token) || label.split(" ").includes(token)).length;
    return [hits === tokens.length ? 4 : 5, -hits, index];
  };
  return rows
    .map((row, index) => ({ row, rank: score(row, index) }))
    .sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.rank[2] - b.rank[2])
    .slice(0, 8)
    .map(item => item.row);
}

export function parseFilterCandidates(html, title = "") {
  return rankFilterRows(filterRows(html), title).map(row => row.slug);
}

export function parseEpisodeList(html) {
  const episodes = {};
  for (const match of String(html || "").matchAll(/<a\b([^>]*)>/gi)) {
    const tag = match[1];
    const num = attr(tag, "data-num");
    if (!num || episodes[num]) continue;
    const ids = attr(tag, "data-ids");
    if (!ids) continue;
    episodes[num] = {
      num,
      ids,
      mal: attr(tag, "data-mal"),
      sub: attr(tag, "data-sub") === "1",
      dub: attr(tag, "data-dub") === "1"
    };
  }
  return episodes;
}

export function parseServerList(html) {
  const body = String(html || "");
  const marks = [];
  const typeRe = /<div\b[^>]*\bdata-type\s*=\s*["'](sub|dub|hsub)["'][^>]*>/gi;
  for (const match of body.matchAll(typeRe)) {
    marks.push({ index: match.index || 0, end: typeRe.lastIndex, type: match[1].toLowerCase() });
  }
  const byType = {};
  for (let i = 0; i < marks.length; i++) {
    const mark = marks[i];
    const end = i + 1 < marks.length ? marks[i + 1].index : body.length;
    const block = body.slice(mark.end, end);
    const entries = [];
    for (const li of block.matchAll(/<li\b([^>]*)>([\s\S]*?)<\/li>/gi)) {
      const linkId = attr(li[1], "data-link-id");
      const name = stripTags(li[2]);
      if (linkId && name) entries.push({ name, linkId });
    }
    byType[mark.type] = [...(byType[mark.type] || []), ...entries];
  }
  return byType;
}

export function decodeMegaplayEnc(enc) {
  const key = Buffer.alloc(32);
  Buffer.from(MEGAPLAY_ENC_KEY, "latin1").copy(key, 0, 0, Math.min(16, Buffer.byteLength(MEGAPLAY_ENC_KEY, "latin1")));
  const iv = Buffer.alloc(16);
  Buffer.from(MEGAPLAY_ENC_IV, "latin1").copy(iv, 0, 0, Math.min(16, Buffer.byteLength(MEGAPLAY_ENC_IV, "latin1")));
  const decipher = createDecipheriv("aes-256-cbc", key, iv);
  const payload = Buffer.from(String(enc || "").replace(/-/g, "+").replace(/_/g, "/"), "base64");
  return Buffer.concat([decipher.update(payload), decipher.final()]).toString("utf8");
}

export function extractPlaylist(g, now = Date.now()) {
  if (!g || typeof g !== "object") return "";
  let playlist = "";
  const pick = value => {
    if (!value) return "";
    if (typeof value === "string") return value;
    if (Array.isArray(value)) return pick(value[0]);
    if (typeof value === "object") {
      if (typeof value.file === "string") return value.file;
      if (typeof value.url === "string") return value.url;
      if (value.sources) return pick(value.sources);
    }
    return "";
  };
  if (g.sources) playlist = pick(g.sources);
  if (!playlist && typeof g.url === "string") playlist = g.url;
  if (!playlist && g.enc) {
    try { playlist = pick(JSON.parse(decodeMegaplayEnc(g.enc))); } catch { playlist = ""; }
  }
  if (!/^https:\/\//i.test(playlist)) return "";
  return signCdnUrl(playlist, now);
}

// The CDN rejects an unsigned master playlist. The token is
// base64url("<expiry>|<id1>/<id2>") + "." + base64url(HMAC-SHA256), where the
// two ids are the 32-hex path segments of the playlist URL.
export function signCdnUrl(url, now = Date.now()) {
  const raw = String(url || "");
  if (!raw || /[?&]token=/.test(raw)) return raw;
  const match = raw.match(/\/([a-f0-9]{32})\/([a-f0-9]{32})\//i);
  if (!match) return raw;
  const path = match[1].toLowerCase() + "/" + match[2].toLowerCase();
  const message = (Math.floor(now / 1000) + MEGAPLAY_TOKEN_TTL) + "|" + path;
  const token = Buffer.from(message, "utf8").toString("base64url") + "." +
    createHmac("sha256", MEGAPLAY_CDN_SECRET).update(message).digest("base64url");
  return raw + (raw.includes("?") ? "&" : "?") + "token=" + token;
}

export function extractTracks(g) {
  if (!g || typeof g !== "object") return [];
  const rows = [
    ...(Array.isArray(g.tracks) ? g.tracks : []),
    ...(Array.isArray(g.subtitles) ? g.subtitles : [])
  ];
  const seen = new Set();
  const tracks = [];
  for (const row of rows) {
    if (!row || typeof row.file !== "string" || !/^https:\/\//i.test(row.file)) continue;
    if (/thumbnail|sprite|storyboard/i.test(String(row.kind || ""))) continue;
    if (seen.has(row.file)) continue;
    seen.add(row.file);
    tracks.push({
      file: row.file,
      label: String(row.label || row.lang || "Subtitle"),
      kind: /subtitle/i.test(String(row.kind || "")) ? "subtitles" : "captions",
      default: !!(row.default || row.isDefault)
    });
  }
  return tracks;
}

function skipInterval(value) {
  if (!value || typeof value !== "object") return null;
  const start = Number(value.start), end = Number(value.end);
  return Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start ? { start, end } : null;
}

async function fetchText(url, { headers = {}, timeout = 9000, signal, method = "GET", body } = {}) {
  const response = await fetch(url, {
    method,
    body,
    headers: { "User-Agent": UA, ...headers },
    redirect: "follow",
    signal: timeoutSignal(signal, timeout)
  });
  const text = await response.text();
  if (!response.ok) {
    const error = new Error("HTTP " + response.status);
    error.status = response.status;
    throw error;
  }
  return text;
}

async function anilistMeta(anilistId, signal) {
  const cached = metaCache.get(anilistId);
  if (cached && Date.now() - cached.at < ENTRY_CACHE_TTL_MS) return cached.value;
  const query = "query($id:Int){Media(id:$id){idMal title{romaji english} synonyms}}";
  const text = await fetchText(ANILIST_GRAPHQL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ query, variables: { id: anilistId } }),
    timeout: 7000,
    signal
  });
  let payload;
  try { payload = JSON.parse(text); } catch { throw new Error("AniList returned an invalid response"); }
  const media = payload?.data?.Media;
  if (!media) throw new Error("AniList has no metadata for anime " + anilistId);
  const titles = [media.title?.english, media.title?.romaji, ...(Array.isArray(media.synonyms) ? media.synonyms : [])]
    .filter((value, index, rows) => typeof value === "string" && value.trim() && rows.indexOf(value) === index);
  const value = { malId: media.idMal ? String(media.idMal) : "", titles };
  metaCache.set(anilistId, { at: Date.now(), value });
  if (metaCache.size > ENTRY_CACHE_MAX) metaCache.delete(metaCache.keys().next().value);
  return value;
}

async function resolveIdentity({ anilistId, malId, titles }, signal) {
  const cleanTitles = (Array.isArray(titles) ? titles : []).map(value => String(value || "").trim()).filter(Boolean);
  let resolvedMal = /^\d{1,12}$/.test(String(malId || "")) ? String(malId) : "";
  let resolvedTitles = [...new Set(cleanTitles)].slice(0, 6);
  if ((!resolvedMal || !resolvedTitles.length) && anilistId) {
    const meta = await anilistMeta(anilistId, signal);
    if (!resolvedMal) resolvedMal = meta.malId;
    if (!resolvedTitles.length) resolvedTitles = meta.titles;
    else if (!resolvedTitles.includes(meta.titles[0])) resolvedTitles = [...resolvedTitles, ...meta.titles].slice(0, 6);
  }
  if (!resolvedMal) throw new Error("AniList could not map this anime to a MAL ID");
  if (!resolvedTitles.length) throw new Error("No title is available to search AniKoto");
  return { malId: resolvedMal, titles: resolvedTitles };
}

async function anikotoGet(path, base, { referer, ajax = false, timeout = 9000, signal } = {}) {
  const url = path.startsWith("http") ? path : base + path;
  const headers = { Referer: referer || base + "/" };
  if (ajax) {
    headers["X-Requested-With"] = "XMLHttpRequest";
    headers.Accept = "application/json, text/javascript, */*; q=0.01";
  }
  return fetchText(url, { headers, timeout, signal });
}

async function episodeList(base, animeId, slug, signal, timeout = 9000) {
  const text = await anikotoGet("/ajax/episode/list/" + animeId + "?vrf=", base, {
    referer: base + "/watch/" + slug + "/",
    ajax: true,
    signal,
    timeout
  });
  let data;
  try { data = JSON.parse(text); } catch { return null; }
  if (!data || Number(data.status) !== 200 || typeof data.result !== "string") return null;
  return parseEpisodeList(data.result);
}

function rememberEntry(cacheKey, row) {
  const value = { slug: row.slug, animeId: row.animeId };
  entryCache.set(cacheKey, { at: Date.now(), value });
  if (entryCache.size > ENTRY_CACHE_MAX) entryCache.delete(entryCache.keys().next().value);
  return { slug: row.slug, animeId: row.animeId, episodes: row.episodes };
}

function slugTitleMatches(row, slugs, labels) {
  const base = String(row.slug || "").replace(/-[a-z0-9]{5}$/i, "");
  const label = normalizeTitle(row.label || "");
  return slugs.has(base) || (!!label && labels.has(label));
}

async function findEntry(base, identity, signal) {
  const cacheKey = identity.anilistId + ":" + identity.malId;
  const cached = entryCache.get(cacheKey);
  if (cached && Date.now() - cached.at < ENTRY_CACHE_TTL_MS) return cached.value;

  const slugs = new Set();
  const labels = new Set();
  for (const title of identity.titles || []) {
    const slug = titleSlug(title);
    const label = normalizeTitle(title);
    if (slug) slugs.add(slug);
    if (label) labels.add(label);
  }

  // Search every title at once: three slow filters must not stack up in series.
  let searchFailures = 0;
  const searches = await Promise.all(identity.titles.slice(0, 3).map(async title => {
    try {
      const filter = await anikotoGet("/filter?keyword=" + encodeURIComponent(title), base, { signal, timeout: 6000 });
      return rankFilterRows(filterRows(filter), title);
    } catch (error) {
      if (signal?.aborted) throw error;
      searchFailures++;
      return [];
    }
  }));
  // Interleave by rank across title searches: an exact match for the second
  // title (e.g. the English title when the romaji search is noisy) must never
  // be crowded out by loose matches from the first title.
  const candidates = [];
  const seenSlugs = new Set();
  for (let rank = 0; rank < 8 && candidates.length < 8; rank++) {
    for (const rows of searches) {
      const row = rows[rank];
      if (!row || seenSlugs.has(row.slug)) continue;
      seenSlugs.add(row.slug);
      candidates.push(row);
      if (candidates.length >= 8) break;
    }
  }
  if (!candidates.length) {
    if (signal?.aborted) throw timeoutError();
    if (searchFailures === searches.length) throw new Error("AniKoto search is not responding");
    return null;
  }

  // Verify candidates in pairs. Small waves keep the request burst gentle
  // enough that AniKoto does not stall, and a confident match ends the lookup
  // immediately instead of warming every loose search hit.
  let failed = 0;
  let sawEpisodes = false;
  const WAVE_SIZE = 2;
  for (let start = 0; start < candidates.length; start += WAVE_SIZE) {
    const wave = candidates.slice(start, start + WAVE_SIZE);
    const watched = await Promise.all(wave.map(async row => {
      try {
        const watch = await anikotoGet("/watch/" + row.slug, base, { referer: base + "/", signal, timeout: 6000 });
        const tag = (watch.match(/<[^>]*\bid\s*=\s*["']watch-main["'][^>]*>/i) || [""])[0];
        const animeId = attr(tag, "data-id");
        return /^\d+$/.test(animeId) ? { ...row, animeId } : null;
      } catch (error) {
        if (signal?.aborted) throw error;
        failed++;
        return null;
      }
    }));
    const valid = watched.filter(Boolean);
    if (!valid.length) continue;

    const withEpisodes = await Promise.all(valid.map(async row => {
      try {
        const episodes = await episodeList(base, row.animeId, row.slug, signal, 6000);
        return episodes && Object.keys(episodes).length ? { ...row, episodes } : null;
      } catch (error) {
        if (signal?.aborted) throw error;
        failed++;
        return null;
      }
    }));

    let titleFallback = null;
    for (const row of withEpisodes) {
      if (!row) continue;
      sawEpisodes = true;
      const rows = Object.values(row.episodes);
      if (rows.some(entry => String(entry.mal || "") === String(identity.malId))) {
        return rememberEntry(cacheKey, row);
      }
      if (!titleFallback && slugTitleMatches(row, slugs, labels)) titleFallback = row;
    }
    if (titleFallback) return rememberEntry(cacheKey, titleFallback);
  }
  if (signal?.aborted) throw timeoutError();
  if (!sawEpisodes && failed > 0) throw new Error("AniKoto is not responding");
  return null;
}

async function cachedEntry(base, identity, signal) {
  const cacheKey = identity.anilistId + ":" + identity.malId;
  const cached = entryCache.get(cacheKey);
  if (cached && Date.now() - cached.at < ENTRY_CACHE_TTL_MS) {
    const episodes = await episodeList(base, cached.value.animeId, cached.value.slug, signal);
    if (episodes) return { ...cached.value, episodes };
    entryCache.delete(cacheKey);
  }
  return findEntry(base, identity, signal);
}

function decodeMaybeBase64Url(value) {
  const raw = String(value || "").trim();
  if (/^https?:\/\//i.test(raw)) return raw;
  try {
    const decoded = Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    return /^https?:\/\//i.test(decoded) ? decoded : raw;
  } catch { return raw; }
}

// AniKoto's DUB server rows point at the embed's /sub URL even for English
// dubs. MegaPlay and VidPlay expose the dub at /dub (a different file id), so
// rewrite the suffix before fetching the embed page.
function embedForCategory(embed, category) {
  const raw = String(embed || "");
  if (category !== "dub") return raw;
  return raw.replace(/\/sub(?=[?#]|$)/i, "/dub");
}

async function resolveServerLink(base, linkId, category, signal) {
  try {
    const text = await anikotoGet("/ajax/server?get=" + encodeURIComponent(linkId), base, { ajax: true, signal, timeout: 6500 });
    let data;
    try { data = JSON.parse(text); } catch { return null; }
    const result = data?.result;
    let embed = typeof result === "string" ? result : (result?.url || result?.link || "");
    embed = decodeMaybeBase64Url(embed);
    const match = embed.match(/^(https?:\/\/[^/]+)\/(?:[^?#]*\/)?stream\/s-\d+\/(\d+)\/(?:sub|dub)/i);
    if (!match) return null;
    const apiHost = match[1];
    const isVidPlay = /vidtube/i.test(apiHost);

    const page = await anikotoGet(embedForCategory(embed, category), base, { referer: base + "/", signal, timeout: 6500 });
    const pageMatch = page.match(/getSourcesNew\?id=(\d+)/i) || page.match(/\bdata-id\s*=\s*["'](\d+)["']/i) || page.match(/<title>\s*File\s+(\d+)/i);
    const sourceId = pageMatch ? pageMatch[1] : match[2];

    const apiUrl = isVidPlay
      ? apiHost + "/stream/getSourcesNew?id=" + sourceId + "&type=" + category
      : apiHost + "/stream/getSources?id=" + sourceId;
    const payloadText = await fetchText(apiUrl, {
      headers: { Referer: apiHost + "/", "X-Requested-With": "XMLHttpRequest", Accept: "application/json, text/plain, */*" },
      timeout: 6500,
      signal
    });
    let payload;
    try { payload = JSON.parse(payloadText); } catch { return null; }
    const url = extractPlaylist(payload);
    if (!url) return null;
    return {
      url,
      referer: apiHost + "/",
      subs: extractTracks(payload),
      intro: skipInterval(payload.intro),
      outro: skipInterval(payload.outro)
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }
}

function firstGood(promises) {
  return new Promise(resolve => {
    let left = promises.length;
    if (!left) return resolve(null);
    for (const promise of promises) {
      Promise.resolve(promise).then(value => {
        if (value) return resolve(value);
        if (--left === 0) resolve(null);
      }, () => { if (--left === 0) resolve(null); });
    }
  });
}

const SERVER_ORDER = ["Vidstream-1", "HD-2", "Vidstream-2"];

function serverRank(name) {
  const index = SERVER_ORDER.findIndex(candidate => candidate.toLowerCase() === String(name || "").toLowerCase());
  return index < 0 ? SERVER_ORDER.length : index;
}

async function serverList(base, ep, signal) {
  const listText = await anikotoGet("/ajax/server/list?servers=" + ep.ids, base, { ajax: true, signal, timeout: 6500 });
  let listHtml = listText;
  try {
    const parsed = JSON.parse(listText);
    if (parsed && typeof parsed.result === "string") listHtml = parsed.result;
  } catch { /* raw HTML is also valid */ }
  return parseServerList(listHtml);
}

async function resolveMiruroCategory(base, category, signal, byType) {
  const list = category === "dub" ? (byType.dub || []) : (byType.sub || byType.hsub || []);
  if (!list.length) return null;

  const isVidPlay = row => /^vidplay$/i.test(row.name);
  const vidPlayEntry = list.find(isVidPlay) || null;
  const megaEntries = list.filter(row => !isVidPlay(row)).sort((a, b) => serverRank(a.name) - serverRank(b.name));
  // The "MegaPlay" rows lead to the same file id through redundant mirrors, so
  // two of them plus VidPlay give failover without a dozen parallel requests.
  const megaJobs = megaEntries.slice(0, 2).map(row => resolveServerLink(base, row.linkId, category, signal));
  const vidPlayJob = vidPlayEntry ? resolveServerLink(base, vidPlayEntry.linkId, category, signal) : Promise.resolve(null);
  const [primary, vidPlay] = await Promise.all([firstGood(megaJobs), vidPlayJob]);
  if (!primary && !vidPlay) return null;

  const audioLanguage = category === "dub" ? "en" : "ja";
  const sources = [];
  const pushSource = (resolved, label) => {
    if (!resolved) return;
    const parsed = new URL(resolved.referer);
    sources.push({
      url: resolved.url,
      originalUrl: resolved.url,
      quality: "Auto",
      isM3U8: true,
      server: "Miruro · " + label,
      serverId: "ext:miruro:" + label.toLowerCase(),
      audioLanguage,
      headers: {
        Referer: resolved.referer,
        Origin: parsed.origin,
        "User-Agent": UA,
        Accept: "*/*"
      },
      referer: resolved.referer
    });
  };
  pushSource(primary, "MegaPlay");
  pushSource(vidPlay, "VidPlay");

  const baseResult = primary || vidPlay;
  const tracks = (primary?.subs?.length ? primary.subs : vidPlay?.subs) || [];
  return {
    category,
    sources,
    tracks,
    intro: baseResult?.intro || null,
    outro: baseResult?.outro || null,
    referer: baseResult?.referer || ""
  };
}

function timeoutError(message = "Miruro lookup timed out") {
  const error = new Error(message);
  error.name = "TimeoutError";
  return error;
}

export async function resolveMiruro({ anilistId, malId, titles, episode, category = "sub", signal, env } = {}) {
  const base = anikotoBase(env);
  const requestedCategory = category === "dub" ? "dub" : "sub";
  const episodeNumber = String(Number(episode));
  const identity = await resolveIdentity({ anilistId, malId, titles }, signal);
  const entry = await cachedEntry(base, { ...identity, anilistId: String(anilistId || "") }, signal);
  if (!entry) throw new Error("Miruro could not find this anime on AniKoto (MAL ID " + identity.malId + ")");

  const ep = entry.episodes[String(episode)] || entry.episodes[episodeNumber] || entry.episodes[String(parseFloat(episode))];
  if (!ep || !ep.ids) throw new Error("Miruro has no episode " + episode + " for this anime");

  let byType = null;
  let lastError = null;
  try {
    byType = await serverList(base, ep, signal);
  } catch (error) {
    if (signal?.aborted) throw timeoutError();
    lastError = error;
  }

  let result = null;
  if (byType) {
    try {
      result = await resolveMiruroCategory(base, requestedCategory, signal, byType);
    } catch (error) {
      if (signal?.aborted) throw timeoutError();
      lastError = error;
    }
    if (!result) {
      // Most shows only have one audio language on a given episode. Fall back to
      // the other one instead of leaving the viewer with an empty player.
      const fallbackCategory = requestedCategory === "dub" ? "sub" : "dub";
      try {
        result = await resolveMiruroCategory(base, fallbackCategory, signal, byType);
      } catch (error) {
        if (signal?.aborted) throw timeoutError();
        lastError = error;
      }
    }
  }
  if (!result) {
    if (lastError && /no episode/i.test(String(lastError.message || ""))) throw lastError;
    throw new Error("Miruro could not resolve a playable server for episode " + episode);
  }
  return {
    extension: "miruro",
    category: result.category,
    requestedCategory,
    audioFallback: result.category !== requestedCategory,
    sources: result.sources,
    tracks: result.tracks,
    intro: result.intro,
    outro: result.outro,
    referer: result.referer
  };
}

// ---------------------------------------------------------------------------
// Direct adapters (MegaPlay and ZokoAnime). No search index, no intermediate
// hop: the public identifier resolves an embed page that already carries the
// signed HLS master, subtitle tracks and skip markers.
// ---------------------------------------------------------------------------

function extensionRefererHeaders(referer) {
  let origin = String(referer || "").replace(/\/+$/, "");
  try { origin = new URL(referer).origin; } catch { /* keep */ }
  return { Referer: referer, Origin: origin, "User-Agent": UA, Accept: "*/*" };
}

async function directIdentity({ anilistId, malId }, signal) {
  let resolvedMal = /^\d{1,12}$/.test(String(malId || "")) ? String(malId) : "";
  const resolvedAnilist = /^\d{1,12}$/.test(String(anilistId || "")) ? String(anilistId) : "";
  // ZokoAnime is keyed by MAL ID; MegaPlay also accepts AniList IDs. Only ask
  // AniList when the caller did not already pass a MAL ID.
  if (!resolvedMal && resolvedAnilist) {
    try {
      const meta = await anilistMeta(Number(resolvedAnilist), signal);
      if (meta.malId) resolvedMal = meta.malId;
    } catch (error) {
      if (signal?.aborted) throw error;
    }
  }
  return { anilistId: resolvedAnilist, malId: resolvedMal };
}

export function parseMegaplayFileId(html) {
  const body = String(html || "");
  if (/<title>\s*Error\b/i.test(body)) return "";
  const titled = body.match(/<title>\s*File\s+(\d{1,12})/i);
  if (titled) return titled[1];
  const attrMatch = body.match(/\bdata-id\s*=\s*["'](\d{1,12})["']/i);
  return attrMatch && attrMatch[1] !== "0" ? attrMatch[1] : "";
}

async function resolveMegaplayPage(pageUrl, signal) {
  const page = await fetchText(pageUrl, {
    headers: { Referer: MEGAPLAY_REFERER, Accept: "text/html,application/xhtml+xml,*/*" },
    timeout: 6000,
    signal
  });
  const fileId = parseMegaplayFileId(page);
  if (!fileId) return null;
  const payloadText = await fetchText(MEGAPLAY_BASE + "/stream/getSources?id=" + encodeURIComponent(fileId), {
    headers: { Referer: pageUrl, "X-Requested-With": "XMLHttpRequest", Accept: "application/json, text/plain, */*" },
    timeout: 6000,
    signal
  });
  let payload;
  try { payload = JSON.parse(payloadText); } catch { return null; }
  const url = extractPlaylist(payload);
  if (!url) return null;
  return {
    url,
    tracks: extractTracks(payload),
    intro: skipInterval(payload.intro),
    outro: skipInterval(payload.outro)
  };
}

export function decodeZokoPayload(blob) {
  const key = Buffer.from(ZOKO_PAYLOAD_KEY, "latin1");
  const raw = Buffer.from(String(blob || "").trim().replace(/-/g, "+").replace(/_/g, "/"), "base64");
  if (!raw.length) throw new Error("Empty ZokoAnime payload");
  const out = Buffer.alloc(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw[i] ^ key[i % key.length];
  return JSON.parse(out.toString("utf8"));
}

export function parseZokoPage(html) {
  const match = String(html || "").match(/window\.__P\s*=\s*["']([^"']+)["']/);
  if (!match) return null;
  try { return decodeZokoPayload(match[1]); } catch { return null; }
}

async function resolveZokoPage(pageUrl, signal) {
  const page = await fetchText(pageUrl, {
    headers: { Referer: ZOKO_REFERER, Accept: "text/html,application/xhtml+xml,*/*" },
    timeout: 6500,
    signal
  });
  const data = parseZokoPage(page);
  if (!data || typeof data.src !== "string" || !/^https:\/\//i.test(data.src)) return null;
  const tracks = [];
  const seen = new Set();
  for (const row of Array.isArray(data.subtitles) ? data.subtitles : []) {
    let file = typeof row?.src === "string" ? row.src : typeof row?.file === "string" ? row.file : "";
    if (file.startsWith("/")) file = ZOKO_BASE + file;
    if (!/^https:\/\//i.test(file) || seen.has(file)) continue;
    seen.add(file);
    tracks.push({
      file,
      label: String(row.label || row.lang || "Subtitle"),
      kind: "subtitles",
      default: !!(row.default || row.isDefault)
    });
  }
  const skip = data.skip && typeof data.skip === "object" ? data.skip : {};
  return {
    url: data.src,
    tracks,
    intro: skipInterval(skip.intro),
    outro: skipInterval(skip.outro)
  };
}

async function firstDirectPage(urls, fetchPage, label) {
  if (!urls.length) return null;
  // Both identity routes are independent; whichever answers first with a
  // playable page wins instead of waiting for a slow miss.
  return new Promise((resolve, reject) => {
    let left = urls.length;
    let failed = 0;
    let timedOut = 0;
    let settled = false;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    for (const url of urls) {
      Promise.resolve().then(() => fetchPage(url)).then(value => {
        if (value) return settle(resolve, value);
        if (--left === 0) settle(resolve, null);
      }, error => {
        failed++;
        if (/^(?:TimeoutError|AbortError)$/.test(String(error?.name || ""))) timedOut++;
        if (--left === 0) {
          if (failed === urls.length && timedOut === urls.length) settle(reject, timeoutError(label + " lookup timed out"));
          else settle(resolve, null);
        }
      });
    }
  });
}

async function resolveDirectExtension({ extensionId, serverName, pageUrls, fetchPage, referer, episode, category, signal }) {
  const requestedCategory = category === "dub" ? "dub" : "sub";
  let actualCategory = requestedCategory;
  let resolved = null;
  try {
    resolved = await firstDirectPage(pageUrls(requestedCategory), fetchPage, serverName);
  } catch (error) {
    if (signal?.aborted || error?.name === "TimeoutError") throw error;
  }
  if (!resolved) {
    // Most shows only have one audio language on a given episode. Fall back to
    // the other one instead of leaving the viewer with an empty player.
    actualCategory = requestedCategory === "dub" ? "sub" : "dub";
    try {
      resolved = await firstDirectPage(pageUrls(actualCategory), fetchPage, serverName);
    } catch (error) {
      if (signal?.aborted || error?.name === "TimeoutError") throw error;
    }
  }
  if (!resolved) {
    throw new Error(serverName + " has no playable stream for episode " + episode + " (" + requestedCategory.toUpperCase() + ")");
  }
  return {
    extension: extensionId,
    category: actualCategory,
    requestedCategory,
    audioFallback: actualCategory !== requestedCategory,
    sources: [{
      url: resolved.url,
      originalUrl: resolved.url,
      quality: "Auto",
      type: "hls",
      isM3U8: true,
      server: serverName,
      serverId: "ext:" + extensionId,
      audioLanguage: actualCategory === "dub" ? "en" : "ja",
      headers: extensionRefererHeaders(referer),
      referer
    }],
    tracks: resolved.tracks || [],
    intro: resolved.intro || null,
    outro: resolved.outro || null,
    referer
  };
}

export async function resolveMegaplay({ anilistId, malId, episode, category = "sub", signal } = {}) {
  const ep = String(Number(episode));
  if (!/^\d{1,5}(?:\.\d{1,3})?$/.test(ep) || Number(ep) <= 0) throw new Error("MegaPlay requires a valid episode number");
  const identity = await directIdentity({ anilistId, malId }, signal);
  if (!identity.malId && !identity.anilistId) throw new Error("MegaPlay needs an AniList or MAL ID");
  return resolveDirectExtension({
    extensionId: "megaplay",
    serverName: "MegaPlay",
    referer: MEGAPLAY_REFERER,
    episode: ep,
    category,
    signal,
    pageUrls: cat => {
      const list = [];
      if (identity.malId) list.push(MEGAPLAY_BASE + "/stream/mal/" + identity.malId + "/" + ep + "/" + cat);
      if (identity.anilistId) list.push(MEGAPLAY_BASE + "/stream/ani/" + identity.anilistId + "/" + ep + "/" + cat);
      return list;
    },
    fetchPage: url => resolveMegaplayPage(url, signal)
  });
}

export async function resolveZoko({ anilistId, malId, episode, category = "sub", signal } = {}) {
  const ep = String(Number(episode));
  if (!/^\d{1,5}(?:\.\d{1,3})?$/.test(ep) || Number(ep) <= 0) throw new Error("ZokoAnime requires a valid episode number");
  const identity = await directIdentity({ anilistId, malId }, signal);
  if (!identity.malId && !identity.anilistId) throw new Error("ZokoAnime needs an AniList or MAL ID");
  return resolveDirectExtension({
    extensionId: "zoko",
    serverName: "ZokoAnime",
    referer: ZOKO_REFERER,
    episode: ep,
    category,
    signal,
    pageUrls: cat => {
      const list = [];
      if (identity.malId) list.push(ZOKO_BASE + "/stream/mal/" + identity.malId + "/" + ep + "/" + cat);
      if (identity.anilistId) list.push(ZOKO_BASE + "/stream/ani/" + identity.anilistId + "/" + ep + "/" + cat);
      return list;
    },
    fetchPage: url => resolveZokoPage(url, signal)
  });
}

export async function resolveExtensionStreams(id, params = {}) {
  const extension = extensionById(id);
  if (!extension) throw new Error("Unknown extension: " + String(id || ""));
  if (extension.id === "miruro") return resolveMiruro(params);
  if (extension.id === "megaplay") return resolveMegaplay(params);
  if (extension.id === "zoko") return resolveZoko(params);
  throw new Error("Extension " + extension.id + " has no server resolver");
}

// Test helper: clears in-memory lookup caches.
export function clearExtensionCaches() {
  entryCache.clear();
  metaCache.clear();
}

export const EXTENSION_CRYPTO_CONSTANTS = Object.freeze({
  encKey: MEGAPLAY_ENC_KEY,
  encIv: MEGAPLAY_ENC_IV,
  cdnSecret: MEGAPLAY_CDN_SECRET,
  tokenTtl: MEGAPLAY_TOKEN_TTL
});

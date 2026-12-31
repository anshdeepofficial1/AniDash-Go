const USER_AGENT = "Mozilla/5.0 (compatible; AniDashWatch/1.0; +https://anidashweb.vercel.app)";


function send(res, status, body) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", status === 200 ? "public, s-maxage=3600, stale-while-revalidate=86400" : "no-store");
  return res.status(status).json(body);
}


export default async function handler(req, res) {
  if (req.query?.addon === "manifest" || req.query?.addon === "stream") {
    res.setHeader("Access-Control-Allow-Origin", "*");
    if (req.method === "OPTIONS") {res.setHeader("Access-Control-Allow-Methods","GET, OPTIONS");return res.status(204).end();}
    if (req.method !== "GET") return send(res,405,{error:"Use GET"});
    if (req.query.addon === "manifest") return send(res,200,{id:"org.anidash.open",name:"AniDash Open",version:"1.0.0",description:"Public-domain Japanese animation reference addon",resources:["stream"],types:["movie","series"],idPrefixes:["anilist:"],catalogs:[]});
    const id=String(req.query.id||"").replace(/\.json$/,"");
    const match=(req.query.type==="movie" && id==="anilist:6654") || (req.query.type==="series" && id==="anilist:6654:1");
    return send(res,200,{streams:match?[{name:"AniDash Open · SUB (silent)",title:"Namakura Gatana (1917)",url:"https://upload.wikimedia.org/wikipedia/commons/b/bf/Kouichi_Jun%27ichi_-_Namakura_Gatana_%281917%29_-_4-minute_restored_version.webm",format:"webm",audio:"sub"}]:[]});
  }
  if (req.method !== "GET") return send(res, 405, { error: "Use GET" });
  const anilistId = String(req.query.anilistId || "").trim();
  if (!/^\d{1,12}$/.test(anilistId)) return send(res, 400, { error: "A numeric AniList ID is required" });


  try {
    const url = "https://api.ani.zip/mappings?anilist_id=" + encodeURIComponent(anilistId);
    const response = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(6500)
    });
    if (!response.ok) return send(res, 502, { error: "AniList episode mapping returned HTTP " + response.status });
    const payload = await response.json();
    if(req.query.ids==="1"){
      const m=payload?.mappings||{};if(Number(m.anilist_id)!==Number(anilistId))return send(res,404,{error:"No exact ID mapping"});
      const kitsu=Number(m.kitsu_id);return send(res,200,{anilistId:Number(anilistId),kitsuId:Number.isSafeInteger(kitsu)&&kitsu>0?kitsu:null,imdbId:typeof m.imdb_id==="string"&&/^tt\d+$/.test(m.imdb_id)?m.imdb_id:null});
    }
    const raw = payload?.episodes && typeof payload.episodes === "object" ? payload.episodes : {};
    const episodes = Object.entries(raw).map(([key, value]) => {
      const number = Number(key);
      if (!Number.isFinite(number) || number <= 0 || !value || typeof value !== "object") return null;
      const titles = value.title && typeof value.title === "object" ? value.title : {};
      return {
        id: String(number),
        number,
        title: String(titles.en || titles["x-jat"] || titles.ja || "Episode " + number),
        thumbnail: String(value.image || ""),
        date: "",
        isFiller: false
      };
    }).filter(Boolean).sort((a, b) => a.number - b.number);
    if (!episodes.length) return send(res, 404, { error: "AniList has no episode mapping for this anime", anilistId });
    return send(res, 200, { anilistId, totalEpisodes: episodes.length, episodes });
  } catch (error) {
    return send(res, error?.name === "TimeoutError" || error?.name === "AbortError" ? 504 : 502, {
      error: error?.message || "AniList episode mapping is temporarily unavailable"
    });
  }
}

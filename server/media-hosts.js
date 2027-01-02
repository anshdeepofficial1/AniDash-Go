// Shared media-relay host allow-list. Vercel routes import this module; the
// Cloudflare Worker (worker/media.js) keeps its own copy because it must stay a
// single self-contained file. Keep both lists in sync.
export const MEDIA_ALLOWED_HOSTS = [
  "neko.justanime.to",
  "core.justanime.to",
  "justanime.to",
  "nexabloom.top",
  "give6beforegtav.site",
  "megaplay.buzz",
  "zokoanime.video",
  "animegg.org",
  "vidcache.net",
  "echovideo.to",
  "megavid.se",
  "animex.one",
  "kwik.cx",
  "kwik.si",
  "kwik.to",
  "kwik.li",
  "megacloud.blog",
  "megacloud.tv",
  "rapid-cloud.co",
  "rapid-cloud.ru",
  "vidnest.fun",
  "norami.top",
  "kryntal.top",
  "akirax.buzz",
  "vid-tube.site",
  // VidPlay (MegaPlay's alternate player) uses the hostname without a hyphen.
  "vidtube.site",
  "mega-cloud.top",
  "animetsu.cc",
  "animetsu.live",
  "animetsu.net",
  "owocdn.top",
  "uwucdn.top",
  "padorupado.ru",
  "roburnt10.store",
  // Server-extension CDNs (Miruro: AniKoto -> MegaPlay / VidPlay).
  "crystaldrift.world",
  "mistyhorizon.world",
  "emeralddrift.world",
  "nekotube.cc",
  "imgnex.top",
  "theforgottenchapter.org",
  "veloxcdn.team",
  "hianimetv.ch",
  "mysubsplay.com",
  // Server-extension CDNs (direct ZokoAnime / Miruro).
  "dramahot.top",
  "drama1.cfd"
];

export function allowedMediaHost(hostname) {
  const host = String(hostname || "").toLowerCase();
  if (!host) return false;
  return MEDIA_ALLOWED_HOSTS.some(domain => host === domain || host.endsWith("." + domain));
}

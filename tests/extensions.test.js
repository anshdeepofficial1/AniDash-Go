import test from "node:test";
import assert from "node:assert/strict";
import { createCipheriv } from "node:crypto";
import handler from "../api/justanime.js";
import {
  EXTENSION_CRYPTO_CONSTANTS,
  clearExtensionCaches,
  decodeMegaplayEnc,
  extractPlaylist,
  parseEpisodeList,
  parseFilterCandidates,
  parseServerList,
  resolveMiruro,
  signCdnUrl
} from "../server/extensions.js";

const HEX_A = "a".repeat(32);
const HEX_B = "b".repeat(32);

function encodeEnc(value) {
  const key = Buffer.alloc(32);
  Buffer.from(EXTENSION_CRYPTO_CONSTANTS.encKey, "latin1").copy(key);
  const iv = Buffer.alloc(16);
  Buffer.from(EXTENSION_CRYPTO_CONSTANTS.encIv, "latin1").copy(iv);
  const cipher = createCipheriv("aes-256-cbc", key, iv);
  return Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]).toString("base64");
}

function makeRes() {
  return {
    statusCode: 200, headers: {}, body: null,
    setHeader(key, value) { this.headers[key.toLowerCase()] = value; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
    send(value) { this.body = value; return this; },
    end() { return this; }
  };
}

function makeReq(query) {
  return {
    method: "GET",
    query,
    headers: { host: "anidash-test.vercel.app", "x-forwarded-proto": "https", "user-agent": "Mozilla/5.0" }
  };
}

test("AniKoto HTML parsers extract filter entries, episode records and server links", () => {
  const filter = `<div id="list-items"><div class="item"><a class="name d-title" href="https://anikototv.bz/watch/test-anime-abc/ep-1">Test Anime</a></div></div>`;
  assert.deepEqual(parseFilterCandidates(filter, "Test Anime"), ["test-anime-abc"]);
  const episodes = parseEpisodeList(`<a href="#" data-num="1" data-mal="123" data-ids="LINK" data-sub="1" data-dub="0"></a>`);
  assert.equal(episodes["1"].ids, "LINK");
  assert.equal(episodes["1"].mal, "123");
  assert.equal(episodes["1"].sub, true);
  assert.equal(episodes["1"].dub, false);
  const servers = parseServerList(`<div class="type" data-type="sub"><li data-link-id="L1"><span>Vidstream-1</span></li><li data-link-id="L2">VidPlay</li></div>`);
  assert.deepEqual(servers.sub, [{ name: "Vidstream-1", linkId: "L1" }, { name: "VidPlay", linkId: "L2" }]);
});

test("MegaPlay encrypted payloads decode and CDN URLs are signed with an expiring HMAC token", () => {
  const encoded = encodeEnc({ file: `https://fetch1.nexabloom.top/anime/${HEX_A}/${HEX_B}/master.m3u8` });
  const decoded = JSON.parse(decodeMegaplayEnc(encoded));
  assert.equal(decoded.file, `https://fetch1.nexabloom.top/anime/${HEX_A}/${HEX_B}/master.m3u8`);
  assert.equal(extractPlaylist({ enc: encoded }), signCdnUrl(decoded.file));
  const signed = signCdnUrl(`https://fetch1.nexabloom.top/anime/${HEX_A}/${HEX_B}/master.m3u8`, 1_700_000_000_000);
  const token = new URL(signed).searchParams.get("token");
  const [payload, signature] = token.split(".");
  assert.equal(Buffer.from(payload, "base64url").toString("utf8"), `${1_700_000_000 + EXTENSION_CRYPTO_CONSTANTS.tokenTtl}|${HEX_A}/${HEX_B}`);
  assert.ok(signature.length > 20);
  assert.equal(signCdnUrl(signed), signed, "already signed URLs are not signed twice");
});

test("extension catalog lists the built-in Miruro server adapter", async () => {
  const res = makeRes();
  await handler(makeReq({ action: "extensions" }), res);
  assert.equal(res.statusCode, 200);
  const miruro = res.body.extensions.find(extension => extension.id === "miruro");
  assert.ok(miruro);
  assert.equal(miruro.runtime, "server");
  assert.deepEqual(miruro.providers, ["AniKoto", "MegaPlay", "VidPlay"]);
});

test("Miruro extension resolves MegaPlay and VidPlay through the mocked AniKoto chain", async () => {
  clearExtensionCaches();
  const oldFetch = globalThis.fetch;
  const calls = [];
  const megaFile = `https://fetch1.nexabloom.top/anime/${HEX_A}/${HEX_B}/master.m3u8`;
  const vidplayFile = `https://0arx3.crystaldrift.world/anime/${HEX_A}/${HEX_B}/master.m3u8`;
  const subtitle = `https://hc6kp.mysubsplay.com/anime/${HEX_A}/${HEX_B}/subtitles/track_0_en.vtt`;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, headers: init.headers || {} });
    const json = value => new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
    const html = value => new Response(value, { status: 200, headers: { "content-type": "text/html" } });
    if (url === "https://graphql.anilist.co") {
      return json({ data: { Media: { idMal: 123, title: { romaji: "Test Anime", english: "Test Anime" }, synonyms: [] } } });
    }
    if (url.startsWith("https://anikototv.bz/filter?keyword=")) {
      return html(`<div id="list-items"><a class="name" href="https://anikototv.bz/watch/test-anime-abc/ep-1">Test Anime</a></div>`);
    }
    if (url === "https://anikototv.bz/watch/test-anime-abc") return html(`<main id="watch-main" data-id="42"></main>`);
    if (url.startsWith("https://anikototv.bz/ajax/episode/list/42")) {
      return json({ status: 200, result: `<a href="#" data-num="1" data-mal="123" data-ids="LINKIDS" data-sub="1" data-dub="1"></a>` });
    }
    if (url.startsWith("https://anikototv.bz/ajax/server/list?servers=")) {
      return json({ result: `<div class="type" data-type="sub"><li data-link-id="MEGA">Vidstream-1</li><li data-link-id="VP">VidPlay</li></div>` });
    }
    if (url.startsWith("https://anikototv.bz/ajax/server?get=MEGA")) return json({ result: { url: "https://megaplay.buzz/videojs/stream/s-2/777/sub" } });
    if (url.startsWith("https://anikototv.bz/ajax/server?get=VP")) return json({ result: { url: "https://vidtube.site/stream/s-2/888/sub" } });
    if (url === "https://megaplay.buzz/videojs/stream/s-2/777/sub") return html(`<div data-id="999"></div>`);
    if (url.startsWith("https://megaplay.buzz/stream/getSources?id=999")) {
      return json({
        enc: encodeEnc({ file: megaFile }),
        tracks: [{ file: subtitle, label: "English", kind: "captions" }, { file: "https://img.example/thumb.vtt", kind: "thumbnails" }],
        intro: { start: 0, end: 0 },
        outro: { start: 1300, end: 1400 }
      });
    }
    if (url === "https://vidtube.site/stream/s-2/888/sub") return html(`<script>fetch('/stream/getSourcesNew?id=1234')</script>`);
    if (url.startsWith("https://vidtube.site/stream/getSourcesNew?id=1234")) {
      return json({ sources: { file: vidplayFile }, tracks: [] });
    }
    throw new TypeError("Unexpected fetch: " + url);
  };
  try {
    const result = await resolveMiruro({ anilistId: 7, malId: 123, titles: ["Test Anime"], episode: 1, category: "sub", signal: AbortSignal.timeout(5000) });
    assert.equal(result.extension, "miruro");
    assert.equal(result.sources.length, 2);
    assert.equal(result.sources[0].server, "Miruro · MegaPlay");
    assert.ok(result.sources[0].url.includes("token="), "MegaPlay master must be CDN-signed");
    assert.equal(result.sources[0].headers.Referer, "https://megaplay.buzz/");
    assert.equal(result.sources[1].server, "Miruro · VidPlay");
    assert.equal(result.sources[1].headers.Referer, "https://vidtube.site/");
    assert.equal(result.tracks.length, 1);
    assert.equal(result.tracks[0].file, subtitle);
    assert.deepEqual(result.outro, { start: 1300, end: 1400 });
  } finally {
    globalThis.fetch = oldFetch;
    clearExtensionCaches();
  }
});

test("extension API returns proxied stream and subtitle URLs with playback headers", async () => {
  clearExtensionCaches();
  const oldFetch = globalThis.fetch;
  const megaFile = `https://fetch1.nexabloom.top/anime/${HEX_A}/${HEX_B}/master.m3u8`;
  const subtitle = `https://hc6kp.mysubsplay.com/anime/${HEX_A}/${HEX_B}/subtitles/track_0_en.vtt`;
  globalThis.fetch = async (input) => {
    const url = String(input);
    const json = value => new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
    const html = value => new Response(value, { status: 200, headers: { "content-type": "text/html" } });
    if (url === "https://graphql.anilist.co") {
      return json({ data: { Media: { idMal: 123, title: { romaji: "Test Anime", english: "Test Anime" }, synonyms: [] } } });
    }
    if (url.startsWith("https://anikototv.bz/filter?keyword=")) {
      return html(`<div id="list-items"><a class="name" href="https://anikototv.bz/watch/test-anime-abc/ep-1">Test Anime</a></div>`);
    }
    if (url === "https://anikototv.bz/watch/test-anime-abc") return html(`<main id="watch-main" data-id="42"></main>`);
    if (url.startsWith("https://anikototv.bz/ajax/episode/list/42")) {
      return json({ status: 200, result: `<a href="#" data-num="1" data-mal="123" data-ids="LINKIDS" data-sub="1" data-dub="1"></a>` });
    }
    if (url.startsWith("https://anikototv.bz/ajax/server/list?servers=")) {
      return json({ result: `<div class="type" data-type="sub"><li data-link-id="MEGA">Vidstream-1</li></div>` });
    }
    if (url.startsWith("https://anikototv.bz/ajax/server?get=MEGA")) return json({ result: { url: "https://megaplay.buzz/videojs/stream/s-2/777/sub" } });
    if (url === "https://megaplay.buzz/videojs/stream/s-2/777/sub") return html(`<div data-id="999"></div>`);
    if (url.startsWith("https://megaplay.buzz/stream/getSources?id=999")) {
      return json({ enc: encodeEnc({ file: megaFile }), tracks: [{ file: subtitle, label: "English", kind: "captions" }], outro: { start: 1300, end: 1400 } });
    }
    throw new TypeError("Unexpected fetch: " + url);
  };
  try {
    const res = makeRes();
    await handler(makeReq({
      action: "extension", ext: "miruro", id: "7", malId: "123", episode: "1", category: "sub",
      title: "Test Anime", alt: "Test Anime"
    }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.serverId, "ext:miruro");
    assert.equal(res.body.sources.length, 1);
    const source = res.body.sources[0];
    assert.equal(source.isDub, false);
    assert.equal(source.serverId, "ext:miruro");
    const sourceUrl = new URL(source.url);
    assert.equal(sourceUrl.pathname, "/api/media");
    assert.equal(sourceUrl.searchParams.get("hls"), "1");
    assert.equal(sourceUrl.searchParams.get("url"), `${megaFile}?token=${new URL(source.originalUrl).searchParams.get("token")}`);
    assert.equal(JSON.parse(sourceUrl.searchParams.get("headers")).referer, "https://megaplay.buzz/");
    assert.equal(res.body.tracks.length, 1);
    const trackUrl = new URL(res.body.tracks[0].url);
    assert.equal(trackUrl.pathname, "/api/media");
    assert.equal(trackUrl.searchParams.get("url"), subtitle);
    assert.equal(JSON.parse(trackUrl.searchParams.get("headers")).referer, "https://megaplay.buzz/");

    const bad = makeRes();
    await handler(makeReq({ action: "extension", ext: "missing", id: "7", episode: "1" }), bad);
    assert.equal(bad.statusCode, 404);
    const invalid = makeRes();
    await handler(makeReq({ action: "extension", ext: "miruro", id: "x", episode: "1" }), invalid);
    assert.equal(invalid.statusCode, 400);
  } finally {
    globalThis.fetch = oldFetch;
    clearExtensionCaches();
  }
});

function mockAnikotoChain({ serverList, dubSourceIds, requests }) {
  const megaFile = `https://fetch1.nexabloom.top/anime/${HEX_A}/${HEX_B}/master.m3u8`;
  return async input => {
    const url = String(input);
    if (requests) requests.push(url);
    const json = value => new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
    const html = value => new Response(value, { status: 200, headers: { "content-type": "text/html" } });
    if (url === "https://graphql.anilist.co") {
      return json({ data: { Media: { idMal: 123, title: { romaji: "Test Anime", english: "Test Anime" }, synonyms: [] } } });
    }
    if (url.startsWith("https://anikototv.bz/filter?keyword=")) {
      return html(`<div id="list-items"><a class="name" href="https://anikototv.bz/watch/test-anime-abc/ep-1">Test Anime</a></div>`);
    }
    if (url === "https://anikototv.bz/watch/test-anime-abc") return html(`<main id="watch-main" data-id="42"></main>`);
    if (url.startsWith("https://anikototv.bz/ajax/episode/list/42")) {
      return json({ status: 200, result: `<a href="#" data-num="1" data-mal="123" data-ids="LINKIDS" data-sub="1" data-dub="1"></a>` });
    }
    if (url.startsWith("https://anikototv.bz/ajax/server/list?servers=")) return json({ result: serverList });
    if (url.endsWith("/ajax/server?get=MEGA")) return json({ result: { url: "https://megaplay.buzz/videojs/stream/s-2/777/sub" } });
    if (url.endsWith("/ajax/server?get=DUBMEGA")) return json({ result: { url: "https://megaplay.buzz/videojs/stream/s-2/777/sub" } });
    if (url === "https://megaplay.buzz/videojs/stream/s-2/777/sub") return html(`<div data-id="9001"></div>`);
    if (url === "https://megaplay.buzz/videojs/stream/s-2/777/dub") return html(`<div data-id="9002"></div>`);
    if (url.startsWith("https://megaplay.buzz/stream/getSources?id=")) {
      const id = new URL(url).searchParams.get("id");
      if (!(id === "9001" || (dubSourceIds && dubSourceIds.includes(id)))) throw new TypeError("Unexpected MegaPlay source id: " + id);
      return json({ enc: encodeEnc({ file: megaFile }), tracks: [], outro: { start: 1300, end: 1400 } });
    }
    throw new TypeError("Unexpected fetch: " + url);
  };
}

test("Miruro DUB lookup rewrites the embed suffix and requests the English dub source", async () => {
  clearExtensionCaches();
  const oldFetch = globalThis.fetch;
  const requests = [];
  const serverList =
    `<div class="type" data-type="sub"><li data-link-id="MEGA">Vidstream-1</li></div>` +
    `<div class="type" data-type="dub"><li data-link-id="DUBMEGA">Vidstream-1</li></div>`;
  globalThis.fetch = mockAnikotoChain({ serverList, dubSourceIds: ["9002"], requests });
  try {
    const res = makeRes();
    await handler(makeReq({
      action: "extension", ext: "miruro", id: "7", malId: "123", episode: "1", category: "dub",
      title: "Test Anime", alt: "Test Anime"
    }), res);
    assert.equal(res.statusCode, 200);
    // AniKoto answers DUB rows with a /sub embed URL; the resolver must flip it
    // to /dub so MegaPlay returns the dub file id.
    assert.ok(requests.includes("https://megaplay.buzz/videojs/stream/s-2/777/dub"));
    assert.ok(!requests.includes("https://megaplay.buzz/videojs/stream/s-2/777/sub"));
    assert.ok(requests.includes("https://megaplay.buzz/stream/getSources?id=9002"));
    assert.equal(res.body.category, "dub");
    assert.equal(res.body.requestedCategory, "dub");
    assert.equal(res.body.audioFallback, false);
    assert.equal(res.body.sources.length, 1);
    assert.equal(res.body.sources[0].isDub, true);
    assert.equal(res.body.sources[0].audioLanguage, "en");
  } finally {
    globalThis.fetch = oldFetch;
    clearExtensionCaches();
  }
});

test("Miruro falls back to the other audio language when the requested one is missing", async () => {
  clearExtensionCaches();
  const oldFetch = globalThis.fetch;
  const requests = [];
  // No dub block at all: a DUB request must still produce playable SUB streams.
  globalThis.fetch = mockAnikotoChain({
    serverList: `<div class="type" data-type="sub"><li data-link-id="MEGA">Vidstream-1</li></div>`,
    requests
  });
  try {
    const res = makeRes();
    await handler(makeReq({
      action: "extension", ext: "miruro", id: "7", malId: "123", episode: "1", category: "dub",
      title: "Test Anime", alt: "Test Anime"
    }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.category, "sub");
    assert.equal(res.body.requestedCategory, "dub");
    assert.equal(res.body.audioFallback, true);
    assert.equal(res.body.sources.length, 1);
    assert.equal(res.body.sources[0].isDub, false);
    assert.equal(res.body.sources[0].audioLanguage, "ja");
    assert.ok(!requests.includes("https://megaplay.buzz/videojs/stream/s-2/777/dub"));
  } finally {
    globalThis.fetch = oldFetch;
    clearExtensionCaches();
  }
});

test("Miruro checks the best match of every title first and stops after a small wave", async () => {
  clearExtensionCaches();
  const oldFetch = globalThis.fetch;
  const watched = [];
  const megaFile = `https://fetch1.nexabloom.top/anime/${HEX_A}/${HEX_B}/master.m3u8`;
  const noisyRows = [1, 2, 3, 4, 5, 6, 7, 8]
    .map(n => `<a class="name" href="https://anikototv.bz/watch/senpai-show-${n}-aaaaa">Senpai Show ${n}</a>`)
    .join("");
  const awayRows =
    `<a class="name" href="https://anikototv.bz/watch/spirited-away-dlaxe">Spirited Away</a>` +
    `<a class="name" href="https://anikototv.bz/watch/a-whisker-away-bbbbb">A Whisker Away</a>`;
  globalThis.fetch = async input => {
    const url = String(input);
    const json = value => new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
    const html = value => new Response(value, { status: 200, headers: { "content-type": "text/html" } });
    if (url === "https://anikototv.bz/filter?keyword=Sen%20to%20Chihiro%20no%20Kamikakushi") return html(`<div id="list-items">${noisyRows}</div>`);
    if (url === "https://anikototv.bz/filter?keyword=Spirited%20Away") return html(`<div id="list-items">${awayRows}</div>`);
    if (url.startsWith("https://anikototv.bz/watch/")) {
      const slug = url.slice("https://anikototv.bz/watch/".length);
      watched.push(slug);
      if (slug === "spirited-away-dlaxe") return html(`<main id="watch-main" data-id="6276"></main>`);
      if (slug.startsWith("senpai-show-")) return html(`<main id="watch-main" data-id="${500 + Number(slug.split("-")[3])}"></main>`);
      return html(`<main id="watch-main" data-id="777"></main>`);
    }
    if (url.startsWith("https://anikototv.bz/ajax/episode/list/6276")) {
      return json({ status: 200, result: `<a href="#" data-num="1" data-mal="199" data-ids="AWAY" data-sub="1" data-dub="1"></a>` });
    }
    if (url.startsWith("https://anikototv.bz/ajax/episode/list/")) {
      return json({ status: 200, result: `<a href="#" data-num="1" data-mal="999" data-ids="OTHER" data-sub="1" data-dub="1"></a>` });
    }
    if (url.startsWith("https://anikototv.bz/ajax/server/list?servers=AWAY")) {
      return json({ result: `<div class="type" data-type="sub"><li data-link-id="MEGA">Vidstream-1</li></div>` });
    }
    if (url.startsWith("https://anikototv.bz/ajax/server?get=MEGA")) return json({ result: { url: "https://megaplay.buzz/videojs/stream/s-2/777/sub" } });
    if (url === "https://megaplay.buzz/videojs/stream/s-2/777/sub") return html(`<div data-id="999"></div>`);
    if (url.startsWith("https://megaplay.buzz/stream/getSources?id=999")) return json({ enc: encodeEnc({ file: megaFile }), tracks: [] });
    throw new TypeError("Unexpected fetch: " + url);
  };
  try {
    const result = await resolveMiruro({
      anilistId: 199, malId: "199", titles: ["Sen to Chihiro no Kamikakushi", "Spirited Away"],
      episode: 1, category: "sub", signal: AbortSignal.timeout(5000)
    });
    assert.equal(result.sources.length, 1);
    assert.equal(result.category, "sub");
    // The English-title exact match is verified in the first pair instead of
    // being crowded out by the noisy romaji search results.
    assert.deepEqual(watched, ["senpai-show-1-aaaaa", "spirited-away-dlaxe"]);
  } finally {
    globalThis.fetch = oldFetch;
    clearExtensionCaches();
  }
});

test("Miruro reports 502 when the episode is missing", async () => {
  clearExtensionCaches();
  const oldFetch = globalThis.fetch;
  globalThis.fetch = mockAnikotoChain({
    serverList: `<div class="type" data-type="sub"><li data-link-id="MEGA">Vidstream-1</li></div>`
  });
  try {
    const res = makeRes();
    await handler(makeReq({
      action: "extension", ext: "miruro", id: "7", malId: "123", episode: "99", category: "sub",
      title: "Test Anime"
    }), res);
    assert.equal(res.statusCode, 502);
    assert.match(res.body.error, /no episode 99/i);
  } finally {
    globalThis.fetch = oldFetch;
    clearExtensionCaches();
  }
});

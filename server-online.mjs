import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import * as ytmusic from 'ytmusic-api';
import { Ytdl } from '@distube/ytdl-core';

const YTMusic = ytmusic.default?.default ?? ytmusic.default;
const ytm = new YTMusic();
const ytdl = new Ytdl();
let ready = null;
const init = () => (ready ??= ytm.initialize().catch((e) => { ready = null; throw e; }));

const urls = new Map();
const searches = new Map();
const INVIDIOUS = ['https://inv.nadeko.net', 'https://yewtu.be'];
const TTL = 5 * 3_600_000;
const PORT = process.env.PORT || 3000;

const toTrack = (s) => ({ id: s.videoId, title: s.name, artist: s.artist.name, cover: s.thumbnails.at(-1)?.url ?? '' });
const json = (res, data, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));

async function open(source, range) {
  const slow = new AbortController();
  const timer = setTimeout(() => slow.abort(), 15000);
  try {
    const r = await fetch(source.url, { headers: { ...source.headers, range }, signal: slow.signal });
    if (r.ok && /^(audio|video)\//.test(r.headers.get('content-type') ?? '')) return r;
    await r.body?.cancel();
  } catch {} finally { clearTimeout(timer); }
  return null;
}

async function find(id, range) {
  const ways = [
    ['ytdl-core', async () => {
      const { formats } = await ytdl.getInfo(id);
      const audio = formats.filter((f) => f.url && f.hasAudio && !f.hasVideo && !f.isHLS);
      return { url: (audio.find((f) => f.container === 'mp4') ?? audio[0])?.url, headers: {} };
    }],
    ...INVIDIOUS.map((base) => [base, async () => ({ url: `${base}/latest_version?id=${id}&itag=140&local=true`, headers: {} })]),
  ];
  for (const [name, get] of ways) {
    try {
      const source = await get();
      if (!source.url) continue;
      const up = await open(source, range);
      if (up) return { source, up, name };
    } catch {}
  }
  return {};
}

async function stream(id, req, res) {
  const range = req.headers.range || 'bytes=0-';
  const hit = urls.get(id);
  let up = hit && Date.now() - hit.at < TTL ? await open(hit.source, range) : null;
  let source = hit?.source;
  if (!up) {
    const found = await find(id, range);
    if (!found.source) return json(res, { error: 'stream' }, 502);
    source = found.source;
    urls.set(id, { source, at: Date.now() });
    up = found.up;
  }
  const headers = { 'accept-ranges': 'bytes' };
  for (const h of ['content-type', 'content-length', 'content-range']) if (up.headers.get(h)) headers[h] = up.headers.get(h);
  res.writeHead(up.status, headers);
  const body = Readable.fromWeb(up.body);
  body.on('error', () => res.destroy());
  res.on('close', () => body.destroy());
  body.pipe(res);
}

async function body(req, max = 2000) {
  let text = '';
  for await (const part of req) if ((text += part).length > max) throw new Error('kebesaran');
  return JSON.parse(text);
}

http.createServer(async (req, res) => {
  try {
    const { pathname, searchParams } = new URL(req.url, 'http://x');
    if (pathname === '/') return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(await readFile(new URL('index.html', import.meta.url)));
    const statis = { '/manifest.json': 'application/manifest+json', '/sw.js': 'text/javascript', '/icon-192.png': 'image/png', '/icon-512.png': 'image/png' }[pathname];
    if (statis) return res.writeHead(200, { 'content-type': statis }).end(await readFile(new URL('.' + pathname, import.meta.url)));

    const [, , kind, id = ''] = pathname.split('/');

    if (kind === 'artist') {
      await init();
      const name = searchParams.get('name') ?? '';
      let artistId = searchParams.get('id');
      if (!artistId) {
        const list = await ytm.searchArtists(name);
        artistId = (list.find((x) => x.name.toLowerCase() === name.toLowerCase()) ?? list[0])?.artistId;
      }
      if (!artistId) return json(res, { error: 'tidak ada' }, 404);
      const a = await ytm.getArtist(artistId);
      const pic = (x) => x.thumbnails?.at(-1)?.url ?? '';
      const album = (x) => ({ id: x.albumId, title: x.name, year: x.year, cover: pic(x) });
      return json(res, {
        id: artistId, name: a.name, cover: pic(a),
        songs: a.topSongs.filter((x) => x.videoId).map(toTrack),
        albums: a.topAlbums.map(album), singles: a.topSingles.map(album),
        videos: a.topVideos.filter((x) => x.videoId).map(toTrack),
        featured: a.featuredOn.map((x) => ({ id: x.playlistId, title: x.name, cover: pic(x) })),
        similar: a.similarArtists.map((x) => ({ id: x.artistId, title: x.name, cover: pic(x) })),
      });
    }

    if (kind === 'album' && /^[\w-]+$/.test(id)) {
      await init();
      const album = await ytm.getAlbum(id);
      return json(res, album.songs.filter((x) => x.videoId).map((x) => ({ ...toTrack(x), cover: x.thumbnails?.at(-1)?.url ?? album.thumbnails?.at(-1)?.url ?? '' })));
    }

    if (kind === 'foto') {
      await init();
      const name = (searchParams.get('name') ?? '').slice(0, 80);
      const list = await ytm.searchArtists(name);
      const hit = list.find((x) => x.name.toLowerCase() === name.toLowerCase()) ?? list[0];
      return json(res, { url: hit?.thumbnails?.at(-1)?.url ?? '' });
    }

    if (kind === 'ai') {
      if (req.method === 'PUT') return json(res, { aktif: false });
      const key = process.env.GROQ_API_KEY || '';
      if (req.method !== 'POST') return json(res, { aktif: !!key });
      if (!key) return json(res, { error: 'nokey' }, 503);
      const { system, prompt } = await body(req, 9000);
      for (const model of [process.env.GROQ_MODEL || 'openai/gpt-oss-20b', 'openai/gpt-oss-120b']) {
        const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST', signal: AbortSignal.timeout(30000),
          headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
          body: JSON.stringify({ model, max_completion_tokens: 2000, reasoning_effort: 'low', messages: [{ role: 'system', content: String(system) }, { role: 'user', content: String(prompt) }] }),
        });
        const data = await r.json().catch(() => ({}));
        const text = data.choices?.[0]?.message?.content;
        if (text) return json(res, { text });
        if (r.status === 401 || r.status === 429) return json(res, { error: r.status === 401 ? 'key' : 'kuota' }, 502);
      }
      return json(res, { error: 'ai' }, 502);
    }

    if (kind === 'img') {
      const u = new URL(searchParams.get('u'));
      if (u.protocol !== 'https:' || !/(^|\.)(googleusercontent\.com|ggpht\.com|ytimg\.com)$/.test(u.hostname)) return json(res, {}, 400);
      const r = await fetch(u, { redirect: 'error' });
      if (!r.ok) return json(res, {}, 502);
      return res.writeHead(200, { 'content-type': r.headers.get('content-type'), 'cache-control': 'max-age=86400' }).end(Buffer.from(await r.arrayBuffer()));
    }

    if (kind === 'search') {
      const q = searchParams.get('q') ?? '';
      const hit = searches.get(q);
      if (hit && Date.now() - hit.at < 300_000) return json(res, hit.data);
      await init();
      const data = (await ytm.searchSongs(q)).map(toTrack);
      searches.set(q, { at: Date.now(), data });
      return json(res, data);
    }

    if (kind === 'playlist' && /^[\w-]+$/.test(id)) { await init(); return json(res, (await ytm.getPlaylistVideos(id)).filter((s) => s.videoId).map(toTrack)); }

    if (/^[\w-]{11}$/.test(id)) {
      if (kind === 'stream') return await stream(id, req, res);
      if (kind === 'lyrics') { await init(); return json(res, (await ytm.getLyrics(id)) ?? []); }
    }

    json(res, { error: 'tidak ada' }, 404);
  } catch (e) {
    console.log(e.message);
    if (!res.headersSent) json(res, { error: 'gagal' }, 502);
  }
}).listen(PORT, '0.0.0.0', () => console.log(`Neurovalys online di port ${PORT}`));

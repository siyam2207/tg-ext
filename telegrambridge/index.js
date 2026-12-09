const DEFAULT_URL = 'http://127.0.0.1:8080';
const DEFAULT_CHANNEL = 'Telegram Channel';
const PAGE_SIZE = 40;
const EPISODE_PAGE_SIZE = 500;
const MAX_PAGES = 20;
const SERIES_PREFIX = 's:';
const TAG_PREFIX = 't:';
const ALL_ID = 'all';
const LATEST = 'latest';
const CHANNEL = 'channel';
const EXPLORE = 'explore';

async function setting(key, fallback) {
  const value = await App.getSourceSetting(key);
  if (value === undefined || value === null) return fallback;
  const text = String(value).trim();
  return text === '' ? fallback : text;
}

function settingNow(key, fallback) {
  const value = App.getSourceSetting(key);
  if (value === undefined || value === null) return fallback;
  if (typeof value.then === 'function') return fallback;
  const text = String(value).trim();
  return text === '' ? fallback : text;
}

async function baseUrl() {
  return (await setting('bridgeUrl', DEFAULT_URL)).replace(/\/+$/, '');
}

async function bridgeToken() {
  const token = await setting('token', '');
  if (!token) throw new Error('Set the bridge token in the extension settings.');
  return token;
}

async function ageRating() {
  const value = parseInt(await setting('ageRating', '16'), 10);
  return value === 0 || value === 16 || value === 18 ? value : 16;
}

async function bridgeGet(path) {
  const base = await baseUrl();
  const token = await bridgeToken();
  const manager = App.createRequestManager({});
  const response = await manager.schedule(
    App.createRequest({
      url: base + path,
      method: 'GET',
      headers: { 'X-Token': token, Accept: 'application/json' },
    })
  );
  if (response.status === 401) {
    throw new Error('The bridge rejected the token (HTTP 401). Check the token in the extension settings.');
  }
  if (response.status !== 200) {
    throw new Error('The bridge answered HTTP ' + response.status + ' for ' + path.split('?')[0]);
  }
  try {
    return JSON.parse(response.data);
  } catch (error) {
    throw new Error('The bridge did not answer with JSON. Check the bridge URL in the extension settings.');
  }
}

function displayTitle(video) {
  return String(video.title || video.filename || 'Video ' + video.id);
}

function extensionOf(video) {
  const mime = String(video.mime || '').toLowerCase();
  const name = String(video.filename || '').toLowerCase();
  if (mime.indexOf('matroska') !== -1 || name.slice(-4) === '.mkv') return 'mkv';
  return 'mp4';
}

function parseTime(text) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(String(text || ''));
  if (!match) return undefined;
  return Date.UTC(+match[1], +match[2] - 1, +match[3], +match[4], +match[5], +match[6]);
}

function formatSize(bytes) {
  const size = Number(bytes) || 0;
  if (size >= 1e9) return (size / 1e9).toFixed(2) + ' GB';
  if (size >= 1e6) return (size / 1e6).toFixed(1) + ' MB';
  if (size > 0) return (size / 1e3).toFixed(1) + ' KB';
  return '';
}

function formatDuration(seconds) {
  const total = Math.floor(Number(seconds) || 0);
  if (total <= 0) return '';
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => (n < 10 ? '0' + n : String(n));
  return h > 0 ? h + ':' + pad(m) + ':' + pad(s) : m + ':' + pad(s);
}

function summaryOf(video) {
  const parts = [formatSize(video.size), formatDuration(video.duration)];
  const day = String(video.date || '').slice(0, 10);
  if (day) parts.push(day);
  return parts.filter(Boolean).join(' • ');
}

async function thumbnailOf(id) {
  if ((await setting('thumbnails', 'true')) === 'false') return undefined;
  const base = await baseUrl();
  const token = await bridgeToken();
  return base + '/thumb/' + id + '?token=' + encodeURIComponent(token);
}

function videoIdOf(mangaId) {
  const match = /^v(\d+)$/.exec(String(mangaId));
  if (!match) throw new Error('Unknown title id: ' + mangaId);
  return match[1];
}

async function remember(video) {
  try {
    const state = App.createSourceStateManager();
    await state.store('video' + video.id, JSON.stringify(video));
  } catch (error) {
    return;
  }
}

async function recall(id) {
  try {
    const state = App.createSourceStateManager();
    const saved = await state.retrieve('video' + id);
    if (saved) return JSON.parse(saved);
  } catch (error) {
    return undefined;
  }
  return undefined;
}

async function videoRecord(id) {
  const saved = await recall(id);
  if (saved) return saved;
  try {
    const fresh = await bridgeGet('/info/' + id);
    await remember(fresh);
    return fresh;
  } catch (error) {
    return { id: Number(id), title: 'Video ' + id, filename: '', size: 0, mime: '', duration: 0, date: null };
  }
}

async function titleOf(video) {
  return {
    mangaId: 'v' + video.id,
    title: displayTitle(video),
    image: await thumbnailOf(video.id),
    summary: summaryOf(video),
    medium: 'anime',
    ageRating: await ageRating(),
  };
}

function episodeOf(video, number) {
  const episode = {
    id: video.id + '.' + extensionOf(video),
    name: displayTitle(video),
    number: number,
  };
  const time = parseTime(video.date);
  if (time !== undefined) episode.time = time;
  const duration = Math.floor(Number(video.duration) || 0);
  if (duration > 0) episode.duration = duration;
  return episode;
}

function prettyTag(tag) {
  const text = String(tag).replace(/_+/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

async function channelName() {
  return setting('channelName', DEFAULT_CHANNEL);
}

async function seriesScope(mangaId) {
  const id = String(mangaId);
  if (id.indexOf(TAG_PREFIX) === 0) {
    let tag = id.slice(TAG_PREFIX.length);
    try {
      tag = decodeURIComponent(tag);
    } catch (error) {
      tag = id.slice(TAG_PREFIX.length);
    }
    return { id: id, name: prettyTag(tag), term: '#' + tag };
  }
  return { id: SERIES_PREFIX + ALL_ID, name: await channelName(), term: '' };
}

async function seriesInfo(scope, count) {
  let text = scope.term
    ? 'Every video tagged ' + scope.term + ', as episodes.'
    : 'Every video in the channel, as episodes.';
  if (count) text += ' ' + count + ' videos.';
  return {
    mangaId: scope.id,
    title: scope.name,
    desc: text,
    summary: text,
    status: 'COMPLETED',
    medium: 'anime',
    ageRating: await ageRating(),
  };
}

async function tagCard(entry) {
  const card = {
    mangaId: TAG_PREFIX + encodeURIComponent(entry.tag),
    title: prettyTag(entry.tag),
    summary: entry.count + (entry.count === 1 ? ' video' : ' videos'),
    medium: 'anime',
    ageRating: await ageRating(),
  };
  const image = await thumbnailOf(entry.latest_id);
  if (image) card.image = image;
  return card;
}

function isSeries(mangaId) {
  const id = String(mangaId);
  return id.indexOf(SERIES_PREFIX) === 0 || id.indexOf(TAG_PREFIX) === 0;
}

function listPath(limit, offsetId, term) {
  let path = '/list?limit=' + limit + '&offset_id=' + offsetId;
  if (term) path += '&q=' + encodeURIComponent(term);
  return path;
}

class Source {
  getSourceFeeds() {
    return [
      { id: LATEST, name: 'Latest' },
      { id: CHANNEL, name: settingNow('channelName', DEFAULT_CHANNEL) },
      { id: EXPLORE, name: 'Explore' },
    ];
  }

  async getSearchResults(request, metadata) {
    const query = request && request.title ? String(request.title).trim() : '';
    const feed = request && request.feed ? String(request.feed) : LATEST;

    if (!query && feed === CHANNEL) {
      return { results: [await seriesInfo(await seriesScope(SERIES_PREFIX + ALL_ID))], metadata: undefined };
    }

    if (!query && feed === EXPLORE) {
      const data = await bridgeGet('/tags');
      const items = Array.isArray(data.items) ? data.items : [];
      const start = metadata && metadata.start ? metadata.start : 0;
      const slice = items.slice(start, start + PAGE_SIZE);
      const results = [];
      for (const entry of slice) results.push(await tagCard(entry));
      const next = start + PAGE_SIZE;
      return { results: results, metadata: next < items.length ? { start: next } : undefined };
    }

    const offsetId = metadata && metadata.offsetId ? metadata.offsetId : 0;
    const data = await bridgeGet(listPath(PAGE_SIZE, offsetId, query));
    const items = Array.isArray(data.items) ? data.items : [];
    const results = [];
    for (const video of items) {
      await remember(video);
      results.push(await titleOf(video));
    }
    return {
      results: results,
      metadata: data.next_offset_id ? { offsetId: data.next_offset_id } : undefined,
    };
  }

  async getMangaDetails(mangaId) {
    if (isSeries(mangaId)) {
      return { mangaInfo: await seriesInfo(await seriesScope(mangaId)) };
    }

    const video = await videoRecord(videoIdOf(mangaId));
    const info = await titleOf(video);
    info.desc = info.summary;
    info.status = 'COMPLETED';
    return { mangaInfo: info };
  }

  async getChapters(mangaId) {
    if (!isSeries(mangaId)) {
      const video = await videoRecord(videoIdOf(mangaId));
      return [episodeOf(video, 1)];
    }

    const scope = await seriesScope(mangaId);
    const all = [];
    let offsetId = 0;
    for (let page = 0; page < MAX_PAGES; page++) {
      const data = await bridgeGet(listPath(EPISODE_PAGE_SIZE, offsetId, scope.term));
      const items = Array.isArray(data.items) ? data.items : [];
      for (const video of items) all.push(video);
      if (!data.next_offset_id) break;
      offsetId = data.next_offset_id;
    }
    const total = all.length;
    return all.map((video, index) => episodeOf(video, total - index));
  }

  async getChapterDetails(mangaId, chapterId) {
    return { id: chapterId, mangaId: mangaId, pages: [] };
  }

  async getVideos(mangaId, chapterId) {
    const match = /^(\d+)\.(mp4|mkv)$/.exec(String(chapterId));
    if (!match) throw new Error('Unknown episode id: ' + chapterId);
    const base = await baseUrl();
    const token = await bridgeToken();
    return [
      {
        url: base + '/stream/' + match[1] + '/video.' + match[2],
        type: match[2],
        quality: 'Telegram Original',
        server: 'Telegram',
        headers: { 'X-Token': token },
      },
    ];
  }
}

module.exports = { Source };

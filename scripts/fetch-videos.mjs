// Reads the videos in videos.json, looks each one up, and writes data/videos-data.json and
// data/channels-data.json. Where the details come from:
//   YouTube    the YouTube Data API. Needs YOUTUBE_API_KEY.
//   TikTok     no key. oEmbed first, then the video's public page for whatever oEmbed leaves out
//              (views, length, and often the caption and cover too).
//   Instagram  the Instagram API. Needs INSTAGRAM_TOKEN, and only finds reels posted by the account
//              that token belongs to. Without the token a reel shows what videos.json says.
// Runs in GitHub Actions (.github/workflows/update-videos.yml). Locally:
//   $env:YOUTUBE_API_KEY="..."; $env:INSTAGRAM_TOKEN="..."; node scripts/fetch-videos.mjs
//
// videos.json entries are a YouTube ID/URL, a TikTok URL, an Instagram reel URL, or (TikTok and
// Instagram only) an object with values to show as-is:
//   { "url": "https://www.tiktok.com/@name/video/123...", "channel": "Some Channel" }
// Settable: "title", "channel", "views", "duration", "thumbnail" (an image path in this repo).
// A value set there always wins over a looked-up one; a value left blank ("" or 0) counts as not
// set. When a lookup fails, what the last run saved is kept, so a card never goes blank because
// TikTok or Instagram had a bad day. Lines in videos.json that start with // are ignored.
import { mkdir, readFile, writeFile } from "node:fs/promises";

const root = new URL("../data/", import.meta.url);
const readJson = async url => JSON.parse(await readFile(url, "utf8"));
const writeJson = (file, data) => writeFile(new URL(file, root), JSON.stringify(data, null, 2) + "\n");

// What the last run saved: the fallback for anything that can't be looked up this time
const previous = await readJson(new URL("videos-data.json", root)).catch(() => []);
const previousChannels = await readJson(new URL("channels-data.json", root)).catch(() => []);

const pad = n => String(n).padStart(2, "0");
// 75 -> "1:15", 3723 -> "1:02:03"
function formatSeconds(total) {
  const [h, min, s] = [Math.floor(total / 3600), Math.floor(total / 60) % 60, Math.floor(total % 60)];
  return h ? `${h}:${pad(min)}:${pad(s)}` : `${min}:${pad(s)}`;
}

// "PT1H2M3S" -> "1:02:03", "PT11M7S" -> "11:07"
function formatDuration(iso) {
  const m = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/) || [];
  const [h, min, s] = [m[1], m[2], m[3]].map(n => Number(n) || 0);
  return formatSeconds(h * 3600 + min * 60 + s);
}

// A TikTok or Instagram caption as a title: its first line, without the hashtags that trail it
function captionTitle(caption) {
  const line = (caption ?? "").trim().split("\n")[0].trim();
  const text = line.replace(/\s+#\S.*$/, "").trim() || line;
  return text.length > 100 ? `${text.slice(0, 97).trimEnd()}…` : text;
}

// The image links TikTok and Instagram hand out stop working after a while, so the cover is copied
// into the repo. Returns its path, or undefined when the download fails.
async function saveThumb(imageUrl, name) {
  try {
    const res = await fetch(imageUrl);
    if (!res.ok) return undefined;
    await mkdir(new URL("thumbs/", root), { recursive: true });
    await writeFile(new URL(`thumbs/${name}.jpg`, root), Buffer.from(await res.arrayBuffer()));
    return `data/thumbs/${name}.jpg`;
  } catch {
    return undefined;
  }
}

// videos.json may hold whole-line // comments, which JSON itself doesn't allow
const configText = await readFile(new URL("../videos.json", import.meta.url), "utf8");
const config = JSON.parse(configText.replace(/^\s*\/\/.*$/gm, ""));
const entries = config.videos.map(v => (typeof v === "object" ? { ...v, url: String(v.url).trim() } : { url: String(v).trim() }));
const platformOf = ({ url }) => (/tiktok\.com/i.test(url) ? "tiktok" : /instagram\.com/i.test(url) ? "instagram" : "youtube");

// --- YouTube videos ---
// ponytail: each request handles up to 50 IDs; split into batches if the lists grow past that
async function youtube(endpoint, params) {
  const key = process.env.YOUTUBE_API_KEY;
  const res = await fetch(`https://www.googleapis.com/youtube/v3/${endpoint}?${new URLSearchParams({ ...params, key })}`);
  if (!res.ok) throw new Error(`YouTube API ${res.status}: ${await res.text()}`);
  return (await res.json()).items ?? [];
}

// Accepts a bare ID or any YouTube URL (youtu.be/…, watch?v=…, shorts/…); extra bits like "&t=30s" are ignored
// The API doesn't say whether a video is a Short, so one counts as a Short when it's listed by its /shorts/ link
const youtubeEntries = entries
  .filter(entry => platformOf(entry) === "youtube")
  .map(({ url }) => ({
    id: url.match(/(?:youtu\.be\/|v=|shorts\/|embed\/|^)([\w-]{11})/)?.[1] ?? url,
    short: /\/shorts\//i.test(url),
  }));
const ids = youtubeEntries.map(entry => entry.id);

// Without the key the YouTube videos and channels stay as the last run left them, and the script
// ends with an error (see the bottom), so a missing secret in GitHub doesn't go unnoticed
const haveYouTubeKey = Boolean(process.env.YOUTUBE_API_KEY);
if (!haveYouTubeKey) console.warn("YOUTUBE_API_KEY is not set: keeping the YouTube videos and channels from the last run");

const videoItems = haveYouTubeKey && ids.length
  ? await youtube("videos", { part: "snippet,statistics,contentDetails", id: ids.join(",") })
  : [];

const videos = [];
for (const { id, short } of youtubeEntries) {
  if (!haveYouTubeKey) {
    const old = previous.find(v => v.id === id && !v.platform);
    if (old) videos.push(old);
    continue;
  }
  const item = videoItems.find(v => v.id === id);
  if (!item) {
    console.warn(`Skipping video ${id}: not found (private, deleted or a typo?)`);
    continue;
  }
  videos.push({
    id,
    title: item.snippet.title,
    channel: item.snippet.channelTitle,
    views: Number(item.statistics.viewCount ?? 0),
    duration: formatDuration(item.contentDetails.duration),
    ...(short && { short: true }),
  });
}

// --- TikTok videos ---
// What a video's public page says about it: TikTok puts the details its own player needs in a block
// of JSON inside the page. This is not an official API, so TikTok can change it or turn GitHub's
// servers away; either way this returns {} and the caller falls back to what the last run saved.
async function tiktokPage(url) {
  try {
    const html = await (await fetch(url)).text();
    const json = html.match(/<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
    const item = JSON.parse(json).__DEFAULT_SCOPE__["webapp.video-detail"].itemInfo.itemStruct;
    return {
      title: item.desc,
      author: item.author?.nickname || item.author?.uniqueId,
      views: Number(item.stats?.playCount) || 0,
      seconds: Number(item.video?.duration) || 0,
      cover: item.video?.cover,
    };
  } catch {
    return {};
  }
}

async function tiktok(entry) {
  let { url } = entry;
  // vm.tiktok.com/… and tiktok.com/t/… share links redirect to the full video URL
  if (!/\/(?:video|photo)\/\d+/.test(url)) url = (await fetch(url)).url;
  url = url.split("?")[0];
  const id = url.match(/\/(?:video|photo)\/(\d+)/)?.[1];
  if (!id) throw new Error("no video ID in the URL");
  const handle = url.match(/@([\w.-]+)/)?.[1];
  const old = previous.find(v => v.id === id && v.platform === "tiktok");

  // oEmbed is TikTok's official lookup, but for many videos it answers with no title, author or cover
  const res = await fetch(`https://www.tiktok.com/oembed?${new URLSearchParams({ url })}`).catch(() => null);
  const embed = res?.ok ? await res.json().catch(() => ({})) : {};
  const page = await tiktokPage(url);
  if (!embed.title && !page.title) console.warn(`TikTok ${id}: nothing could be looked up this time, keeping what was saved`);

  let thumbnail = entry.thumbnail || old?.thumbnail;
  const cover = embed.thumbnail_url || page.cover;
  if (!entry.thumbnail && cover) thumbnail = (await saveThumb(cover, id)) ?? thumbnail;

  return {
    id,
    platform: "tiktok",
    url,
    title: entry.title || captionTitle(embed.title || page.title) || old?.title || "",
    channel: entry.channel || embed.author_name || page.author || old?.channel || (handle ? `@${handle}` : ""),
    views: Number(entry.views) || page.views || old?.views || 0,
    duration: entry.duration || (page.seconds ? formatSeconds(page.seconds) : old?.duration) || "",
    thumbnail,
  };
}

// --- Instagram reels ---
// instagram.com/reel/<id>/, /reels/<id>/, /p/<id>/, or the same after a /<username>/
function instagramParts(url) {
  const [, handle, id] = url.match(/instagram\.com\/(?:([\w.]+)\/)?(?:reels?|p|tv)\/([\w-]+)/i) ?? [];
  return { handle, id };
}

const INSTAGRAM_API = "https://graph.instagram.com/v27.0";
async function instagramApi(path, params = {}) {
  const query = new URLSearchParams({ ...params, access_token: process.env.INSTAGRAM_TOKEN });
  const res = await fetch(`${INSTAGRAM_API}/${path}?${query}`);
  if (!res.ok) throw new Error(`Instagram API ${res.status}: ${await res.text()}`);
  return res.json();
}

// The API has no "look up this reel" call. It lists the posts of the account the token belongs to,
// so this walks that list, newest first, until every wanted reel has turned up. Returns id -> post.
async function instagramPosts(wanted) {
  const found = new Map();
  if (!wanted.length) return found;
  if (!process.env.INSTAGRAM_TOKEN) {
    console.log("INSTAGRAM_TOKEN is not set: Instagram reels show only what videos.json says");
    return found;
  }

  // A token lasts 60 days, and each refresh gives it 60 more, so the daily run keeps it alive.
  // Instagram refuses to refresh a token less than a day old; that's fine and ignored.
  const refresh = new URLSearchParams({ grant_type: "ig_refresh_token", access_token: process.env.INSTAGRAM_TOKEN });
  const refreshed = await fetch(`https://graph.instagram.com/refresh_access_token?${refresh}`).then(res => res.json()).catch(() => ({}));
  if (refreshed.access_token && refreshed.access_token !== process.env.INSTAGRAM_TOKEN) {
    console.warn("Instagram answered the refresh with a different token, so the saved one will run out about 60 days after it was made: put a newly generated one in the INSTAGRAM_TOKEN secret before then");
  }

  const { user_id } = await instagramApi("me", { fields: "user_id" });
  let page = await instagramApi(`${user_id}/media`, { fields: "id,shortcode,caption,media_type,media_url,thumbnail_url", limit: 100 });
  for (let pages = 0; pages < 30; pages++) {
    for (const post of page.data ?? []) if (wanted.includes(post.shortcode)) found.set(post.shortcode, post);
    if (found.size === wanted.length || !page.paging?.next) break;
    page = await (await fetch(page.paging.next)).json();
  }
  for (const id of wanted) {
    if (!found.has(id)) console.warn(`Instagram ${id}: not among the posts of the account the token belongs to`);
  }
  return found;
}

// Views are a statistic rather than a field of the post, and need the token's insights permission
async function instagramViews(postId) {
  try {
    const { data } = await instagramApi(`${postId}/insights`, { metric: "views" });
    return Number(data?.[0]?.values?.[0]?.value) || 0;
  } catch (err) {
    console.warn(`No Instagram view count: ${err.message}`);
    return 0;
  }
}

const instagramFound = await instagramPosts(
  entries.filter(entry => platformOf(entry) === "instagram").map(entry => instagramParts(entry.url).id).filter(Boolean),
).catch(err => {
  console.warn(`Instagram lookup failed, keeping what was saved: ${err.message}`);
  return new Map();
});

async function instagram(entry) {
  const url = entry.url.split("?")[0];
  const { handle, id } = instagramParts(url);
  if (!id) throw new Error("no reel ID in the URL");
  const old = previous.find(v => v.id === id && v.platform === "instagram");
  const post = instagramFound.get(id);

  let thumbnail = entry.thumbnail || old?.thumbnail;
  const cover = post?.thumbnail_url || (post?.media_type === "IMAGE" ? post.media_url : undefined);
  if (!entry.thumbnail && cover) thumbnail = (await saveThumb(cover, id)) ?? thumbnail;

  return {
    id,
    platform: "instagram",
    url,
    title: entry.title || captionTitle(post?.caption) || old?.title || "",
    channel: entry.channel || (handle ? `@${handle}` : ""),
    views: Number(entry.views) || (post ? await instagramViews(post.id) : 0) || old?.views || 0,
    duration: entry.duration || "", // the API doesn't give a reel's length
    thumbnail,
  };
}

const lookups = { tiktok, instagram };
for (const entry of entries) {
  const lookup = lookups[platformOf(entry)];
  if (!lookup) continue; // YouTube, handled above
  try {
    videos.push(await lookup(entry));
  } catch (err) {
    console.warn(`Skipping ${entry.url}: ${err.message}`);
  }
}

videos.sort((a, b) => b.views - a.views); // most viewed first

// --- Channels: every YouTube channel that uploaded one of the videos ---
// (TikTok and Instagram accounts aren't listed: a card for one is made by the site, without a picture)
const channelIds = [...new Set(videoItems.map(v => v.snippet.channelId))];
const channelItems = channelIds.length
  ? await youtube("channels", { part: "snippet,statistics", id: channelIds.join(",") })
  : [];

const channels = !haveYouTubeKey
  ? previousChannels
  : channelItems
      .map(item => ({
        id: item.id,
        name: item.snippet.title,
        avatar: (item.snippet.thumbnails.medium ?? item.snippet.thumbnails.default).url,
        // null when the channel hides its subscriber count
        subscribers: item.statistics.hiddenSubscriberCount ? null : Number(item.statistics.subscriberCount),
        views: Number(item.statistics.viewCount ?? 0),
      }))
      .sort((a, b) => (b.subscribers ?? 0) - (a.subscribers ?? 0));

await writeJson("videos-data.json", videos);
await writeJson("channels-data.json", channels);
console.log(`Wrote ${videos.length} videos and ${channels.length} channels`);
if (!haveYouTubeKey && ids.length) process.exitCode = 1;

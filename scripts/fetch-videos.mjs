// Reads the videos in videos.json, looks them up on YouTube (Data API) or TikTok (oEmbed), and writes
// data/videos-data.json and data/channels-data.json.
// Runs in GitHub Actions (.github/workflows/update-videos.yml). Locally:
//   $env:YOUTUBE_API_KEY="..."; node scripts/fetch-videos.mjs
//
// videos.json entries are a YouTube ID/URL, a TikTok URL, an Instagram reel URL, or (TikTok and
// Instagram only) an object with values to show as-is:
//   { "url": "https://www.tiktok.com/@name/video/123...", "views": 120000, "duration": "0:32" }
// Settable: "title", "channel", "views", "duration", "thumbnail" (an image path in this repo).
// A value left blank ("" or 0) counts as not set. TikTok has no public source for views or duration,
// and often none for the rest either; Instagram has none for anything, so a reel shows only what is
// set here. Lines in videos.json that start with // are ignored.
import { mkdir, readFile, writeFile } from "node:fs/promises";

const root = new URL("../data/", import.meta.url);
const readJson = async url => JSON.parse(await readFile(url, "utf8"));
const writeJson = (file, data) => writeFile(new URL(file, root), JSON.stringify(data, null, 2) + "\n");

// ponytail: each request handles up to 50 IDs; split into batches if the lists grow past that
async function youtube(endpoint, params) {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) throw new Error("YOUTUBE_API_KEY is not set");
  const res = await fetch(`https://www.googleapis.com/youtube/v3/${endpoint}?${new URLSearchParams({ ...params, key })}`);
  if (!res.ok) throw new Error(`YouTube API ${res.status}: ${await res.text()}`);
  return (await res.json()).items ?? [];
}

// "PT1H2M3S" -> "1:02:03", "PT11M7S" -> "11:07"
function formatDuration(iso) {
  const m = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/) || [];
  const [h, min, s] = [m[1], m[2], m[3]].map(n => Number(n) || 0);
  const pad = n => String(n).padStart(2, "0");
  return h ? `${h}:${pad(min)}:${pad(s)}` : `${min}:${pad(s)}`;
}

// videos.json may hold whole-line // comments, which JSON itself doesn't allow
const configText = await readFile(new URL("../videos.json", import.meta.url), "utf8");
const config = JSON.parse(configText.replace(/^\s*\/\/.*$/gm, ""));
const entries = config.videos.map(v => (typeof v === "object" ? { ...v, url: String(v.url).trim() } : { url: String(v).trim() }));
const platformOf = ({ url }) => (/tiktok\.com/i.test(url) ? "tiktok" : /instagram\.com/i.test(url) ? "instagram" : "youtube");

// --- YouTube videos ---
// Accepts a bare ID or any YouTube URL (youtu.be/…, watch?v=…, shorts/…); extra bits like "&t=30s" are ignored
// The API doesn't say whether a video is a Short, so one counts as a Short when it's listed by its /shorts/ link
const youtubeEntries = entries
  .filter(entry => platformOf(entry) === "youtube")
  .map(({ url }) => ({
    id: url.match(/(?:youtu\.be\/|v=|shorts\/|embed\/|^)([\w-]{11})/)?.[1] ?? url,
    short: /\/shorts\//i.test(url),
  }));
const ids = youtubeEntries.map(entry => entry.id);

const videoItems = ids.length
  ? await youtube("videos", { part: "snippet,statistics,contentDetails", id: ids.join(",") })
  : [];

const videos = [];
for (const { id, short } of youtubeEntries) {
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
// oEmbed needs no key but doesn't always return the title/author/cover, so anything it leaves out
// falls back to what the last run saved, and values set in videos.json always win.
const previous = await readJson(new URL("videos-data.json", root)).catch(() => []);

async function tiktok(entry) {
  let { url } = entry;
  // vm.tiktok.com/… and tiktok.com/t/… share links redirect to the full video URL
  if (!/\/(?:video|photo)\/\d+/.test(url)) url = (await fetch(url)).url;
  url = url.split("?")[0];
  const id = url.match(/\/(?:video|photo)\/(\d+)/)?.[1];
  if (!id) throw new Error("no video ID in the URL");
  const handle = url.match(/@([\w.-]+)/)?.[1];
  const old = previous.find(v => v.id === id);

  const res = await fetch(`https://www.tiktok.com/oembed?${new URLSearchParams({ url })}`);
  const embed = res.ok ? await res.json() : {};

  // The cover URL oEmbed returns expires after a while, so keep a copy in the repo
  let thumbnail = entry.thumbnail || old?.thumbnail;
  if (!entry.thumbnail && embed.thumbnail_url) {
    const img = await fetch(embed.thumbnail_url);
    if (img.ok) {
      await mkdir(new URL("thumbs/", root), { recursive: true });
      await writeFile(new URL(`thumbs/${id}.jpg`, root), Buffer.from(await img.arrayBuffer()));
      thumbnail = `data/thumbs/${id}.jpg`;
    }
  }

  return {
    id,
    platform: "tiktok",
    url,
    title: entry.title || embed.title || old?.title || "",
    channel: entry.channel || embed.author_name || old?.channel || (handle ? `@${handle}` : ""),
    views: Number(entry.views) || 0,
    duration: entry.duration || "",
    thumbnail,
  };
}

// --- Instagram reels ---
// Nothing is fetched: Instagram offers no public lookup, so the card is built from videos.json alone
function instagram(entry) {
  const url = entry.url.split("?")[0];
  // instagram.com/reel/<id>/, /reels/<id>/, /p/<id>/, or the same after a /<username>/
  const [, handle, id] = url.match(/instagram\.com\/(?:([\w.]+)\/)?(?:reels?|p|tv)\/([\w-]+)/i) ?? [];
  if (!id) throw new Error("no reel ID in the URL");
  return {
    id,
    platform: "instagram",
    url,
    title: entry.title || "",
    channel: entry.channel || (handle ? `@${handle}` : ""),
    views: Number(entry.views) || 0,
    duration: entry.duration || "",
    thumbnail: entry.thumbnail || undefined,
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
// (TikTok and Instagram accounts aren't listed: there's no public source for their avatar or follower count)
const channelIds = [...new Set(videoItems.map(v => v.snippet.channelId))];
const channelItems = channelIds.length
  ? await youtube("channels", { part: "snippet,statistics", id: channelIds.join(",") })
  : [];

const channels = channelItems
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

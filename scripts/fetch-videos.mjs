// Reads the video IDs in videos.json, asks the YouTube Data API about them and
// about every channel they come from, and writes data/videos-data.json and data/channels-data.json.
// Runs in GitHub Actions (.github/workflows/update-videos.yml). Locally:
//   $env:YOUTUBE_API_KEY="..."; node scripts/fetch-videos.mjs
import { readFile, writeFile } from "node:fs/promises";

const key = process.env.YOUTUBE_API_KEY;
if (!key) throw new Error("YOUTUBE_API_KEY is not set");

const root = new URL("../data/", import.meta.url);
const writeJson = (file, data) => writeFile(new URL(file, root), JSON.stringify(data, null, 2) + "\n");

// ponytail: each request handles up to 50 IDs; split into batches if the lists grow past that
async function youtube(endpoint, params) {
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

// --- Videos ---
const config = JSON.parse(await readFile(new URL("../videos.json", import.meta.url), "utf8"));

// Accepts a bare ID or any YouTube URL (youtu.be/…, watch?v=…, shorts/…); extra bits like "&t=30s" are ignored
const ids = config.videos.map(v => {
  const s = String(v).trim();
  return s.match(/(?:youtu\.be\/|v=|shorts\/|embed\/|^)([\w-]{11})/)?.[1] ?? s;
});

const videoItems = await youtube("videos", { part: "snippet,statistics,contentDetails", id: ids.join(",") });

const videos = [];
for (const id of ids) {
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
  });
}
videos.sort((a, b) => b.views - a.views); // most viewed first

// --- Channels: every channel that uploaded one of the videos ---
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

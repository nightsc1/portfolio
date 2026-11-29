// Reads the video IDs in videos.json and writes videos-data.json with each
// video's title, channel, views and length from the YouTube Data API.
// Runs in GitHub Actions (.github/workflows/update-videos.yml). Locally:
//   $env:YOUTUBE_API_KEY="..."; node scripts/fetch-videos.mjs
import { readFile, writeFile } from "node:fs/promises";

const key = process.env.YOUTUBE_API_KEY;
if (!key) throw new Error("YOUTUBE_API_KEY is not set");

const root = new URL("../", import.meta.url);
const config = JSON.parse(await readFile(new URL("videos.json", root), "utf8"));

// Accepts a bare ID or any YouTube URL (youtu.be/…, watch?v=…, shorts/…)
const ids = config.videos.map(v => {
  const s = String(v).trim();
  return s.match(/(?:youtu\.be\/|v=|shorts\/|embed\/)([\w-]{11})/)?.[1] ?? s;
});

// "PT1H2M3S" -> "1:02:03", "PT11M7S" -> "11:07"
function formatDuration(iso) {
  const m = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/) || [];
  const [h, min, s] = [m[1], m[2], m[3]].map(n => Number(n) || 0);
  const pad = n => String(n).padStart(2, "0");
  return h ? `${h}:${pad(min)}:${pad(s)}` : `${min}:${pad(s)}`;
}

// ponytail: one request handles up to 50 IDs; split into batches if the list grows past that
const params = new URLSearchParams({ part: "snippet,statistics,contentDetails", id: ids.join(","), key });
const res = await fetch(`https://www.googleapis.com/youtube/v3/videos?${params}`);
if (!res.ok) throw new Error(`YouTube API ${res.status}: ${await res.text()}`);
const { items } = await res.json();

const videos = [];
for (const id of ids) {
  const item = items.find(v => v.id === id);
  if (!item) {
    console.warn(`Skipping ${id}: not found (private, deleted or a typo?)`);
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

if (config.mostViewedFirst) videos.sort((a, b) => b.views - a.views);

await writeFile(new URL("videos-data.json", root), JSON.stringify(videos, null, 2) + "\n");
console.log(`Wrote ${videos.length} videos to videos-data.json`);

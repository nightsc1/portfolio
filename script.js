document.getElementById("year").textContent = new Date().getFullYear();

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// Running timecode in the hero (HH:MM:SS:FF at 30fps)
const timecode = document.getElementById("timecode");
if (timecode && !reducedMotion) {
  const start = performance.now();
  const pad = n => String(n).padStart(2, "0");
  let lastFrame = -1;

  function tick(now) {
    const frames = Math.floor((now - start) / (1000 / 30));
    if (frames !== lastFrame) {
      lastFrame = frames;
      const s = Math.floor(frames / 30);
      timecode.textContent = `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(frames % 30)}`;
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

// Fade sections in on scroll
const io = "IntersectionObserver" in window && !reducedMotion
  ? new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          io.unobserve(entry.target);
        }
      });
    }, { threshold: 0.15 })
  : null;

function reveal(el) {
  if (io) io.observe(el);
  else el.classList.add("is-visible");
}
document.querySelectorAll(".reveal").forEach(reveal);

// Work grid: built from videos-data.json, which a GitHub Action generates from the IDs in videos.json
const videoGrid = document.getElementById("video-grid");
const compactNumber = new Intl.NumberFormat("en", { notation: "compact" });

// maxresdefault doesn't exist for every video; YouTube then serves a 120x90 grey placeholder
function setThumbnail(el, id) {
  const hq = `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
  const max = `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`;
  el.style.backgroundImage = `url(${hq})`;
  const img = new Image();
  img.onload = () => { if (img.naturalWidth > 120) el.style.backgroundImage = `url(${max})`; };
  img.src = max;
}

function buildClip(video) {
  const col = document.createElement("div");
  col.className = "col-md-6 reveal";

  const link = document.createElement("a");
  link.className = "clip";
  link.href = `https://youtu.be/${video.id}`;
  link.target = "_blank";
  link.rel = "noopener";

  const thumb = document.createElement("div");
  thumb.className = "thumb ratio ratio-16x9";
  setThumbnail(thumb, video.id);
  if (video.duration) {
    const dur = document.createElement("span");
    dur.className = "duration small-text";
    dur.textContent = video.duration;
    thumb.append(dur);
  }

  const title = document.createElement("h3");
  title.textContent = video.title || "Watch on YouTube";

  const meta = document.createElement("p");
  meta.className = "meta";
  const views = video.views ? ` · ${compactNumber.format(video.views)} views` : "";
  const watch = document.createElement("span");
  watch.textContent = "Watch";
  meta.append((video.channel || "") + views, watch);

  link.append(thumb, title, meta);
  col.append(link);
  return col;
}

async function loadVideos() {
  if (!videoGrid) return;
  try {
    // Already sorted by the Action (most viewed first when videos.json says so)
    const res = await fetch("videos-data.json", { cache: "no-cache" });
    const videos = await res.json();
    videos.forEach(v => {
      const clip = buildClip(v);
      videoGrid.append(clip);
      reveal(clip);
    });
  } catch (err) {
    console.error("Could not load videos-data.json", err);
  }
}
loadVideos();

// Close the mobile menu after picking a link
const nav = document.getElementById("nav");
nav.querySelectorAll(".nav-link").forEach(link => {
  link.addEventListener("click", () => bootstrap.Collapse.getInstance(nav)?.hide());
});

// Discord has no profile link, so clicking the handle copies it
document.querySelectorAll(".copy").forEach(btn => {
  const label = btn.textContent;
  btn.addEventListener("click", () => {
    navigator.clipboard?.writeText(btn.dataset.copy).then(() => {
      btn.textContent = "Copied!";
      setTimeout(() => { btn.textContent = label; }, 1500);
    });
  });
});

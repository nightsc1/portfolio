document.getElementById("year").textContent = new Date().getFullYear();

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
// 48213 -> "48.2K", 9960 -> "9.96K" (same style YouTube uses)
const compactNumber = new Intl.NumberFormat("en", { notation: "compact", maximumSignificantDigits: 3 });

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

// Fade things in as they scroll into view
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

function reveal(node) {
  if (io) io.observe(node);
  else node.classList.add("is-visible");
}
document.querySelectorAll(".reveal").forEach(reveal);

// --- Thumbnails ---
// maxresdefault doesn't exist for every video (YouTube then serves a 120x90 grey placeholder), so an
// image starts on mqdefault, which always exists and is 16:9, and swaps up once maxres is known to be real
const sharpThumbs = new Map(); // video id -> Promise of the maxres URL, or null when there is none

function sharpThumb(id) {
  if (!sharpThumbs.has(id)) {
    sharpThumbs.set(id, new Promise(resolve => {
      const probe = new Image();
      probe.onload = () => resolve(probe.naturalWidth > 120 ? probe.src : null);
      probe.onerror = () => resolve(null);
      probe.src = `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`;
    }));
  }
  return sharpThumbs.get(id);
}

function youtubeThumb(id, { sharp = true } = {}) {
  const img = new Image();
  img.alt = "";
  img.decoding = "async";
  img.src = `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
  if (sharp) sharpThumb(id).then(src => { if (src) img.src = src; });
  return img;
}

// TikTok and Instagram entries carry a platform and their own url; YouTube ones only an id
const isYouTube = video => !video.platform;

// --- Hero: rows of long-form thumbnails sliding sideways ---
function buildWall(videos) {
  const wall = document.getElementById("wall");
  // Shorts are left out: their 16:9 thumbnail is a vertical frame with blurred bars on both sides
  const long = videos.filter(video => isYouTube(video) && !video.short);
  if (!wall || !long.length) return;

  const ROWS = 5; // style.css sizes the rows for this many (--row-h)
  const MIN_FRAMES = 10; // per group: enough to be wider than a very wide screen
  for (let r = 0; r < ROWS; r++) {
    // Each row starts on a different video, so the same thumbnail doesn't stack up in a column
    const start = Math.floor((r * long.length) / ROWS);
    const order = [...long.slice(start), ...long.slice(0, start)];
    const frames = [];
    while (frames.length < MIN_FRAMES) frames.push(...order);

    const track = el("div", "wall-track");
    // The same speed however many frames there are; every other row a little slower
    track.style.setProperty("--duration", `${frames.length * (r % 2 ? 19 : 16)}s`);
    track.style.animationDelay = `${-r * 9}s`;
    for (let copy = 0; copy < 2; copy++) {
      const group = el("div", "wall-group");
      frames.forEach(video => {
        const frame = el("div", "wall-frame");
        frame.append(youtubeThumb(video.id));
        group.append(frame);
      });
      track.append(group);
    }
    const row = el("div", "wall-row");
    row.append(track);
    wall.append(row);
  }
}

// --- Work: one card per client, opening to the videos edited for them ---
function setAvatar(img, channel) {
  img.referrerPolicy = "no-referrer"; // YouTube's image server can refuse hotlinks that send a referrer
  img.src = channel.avatar;
  img.hidden = false;
}

function buildClip(video) {
  const social = { tiktok: "TikTok", instagram: "Instagram" }[video.platform];
  const link = el("a", "clip");
  link.href = social ? video.url : `https://youtu.be/${video.id}`;
  link.target = "_blank";
  link.rel = "noopener";

  const thumb = el("div", "thumb");
  if (!social) {
    thumb.append(youtubeThumb(video.id));
  } else if (video.thumbnail) {
    // A vertical cover stored in the repo: shown whole, over a blurred copy of itself that fills the 16:9 frame
    thumb.classList.add("thumb-tall");
    for (const className of ["thumb-blur", ""]) {
      const img = new Image();
      img.alt = "";
      img.className = className;
      img.src = video.thumbnail;
      thumb.append(img);
    }
  } else {
    thumb.append(el("span", "thumb-empty", social)); // no cover saved for it yet
  }
  if (video.duration) thumb.append(el("span", "duration", video.duration));

  link.append(thumb, el("h4", "", video.title || `Watch on ${social ?? "YouTube"}`));
  // "TikTok · 920K views": where it's posted, when that isn't plain YouTube, then the views
  const where = social ?? (video.short ? "Short" : "");
  const views = video.views ? `${compactNumber.format(video.views)} views` : "";
  if (where || views) link.append(el("p", "", [where, views].filter(Boolean).join(" · ")));
  return link;
}

// Clients are the channels in channels-data.json, in that order, each with its videos. A video whose
// channel isn't in there (TikTok and Instagram accounts never are) gets a card of its own, without a picture.
function groupByClient(videos, channels) {
  // "@isabxdlol" on TikTok and "Isabxdlol" on YouTube are the same client: capitals and the @ don't count
  const key = name => name.replace(/^@/, "").toLowerCase();
  const clients = channels.map(channel => ({ ...channel, videos: [] }));
  for (const video of videos) {
    const name = video.channel || "Other work";
    let client = clients.find(c => key(c.name) === key(name));
    if (!client) clients.push(client = { name, videos: [] });
    client.videos.push(video);
  }
  return clients.filter(client => client.videos.length);
}

function buildClient(client, index) {
  const card = el("article", "client reveal");

  const head = el("button", "client-head");
  head.type = "button";
  head.id = `client-head-${index}`;
  head.setAttribute("aria-controls", `client-panel-${index}`);

  let avatar;
  if (client.avatar) {
    avatar = new Image(56, 56);
    avatar.className = "avatar";
    avatar.alt = "";
    setAvatar(avatar, client);
  } else {
    avatar = el("span", "avatar avatar-blank", client.name.replace(/^@/, "").charAt(0).toUpperCase());
    avatar.setAttribute("aria-hidden", "true");
  }

  const id = el("span", "client-id");
  id.append(el("span", "client-name", client.name));
  if (client.subscribers != null) id.append(el("span", "client-subs", `${compactNumber.format(client.subscribers)} subscribers`));

  const peek = el("span", "client-peek");
  peek.setAttribute("aria-hidden", "true");
  client.videos.filter(isYouTube).slice(0, 3).forEach(video => peek.append(youtubeThumb(video.id, { sharp: false })));

  const count = client.videos.length;
  const views = client.videos.reduce((sum, video) => sum + (video.views || 0), 0);
  const stats = el("span", "client-count");
  stats.append(el("b", "", `${count} video${count === 1 ? "" : "s"}`));
  if (views) stats.append(`${compactNumber.format(views)} views`);

  const toggle = el("span", "client-toggle");
  toggle.setAttribute("aria-hidden", "true");
  head.append(avatar, id, peek, stats, toggle);

  const heading = el("h3");
  heading.append(head);

  const panel = el("div", "client-panel");
  panel.id = `client-panel-${index}`;
  panel.setAttribute("role", "region");
  panel.setAttribute("aria-labelledby", head.id);
  const inner = el("div", "client-panel-inner");
  const clips = el("div", "clips");
  client.videos.forEach(video => clips.append(buildClip(video)));
  inner.append(clips);
  if (client.id) {
    const channelLink = el("a", "channel-link", `${client.name} on YouTube`);
    channelLink.href = `https://www.youtube.com/channel/${client.id}`;
    channelLink.target = "_blank";
    channelLink.rel = "noopener";
    inner.append(channelLink);
  } else {
    clips.style.paddingBottom = "24px";
  }
  panel.append(inner);

  const setOpen = open => {
    card.classList.toggle("is-open", open);
    head.setAttribute("aria-expanded", String(open));
  };
  head.addEventListener("click", () => setOpen(!card.classList.contains("is-open")));
  setOpen(index === 0); // the first client starts open, so it's clear the cards open

  card.append(heading, panel);
  return card;
}

// data/videos-data.json and data/channels-data.json are generated by a GitHub Action from the
// YouTube, TikTok and Instagram videos listed in videos.json (videos come sorted most viewed first)
async function loadWork() {
  const getJson = url =>
    fetch(url, { cache: "no-cache" })
      .then(res => res.json())
      .catch(err => {
        console.error(`Could not load ${url}`, err);
        return [];
      });
  const [videos, channels] = await Promise.all([getJson("data/videos-data.json"), getJson("data/channels-data.json")]);

  buildWall(videos);

  const list = document.getElementById("clients");
  groupByClient(videos, channels).forEach((client, index) => {
    const card = buildClient(client, index);
    list.append(card);
    reveal(card);
  });

  // Review avatars: the reviewer's YouTube picture, matched by channel ID
  document.querySelectorAll("img[data-channel]").forEach(img => {
    const channel = channels.find(c => c.id === img.dataset.channel);
    if (channel) setAvatar(img, channel);
  });
}
loadWork();

// --- Sliding rows (design pieces, short reviews): repeat the group so the row loops with no gap ---
if (!reducedMotion) {
  document.querySelectorAll(".marquee").forEach(marquee => {
    const track = marquee.querySelector(".marquee-track");
    const group = track.querySelector(".marquee-group");
    for (let i = 0; i < 3; i++) { // 4 groups in total, which is what the -25% slide in style.css expects
      const copy = group.cloneNode(true);
      // Screen readers and the Tab key meet each item once; the copies can still be clicked
      copy.setAttribute("aria-hidden", "true");
      copy.querySelectorAll("a").forEach(link => { link.tabIndex = -1; });
      track.append(copy);
    }
    marquee.classList.add("is-looping");
  });
}

// --- Pause button in the hero: stops the thumbnail rows, the review row and the blinking squares ---
const motionToggle = document.querySelector(".motion-toggle");
motionToggle?.addEventListener("click", () => {
  const paused = document.documentElement.classList.toggle("motion-paused");
  motionToggle.setAttribute("aria-pressed", String(paused));
});

// --- Background ---
const backdrop = document.querySelector(".backdrop");

// The blue grid follows the mouse
if (backdrop && window.matchMedia("(pointer: fine)").matches) {
  let x = 0, y = 0, queued = false;
  window.addEventListener("pointermove", event => {
    x = event.clientX;
    y = event.clientY;
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      backdrop.style.setProperty("--mx", `${x}px`);
      backdrop.style.setProperty("--my", `${y}px`);
    });
  }, { passive: true });
}

// A few grid squares blink on and off; each jumps to a new random square while it's invisible
const cells = document.querySelector(".backdrop-cells");
if (cells && !reducedMotion) {
  const size = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--cell")) || 64;
  const place = cell => {
    const columns = Math.ceil(window.innerWidth / size / 2) + 1; // squares on each side of the centre
    cell.style.setProperty("--cx", Math.floor(Math.random() * columns * 2) - columns);
    cell.style.setProperty("--cy", Math.floor(Math.random() * Math.ceil(window.innerHeight / size)));
  };
  for (let i = 0; i < 14; i++) {
    const cell = el("span");
    cell.style.animationDuration = `${5 + Math.random() * 5}s`;
    cell.style.animationDelay = `${-Math.random() * 10}s`;
    place(cell);
    cell.addEventListener("animationiteration", () => place(cell));
    cells.append(cell);
  }
}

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

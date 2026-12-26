// Rebuilds posts.json from Dr. Anbar's Psychology Today blog, Understanding Hypnosis, so new posts show on his site.
// It runs on a schedule in the public repository (see .github/workflows/update-blog.yml) and can be run here too.
// It needs nothing installed besides Node 18 or newer.
// Run with: node update-blog.js
const fs = require('fs');
const path = require('path');

const RSS_URL = 'https://www.psychologytoday.com/us/blog/understanding-hypnosis/feed';
const OUT = path.join(__dirname, 'posts.json');
const POST_LINK = /^https:\/\/www\.psychologytoday\.com\/[a-z]+\/blog\/understanding-hypnosis\/\d{6}\/[a-z0-9-]+$/;

function decode(text) {
  return text
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, function (m, n) { return String.fromCodePoint(Number(n)); })
    .replace(/&#x([0-9a-f]+);/gi, function (m, n) { return String.fromCodePoint(parseInt(n, 16)); })
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

// The text inside the first <name>…</name> in a piece of the feed, or '' if there is none.
function field(xml, name) {
  const m = xml.match(new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '>'));
  if (!m) return '';
  const cdata = m[1].match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  return (cdata ? cdata[1] : decode(m[1])).trim();
}

// Plain text with no markup, for the short summary under each title.
function plain(html) {
  return decode(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

// The calendar date in California, so a post keeps the day it went up there.
function californiaDate(date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

// An image the feed itself gives, if any (media:content, media:thumbnail, an enclosure, or an <img> in the description).
function feedImage(item) {
  const m = item.match(/<media:(?:content|thumbnail)\s[^>]*url="([^"]+)"/) ||
    item.match(/<enclosure\s[^>]*url="([^"]+)"[^>]*type="image\//) ||
    field(item, 'description').match(/<img\s[^>]*src="([^"]+)"/);
  return m ? decode(m[1]) : '';
}

function post(item) {
  const published = new Date(field(item, 'pubDate'));
  return {
    id: field(item, 'guid') || field(item, 'link'),
    title: plain(field(item, 'title')),
    link: field(item, 'link').split('?')[0],
    date: isNaN(published) ? '' : californiaDate(published),
    summary: plain(field(item, 'description')),
    image: feedImage(item)
  };
}

async function getText(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ran-d-anbar-md-website-feed)', 'Cache-Control': 'no-cache' } });
  if (!res.ok) throw new Error(url + ' answered ' + res.status);
  return res.text();
}

// The feed has no pictures, so each new post's own page is opened once for the picture it shares on social media.
// A picture found on an earlier run is kept. If the page can't be read, the post simply has no picture.
async function addImages(posts) {
  for (const p of posts) {
    if (p.image) continue;
    try {
      const page = await getText(p.link);
      const m = page.match(/<meta\s[^>]*property="og:image"[^>]*content="([^"]+)"/i) ||
        page.match(/<meta\s[^>]*content="([^"]+)"[^>]*property="og:image"/i);
      if (m && /^https:\/\//.test(decode(m[1]))) p.image = decode(m[1]);
    } catch (err) {
      console.warn('No picture for "' + p.title + '": ' + err.message);
    }
    await new Promise(function (resolve) { setTimeout(resolve, 1000); });
  }
}

async function main() {
  const xml = await getText(RSS_URL);
  const fresh = (xml.match(/<item>[\s\S]*?<\/item>/g) || []).map(post);

  // A broken or half-loaded feed must never replace good data.
  if (!fresh.length) throw new Error('No posts found in the Psychology Today feed');
  const broken = fresh.filter(function (p) { return !p.title || !p.date || !POST_LINK.test(p.link); });
  if (broken.length) throw new Error(broken.length + ' posts are missing a title, date, or Psychology Today link; first: ' + JSON.stringify(broken[0]));

  let old = null;
  try { old = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch (err) { /* first run: nothing to compare with */ }

  // The feed only lists the latest posts, so older ones saved on earlier runs are kept. Posts in the feed replace
  // their saved copy, so edits to a title or summary come through; a saved picture is kept.
  const saved = {};
  (old ? old.posts : []).forEach(function (p) { saved[p.link] = p; });
  fresh.forEach(function (p) { if (!p.image && saved[p.link] && saved[p.link].image) p.image = saved[p.link].image; });
  const inFeed = {};
  fresh.forEach(function (p) { inFeed[p.link] = true; });
  const posts = fresh.concat((old ? old.posts : []).filter(function (p) { return !inFeed[p.link]; }));
  posts.sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; });

  await addImages(posts);

  if (old && JSON.stringify(old.posts) === JSON.stringify(posts)) {
    console.log('posts.json already matches the feed (' + posts.length + ' posts). Nothing to update.');
    return;
  }
  fs.writeFileSync(OUT, JSON.stringify({ updated: new Date().toISOString(), count: posts.length, posts: posts }) + '\n');
  const pictures = posts.filter(function (p) { return p.image; }).length;
  console.log('posts.json: ' + posts.length + ' posts, ' + pictures + ' with a picture' + (old ? ' (was ' + old.posts.length + ' posts)' : ''));
}

main().catch(function (err) { console.error(err.message); process.exit(1); });

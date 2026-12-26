// Rebuilds posts.json from Dr. Anbar's two blogs, so new posts show on his site: his Psychology Today blog
// (Understanding Hypnosis) first, then his own blog on dranbar.com. Each post says which one it came from.
// It runs on a schedule in the public repository (see .github/workflows/update-blog.yml) and can be run here too.
// It needs nothing installed besides Node 18 or newer.
// Run with: node update-blog.js
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, 'posts.json');
// In the order they show on the page.
const SOURCES = [
  {
    source: 'psychology-today',
    label: 'Psychology Today',
    rss: 'https://www.psychologytoday.com/us/blog/understanding-hypnosis/feed',
    link: /^https:\/\/www\.psychologytoday\.com\/[a-z]+\/blog\/understanding-hypnosis\/\d{6}\/[a-z0-9-]+$/
  },
  {
    source: 'blog',
    label: 'Blog',
    rss: 'https://www.dranbar.com/blog?format=rss',
    link: /^https:\/\/www\.dranbar\.com\/blog\/[A-Za-z0-9-]+$/
  }
];
const SUMMARY_LENGTH = 220;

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

// The blog on dranbar.com puts the whole post in the feed, so only its opening is kept, cut at a word.
function shorten(text) {
  if (text.length <= SUMMARY_LENGTH) return text;
  return text.slice(0, SUMMARY_LENGTH).replace(/\s+\S*$/, '').replace(/[\s,;:.]+$/, '') + '…';
}

function post(item, from) {
  const published = new Date(field(item, 'pubDate'));
  // Pictures, captions, and headings are left out, so the summary starts with the post's first words.
  const description = field(item, 'description').replace(/<(figure|h[1-6])[\s>][\s\S]*?<\/\1>/gi, ' ');
  return {
    id: field(item, 'guid') || field(item, 'link'),
    title: plain(field(item, 'title')),
    link: field(item, 'link').split('?')[0],
    date: isNaN(published) ? '' : californiaDate(published),
    summary: shorten(plain(description)),
    image: feedImage(item),
    source: from.source,
    sourceLabel: from.label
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

// The posts in one blog's feed. A feed that fails or looks broken gives null, and that blog's saved posts stay.
async function readFeed(from) {
  try {
    const fresh = (await getText(from.rss)).match(/<item>[\s\S]*?<\/item>/g) || [];
    const posts = fresh.map(function (item) { return post(item, from); });
    if (!posts.length) throw new Error('no posts found');
    const broken = posts.filter(function (p) { return !p.title || !p.date || !from.link.test(p.link); });
    if (broken.length) throw new Error(broken.length + ' posts are missing a title, date, or link; first: ' + JSON.stringify(broken[0]));
    console.log(from.label + ': ' + posts.length + ' posts in the feed');
    return posts;
  } catch (err) {
    console.log((process.env.GITHUB_ACTIONS ? '::warning::' : 'Warning: ') + from.label + ' feed skipped, keeping its saved posts: ' + err.message);
    return null;
  }
}

function newestFirst(a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; }

async function main() {
  let old = null;
  try { old = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch (err) { /* first run: nothing to compare with */ }
  // Posts saved before the source was recorded all came from Psychology Today.
  const oldPosts = (old ? old.posts : []).map(function (p) {
    return p.source ? p : Object.assign({}, p, { source: SOURCES[0].source, sourceLabel: SOURCES[0].label });
  });

  // A feed only lists its latest posts, so older ones saved on earlier runs are kept. Posts in the feed replace
  // their saved copy, so edits to a title or summary come through; a saved picture is kept.
  const saved = {};
  oldPosts.forEach(function (p) { saved[p.link] = p; });
  let posts = [];
  let read = 0;
  for (const from of SOURCES) {
    const fresh = await readFeed(from);
    const mine = oldPosts.filter(function (p) { return p.source === from.source; });
    if (!fresh) { posts = posts.concat(mine); continue; }
    read++;
    fresh.forEach(function (p) { if (!p.image && saved[p.link] && saved[p.link].image) p.image = saved[p.link].image; });
    const inFeed = {};
    fresh.forEach(function (p) { inFeed[p.link] = true; });
    posts = posts.concat(fresh.concat(mine.filter(function (p) { return !inFeed[p.link]; })).sort(newestFirst));
  }
  // A broken or half-loaded feed must never replace good data.
  if (!read) throw new Error('Neither feed could be read; posts.json left as it was');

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

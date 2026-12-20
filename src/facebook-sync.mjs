// facebook-sync — searches Facebook posts for the board's Facebook watches and
// sends what it finds to the private Netlify board.
//
// The repository is public, so its Actions logs are too. This script never prints
// a search term, a post, a link, the account, or any part of the session: only counts.
// The account details and the saved session come from the site, encrypted at rest,
// and only this workflow (verified by GitHub's OIDC signature) can fetch them.

import { chromium } from 'playwright';

const ENDPOINT = 'https://tweetdeckbha.netlify.app/api/facebook-ingest';
const AUDIENCE = 'urn:tweetdeckbha:facebook-ingest';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36';
const MAX_POSTS_PER_WATCH = 40;
const PERMALINK = /facebook\.com\/(?:[^/?#]+\/posts\/|permalink\.php\?|story\.php\?|groups\/[^/?#]+\/(?:posts|permalink)\/|photo(?:\.php)?\/?\?fbid=|[^/?#]+\/videos\/|reel\/|watch\/?\?v=|share\/[pv]\/)/i;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const jitter = (min, max) => wait(min + Math.random() * (max - min));
const log = (message) => console.log(`[facebook] ${message}`);

/** Automatic searches run 06:00–23:00 Israel time, every day. */
function isIsraelActivityWindow(now = new Date()) {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', hour12: false }).format(now)) % 24;
  return hour >= 6 && hour < 23;
}

/** GitHub's own schedule is a backup for the site's: it skips when a search ran recently. */
const BACKUP_SKIP_MS = 40 * 60_000;

/* ---------- bridge to the site ---------- */

async function oidcToken() {
  const requestUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const requestToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!requestUrl || !requestToken) throw new Error('GitHub OIDC is unavailable');
  const url = new URL(requestUrl);
  url.searchParams.set('audience', AUDIENCE);
  const response = await fetch(url, { headers: { authorization: `bearer ${requestToken}` } });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.value) throw new Error('Could not obtain GitHub OIDC token');
  return payload.value;
}

async function callSite(method, body) {
  const response = await fetch(ENDPOINT, {
    method,
    headers: { authorization: `Bearer ${await oidcToken()}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30_000),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Site bridge returned ${response.status}`);
  return payload;
}

/* ---------- search URL: posts from yesterday and today, Israel time ---------- */

function israelDate(offsetDays = 0) {
  const date = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(date); // YYYY-MM-DD
}

export function searchUrl(query, from = israelDate(-1), to = israelDate(0)) {
  // Same filter Facebook builds when you pick a date range in the search UI.
  const args = JSON.stringify({
    start_year: from.slice(0, 4),
    start_month: from.slice(0, 7),
    end_year: to.slice(0, 4),
    end_month: to.slice(0, 7),
    start_day: from,
    end_day: to,
  });
  const filter = { rp_creation_time: JSON.stringify({ name: 'creation_time', args }) };
  const encoded = Buffer.from(JSON.stringify(filter), 'utf8').toString('base64');
  return `https://www.facebook.com/search/posts/?q=${encodeURIComponent(query)}&filters=${encodeURIComponent(encoded)}`;
}

/* ---------- turning Facebook's data into posts ---------- */

export function cleanPostUrl(raw) {
  let url;
  try { url = new URL(String(raw), 'https://www.facebook.com'); } catch { return null; }
  if (!/(^|\.)facebook\.com$/i.test(url.hostname)) return null;
  url.hostname = 'www.facebook.com';
  url.hash = '';
  const keep = ['story_fbid', 'id', 'fbid', 'v', 'set'];
  for (const key of [...url.searchParams.keys()]) if (!keep.includes(key)) url.searchParams.delete(key);
  const text = url.toString();
  return PERMALINK.test(text) ? text : null;
}

/** A stable id from the link itself, so the same post found two ways is still one post. */
export function postIdFromUrl(url) {
  const u = new URL(url);
  const fromQuery = u.searchParams.get('story_fbid') || u.searchParams.get('fbid') || u.searchParams.get('v');
  if (fromQuery) return `p${fromQuery}`.replace(/[^A-Za-z0-9_:.\-]/g, '').slice(0, 150);
  const match = u.pathname.match(/\/(?:posts|permalink|videos|reel)\/([A-Za-z0-9_.\-]+)/) || u.pathname.match(/\/share\/[pv]\/([A-Za-z0-9_.\-]+)/);
  if (match) return `p${match[1]}`.slice(0, 150);
  return null;
}

function deepFind(root, test, maxDepth = 14) {
  const stack = [[root, 0]];
  let visited = 0;
  while (stack.length && visited < 20_000) {
    const [node, depth] = stack.pop();
    visited += 1;
    if (!node || typeof node !== 'object' || depth > maxDepth) continue;
    const found = test(node);
    if (found !== undefined) return found;
    for (const value of Array.isArray(node) ? node : Object.values(node)) {
      if (value && typeof value === 'object') stack.push([value, depth + 1]);
    }
  }
  return undefined;
}

/** Walks any JSON Facebook sent (page data or GraphQL replies) and pulls out Story objects. */
export function storiesFromJson(root, out = new Map()) {
  const stack = [root];
  let visited = 0;
  while (stack.length && visited < 400_000) {
    const node = stack.pop();
    visited += 1;
    if (!node || typeof node !== 'object') continue;
    if (!Array.isArray(node) && node.__typename === 'Story') {
      const post = storyToPost(node);
      if (post) {
        const previous = out.get(post.tweetId);
        if (!previous || (post.body.length > previous.body.length)) out.set(post.tweetId, { ...previous, ...post });
      }
    }
    for (const value of Array.isArray(node) ? node : Object.values(node)) {
      if (value && typeof value === 'object') stack.push(value);
    }
  }
  return out;
}

function storyToPost(story) {
  const rawUrl = [story.url, story.permalink_url, story.wwwURL].find((value) => typeof value === 'string' && PERMALINK.test(value))
    ?? deepFind(story, (node) => {
      for (const key of ['url', 'permalink_url', 'wwwURL']) {
        if (typeof node[key] === 'string' && PERMALINK.test(node[key])) return node[key];
      }
      return undefined;
    }, 8);
  const url = rawUrl ? cleanPostUrl(rawUrl) : null;
  if (!url) return null;
  const id = postIdFromUrl(url) ?? (story.post_id ? `p${story.post_id}` : null);
  if (!id) return null;
  const created = typeof story.creation_time === 'number'
    ? story.creation_time
    : deepFind(story, (node) => (typeof node.creation_time === 'number' ? node.creation_time : undefined), 12);
  const body = story.message?.text
    ?? deepFind(story, (node) => (node.message && typeof node.message.text === 'string' ? node.message.text : undefined), 12)
    ?? '';
  const author = story.actors?.[0]?.name
    ?? deepFind(story, (node) => (Array.isArray(node.actors) && typeof node.actors[0]?.name === 'string' ? node.actors[0].name : undefined), 10)
    ?? '';
  const media = Boolean(deepFind(story, (node) => (Array.isArray(node.attachments) && node.attachments.length ? true : undefined), 8));
  return {
    tweetId: id,
    authorName: String(author).slice(0, 180),
    handle: '',
    body: String(body).slice(0, 5000),
    postedAt: created ? new Date(created * 1000).toISOString() : null,
    media,
    url,
  };
}

/** Facebook replies are often several JSON documents, one per line, sometimes behind a for(;;) guard. */
export function parseJsonLines(text) {
  const docs = [];
  for (const line of String(text).replace(/^for \(;;\);/, '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) continue;
    try { docs.push(JSON.parse(trimmed)); } catch { /* partial or not JSON */ }
  }
  return docs;
}

/** Fallback for when the data shape changes: read links and text straight from the page. */
async function postsFromDom(page) {
  return page.evaluate((pattern) => {
    const permalink = new RegExp(pattern, 'i');
    const root = document.querySelector('[role="feed"]') || document.querySelector('[role="main"]') || document.body;
    const seen = new Set();
    const posts = [];
    for (const anchor of root.querySelectorAll('a[href]')) {
      const href = anchor.href;
      if (!permalink.test(href)) continue;
      const key = href.split('?')[0];
      if (seen.has(key)) continue;
      seen.add(key);
      let box = anchor.closest('[role="article"]') || anchor.closest('[aria-posinset]');
      if (!box) {
        box = anchor;
        for (let i = 0; i < 10 && box.parentElement && box.parentElement !== root; i += 1) box = box.parentElement;
      }
      const author = box.querySelector('h2, h3, h4, strong')?.innerText ?? '';
      const label = anchor.getAttribute('aria-label') || anchor.innerText || '';
      posts.push({ href, author: author.trim(), text: (box.innerText || '').trim().slice(0, 3000), label: label.trim() });
    }
    return posts;
  }, PERMALINK.source);
}

/** Facebook shows "5 דק'", "3 שעות", "שעה", "2h" … turn that into a time, or give up. */
export function relativeTime(label, now = Date.now()) {
  const text = String(label).trim();
  if (/^(עכשיו|Just now)$/i.test(text)) return new Date(now);
  // \b doesn't see Hebrew letters as word characters, so Hebrew words are matched by whitespace.
  const single = /(^|\s)(שעה|דקה)(\s|$)/.test(text) || /\b(an?|one)\b/i.test(text);
  const number = Number(text.match(/\d+/)?.[0] ?? (single ? 1 : NaN));
  if (!Number.isFinite(number)) return null;
  if (/דק|min|\dm\b/i.test(text)) return new Date(now - number * 60_000);
  if (/שע|hr|hour|\dh\b/i.test(text)) return new Date(now - number * 3_600_000);
  return null;
}

/* ---------- relevance: keep only posts that really mention the search ---------- */

function normalizeText(value) {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[\u0591-\u05C7]/g, '') // Hebrew vowel and cantillation marks
    .replace(/["'`׳״“”‘’]/g, '')
    .replace(/\s+/g, ' ');
}

/**
 * A post matches when every word of the search appears in its text or author.
 * Commas, "OR" and "או" separate alternatives: "שטראוס, Strauss" matches either.
 * Words are matched inside longer words, so Hebrew prefixes (ו, ה, ב, ל, מ, ש, כ) still match.
 */
export function matchesQuery(query, ...fields) {
  const haystack = normalizeText(fields.join(' '));
  if (!haystack.trim()) return false;
  const groups = String(query ?? '')
    .split(/,|\s+(?:OR|או)\s+/i)
    .map((group) => normalizeText(group).split(' ').map((word) => word.replace(/^[-+]/, '')).filter((word) => word.length > 1 && !/^from:/.test(word)))
    .filter((words) => words.length);
  if (!groups.length) return true;
  return groups.some((words) => words.every((word) => haystack.includes(word)));
}

/** The search text to type into Facebook: alternatives become separate searches. */
export function searchTerms(query) {
  return String(query ?? '').split(/,|\s+(?:OR|או)\s+/i).map((part) => part.trim()).filter(Boolean).slice(0, 3);
}

/* ---------- the browser part ---------- */

async function isLoggedIn(context) {
  const cookies = await context.cookies('https://www.facebook.com');
  return cookies.some((cookie) => cookie.name === 'c_user' && cookie.value);
}

function classify(url, text) {
  if (/checkpoint|two_step_verification|\/confirmemail|login\/device-based/i.test(url)) return 'checkpoint';
  if (/temporarily blocked|נחסמת באופן זמני|נחסמת זמנית|You.re Temporarily Blocked/i.test(text)) return 'blocked';
  return null;
}

async function declineOptionalCookies(page) {
  const names = [/Decline optional cookies/i, /דחה קובצי Cookie אופציונליים/i, /Only allow essential cookies/i, /אפשר רק קובצי Cookie חיוניים/i];
  for (const name of names) {
    const button = page.getByRole('button', { name }).first();
    if (await button.isVisible().catch(() => false)) {
      await button.click().catch(() => {});
      await wait(800);
      return;
    }
  }
}

export async function signIn(page, context, credentials) {
  await page.goto('https://www.facebook.com/', { waitUntil: 'domcontentloaded', timeout: 45_000 });
  await jitter(1500, 3000);
  await declineOptionalCookies(page);
  if (await isLoggedIn(context) && !/login/i.test(page.url())) {
    const problem = classify(page.url(), await page.innerText('body').catch(() => ''));
    if (problem) return problem;
    log('saved session is still valid');
    return 'ok';
  }
  if (!credentials?.login || !credentials?.password) return 'no-credentials';
  log('signing in with the saved account');
  await page.goto('https://www.facebook.com/login.php', { waitUntil: 'domcontentloaded', timeout: 45_000 });
  await jitter(1200, 2500);
  await declineOptionalCookies(page);
  await page.locator('input[name="email"]').first().fill(credentials.login);
  await jitter(400, 900);
  await page.locator('input[name="pass"]').first().fill(credentials.password);
  await jitter(400, 900);
  await page.locator('input[name="pass"]').first().press('Enter');
  await page.waitForLoadState('domcontentloaded', { timeout: 45_000 }).catch(() => {});
  await jitter(5000, 8000);
  const problem = classify(page.url(), await page.innerText('body').catch(() => ''));
  if (problem) return problem;
  if (await isLoggedIn(context) && !/login/i.test(page.url())) return 'ok';
  return 'login-failed';
}

/** Runs one search term on the open page and returns the posts that match the watch. */
async function searchOneTerm(page, term, watchQuery, capture) {
  capture.term = term;
  capture.texts.length = 0;
  await page.goto(searchUrl(term), { waitUntil: 'domcontentloaded', timeout: 45_000 });
  await jitter(4000, 6500);
  const problem = classify(page.url(), await page.innerText('body').catch(() => ''));
  if (problem) return { problem };
  if (/\/login/i.test(page.url())) return { problem: 'login-failed' };
  // Facebook sometimes sends a search back to the home feed; never harvest that.
  if (!/\/search\//.test(new URL(page.url()).pathname)) return { problem: 'error' };

  for (let i = 0; i < 3; i += 1) {
    await page.mouse.wheel(0, 2200);
    await jitter(1800, 3200);
  }

  const found = new Map();
  // Page data. Anything unrelated that slips in is removed by the word check below.
  const embedded = await page.$$eval('script[type="application/json"]', (nodes) => nodes.map((node) => node.textContent || '')).catch(() => []);
  for (const text of embedded) {
    if (!text.includes('Story')) continue;
    try { storiesFromJson(JSON.parse(text), found); } catch { /* not JSON */ }
  }
  for (const text of capture.texts) for (const doc of parseJsonLines(text)) storiesFromJson(doc, found);

  let source = 'data';
  if (found.size === 0) {
    source = 'page';
    for (const item of await postsFromDom(page)) {
      const url = cleanPostUrl(item.href);
      const id = url && postIdFromUrl(url);
      if (!id || found.has(id)) continue;
      found.set(id, {
        tweetId: id,
        authorName: item.author.slice(0, 180),
        handle: '',
        body: item.text.slice(0, 5000),
        postedAt: relativeTime(item.label)?.toISOString() ?? null,
        media: false,
        url,
      });
    }
  }
  const bodyText = await page.innerText('body').catch(() => '');
  const emptyResults = /לא מצאנו תוצאות|לא נמצאו תוצאות|We didn.t find any results|No results found/i.test(bodyText);
  const all = [...found.values()];
  const posts = all.filter((post) => matchesQuery(watchQuery, post.body, post.authorName));
  return { posts, source, emptyResults, dropped: all.length - posts.length };
}

export async function searchWatch(page, watch, capture) {
  const merged = new Map();
  let source = 'data';
  let emptyResults = false;
  let dropped = 0;
  const terms = searchTerms(watch.query);
  for (let i = 0; i < terms.length; i += 1) {
    if (i > 0) await jitter(5000, 9000);
    const outcome = await searchOneTerm(page, terms[i], watch.query, capture);
    if (outcome.problem) return outcome;
    for (const post of outcome.posts) if (!merged.has(post.tweetId)) merged.set(post.tweetId, post);
    if (outcome.source === 'page') source = 'page';
    emptyResults ||= outcome.emptyResults;
    dropped += outcome.dropped;
  }
  const posts = [...merged.values()]
    .map((post) => ({ ...post, postedAt: post.postedAt ?? new Date().toISOString() }))
    .slice(0, MAX_POSTS_PER_WATCH);
  // Finding only unrelated posts counts as "no results", not as a broken page.
  return { posts, source, emptyResults: emptyResults || dropped > 0, dropped };
}

async function main() {
  const manual = ['push', 'workflow_dispatch'].includes(process.env.GITHUB_EVENT_NAME ?? '');
  if (!manual && !isIsraelActivityWindow()) {
    log('outside the Israel activity window; skipped');
    return;
  }
  const { watches = [], credentials, lastRunAt = null } = await callSite('GET');
  if (!manual && lastRunAt && Date.now() - lastRunAt < BACKUP_SKIP_MS) {
    log('a search ran recently; this backup run is skipped');
    return;
  }
  if (!Array.isArray(watches) || watches.length === 0) {
    log('no active Facebook watches');
    return;
  }
  for (const secret of [credentials?.login, credentials?.password]) {
    if (secret) console.log(`::add-mask::${secret}`);
  }
  log(`checking ${watches.length} watch(es)`);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent: UA,
    locale: 'he-IL',
    timezoneId: 'Asia/Jerusalem',
    viewport: { width: 1366, height: 900 },
  });
  if (Array.isArray(credentials?.cookies) && credentials.cookies.length) {
    await context.addCookies(credentials.cookies).catch(() => log('saved session could not be restored'));
  }
  const page = await context.newPage();
  const capture = { term: '', texts: [] };
  page.on('response', async (response) => {
    if (!response.url().includes('/api/graphql')) return;
    const term = capture.term;
    let request = '';
    try { request = decodeURIComponent((response.request().postData() || '').replace(/\+/g, ' ')); } catch { /* not form data */ }
    // Only search queries: other page parts (feed, stories, notifications, ads) are ignored.
    if (!term || !/Search/i.test(request)) return;
    const text = await response.text().catch(() => '');
    if (text.includes('Story') && capture.term === term) capture.texts.push(text);
  });

  const results = [];
  let run = { ok: true, code: 'ok', detail: null };
  try {
    const status = await signIn(page, context, credentials);
    log(`sign-in status: ${status}`);
    if (status !== 'ok') {
      run = { ok: false, code: status, detail: null };
      results.push(...watches.map((watch) => ({ watchId: watch.id, error: status })));
    } else {
      for (let index = 0; index < watches.length; index += 1) {
        const watch = watches[index];
        if (index > 0) await jitter(6000, 12000);
        try {
          const outcome = await searchWatch(page, watch, capture);
          if (outcome.problem) {
            log(`[watch ${index + 1}/${watches.length}] stopped: ${outcome.problem}`);
            run = { ok: false, code: outcome.problem, detail: null };
            results.push(...watches.slice(index).map((rest) => ({ watchId: rest.id, error: outcome.problem })));
            break;
          }
          log(`[watch ${index + 1}/${watches.length}] ${outcome.posts.length} post(s) via ${outcome.source}, ${outcome.dropped} unrelated dropped`);
          results.push(outcome.posts.length || outcome.emptyResults
            ? { watchId: watch.id, tweets: outcome.posts }
            : { watchId: watch.id, error: 'no-results' });
        } catch (error) {
          log(`[watch ${index + 1}/${watches.length}] failed: ${String(error?.name || 'error')}`);
          results.push({ watchId: watch.id, error: 'error' });
        }
      }
    }
  } catch (error) {
    log(`browser step failed: ${String(error?.name || 'error')}`);
    run = { ok: false, code: 'error', detail: String(error?.name || 'error') };
  }

  // Keep the session only while it is a real signed-in one.
  const cookies = run.code === 'ok' || (await isLoggedIn(context))
    ? (await context.cookies('https://www.facebook.com')).filter((cookie) => /facebook\.com$/.test(cookie.domain.replace(/^\./, '')))
    : null;
  await browser.close();

  const outcome = await callSite('POST', { results, run, ...(cookies?.length ? { cookies } : {}) });
  log(`site updated: checked=${outcome.checked ?? 0}, inserted=${outcome.inserted ?? 0}, failed=${outcome.failed ?? 0}`);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  main().catch((error) => {
    console.error(`[facebook] run failed: ${String(error?.message || error).replace(/https?:\S+/g, '<url>')}`);
    process.exit(1);
  });
}

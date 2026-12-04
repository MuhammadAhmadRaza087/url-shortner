const path = require('path');
const crypto = require('crypto');
const express = require('express');
const mongoose = require('mongoose');

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '127.0.0.1'; // only Caddy (on the same server) should reach the app
const MONGO_URL = process.env.MONGO_URL || 'mongodb://localhost:27017/shortener';
const ADMIN_TOKEN = process.env.ADMIN_TOKEN;
// Public address used when building short links, e.g. https://go.example.com or http://152.67.10.20
// If empty, the address the admin page was opened on is used.
const BASE_URL = (process.env.BASE_URL || '').trim().replace(/\/+$/, '');

if (!ADMIN_TOKEN || ADMIN_TOKEN.length < 12) {
  console.error('ADMIN_TOKEN is missing or shorter than 12 characters. Set it in .env');
  process.exit(1);
}

// ---------- Model ----------
const Link = mongoose.model(
  'Link',
  new mongoose.Schema(
    {
      slug: { type: String, required: true, unique: true },
      url: { type: String, required: true },
      clicks: { type: Number, default: 0 },
      lastClickedAt: Date,
    },
    { timestamps: true }
  )
);

// ---------- Helpers ----------
const SLUG_RE = /^[a-zA-Z0-9_-]{2,32}$/;
const RESERVED = new Set(['api', 'healthz', 'admin', 'favicon.ico', 'robots.txt']);
const ALPHABET = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function randomSlug(len = 6) {
  const bytes = crypto.randomBytes(len);
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('');
}

function isValidUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function baseUrl(req) {
  return BASE_URL || `${req.protocol}://${req.get('host')}`;
}

function withShortUrl(req, link) {
  const obj = link.toObject ? link.toObject() : link;
  return { ...obj, shortUrl: `${baseUrl(req)}/${obj.slug}` };
}

function requireAdmin(req, res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const a = Buffer.from(token);
  const b = Buffer.from(ADMIN_TOKEN);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: 'Invalid admin token' });
  }
  next();
}

// ---------- App ----------
const app = express();
app.set('trust proxy', 'loopback'); // we sit behind Caddy on the same machine
app.use(express.json({ limit: '10kb' }));

app.get('/', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

app.get('/healthz', (req, res) => {
  const ok = mongoose.connection.readyState === 1;
  res.status(ok ? 200 : 503).json({ ok });
});

// Create a short link
app.post('/api/links', requireAdmin, async (req, res) => {
  const url = String(req.body.url || '').trim();
  let slug = String(req.body.slug || '').trim();

  if (!isValidUrl(url)) return res.status(400).json({ error: 'URL must start with http:// or https://' });

  if (slug) {
    if (!SLUG_RE.test(slug)) return res.status(400).json({ error: 'Slug: 2-32 chars, letters, numbers, - or _' });
    if (RESERVED.has(slug.toLowerCase())) return res.status(400).json({ error: 'That slug is reserved' });
  } else {
    slug = randomSlug();
  }

  try {
    const link = await Link.create({ slug, url });
    res.status(201).json(withShortUrl(req, link));
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ error: 'Slug already taken' });
    throw err;
  }
});

// List links with click counts
app.get('/api/links', requireAdmin, async (req, res) => {
  const links = await Link.find().sort({ createdAt: -1 }).limit(200).lean();
  res.json(links.map((l) => withShortUrl(req, l)));
});

// Delete a link
app.delete('/api/links/:slug', requireAdmin, async (req, res) => {
  const { deletedCount } = await Link.deleteOne({ slug: req.params.slug });
  res.status(deletedCount ? 204 : 404).end();
});

// The redirect itself. 302 (not 301) so browsers don't cache it and every click is counted.
app.get('/:slug', async (req, res) => {
  const link = await Link.findOneAndUpdate(
    { slug: req.params.slug },
    { $inc: { clicks: 1 }, $set: { lastClickedAt: new Date() } },
    { new: true }
  ).lean();

  if (!link) return res.status(404).send('Short link not found');
  res.redirect(302, link.url);
});

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Something went wrong' });
});

// ---------- Start ----------
mongoose
  .connect(MONGO_URL)
  .then(() => {
    console.log('Connected to MongoDB');
    app.listen(PORT, HOST, () => console.log(`Listening on http://${HOST}:${PORT}`));
  })
  .catch((err) => {
    console.error('MongoDB connection failed:', err.message);
    process.exit(1);
  });

// Shut down cleanly when PM2 restarts/stops us
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    await mongoose.disconnect();
    process.exit(0);
  });
}

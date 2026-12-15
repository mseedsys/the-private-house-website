'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const Database = require('better-sqlite3');
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const helmet = require('helmet');
const { createClient } = require('@supabase/supabase-js');

const scrypt = promisify(crypto.scrypt);
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const COOKIE_NAME = 'tph_admin_session';
const SESSION_TTL_SECONDS = 8 * 60 * 60;
const RECAPTCHA_ACTION = 'inquiry_submit';
const RECAPTCHA_MINIMUM_SCORE = 0.5;
const ALLOWED_GUESTS = new Set(['1', '2', '3', '4', '5+']);
const ALLOWED_INQUIRY_STATUSES = new Set([
  'new',
  'contacted',
  'confirmed',
  'declined',
  'cancelled'
]);
const ALLOWED_ROOMS = new Set([
  'Cabana Room (4 pax)',
  'Double Bed Room (2–4 pax)',
  'Family Room (5 pax)',
  'Not sure yet'
]);
const PUBLIC_PAGES = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/about-us.html', 'about-us.html'],
  ['/amenities.html', 'amenities.html'],
  ['/gallery.html', 'gallery.html'],
  ['/testimonials.html', 'testimonials.html'],
  ['/pricing.html', 'pricing.html'],
  ['/contact-us.html', 'contact-us.html'],
  ['/thank-you.html', 'thank-you.html'],
  ['/blog.html', 'blog.html'],
  ['/blog-top-resorts-batangas-2027.html', 'blog-top-resorts-batangas-2027.html']
]);

function readConfig(env = process.env) {
  const username = (env.ADMIN_USERNAME || '').trim();
  const password = env.ADMIN_PASSWORD || '';
  const encryptionKeyValue = (env.DATA_ENCRYPTION_KEY || '').trim();
  const recaptchaSiteKey = (env.RECAPTCHA_SITE_KEY || '').trim();
  const recaptchaSecretKey = (env.RECAPTCHA_SECRET_KEY || '').trim();
  const supabaseUrl = (env.NEXT_PUBLIC_SUPABASE_URL || env.SUPABASE_URL || '').trim();
  const supabaseKey = (
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    env.SUPABASE_PUBLISHABLE_KEY ||
    env.SUPABASE_ANON_KEY ||
    ''
  ).trim();
  const production = env.NODE_ENV === 'production';
  const publicOriginValue = (env.PUBLIC_ORIGIN || '').trim();
  if (!username || username.length > 120) {
    throw new Error('Set ADMIN_USERNAME in the environment before starting the server.');
  }
  if (password.length < 16 || password.length > 1024) {
    throw new Error('ADMIN_PASSWORD must be between 16 and 1024 characters.');
  }
  if (!/^[a-f0-9]{64}$/i.test(encryptionKeyValue)) {
    throw new Error('DATA_ENCRYPTION_KEY must be a 32-byte hexadecimal key.');
  }
  if (!recaptchaSiteKey || recaptchaSiteKey.length > 200 ||
      !recaptchaSecretKey || recaptchaSecretKey.length > 200) {
    throw new Error('Set valid RECAPTCHA_SITE_KEY and RECAPTCHA_SECRET_KEY values in the environment.');
  }

  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be a valid TCP port.');
  }
  if (production && !publicOriginValue) {
    throw new Error('Set PUBLIC_ORIGIN to the website HTTPS origin before production deployment.');
  }
  let publicOrigin = null;
  if (publicOriginValue) {
    let parsedOrigin;
    try {
      parsedOrigin = new URL(publicOriginValue);
    } catch {
      throw new Error('PUBLIC_ORIGIN must be a valid origin, such as https://www.example.com.');
    }
    if (parsedOrigin.origin !== publicOriginValue.replace(/\/$/, '') ||
        (production && parsedOrigin.protocol !== 'https:')) {
      throw new Error('PUBLIC_ORIGIN must contain only the canonical origin and use HTTPS in production.');
    }
    publicOrigin = parsedOrigin.origin;
  }

  let trustProxy = env.TRUST_PROXY || '0';
  if (/^\d+$/.test(trustProxy)) {
    trustProxy = Number(trustProxy);
  } else {
    trustProxy = trustProxy.split(',').map(function (value) {
      return value.trim();
    }).filter(Boolean);
    if (!trustProxy.length) trustProxy = false;
  }

  return {
    host: env.HOST || '127.0.0.1',
    port: port,
    username: username,
    password: password,
    encryptionKey: Buffer.from(encryptionKeyValue, 'hex'),
    recaptchaSiteKey: recaptchaSiteKey,
    recaptchaSecretKey: recaptchaSecretKey,
    supabaseUrl: supabaseUrl,
    supabaseKey: supabaseKey,
    production: production,
    publicOrigin: publicOrigin,
    trustProxy: trustProxy,
    databasePath: path.resolve(env.DB_PATH || path.join(DATA_DIR, 'inquiries.sqlite'))
  };
}

function openDatabase(databasePath) {
  const directory = path.dirname(databasePath);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new Database(databasePath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS inquiries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      mobile_number TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'new',
      follow_up_notes TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT '',
      check_in TEXT NOT NULL,
      check_out TEXT NOT NULL,
      guests TEXT NOT NULL,
      room TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS inquiries_created_at_idx ON inquiries(created_at);
    CREATE TABLE IF NOT EXISTS admin_sessions (
      token_hash TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL
    ) STRICT;
  `);
  const inquiryColumns = db.prepare('PRAGMA table_info(inquiries)').all();
  if (!inquiryColumns.some(function (column) { return column.name === 'mobile_number'; })) {
    db.exec("ALTER TABLE inquiries ADD COLUMN mobile_number TEXT NOT NULL DEFAULT ''");
  }
  if (!inquiryColumns.some(function (column) { return column.name === 'status'; })) {
    db.exec("ALTER TABLE inquiries ADD COLUMN status TEXT NOT NULL DEFAULT 'new'");
  }
  if (!inquiryColumns.some(function (column) { return column.name === 'follow_up_notes'; })) {
    db.exec("ALTER TABLE inquiries ADD COLUMN follow_up_notes TEXT NOT NULL DEFAULT ''");
  }
  if (!inquiryColumns.some(function (column) { return column.name === 'updated_at'; })) {
    db.exec("ALTER TABLE inquiries ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''");
  }
  if (process.platform !== 'win32') {
    fs.chmodSync(directory, 0o700);
    fs.chmodSync(databasePath, 0o600);
  }
  return db;
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function boundedString(value, maximum) {
  return typeof value === 'string' && value.trim().length <= maximum
    ? value.trim()
    : null;
}

function validateInquiry(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Please provide a valid inquiry.' };
  }
  const name = boundedString(body.name, 120);
  const email = boundedString(body.email, 254);
  const mobileNumber = boundedString(body.mobileNumber, 25);
  const checkIn = boundedString(body.checkIn, 10);
  const checkOut = boundedString(body.checkOut, 10);
  const guests = boundedString(body.guests, 3);
  const room = boundedString(body.room, 80);
  const message = boundedString(body.message, 4000);
  const recaptchaToken = boundedString(body.recaptchaToken, 4096);

  if (!name || !email || !mobileNumber || !checkIn || !checkOut || !guests ||
      !room || !message || message === null) {
    return { error: 'Complete all required fields and keep the message within 4,000 characters.' };
  }
  const mobileDigits = mobileNumber.replace(/\D/g, '');
  if (!/^\+?[0-9\s().-]+$/.test(mobileNumber) ||
      mobileDigits.length < 7 || mobileDigits.length > 15) {
    return { error: 'Enter a valid mobile number.' };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { error: 'Enter a valid email address.' };
  }
  if (!validDate(checkIn) || !validDate(checkOut) || checkOut <= checkIn) {
    return { error: 'Choose valid dates and make sure check-out is after check-in.' };
  }
  if (!ALLOWED_GUESTS.has(guests) || !ALLOWED_ROOMS.has(room)) {
    return { error: 'Choose a valid guest count and room preference.' };
  }
  if (!recaptchaToken) return { error: 'Robot verification is required.' };

  return {
    inquiry: {
      name: name,
      email: email,
      mobileNumber: mobileNumber,
      checkIn: checkIn,
      checkOut: checkOut,
      guests: guests,
      room: room,
      message: message
    },
    recaptchaToken: recaptchaToken
  };
}

async function verifyRecaptcha(token, secret, remoteIp) {
  const body = new URLSearchParams({
    secret: secret,
    response: token
  });
  if (remoteIp) body.set('remoteip', remoteIp);
  const response = await fetch('https://www.google.com/recaptcha/api/siteverify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body
  });
  if (!response.ok) {
    throw new Error('Google reCAPTCHA verification returned HTTP ' + response.status + '.');
  }
  return response.json();
}

function encryptValue(value, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from('tph-inquiry:v1'));
  const encrypted = Buffer.concat([
    cipher.update(value, 'utf8'),
    cipher.final()
  ]);
  return [
    'v1',
    iv.toString('hex'),
    cipher.getAuthTag().toString('hex'),
    encrypted.toString('hex')
  ].join(':');
}

function decryptValue(value, key) {
  const [version, ivHex, tagHex, encryptedHex] = value.split(':');
  if (version !== 'v1' || !ivHex || !tagHex || encryptedHex === undefined) {
    throw new Error('Stored inquiry data has an unsupported format.');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAAD(Buffer.from('tph-inquiry:v1'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([
    decipher.update(Buffer.from(encryptedHex, 'hex')),
    decipher.final()
  ]).toString('utf8');
}

function escapeHtmlAttribute(value) {
  return value.replace(/[&"<>]/g, function (character) {
    return {
      '&': '&amp;',
      '"': '&quot;',
      '<': '&lt;',
      '>': '&gt;'
    }[character];
  });
}

function sendHtmlFile(res, filePath) {
  const nonce = res.locals.cspNonce;
  let html = fs.readFileSync(filePath, 'utf8');
  html = html.replace(/<script(?![^>]*\bsrc\s*=)([^>]*)>/gi, function (match, attributes) {
    return '<script nonce="' + escapeHtmlAttribute(nonce) + '"' + attributes + '>';
  });
  html = html.replace(/<style([^>]*)>/gi, function (match, attributes) {
    return '<style nonce="' + escapeHtmlAttribute(nonce) + '"' + attributes + '>';
  });
  res.set('Cache-Control', 'private, no-store');
  res.type('html').send(html);
}

function requestOriginMatches(req, config) {
  const origin = req.get('origin');
  if (!origin || !req.get('host')) return false;
  try {
    const expectedOrigin = config.publicOrigin || req.protocol + '://' + req.get('host');
    return new URL(origin).origin === expectedOrigin &&
      req.get('host') === new URL(expectedOrigin).host &&
      req.protocol + ':' === new URL(expectedOrigin).protocol;
  } catch {
    return false;
  }
}

function readSessionToken(req) {
  const cookieHeader = req.headers.cookie || '';
  for (const part of cookieHeader.split(';')) {
    const pair = part.trim();
    const separator = pair.indexOf('=');
    if (separator < 0 || pair.slice(0, separator) !== COOKIE_NAME) continue;
    const token = pair.slice(separator + 1);
    return /^[a-f0-9]{64}$/.test(token) ? token : null;
  }
  return null;
}

function createApp(options = {}) {
  const config = options.config || readConfig();
  const passwordSalt = crypto.randomBytes(16);
  const passwordHash = crypto.scryptSync(config.password, passwordSalt, 64);
  const usernameHash = crypto.createHash('sha256').update(config.username).digest();
  const db = openDatabase(options.databasePath || config.databasePath);
  const supabase = config.supabaseUrl && config.supabaseKey
    ? createClient(config.supabaseUrl, config.supabaseKey, {
        auth: { persistSession: false, autoRefreshToken: false }
      })
    : null;
  const app = express();
  if (config.trustProxy !== undefined) app.set('trust proxy', config.trustProxy);

  app.use(helmet({
    contentSecurityPolicy: false,
    hsts: config.production
      ? { maxAge: 31536000, includeSubDomains: true }
      : false
  }));
  if (config.publicOrigin) {
    const publicUrl = new URL(config.publicOrigin);
    app.use(function (req, res, next) {
      if (req.get('host') !== publicUrl.host || req.protocol + ':' !== publicUrl.protocol) {
        return res.status(421).json({ error: 'This host is not configured for the site.' });
      }
      next();
    });
  }
  app.use(function (req, res, next) {
    const nonce = crypto.randomBytes(18).toString('base64');
    res.locals.cspNonce = nonce;
    const directives = [
      "default-src 'self'",
      "script-src 'self' 'nonce-" + nonce + "'",
      "script-src-elem 'self' 'nonce-" + nonce + "' https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "img-src 'self' data: https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/",
      "font-src 'self' https://fonts.gstatic.com data:",
      "connect-src 'self' https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/",
      "frame-src https://www.google.com/recaptcha/ https://recaptcha.google.com/recaptcha/",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'"
    ];
    res.setHeader('Content-Security-Policy', directives.join('; '));
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
    );
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  });
  app.use(express.json({ limit: '16kb', strict: true }));
  app.use('/api', function (req, res, next) {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use('/api/admin', function (req, res, next) {
    res.set('X-Robots-Tag', 'noindex, nofollow');
    next();
  });

  app.get(Array.from(PUBLIC_PAGES.keys()), function (req, res) {
    const filename = PUBLIC_PAGES.get(req.path);
    sendHtmlFile(res, path.join(ROOT, filename));
  });
  app.get('/site-navigation.js', function (req, res) {
    res.sendFile(path.join(ROOT, 'site-navigation.js'));
  });
  app.get('/site-navigation.css', function (req, res) {
    res.sendFile(path.join(ROOT, 'site-navigation.css'));
  });
  app.get('/inquiry-client.js', function (req, res) {
    res.sendFile(path.join(ROOT, 'inquiry-client.js'));
  });
  app.use('/assets/images', express.static(path.join(ROOT, 'assets', 'images'), {
    dotfiles: 'deny',
    fallthrough: false,
    index: false,
    maxAge: '1y',
    immutable: true
  }));
  app.get('/admin', function (req, res) {
    res.set('X-Robots-Tag', 'noindex, nofollow');
    sendHtmlFile(res, path.join(ROOT, 'private', 'admin.html'));
  });
  app.get('/admin.js', function (req, res) {
    res.set('X-Robots-Tag', 'noindex, nofollow');
    res.sendFile(path.join(ROOT, 'private', 'admin.js'));
  });

  const apiRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 6,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many inquiries. Please try again later.' }
  });
  const loginRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 8,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many sign-in attempts. Please try again later.' }
  });
  const insertInquiry = db.prepare(`
    INSERT INTO inquiries (name, email, mobile_number, check_in, check_out, guests, room, message, created_at)
    VALUES (@name, @email, @mobileNumber, @checkIn, @checkOut, @guests, @room, @message, @createdAt)
  `);
  const updateInquiry = db.prepare(`
    UPDATE inquiries
    SET status = @status, follow_up_notes = @followUpNotes, updated_at = @updatedAt
    WHERE id = @id
  `);
  const findSession = db.prepare('SELECT expires_at FROM admin_sessions WHERE token_hash = ?');
  const saveSession = db.prepare('INSERT INTO admin_sessions (token_hash, expires_at) VALUES (?, ?)');

  app.get('/api/recaptcha-config', function (req, res) {
    return res.json({ siteKey: config.recaptchaSiteKey });
  });

  const verifySubmittedCaptcha = options.verifyRecaptcha || verifyRecaptcha;
  app.post('/api/inquiries', apiRateLimit, async function (req, res) {
    if (!requestOriginMatches(req, config)) {
      return res.status(403).json({ error: 'This request could not be verified.' });
    }
    const result = validateInquiry(req.body);
    if (result.error) return res.status(400).json({ error: result.error });

    let captchaResult;
    try {
      captchaResult = await verifySubmittedCaptcha(
        result.recaptchaToken,
        config.recaptchaSecretKey,
        req.ip
      );
    } catch (error) {
      console.error('reCAPTCHA verification failed:', error.message);
      return res.status(503).json({ error: 'Robot verification is temporarily unavailable. Please try again.' });
    }
    const expectedHostname = config.publicOrigin
      ? new URL(config.publicOrigin).hostname
      : req.hostname;
    if (!captchaResult || !captchaResult.success ||
        captchaResult.hostname !== expectedHostname ||
        captchaResult.action !== RECAPTCHA_ACTION ||
        typeof captchaResult.score !== 'number' ||
        captchaResult.score < RECAPTCHA_MINIMUM_SCORE) {
      return res.status(400).json({ error: 'Robot verification failed. Please try again.' });
    }

    const encryptedInquiry = Object.fromEntries(
      Object.entries(result.inquiry).map(function (entry) {
        return [entry[0], encryptValue(entry[1], config.encryptionKey)];
      })
    );
    insertInquiry.run({
      ...encryptedInquiry,
      createdAt: new Date().toISOString()
    });
    if (supabase) {
      const { error: supabaseError } = await supabase.from('inquiries').insert({
        name: encryptedInquiry.name,
        email: encryptedInquiry.email,
        mobile_number: encryptedInquiry.mobileNumber,
        check_in: encryptedInquiry.checkIn,
        check_out: encryptedInquiry.checkOut,
        guests: encryptedInquiry.guests,
        room: encryptedInquiry.room,
        message: encryptedInquiry.message,
        status: 'new',
        follow_up_notes: '',
        created_at: new Date().toISOString()
      });
      if (supabaseError) {
        console.error('Supabase inquiry insert failed:', supabaseError.message);
      }
    }
    return res.status(201).json({
      success: true,
      message: 'Your inquiry has been received. The resort team will be in touch.'
    });
  });

  app.post('/api/admin/login', loginRateLimit, async function (req, res, next) {
    if (!requestOriginMatches(req, config)) {
      return res.status(403).json({ error: 'This request could not be verified.' });
    }
    const username = typeof req.body?.username === 'string' ? req.body.username : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const submittedPasswordHash = await scrypt(password, passwordSalt, 64);
    const submittedUsernameHash = crypto.createHash('sha256').update(username).digest();
    const validUsername = crypto.timingSafeEqual(submittedUsernameHash, usernameHash);
    const validPassword = crypto.timingSafeEqual(submittedPasswordHash, passwordHash);
    if (!validUsername || !validPassword) {
      return res.status(401).json({ error: 'Invalid username or password.' });
    }

    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const now = Math.floor(Date.now() / 1000);
    db.prepare('DELETE FROM admin_sessions WHERE expires_at <= ?').run(now);
    saveSession.run(tokenHash, now + SESSION_TTL_SECONDS);
    const secure = config.production ? '; Secure' : '';
    res.setHeader('Set-Cookie',
      COOKIE_NAME + '=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' +
      SESSION_TTL_SECONDS + secure);
    return res.json({ success: true });
  });

  app.post('/api/admin/logout', function (req, res) {
    if (!requestOriginMatches(req, config)) {
      return res.status(403).json({ error: 'This request could not be verified.' });
    }
    const token = readSessionToken(req);
    if (token) {
      db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?')
        .run(crypto.createHash('sha256').update(token).digest('hex'));
    }
    const secure = config.production ? '; Secure' : '';
    res.setHeader('Set-Cookie',
      COOKIE_NAME + '=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0' + secure);
    return res.json({ success: true });
  });

  function requireAdmin(req, res, next) {
    const token = readSessionToken(req);
    if (!token) return res.status(401).json({ error: 'Sign in to access inquiries.' });
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const session = findSession.get(tokenHash);
    if (!session || session.expires_at <= Math.floor(Date.now() / 1000)) {
      if (session) db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(tokenHash);
      return res.status(401).json({ error: 'Sign in to access inquiries.' });
    }
    next();
  }

  app.get('/api/admin/session', requireAdmin, function (req, res) {
    res.json({ authenticated: true });
  });
  app.get('/api/admin/inquiries', requireAdmin, function (req, res) {
    const encryptedInquiries = db.prepare(`
      SELECT id, name, email, mobile_number, check_in, check_out, guests, room, message,
        status, follow_up_notes, created_at, updated_at
      FROM inquiries
      ORDER BY id DESC
      LIMIT 100
    `).all();
    res.set('Cache-Control', 'private, no-store');
    const inquiries = encryptedInquiries.map(function (inquiry) {
      return {
        id: inquiry.id,
        name: decryptValue(inquiry.name, config.encryptionKey),
        email: decryptValue(inquiry.email, config.encryptionKey),
        mobile_number: inquiry.mobile_number
          ? decryptValue(inquiry.mobile_number, config.encryptionKey)
          : '',
        check_in: decryptValue(inquiry.check_in, config.encryptionKey),
        check_out: decryptValue(inquiry.check_out, config.encryptionKey),
        guests: decryptValue(inquiry.guests, config.encryptionKey),
        room: decryptValue(inquiry.room, config.encryptionKey),
        message: decryptValue(inquiry.message, config.encryptionKey),
        status: inquiry.status,
        follow_up_notes: inquiry.follow_up_notes
          ? decryptValue(inquiry.follow_up_notes, config.encryptionKey)
          : '',
        created_at: inquiry.created_at,
        updated_at: inquiry.updated_at
      };
    });
    res.json({ inquiries: inquiries });
  });
  app.patch('/api/admin/inquiries/:id', requireAdmin, function (req, res) {
    if (!requestOriginMatches(req, config)) {
      return res.status(403).json({ error: 'This request could not be verified.' });
    }
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
      return res.status(400).json({ error: 'Choose a valid inquiry.' });
    }
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Provide valid CRM updates.' });
    }
    const status = boundedString(req.body.status, 20);
    const followUpNotes = boundedString(req.body.followUpNotes, 4000);
    if (!status || !ALLOWED_INQUIRY_STATUSES.has(status) || followUpNotes === null) {
      return res.status(400).json({ error: 'Choose a valid status and keep notes within 4,000 characters.' });
    }

    const updatedAt = new Date().toISOString();
    const result = updateInquiry.run({
      id: id,
      status: status,
      followUpNotes: encryptValue(followUpNotes, config.encryptionKey),
      updatedAt: updatedAt
    });
    if (!result.changes) return res.status(404).json({ error: 'Inquiry not found.' });
    return res.json({
      success: true,
      inquiry: { status: status, updated_at: updatedAt }
    });
  });

  app.use(function (req, res) {
    res.status(404).json({ error: 'Not found.' });
  });
  app.use(function (error, req, res, next) {
    if (res.headersSent) return next(error);
    if (error.type === 'entity.too.large') {
      return res.status(413).json({ error: 'The submitted request is too large.' });
    }
    if (error instanceof SyntaxError && Object.prototype.hasOwnProperty.call(error, 'body')) {
      return res.status(400).json({ error: 'Submit valid JSON data.' });
    }
    console.error('Request failed:', req.method, req.path, error.message);
    return res.status(500).json({ error: 'The request could not be completed.' });
  });

  return {
    app: app,
    close: function () {
      db.close();
    }
  };
}

if (require.main === module) {
  try {
    const config = readConfig();
    const service = createApp({ config: config });
    service.app.listen(config.port, config.host, function () {
      console.log('The Private House site is listening on http://' + config.host + ':' + config.port);
    });
  } catch (error) {
    console.error('Server startup failed:', error.message);
    process.exitCode = 1;
  }
}

module.exports = {
  createApp: createApp,
  readConfig: readConfig,
  validateInquiry: validateInquiry
};

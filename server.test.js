'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const Database = require('better-sqlite3');
const { createApp, readConfig, validateInquiry } = require('./server');

const validInquiry = {
  name: 'Test Guest',
  email: 'guest@example.com',
  mobileNumber: '+639171234567',
  checkIn: '2027-01-10',
  checkOut: '2027-01-12',
  guests: '2',
  room: 'Cabana Room (4 pax)',
  message: 'Please confirm availability.',
  recaptchaToken: 'test-captcha-token'
};

test('validates required fields, dates, and enumerated choices', function () {
  assert.equal(validateInquiry(validInquiry).inquiry.email, 'guest@example.com');
  assert.equal(validateInquiry(validInquiry).inquiry.mobileNumber, '+639171234567');
  assert.match(validateInquiry({ ...validInquiry, checkOut: '2027-01-10' }).error, /valid dates/);
  assert.match(validateInquiry({ ...validInquiry, room: 'Unknown room' }).error, /valid guest count/);
  assert.match(validateInquiry({ ...validInquiry, email: 'not-an-email' }).error, /valid email/);
  assert.match(validateInquiry({ ...validInquiry, mobileNumber: 'call me' }).error, /mobile number/);
  assert.match(validateInquiry({ ...validInquiry, message: '' }).error, /required fields/);
  assert.match(validateInquiry({ ...validInquiry, recaptchaToken: '' }).error, /verification is required/);
});

test('requires a canonical HTTPS origin for production', function () {
  const credentials = {
    NODE_ENV: 'production',
    ADMIN_USERNAME: 'test-admin',
    ADMIN_PASSWORD: 'a-test-password-that-is-long-enough',
    DATA_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    RECAPTCHA_SITE_KEY: 'test-site-key',
    RECAPTCHA_SECRET_KEY: 'test-secret-key'
  };
  assert.throws(function () {
    readConfig(credentials);
  }, /PUBLIC_ORIGIN/);
  assert.throws(function () {
    readConfig({ ...credentials, PUBLIC_ORIGIN: 'http://example.com' });
  }, /HTTPS/);
  assert.equal(
    readConfig({ ...credentials, PUBLIC_ORIGIN: 'https://example.com' }).publicOrigin,
    'https://example.com'
  );
});

test('migrates existing inquiry databases to include a mobile number', function () {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tph-inquiry-migration-'));
  const databasePath = path.join(temporaryDirectory, 'inquiries.sqlite');
  const legacyDatabase = new Database(databasePath);
  legacyDatabase.exec(`
    CREATE TABLE inquiries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      check_in TEXT NOT NULL,
      check_out TEXT NOT NULL,
      guests TEXT NOT NULL,
      room TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
  `);
  legacyDatabase.close();

  const service = createApp({
    config: {
      username: 'test-admin',
      password: 'a-test-password-that-is-long-enough',
      encryptionKey: Buffer.from('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', 'hex'),
      recaptchaSiteKey: 'test-site-key',
      recaptchaSecretKey: 'test-secret-key',
      production: false,
      trustProxy: 0
    },
    databasePath: databasePath
  });
  service.close();

  const migratedDatabase = new Database(databasePath, { readonly: true });
  const columns = migratedDatabase.prepare('PRAGMA table_info(inquiries)').all();
  for (const columnName of ['mobile_number', 'status', 'follow_up_notes', 'updated_at']) {
    assert.ok(columns.some(function (column) { return column.name === columnName; }));
  }
  migratedDatabase.close();
  fs.rmSync(temporaryDirectory, { recursive: true, force: true });
});

test('stores inquiries and only returns them to an authenticated admin', async function (context) {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tph-inquiry-test-'));
  let captchaIsValid = false;
  let captchaAction = 'inquiry_submit';
  let captchaScore = 0.9;
  const service = createApp({
    config: {
      username: 'test-admin',
      password: 'a-test-password-that-is-long-enough',
      encryptionKey: Buffer.from('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', 'hex'),
      recaptchaSiteKey: 'test-site-key',
      recaptchaSecretKey: 'test-secret-key',
      production: false,
      trustProxy: 0
    },
    databasePath: path.join(temporaryDirectory, 'inquiries.sqlite'),
    verifyRecaptcha: async function () {
      return {
        success: captchaIsValid,
        hostname: captchaIsValid ? '127.0.0.1' : 'wrong.example',
        action: captchaAction,
        score: captchaScore
      };
    }
  });
  const server = service.app.listen(0, '127.0.0.1');
  await new Promise(function (resolve) {
    server.once('listening', resolve);
  });
  context.after(async function () {
    await new Promise(function (resolve, reject) {
      server.close(function (error) {
        if (error) reject(error);
        else resolve();
      });
    });
    service.close();
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  const address = server.address();
  const baseUrl = 'http://127.0.0.1:' + address.port;
  const origin = baseUrl;
  const captchaConfig = await fetch(baseUrl + '/api/recaptcha-config');
  assert.equal((await captchaConfig.json()).siteKey, 'test-site-key');
  for (const page of ['/blog.html', '/blog-top-resorts-batangas-2027.html']) {
    const response = await fetch(baseUrl + page);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/html/);
  }
  const protectedPage = await fetch(baseUrl + '/contact-us.html');
  assert.equal(protectedPage.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(protectedPage.headers.get('x-frame-options'), 'DENY');
  assert.equal(
    protectedPage.headers.get('permissions-policy'),
    'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
  );
  assert.match(protectedPage.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  const thankYouPage = await fetch(baseUrl + '/thank-you.html');
  assert.equal(thankYouPage.status, 200);
  assert.match(await thankYouPage.text(), /Thank you!/);

  const unauthorized = await fetch(baseUrl + '/api/admin/inquiries');
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.headers.get('x-robots-tag'), 'noindex, nofollow');
  const unauthorizedUpdate = await fetch(baseUrl + '/api/admin/inquiries/1', {
    method: 'PATCH',
    headers: {
      Origin: origin,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ status: 'confirmed', followUpNotes: 'Confirmed' })
  });
  assert.equal(unauthorizedUpdate.status, 401);
  const privateDatabase = await fetch(baseUrl + '/data/inquiries.sqlite');
  assert.equal(privateDatabase.status, 404);
  for (const privatePath of ['/.env', '/server.js', '/package.json', '/private/admin.html']) {
    const response = await fetch(baseUrl + privatePath);
    assert.equal(response.status, 404, privatePath + ' must not be served');
  }

  const invalidOrigin = await fetch(baseUrl + '/api/inquiries', {
    method: 'POST',
    headers: {
      Origin: 'https://not-the-site.example',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(validInquiry)
  });
  assert.equal(invalidOrigin.status, 403);

  const rejectedCaptcha = await fetch(baseUrl + '/api/inquiries', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(validInquiry)
  });
  assert.equal(rejectedCaptcha.status, 400);
  captchaIsValid = true;
  captchaAction = 'unexpected_action';
  const rejectedAction = await fetch(baseUrl + '/api/inquiries', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(validInquiry)
  });
  assert.equal(rejectedAction.status, 400);
  captchaAction = 'inquiry_submit';
  captchaScore = 0.4;
  const rejectedScore = await fetch(baseUrl + '/api/inquiries', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(validInquiry)
  });
  assert.equal(rejectedScore.status, 400);
  captchaScore = 0.9;
  const submission = await fetch(baseUrl + '/api/inquiries', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(validInquiry)
  });
  assert.equal(submission.status, 201);
  const storedDatabase = new Database(path.join(temporaryDirectory, 'inquiries.sqlite'), { readonly: true });
  const storedInquiry = storedDatabase.prepare('SELECT email, mobile_number, message FROM inquiries LIMIT 1').get();
  assert.equal(storedDatabase.prepare('SELECT COUNT(*) AS count FROM inquiries').get().count, 1);
  assert.notEqual(storedInquiry.email, validInquiry.email);
  assert.notEqual(storedInquiry.mobile_number, validInquiry.mobileNumber);
  assert.notEqual(storedInquiry.message, validInquiry.message);
  storedDatabase.close();

  const failedLogin = await fetch(baseUrl + '/api/admin/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'test-admin', password: 'wrong-password' })
  });
  assert.equal(failedLogin.status, 401);

  const login = await fetch(baseUrl + '/api/admin/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'test-admin',
      password: 'a-test-password-that-is-long-enough'
    })
  });
  assert.equal(login.status, 200);
  const sessionCookie = login.headers.get('set-cookie').split(';')[0];

  const invalidCrmUpdate = await fetch(baseUrl + '/api/admin/inquiries/1', {
    method: 'PATCH',
    headers: {
      Origin: origin,
      Cookie: sessionCookie,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ status: 'unknown', followUpNotes: 'Not valid' })
  });
  assert.equal(invalidCrmUpdate.status, 400);
  const crmNotes = 'Called guest; awaiting final date confirmation.';
  const crmUpdate = await fetch(baseUrl + '/api/admin/inquiries/1', {
    method: 'PATCH',
    headers: {
      Origin: origin,
      Cookie: sessionCookie,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ status: 'contacted', followUpNotes: crmNotes })
  });
  assert.equal(crmUpdate.status, 200);
  assert.equal((await crmUpdate.json()).inquiry.status, 'contacted');

  const updatedDatabase = new Database(path.join(temporaryDirectory, 'inquiries.sqlite'), { readonly: true });
  const storedCrmData = updatedDatabase.prepare(
    'SELECT status, follow_up_notes, updated_at FROM inquiries WHERE id = 1'
  ).get();
  assert.equal(storedCrmData.status, 'contacted');
  assert.notEqual(storedCrmData.follow_up_notes, crmNotes);
  assert.ok(storedCrmData.updated_at);
  updatedDatabase.close();

  const inbox = await fetch(baseUrl + '/api/admin/inquiries', {
    headers: { Cookie: sessionCookie }
  });
  assert.equal(inbox.status, 200);
  const result = await inbox.json();
  assert.equal(result.inquiries.length, 1);
  assert.equal(result.inquiries[0].email, validInquiry.email);
  assert.equal(result.inquiries[0].mobile_number, validInquiry.mobileNumber);
  assert.equal(result.inquiries[0].status, 'contacted');
  assert.equal(result.inquiries[0].follow_up_notes, crmNotes);

  const logout = await fetch(baseUrl + '/api/admin/logout', {
    method: 'POST',
    headers: { Origin: origin, Cookie: sessionCookie }
  });
  assert.equal(logout.status, 200);
  const afterLogout = await fetch(baseUrl + '/api/admin/inquiries', {
    headers: { Cookie: sessionCookie }
  });
  assert.equal(afterLogout.status, 401);
});

# The Private House Resort website

## Run locally

Requires Node.js 20.6 or newer.

1. Copy `.env.example` to `.env`.
2. Set a unique admin username, a strong password of at least 16 characters, and a 32-byte hexadecimal `DATA_ENCRYPTION_KEY` in `.env`. Generate the key with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`.
3. Register a Google reCAPTCHA v3 key for the site's hostname and set its site key as `RECAPTCHA_SITE_KEY` and secret key as `RECAPTCHA_SECRET_KEY`. Both keys are required for the website to start; the secret stays server-side.
4. Install dependencies with `npm install`.
5. Start the website with `npm start`.
6. Open `http://127.0.0.1:3000/`. Admin sign-in is at `/admin`.

The inquiry database is created under `data/` and is not served as a website file. All submitted contact details, including the mobile number, and internal follow-up notes are encrypted with AES-256-GCM before being written to SQLite and decrypted only for an authenticated admin. Existing databases are migrated automatically to add the mobile number, status, follow-up notes, and update timestamp fields. Keep `.env`, `data/`, and backups private; never commit them. Back up the encryption key securely alongside database backups—losing it makes existing inquiries unreadable.

## Production security

- Deploy behind HTTPS. Set `NODE_ENV=production` so admin session cookies are marked `Secure`.
- Set `PUBLIC_ORIGIN` to the canonical HTTPS origin (for example `https://www.example.com`); production startup rejects missing or non-HTTPS origins and requests for other hosts.
- Keep the Node server bound to localhost behind a TLS reverse proxy. If the proxy is trusted, set `TRUST_PROXY` to its exact hop count or trusted proxy list. Do not trust arbitrary forwarded headers.
- Browser-delivered HTML, CSS, and JavaScript are necessarily visible to visitors; never put secrets in client-side code. The server serves only approved public pages and assets, not its source, environment file, package manifest, private admin HTML, or database files.
- Set admin credentials and the encryption key through the host's secret manager or a private environment file, not source control. Use a unique long password and restrict `/admin` access to authorized administrators.
- Back up the SQLite database to encrypted storage with access controls. The application does not expose a public endpoint for reading inquiries.
- The server uses a restrictive content security policy, standard Helmet headers, a Permissions Policy, and noindex headers for admin endpoints.
- The public inquiry endpoint has server-side validation, same-origin checks, request-size limits, rate limiting, and server-verified reCAPTCHA v3 tokens with a `0.5` minimum score and an action check. Admin reads require an authenticated, expiring, HttpOnly, SameSite session.

Submissions are stored for the resort team to review in the password-protected booking CRM at `/admin`. Staff can filter requests by status and record follow-up notes. They are not emailed automatically. Successful submissions redirect to `/thank-you.html`.

## Verification

Run `npm test` to test inquiry validation, CAPTCHA verification, saving submissions, CRM updates, and admin-only access.

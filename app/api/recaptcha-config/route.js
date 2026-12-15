export async function GET() {
  const siteKey = process.env.RECAPTCHA_SITE_KEY || '';
  return Response.json({ siteKey });
}

import { createClient } from '@supabase/supabase-js';

const ALLOWED_GUESTS = new Set(['1', '2', '3', '4', '5+']);
const ALLOWED_ROOMS = new Set([
  'Cabana Room (4 pax)',
  'Double Bed Room (2–4 pax)',
  'Family Room (5 pax)',
  'Not sure yet'
]);

function cleanString(value, maximum) {
  return typeof value === 'string' && value.trim().length <= maximum
    ? value.trim()
    : null;
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function validate(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Please provide a valid inquiry.' };
  }

  const inquiry = {
    name: cleanString(body.name, 120),
    email: cleanString(body.email, 254),
    mobile_number: cleanString(body.mobileNumber, 25),
    check_in: cleanString(body.checkIn, 10),
    check_out: cleanString(body.checkOut, 10),
    guests: cleanString(body.guests, 3),
    room: cleanString(body.room, 80),
    message: cleanString(body.message, 4000)
  };

  if (Object.values(inquiry).some((value) => !value)) {
    return { error: 'Complete all required fields and keep the message within 4,000 characters.' };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inquiry.email)) {
    return { error: 'Enter a valid email address.' };
  }
  const mobileDigits = inquiry.mobile_number.replace(/\D/g, '');
  if (!/^\+?[0-9\s().-]+$/.test(inquiry.mobile_number) ||
      mobileDigits.length < 7 || mobileDigits.length > 15) {
    return { error: 'Enter a valid mobile number.' };
  }
  if (!validDate(inquiry.check_in) || !validDate(inquiry.check_out) ||
      inquiry.check_out <= inquiry.check_in) {
    return { error: 'Choose valid dates and make sure check-out is after check-in.' };
  }
  if (!ALLOWED_GUESTS.has(inquiry.guests) || !ALLOWED_ROOMS.has(inquiry.room)) {
    return { error: 'Choose a valid guest count and room preference.' };
  }

  return { inquiry };
}

async function verifyCaptcha(token) {
  const secret = process.env.RECAPTCHA_SECRET_KEY;
  if (!secret) return true;
  if (!token) return false;

  const response = await fetch('https://www.google.com/recaptcha/api/siteverify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ secret, response: token })
  });
  if (!response.ok) return false;
  const result = await response.json();
  return result.success && result.action === 'inquiry_submit' &&
    typeof result.score === 'number' && result.score >= 0.5;
}

export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Please provide a valid inquiry.' }, { status: 400 });
  }

  const result = validate(body);
  if (result.error) return Response.json({ error: result.error }, { status: 400 });

  if (!await verifyCaptcha(body.recaptchaToken)) {
    return Response.json({ error: 'Robot verification failed. Please try again.' }, { status: 400 });
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) {
    return Response.json({ error: 'The reservation service is not configured.' }, { status: 503 });
  }

  const supabase = createClient(url, key);
  const { name, email, mobile_number, check_in, check_out, guests, room, message } = result.inquiry;
  const { error } = await supabase.from('Leads-tph').insert({
    full_name: name,
    email,
    mobile_number,
    check_in,
    check_out,
    guest: parseInt(guests, 10), // "5+" -> 5 (numeric column)
    room,
    'How can we help': message
  });
  if (error) {
    console.error('Supabase inquiry insert failed:', error.message);
    return Response.json({ error: 'Your inquiry could not be submitted.' }, { status: 500 });
  }

  return Response.json({
    success: true,
    message: 'Your inquiry has been received. The resort team will be in touch.'
  }, { status: 201 });
}

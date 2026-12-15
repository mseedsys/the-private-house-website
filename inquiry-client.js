'use strict';

(function () {
  // Public values: the publishable key is designed to be exposed in the browser.
  // Access is restricted by Row Level Security on the Leads-tph table.
  const SUPABASE_URL = 'https://rladtbfovgzmkssurymc.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_6hC8p9HI_wsz266wAvc9MA_BAdF36QU';


  function value(form, longName, shortName) {
    const field = form.elements.namedItem(longName) ||
      form.elements.namedItem(shortName);
    return field ? field.value.trim() : '';
  }

  function showStatus(form, message, isError) {
    const status = form.querySelector('[role="status"]');
    if (!status) return;
    status.textContent = message;
    status.style.display = message ? 'block' : 'none';
    status.dataset.state = isError ? 'error' : 'success';
  }

  async function submitInquiry(form) {
    if (!form.reportValidity()) return;

    const payload = {
      name: value(form, 'name', 'n'),
      email: value(form, 'email', 'e'),
      mobileNumber: value(form, 'mobileNumber', 'p'),
      checkIn: value(form, 'check-in', 'a'),
      checkOut: value(form, 'check-out', 'd'),
      guests: value(form, 'guests', 'g'),
      room: value(form, 'room', 'r'),
      message: value(form, 'message', 'm')
    };
    if (!payload.name || !payload.email || !payload.mobileNumber || !payload.checkIn ||
        !payload.checkOut || !payload.guests || !payload.room || !payload.message) {
      showStatus(form, 'Complete the required fields before submitting.', true);
      return;
    }
    if (payload.checkOut <= payload.checkIn) {
      showStatus(form, 'Check-out must be later than check-in.', true);
      const checkOut = form.elements.namedItem('check-out') ||
        form.elements.namedItem('d');
      if (checkOut) checkOut.focus();
      return;
    }

    const button = form.querySelector('[type="submit"]');
    if (button) button.disabled = true;
    showStatus(form, 'Sending your inquiry…', false);
    try {
      const response = await fetch(SUPABASE_URL + '/rest/v1/Leads-tph', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: SUPABASE_KEY,
          Authorization: 'Bearer ' + SUPABASE_KEY,
          Prefer: 'return=minimal'
        },
        body: JSON.stringify({
          full_name: payload.name,
          email: payload.email,
          mobile_number: payload.mobileNumber,
          check_in: payload.checkIn,
          check_out: payload.checkOut,
          guest: parseInt(payload.guests, 10), // "5+" -> 5
          room: payload.room,
          'How can we help': payload.message
        })
      });
      if (!response.ok) {
        showStatus(form, 'Your inquiry could not be submitted. Please try again.', true);
        return;
      }
      window.location.assign('thank-you.html');
    } catch (error) {
      showStatus(form, 'Unable to reach the reservations service. Please try again.', true);
    } finally {
      if (button) button.disabled = false;
    }
  }

  document.addEventListener('submit', function (event) {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) ||
        !form.matches('#f, #inqf, #contact-form')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    submitInquiry(form);
  }, true);

})();

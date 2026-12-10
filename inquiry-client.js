'use strict';

(function () {
  let captchaSiteKey = null;

  function value(form, longName, shortName) {
    const field = form.elements.namedItem(longName) ||
      form.elements.namedItem(shortName);
    return field ? field.value.trim() : '';
  }

  function showStatus(form, message, isError) {
    const status = form.querySelector('[role="status"]');
    if (!status) return;
    status.textContent = message;
    status.dataset.state = isError ? 'error' : 'success';
  }

  async function setupCaptcha(form) {
    try {
      const response = await fetch('/api/recaptcha-config', {
        credentials: 'same-origin'
      });
      const config = await response.json();
      if (!response.ok || !config.siteKey) {
        throw new Error(config.error || 'The verification service is not configured.');
      }

      await new Promise(function (resolve, reject) {
        const script = document.createElement('script');
        script.src = 'https://www.google.com/recaptcha/api.js?render=' +
          encodeURIComponent(config.siteKey);
        script.async = true;
        script.defer = true;
        script.onload = resolve;
        script.onerror = reject;
        document.head.appendChild(script);
      });

      await new Promise(function (resolve) {
        window.grecaptcha.ready(resolve);
      });
      captchaSiteKey = config.siteKey;
    } catch (error) {
      showStatus(form, 'Robot verification could not be loaded. Please refresh and try again.', true);
    }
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
      if (!captchaSiteKey || !window.grecaptcha) {
        showStatus(form, 'Robot verification is not ready. Please refresh and try again.', true);
        return;
      }
      payload.recaptchaToken = await window.grecaptcha.execute(captchaSiteKey, {
        action: 'inquiry_submit'
      });
      if (!payload.recaptchaToken) {
        showStatus(form, 'Robot verification could not be completed. Please try again.', true);
        return;
      }
      const response = await fetch('/api/inquiries', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const result = await response.json();
      if (!response.ok) {
        showStatus(form, result.error || 'Your inquiry could not be submitted.', true);
        return;
      }
      window.location.assign('/thank-you.html');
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

  const inquiryForm = document.querySelector('#f, #inqf, #contact-form');
  if (inquiryForm) setupCaptcha(inquiryForm);
})();

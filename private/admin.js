'use strict';

(function () {
  const loginPanel = document.getElementById('login-panel');
  const inboxPanel = document.getElementById('inbox-panel');
  const loginForm = document.getElementById('login-form');
  const loginStatus = document.getElementById('login-status');
  const inboxStatus = document.getElementById('inbox-status');
  const entries = document.getElementById('inquiries');
  const logout = document.getElementById('logout');
  const statusFilter = document.getElementById('status-filter');
  const inquiryStatuses = [
    { value: 'new', label: 'New' },
    { value: 'contacted', label: 'Contacted' },
    { value: 'confirmed', label: 'Confirmed' },
    { value: 'declined', label: 'Declined' },
    { value: 'cancelled', label: 'Cancelled' }
  ];
  let inquiries = [];

  async function request(url, options) {
    const response = await fetch(url, {
      credentials: 'same-origin',
      headers: options && options.body ? { 'Content-Type': 'application/json' } : {},
      ...options
    });
    const data = await response.json();
    return { response: response, data: data };
  }

  function showInbox(show) {
    loginPanel.classList.toggle('hidden', show);
    inboxPanel.classList.toggle('hidden', !show);
    logout.classList.toggle('hidden', !show);
  }

  function appendDetail(article, label, value) {
    const paragraph = document.createElement('p');
    const strong = document.createElement('strong');
    strong.textContent = label + ': ';
    paragraph.append(strong, document.createTextNode(value || '—'));
    article.appendChild(paragraph);
  }

  function makeLabeledControl(labelText, control) {
    const label = document.createElement('label');
    label.append(document.createTextNode(labelText), control);
    return label;
  }

  function renderInquiries() {
    entries.replaceChildren();
    if (!inquiries.length) {
      inboxStatus.textContent = 'No booking requests have been received yet.';
      return;
    }

    const selectedStatus = statusFilter.value;
    const visibleInquiries = selectedStatus === 'all'
      ? inquiries
      : inquiries.filter(function (inquiry) {
        return inquiry.status === selectedStatus;
      });
    inboxStatus.textContent = 'Showing ' + visibleInquiries.length + ' of ' +
      inquiries.length + ' booking requests.';
    if (!visibleInquiries.length) {
      entries.textContent = 'No requests match this status.';
      return;
    }

    visibleInquiries.forEach(function (inquiry) {
      const article = document.createElement('article');
      article.className = 'entry';
      const heading = document.createElement('h3');
      heading.textContent = '#' + inquiry.id + ' · ' + inquiry.name;
      article.appendChild(heading);
      appendDetail(article, 'Received', new Date(inquiry.created_at).toLocaleString());
      appendDetail(article, 'Email', inquiry.email);
      appendDetail(article, 'Mobile number', inquiry.mobile_number);
      appendDetail(article, 'Dates', inquiry.check_in + ' to ' + inquiry.check_out);
      appendDetail(article, 'Guests', inquiry.guests);
      appendDetail(article, 'Room', inquiry.room);
      appendDetail(article, 'Message', inquiry.message);

      const controls = document.createElement('div');
      controls.className = 'entry-controls';
      const status = document.createElement('select');
      status.id = 'status-' + inquiry.id;
      inquiryStatuses.forEach(function (option) {
        const element = document.createElement('option');
        element.value = option.value;
        element.textContent = option.label;
        element.selected = inquiry.status === option.value;
        status.appendChild(element);
      });
      controls.appendChild(makeLabeledControl('Status', status));

      const notes = document.createElement('textarea');
      notes.id = 'notes-' + inquiry.id;
      notes.maxLength = 4000;
      notes.value = inquiry.follow_up_notes || '';
      controls.appendChild(makeLabeledControl('Follow-up notes', notes));

      const save = document.createElement('button');
      save.type = 'button';
      save.textContent = 'Save updates';
      controls.appendChild(save);
      const saveStatus = document.createElement('p');
      saveStatus.className = 'save-status';
      saveStatus.setAttribute('role', 'status');
      saveStatus.setAttribute('aria-live', 'polite');
      controls.appendChild(saveStatus);
      save.addEventListener('click', async function () {
        save.disabled = true;
        saveStatus.textContent = 'Saving…';
        try {
          const result = await request('/api/admin/inquiries/' + inquiry.id, {
            method: 'PATCH',
            body: JSON.stringify({
              status: status.value,
              followUpNotes: notes.value
            })
          });
          if (!result.response.ok) {
            saveStatus.textContent = result.data.error || 'Could not save updates.';
            return;
          }
          inquiry.status = result.data.inquiry.status;
          inquiry.follow_up_notes = notes.value;
          inquiry.updated_at = result.data.inquiry.updated_at;
          saveStatus.textContent = 'Updates saved.';
        } catch (error) {
          saveStatus.textContent = 'Unable to save updates. Please try again.';
        } finally {
          save.disabled = false;
        }
      });

      article.appendChild(controls);
      entries.appendChild(article);
    });
  }

  async function loadInquiries() {
    const result = await request('/api/admin/inquiries');
    if (result.response.status === 401) {
      showInbox(false);
      return;
    }
    if (!result.response.ok) {
      inboxStatus.textContent = result.data.error || 'Could not load inquiries.';
      return;
    }

    inquiries = result.data.inquiries;
    renderInquiries();
    showInbox(true);
  }

  statusFilter.addEventListener('change', renderInquiries);

  loginForm.addEventListener('submit', async function (event) {
    event.preventDefault();
    loginStatus.textContent = '';
    const button = loginForm.querySelector('[type="submit"]');
    button.disabled = true;
    try {
      const result = await request('/api/admin/login', {
        method: 'POST',
        body: JSON.stringify({
          username: loginForm.elements.username.value,
          password: loginForm.elements.password.value
        })
      });
      if (!result.response.ok) {
        loginStatus.textContent = result.data.error || 'Sign in failed.';
        return;
      }
      loginForm.reset();
      await loadInquiries();
    } catch (error) {
      loginStatus.textContent = 'Unable to reach the admin service. Please try again.';
    } finally {
      button.disabled = false;
    }
  });

  logout.addEventListener('click', async function () {
    try {
      await request('/api/admin/logout', { method: 'POST', body: '{}' });
      showInbox(false);
      loginStatus.textContent = 'You have signed out.';
    } catch (error) {
      inboxStatus.textContent = 'Unable to sign out. Please try again.';
    }
  });

  request('/api/admin/session')
    .then(function (result) {
      if (result.response.ok) return loadInquiries();
      showInbox(false);
      return undefined;
    })
    .catch(function () {
      showInbox(false);
      loginStatus.textContent = 'Unable to reach the admin service. Please try again.';
    });
})();

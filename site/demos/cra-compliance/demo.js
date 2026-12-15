// Page script for the CRA Security Tracker demo. No network calls and no
// browser storage: everything lives in memory and a reload clears it.
// Kept out of index.html so the page can run under a CSP with script-src 'self'.
(function () {
  const D = window.DEMO_DATA;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (id) => document.getElementById(id);
  const REQ_N = D.requirements.length;

  // ---- Step 2: build Part B (constant strings from data.js only) ----
  $('evidence-fields').innerHTML = D.requirements.map((r) => `
    <div class="field">
      <label for="${esc(r.field)}">Link to evidence for <span class="cite">${esc(r.citation)}</span>:<br>${esc(r.labelNote)} (optional)</label>
      <span class="help" id="${esc(r.field)}-help">${esc(r.linkHelp)} Example: ${esc(r.example)}</span>
      <input type="url" id="${esc(r.field)}" inputmode="url" autocomplete="off" spellcheck="false" aria-describedby="${esc(r.field)}-help">
    </div>`).join('');

  const form = $('setup');
  form.addEventListener('submit', (e) => e.preventDefault());
  form.reset(); // a reload always starts from an empty form (some browsers restore typed values)
  document.querySelectorAll('#setup input').forEach((i) => { i.dataset.describedby = i.getAttribute('aria-describedby') || ''; });

  // ---- Step 2, Part C: drill input ----
  const aware = $('aware');
  const start2 = $('start2');
  const toInput = (d) => d.toISOString().slice(0, 16);           // YYYY-MM-DDTHH:MM in UTC
  const fromInput = (v) => (v ? new Date(v + ':00Z') : null);     // read the field as UTC
  const hoursAgo = (h) => new Date(Math.floor((Date.now() - h * 3600e3) / 60e3) * 60e3);
  aware.value = toInput(hoursAgo(3));

  function syncType() {
    const vuln = document.querySelector('input[name=etype]:checked').value === 'vuln';
    $('start2-label').textContent = vuln
      ? 'Fix or mitigation available (UTC) (optional)' : 'Notification filed (UTC) (optional)';
    $('start2-help').textContent = vuln
      ? 'Leave empty if there isn’t one yet. The final-report clock starts only once this is recorded.'
      : 'Leave empty if you haven’t filed it yet. The final-report clock starts only once this is recorded.';
  }
  document.querySelectorAll('input[name=etype]').forEach((i) => i.addEventListener('change', () => { start2.value = ''; syncType(); }));
  syncType();

  // ---- Deadline rules (mirror apps/art14/deadlines.py) ----
  const H = 3600e3;
  function addOneMonth(d) { // calendar month in UTC, clamped to the last day of that month
    const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1;
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return new Date(Date.UTC(y, m, Math.min(d.getUTCDate(), last), d.getUTCHours(), d.getUTCMinutes()));
  }
  const fmtUTC = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const fmtLocal = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'local';
  document.getElementById('tzname').textContent = tz;

  // C2 echo line and the advisory ">24h ago" note (E4: shown live, never blocks).
  function updateEcho() {
    const d = fromInput(aware.value);
    const ok = d && !isNaN(d);
    $('aware-echo').textContent = ok ? `That is ${fmtLocal.format(d)} in your time zone (${tz}).` : '';
    $('aware-note').textContent = ok && d.getTime() < Date.now() - 24 * H
      ? 'The early warning deadline for this time has already passed. The drill will show it as overdue.' : '';
  }
  aware.addEventListener('input', updateEcho);
  aware.addEventListener('change', updateEcho);
  updateEcho();

  // ---- Step 2: validation (runs only on Next) ----
  const chars = (s) => Array.from(s).length;
  function linkOk(v) {
    if (/\s/.test(v) || chars(v) > 500) return false;
    try { const u = new URL(v); return u.protocol === 'https:' || u.protocol === 'http:'; } catch (e) { return false; }
  }
  const LINK_ERR = 'Enter a full web address starting with https://, or leave this field empty.';

  function readForm() {
    const v = (id) => $(id).value.trim();
    const errors = [];
    const out = { company: v('company'), product: v('product'), version: v('version'), responder: v('responder'), links: {} };
    // Part A
    if (chars(out.company) > 80) errors.push(['company', 'Company name must be 80 characters or fewer.']);
    if (!out.product) errors.push(['product', 'Enter your product name.']);
    else if (chars(out.product) > 80) errors.push(['product', 'Product name must be 80 characters or fewer.']);
    if (!out.version) errors.push(['version', 'Enter the product version, for example 3.2.']);
    else if (chars(out.version) > 20) errors.push(['version', 'Version must be 20 characters or fewer.']);
    if (!out.responder) errors.push(['responder', 'Enter who watches the reporting clock. A name or a role is fine.']);
    else if (chars(out.responder) > 80) errors.push(['responder', 'This must be 80 characters or fewer.']);
    // Part B
    D.requirements.forEach((r) => {
      const link = v(r.field);
      if (link && !linkOk(link)) errors.push([r.field, LINK_ERR]);
      out.links[r.id] = link;
    });
    // Part C
    out.vuln = document.querySelector('input[name=etype]:checked').value === 'vuln';
    out.aware = fromInput(aware.value);
    out.start2 = fromInput(start2.value);
    const now = Date.now();
    if (!out.aware || isNaN(out.aware)) errors.push(['aware', 'Enter the awareness time to start the drill.']);
    else if (out.aware.getTime() > now + 60e3) errors.push(['aware', 'The awareness time can’t be in the future.']);
    if (out.start2 && !isNaN(out.start2)) {
      if (out.start2.getTime() > now) errors.push(['start2', 'Enter only a time that has already happened.']);
      else if (!out.vuln && out.aware && !isNaN(out.aware) && out.start2 < out.aware) errors.push(['start2', 'The notification can’t be filed before the awareness time.']);
    }
    return { out, errors };
  }

  const summary = $('error-summary');
  function clearErrors() {
    summary.hidden = true;
    summary.innerHTML = '';
    document.querySelectorAll('#setup .field-error').forEach((p) => p.remove());
    document.querySelectorAll('#setup .field.has-error').forEach((f) => f.classList.remove('has-error'));
    document.querySelectorAll('#setup input[aria-invalid]').forEach((i) => {
      i.removeAttribute('aria-invalid');
      i.setAttribute('aria-describedby', i.dataset.describedby);
    });
  }
  function showErrors(errors) {
    const n = errors.length;
    summary.innerHTML = `<h3>${n === 1 ? 'There is 1 problem with your answers' : `There are ${n} problems with your answers`}</h3>
      <ul>${errors.map(([id, msg]) => `<li><a href="#${esc(id)}" data-field="${esc(id)}">${esc(msg)}</a></li>`).join('')}</ul>`;
    summary.hidden = false;
    errors.forEach(([id, msg]) => {
      const input = $(id);
      const p = document.createElement('p');
      p.className = 'field-error';
      p.id = id + '-error';
      p.innerHTML = `<span class="visually-hidden">Error: </span>${esc(msg)}`;
      input.before(p);
      input.closest('.field').classList.add('has-error');
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', (p.id + ' ' + input.dataset.describedby).trim());
    });
    summary.focus();
    summary.scrollIntoView({ block: 'start', behavior: 'auto' });
  }
  summary.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-field]');
    if (!a) return;
    e.preventDefault();
    $(a.dataset.field).focus();
  });

  // ---- "Fill in sample values" ----
  $('fill-sample').addEventListener('click', () => {
    const S = D.sample;
    ['company', 'product', 'version', 'responder'].forEach((k) => { $(k).value = S[k]; });
    D.requirements.forEach((r) => { $(r.field).value = S.links[r.id] || ''; });
    aware.value = toInput(hoursAgo(S.awareHoursAgo));
    document.querySelector(`input[name=etype][value="${S.etype}"]`).checked = true;
    syncType();
    start2.value = '';
    clearErrors();
    const hint = document.querySelector('#demo .stepper-hint');
    if (hint) hint.textContent = '';
    updateEcho();
    const status = $('sample-status');
    status.textContent = '';
    setTimeout(() => { status.textContent = 'Sample values filled in. You can change any of them.'; }, 100);
  });

  // ---- Step 3: requirement status ----
  function nfr8(state) {
    const text = state.company
      ? `Status reflects information entered by ${esc(state.company)}. It is not a determination of compliance.`
      : 'Status reflects information you entered. It is not a determination of compliance.';
    document.querySelectorAll('.nfr8').forEach((p) => { p.innerHTML = text; });
  }
  function renderRequirements(state) {
    $('req-title').textContent = `${state.product} ${state.version}`;
    $('req-sub').innerHTML = (state.company ? `${esc(state.company)} · ` : '') + `Responder: ${esc(state.responder)}`;
    const attached = D.requirements.filter((r) => state.links[r.id]).length;
    const open = REQ_N - attached;
    $('req-summary').innerHTML = attached === 0
      ? `No evidence links entered. All ${REQ_N} requirements show as not started.`
      : `Evidence links entered for <strong>${attached} of ${REQ_N}</strong> requirements shown here.<br>`
        + `Breakdown: ${attached} evidence attached · ${open} not started.<br>`
        + 'This is a count of what you entered. It is not a score.'
        + (attached === REQ_N ? `<br>${REQ_N} of ${REQ_N} means a link was entered for each. It doesn’t mean the evidence was reviewed.` : '');
    $('req-rows').innerHTML = D.requirements.map((r) => {
      const link = state.links[r.id];
      const status = link
        ? '<span class="tag"><span aria-hidden="true">◆</span> evidence attached</span>'
        : '<span class="tag"><span aria-hidden="true">○</span> not started</span>';
      const shown = link ? esc(link.replace(/^https?:\/\//i, '')) : '<span aria-hidden="true">–</span><span class="visually-hidden">none</span>';
      return `<tr>
        <td><span class="cite">${esc(r.citation)}</span><br><span class="muted">${esc(r.note)}</span></td>
        <td data-label="Status">${status}</td>
        <td data-label="Evidence you linked" class="evidence">${shown}</td></tr>`;
    }).join('');
    nfr8(state);
  }

  // ---- Step 4: deadlines ----
  function countdown(due) {
    let ms = due - Date.now();
    const over = ms < 0; ms = Math.abs(ms);
    const d = Math.floor(ms / 864e5), h = Math.floor(ms % 864e5 / H), m = Math.floor(ms % H / 60e3);
    const s = (d ? d + ' d ' : '') + h + ' h ' + String(m).padStart(2, '0') + ' min';
    const plural = (k, w) => k + ' ' + w + (k === 1 ? '' : 's');
    const spoken = [d ? plural(d, 'day') : '', plural(h, 'hour'), plural(m, 'minute')].filter(Boolean).join(' ');
    return over ? ['Overdue by ' + s, 'bad', 'overdue by ' + spoken] : ['Due in ' + s, 'warn', 'due in ' + spoken];
  }

  let timer = null;
  function renderDeadlines(state) {
    const list = [
      { name: 'Early warning', due: new Date(state.aware.getTime() + 24 * H), basis: 'awareness + 24 hours' },
      { name: 'Notification', due: new Date(state.aware.getTime() + 72 * H), basis: 'awareness + 72 hours' },
    ];
    if (state.vuln) {
      list.push({ name: 'Final report', due: state.start2 ? new Date(state.start2.getTime() + 14 * 24 * H) : null,
        basis: 'fix or mitigation available + 14 days', pending: 'Starts once a fix or mitigation is recorded as available.' });
    } else {
      list.push({ name: 'Final report', due: state.start2 ? addOneMonth(state.start2) : null,
        basis: 'notification filed + 1 calendar month (clamped to month end, pending legal confirmation)', pending: 'Starts once you record when the notification was filed.' });
    }
    state.deadlines = list;
    const draw = () => {
      document.getElementById('deadlines').innerHTML = list.map((x) => {
        const extra = x.name === 'Notification' ? '<p class="muted">Calendar hours. Weekends and holidays are not excluded.</p>' : '';
        if (!x.due) return `<li class="item deadline"><h3>${x.name}</h3><span class="tag">not started</span><p class="muted">${x.pending}</p><p class="muted">Rule: ${x.basis}</p>${extra}</li>`;
        const [cd, cls, spoken] = countdown(x.due);
        const at = fmtUTC.format(x.due);
        return `<li class="item deadline"><h3>${x.name}</h3>
          <span class="countdown"><span class="tag ${cls}" aria-hidden="true">${cd}</span><span class="visually-hidden">${x.name} ${spoken}, at ${at} UTC</span></span>
          <span class="when">${at} UTC · ${fmtLocal.format(x.due)}</span>
          <p class="muted">Rule: ${x.basis}</p>${extra}</li>`;
      }).join('');
    };
    draw();
    clearInterval(timer);
    timer = setInterval(() => { if (!document.getElementById('step-4').hidden) draw(); else clearInterval(timer); }, 30e3);

    document.getElementById('drill-summary').innerHTML =
      `<span class="tag warn">DRILL</span> ${state.vuln ? 'Actively exploited vulnerability' : 'Severe incident'} in ${esc(state.product)} ${esc(state.version)}, aware since ${fmtUTC.format(state.aware)} UTC. Responder: ${esc(state.responder)}.`;
    document.getElementById('drill-warn').innerHTML = state.vuln && state.start2 && state.start2 < state.aware
      ? '<div class="callout warn">The fix time is earlier than the awareness time. The product allows this with a warning; check such cases with legal counsel.</div>' : '';
  }

  // ---- Step 5: what it means ----
  function renderMeaning(state) {
    const next = state.deadlines.filter((x) => x.due && x.due > Date.now()).sort((a, b) => a.due - b.due)[0];
    const attached = D.requirements.filter((r) => state.links[r.id]).length;
    const open = REQ_N - attached;
    const nextStat = next
      ? `<span class="n">${next.name}</span><span class="l">${countdown(next.due)[0].replace(/^D/, 'd')}</span>`
      : '<span class="n">All due dates passed</span>';
    $('meaning').innerHTML = `
      <div class="stat-row">
        <div class="stat"><span class="n">${attached}/${REQ_N}</span><span class="l">requirements with an evidence link</span></div>
        <div class="stat">${nextStat}</div>
        <div class="stat"><span class="n">${esc(state.responder)}</span><span class="l">watches the clock</span></div>
      </div>
      <ul style="padding-left:1.2rem">
        <li><strong>Reporting:</strong> ${next
          ? `In a real event, ${esc(state.responder)} would file the <strong>${next.name.toLowerCase()}</strong> through the CRA single reporting platform by ${fmtUTC.format(next.due)} UTC, then record the filing time in the tracker. The tracker doesn’t file or notify anyone.`
          : 'every deadline in this drill has passed. In a real event, overdue reports still need to be filed and recorded.'}</li>
        <li><strong>Requirements:</strong> ${open} of ${REQ_N} requirements have no evidence link yet. In the product you also set a review-by date for each piece of evidence, and the status changes to 'evidence stale' automatically when it passes.</li>
        <li><strong>What the product adds:</strong>
          <ul style="padding-left:1.2rem">
            <li>status per product version;</li>
            <li>"not applicable" with a written reason;</li>
            <li>the full CRA Annex I list;</li>
            <li>an audit trail that can’t be edited;</li>
            <li>a read-only view for your customers, planned after the pilot’s security gate.</li>
          </ul>
        </li>
      </ul>`;
    nfr8(state);
  }

  // ---- Stepper ----
  let armed = false; // false while Stepper.init() checks deep links: validate only, no side effects
  window.demo = Stepper.init('#demo', {
    canLeave: {
      2: (el, state) => {
        const { out, errors } = readForm();
        if (!errors.length) {
          if (armed) clearErrors();
          delete state.deadlines;
          Object.assign(state, out);
          return true;
        }
        if (!armed) return 'Fix the problems listed at the top of the form.';
        clearErrors();
        showErrors(errors);
        return 'Fix the problems listed at the top of the form.';
      },
    },
    onEnter: {
      3: (el, state) => renderRequirements(state),
      4: (el, state) => renderDeadlines(state),
      5: (el, state) => { if (!state.deadlines) renderDeadlines(state); renderMeaning(state); },
    },
  });
  armed = true;
})();

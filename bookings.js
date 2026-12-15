// Best Marriage Bureau: "Appointments" page of the staff dashboard (admin.html).
// Website bookings (book.js on index.html) arrive here as "Requested". Staff confirm, cancel or mark them done,
// message the client on WhatsApp, add bookings taken by phone, and set opening hours and days off.
// Data lives in Supabase tables bookings, booking_settings, booking_blocks (supabase/upgrades/2026-12-15-appointments.sql).
(function () {
  const TZ = 'America/Toronto';
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const ST = { Requested: ' r', Confirmed: ' g', Cancelled: '', Done: ' g', 'No-show': '' };
  let B, app, list = [], cfg = null, blocks = [], tab = 'upcoming', missing = false;

  const fmt = (t, o) => new Date(t).toLocaleString('en-CA', { timeZone: TZ, ...o });
  const dayKey = t => fmt(t, { year: 'numeric', month: '2-digit', day: '2-digit' });
  const dayName = t => fmt(t, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const timeOf = t => fmt(t, { hour: 'numeric', minute: '2-digit' });
  const digits = p => String(p || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  const waNum = p => { let d = String(p || '').replace(/\D/g, ''); if (d.length === 10) d = '1' + d; return d };
  const wa = (p, t) => 'https://wa.me/' + waNum(p) + '?text=' + encodeURIComponent(t);
  const pad = n => String(n).padStart(2, '0');
  // "YYYY-MM-DDTHH:MM" read as Toronto time -> ISO
  function torontoIso(s) {
    const [d, t] = s.split('T'), [y, m, dd] = d.split('-').map(Number), [h, mi] = t.split(':').map(Number);
    const want = Date.UTC(y, m - 1, dd, h, mi);
    let u = want;
    for (let i = 0; i < 3; i++) {
      const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(new Date(u)).map(x => [x.type, x.value]));
      u += want - Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
    }
    return new Date(u).toISOString();
  }
  const rest = (t, q) => B.api(`/rest/v1/${t}?${q}`);
  const patch = (t, q, row) => B.api(`/rest/v1/${t}?${q}`, { method: 'PATCH', body: row, headers: { Prefer: 'return=representation' } });
  const insert = (t, row, prefer = 'return=representation') => B.api(`/rest/v1/${t}`, { method: 'POST', body: row, headers: { Prefer: prefer } });

  async function loadAll() {
    try {
      const since = new Date(Date.now() - 120 * 864e5).toISOString();
      [list, cfg, blocks] = await Promise.all([
        rest('bookings', `select=*&starts_at=gte.${encodeURIComponent(since)}&order=starts_at.asc&limit=1000`),
        rest('booking_settings', 'select=*&id=eq.1').then(r => r[0] || null),
        rest('booking_blocks', `select=*&day=gte.${dayKey(Date.now())}&order=day.asc`)]);
      missing = false;
    } catch (e) {
      if (/booking|schema cache|does not exist/i.test(e.message)) { missing = true; return }
      throw e;
    }
  }

  // Nav badge: "Appointments (3)" when website requests are waiting
  async function badge(bridge) {
    B = B || bridge;
    const btn = document.querySelector('#nav [data-go="appointments"]');
    if (!btn) return;
    try {
      const r = await B.api(`/rest/v1/bookings?select=id&status=eq.Requested&starts_at=gte.${encodeURIComponent(new Date().toISOString())}`);
      btn.textContent = 'Appointments' + (r.length ? ` (${r.length})` : '');
    } catch (e) { btn.textContent = 'Appointments' }
  }

  const member = b => { const d = digits(b.phone); return d.length >= 7 && (B.members ? B.members() : []).find(m => digits(m.phone) === d) };

  function rows() {
    const now = Date.now();
    if (tab === 'upcoming') return list.filter(b => ['Requested', 'Confirmed'].includes(b.status) && new Date(b.ends_at) > now);
    if (tab === 'past') return list.filter(b => b.status !== 'Cancelled' && new Date(b.ends_at) <= now).reverse();
    if (tab === 'cancelled') return list.filter(b => b.status === 'Cancelled').reverse();
    return list;
  }

  function row(b) {
    const m = member(b), first = b.name.split(' ')[0], when = dayName(b.starts_at) + ' at ' + timeOf(b.starts_at);
    const confirmMsg = `Hello ${first}, your appointment with Best Marriage Bureau is confirmed: ${b.meeting_type}, ${when} (Toronto time).${/office/i.test(b.meeting_type) ? ' Address: 1332 Khalsa Dr, Unit 12, Mississauga.' : ''} Booking ${b.ref}. To change it, reply here or call 705-805-8181.`;
    const cancelMsg = `Hello ${first}, sorry, we need to cancel your Best Marriage Bureau appointment on ${when}. Please book a new time at https://bestmarriagebureau.ca/#book or reply here and we will find one for you.`;
    const upcoming = new Date(b.ends_at) > Date.now();
    return `<div class="row" style="align-items:flex-start">
      <div style="display:grid;gap:2px;flex:1 1 260px">
        <div><b style="font-size:18px;color:var(--gold2)">${B.esc(timeOf(b.starts_at))}</b> <b>${B.esc(b.name)}</b> <span class="tag${ST[b.status] || ''}">${B.esc(b.status === 'Requested' ? 'Needs confirming' : b.status)}</span>${m ? ` <a href="#" class="tag g" data-client="${B.esc(m.id)}">Client ${B.esc(m.member_no)}</a>` : ''}</div>
        <div class="meta">${B.esc(b.meeting_type)} · <a href="tel:${B.esc(b.phone)}" style="color:inherit">${B.esc(b.phone)}</a>${b.email ? ' · ' + B.esc(b.email) : ''} · Booking ${B.esc(b.ref)}${b.source === 'Staff' ? ' · added by staff' : ''}</div>
        ${b.notes ? `<div style="font-size:15px;white-space:pre-wrap;overflow-wrap:anywhere">“${B.esc(b.notes)}”</div>` : ''}
        ${b.staff_notes ? `<div class="meta" style="white-space:pre-wrap">Staff note: ${B.esc(b.staff_notes)}</div>` : ''}
      </div>
      <div class="bar" style="margin:0;flex:0 1 auto">
        ${b.status === 'Requested' ? `<a class="btn sm pri" target="_blank" rel="noopener" data-act="Confirmed" data-id="${b.id}" href="${B.esc(wa(b.phone, confirmMsg))}">Confirm + WhatsApp</a><button class="sm" data-act="Confirmed" data-id="${b.id}">Confirm only</button>` : ''}
        ${b.status === 'Confirmed' && upcoming ? `<a class="btn sm" target="_blank" rel="noopener" href="${B.esc(wa(b.phone, confirmMsg))}">WhatsApp</a>` : ''}
        ${['Requested', 'Confirmed'].includes(b.status) && !upcoming ? `<button class="sm" data-act="Done" data-id="${b.id}">Done</button><button class="sm ghost" data-act="No-show" data-id="${b.id}">No-show</button>` : ''}
        ${['Requested', 'Confirmed'].includes(b.status) && upcoming ? `<button class="sm ghost" data-cancel="${b.id}" data-wa="${B.esc(wa(b.phone, cancelMsg))}">Cancel</button>` : ''}
        <button class="sm ghost" data-note="${b.id}">Note</button>
      </div></div>`;
  }

  function draw() {
    if (missing) {
      app.innerHTML = `<h2 style="font-size:30px;margin-bottom:10px">Appointments</h2><div class="banner r">Appointment booking is not switched on in the database yet. Run <b>supabase/upgrades/2026-12-15-appointments.sql</b> in Supabase → SQL Editor, then reload this page.</div>`;
      return;
    }
    const r = rows(), now = Date.now(), wk = now + 7 * 864e5;
    const waiting = list.filter(b => b.status === 'Requested' && new Date(b.ends_at) > now).length;
    const todayN = list.filter(b => ['Requested', 'Confirmed'].includes(b.status) && dayKey(b.starts_at) === dayKey(now)).length;
    const weekN = list.filter(b => ['Requested', 'Confirmed'].includes(b.status) && new Date(b.starts_at) > now && new Date(b.starts_at) < wk).length;
    const groups = [];
    for (const b of r) { const k = dayKey(b.starts_at); let g = groups.find(x => x.k === k); if (!g) groups.push(g = { k, t: b.starts_at, items: [] }); g.items.push(b) }
    app.innerHTML = `<div class="bar"><h2 style="font-size:30px;margin-inline-end:auto">Appointments</h2>
        <button class="pri" id="bkAdd">+ Add appointment</button><button id="bkHours">Opening hours &amp; days off</button><a class="btn ghost" href="index.html#book" target="_blank" rel="noopener">See booking page</a></div>
      ${cfg && !cfg.open ? '<div class="banner r">Online booking is paused: visitors are asked to call or WhatsApp. Turn it back on in “Opening hours &amp; days off”.</div>' : ''}
      <div class="stats"><div class="stat${waiting ? ' warn' : ''}"><b>${waiting}</b><span>Waiting for you to confirm</span></div><div class="stat"><b>${todayN}</b><span>Today</span></div><div class="stat"><b>${weekN}</b><span>Next 7 days</span></div></div>
      <div class="bar">${[['upcoming', 'Upcoming'], ['past', 'Past'], ['cancelled', 'Cancelled'], ['all', 'All']].map(([k, l]) => `<button class="sm${tab === k ? ' pri' : ' ghost'}" data-tab="${k}">${l}</button>`).join('')}</div>
      ${groups.length ? groups.map(g => `<div class="sec"><h3>${B.esc(dayName(g.t))}</h3><div class="list">${g.items.map(row).join('')}</div></div>`).join('')
        : `<div class="empty">${tab === 'upcoming' ? 'No upcoming appointments. Website bookings appear here as soon as someone books.' : 'Nothing here.'}</div>`}`;
  }

  async function setStatus(id, status) {
    const [b] = await patch('bookings', 'id=eq.' + id + '&select=*', { status, updated_at: new Date().toISOString() });
    const i = list.findIndex(x => x.id === id); if (i >= 0 && b) list[i] = b;
    draw(); badge();
  }

  function addDialog() {
    const types = cfg ? cfg.types : ['In person at our Mississauga office', 'Phone call', 'Video call (WhatsApp)'];
    const d = new Date(Date.now() + 864e5), def = fmt(d, { year: 'numeric', month: '2-digit', day: '2-digit' }) + 'T11:00';
    B.dialog(`<h3>Add an appointment</h3><p class="meta" style="margin:0">For bookings taken by phone or in person. Saved as confirmed.</p>
      <div class="fg"><label>Date and time (Toronto)<input id="aW" type="datetime-local" value="${def}" step="300"></label>
      <label>Length (minutes)<input id="aL" type="number" min="10" max="240" value="${cfg ? cfg.slot_minutes : 30}"></label>
      <label>Name<input id="aN" maxlength="100"></label><label>Phone<input id="aP" type="tel" maxlength="30"></label>
      <label>Email (optional)<input id="aE" type="email" maxlength="200"></label>
      <label>Meeting<select id="aT">${types.map(t => `<option>${B.esc(t)}</option>`).join('')}</select></label>
      <label class="wide">Notes<textarea id="aX" maxlength="1000"></textarea></label></div>
      <div class="bar"><button class="pri" id="aGo">Save appointment</button><button data-close>Cancel</button></div>`, (b, close) => {
      b.querySelector('#aGo').onclick = e => B.withBusy(e.target, async () => {
        const v = id => b.querySelector(id).value.trim(), w = v('#aW'), len = +v('#aL') || 30;
        if (!w) throw Error('Choose a date and time');
        if (v('#aN').length < 2) throw Error('Enter the name');
        if (v('#aP').replace(/\D/g, '').length < 7) throw Error('Enter a phone number');
        const s = torontoIso(w);
        try {
          await insert('bookings', { starts_at: s, ends_at: new Date(new Date(s).getTime() + len * 6e4).toISOString(), name: v('#aN'), phone: v('#aP'), email: v('#aE') || null, meeting_type: v('#aT'), notes: v('#aX') || null, status: 'Confirmed', source: 'Staff' });
        } catch (x) { throw /no_overlap|exclusion|conflicting/i.test(x.message) ? Error('Another appointment is already booked at that time') : x }
        close(); await loadAll(); tab = 'upcoming'; draw(); B.toast('Appointment saved');
      });
    });
  }

  function hoursDialog() {
    const h = (cfg && cfg.hours) || {};
    B.dialog(`<h3>Opening hours for online booking</h3>
      <label class="agree"><input type="checkbox" id="hOpen" ${cfg.open ? 'checked' : ''}> Online booking is on</label>
      <div class="list">${[1, 2, 3, 4, 5, 6, 0].map(i => { const r = h[i] || h[String(i)]; return `<div class="row" style="flex-wrap:nowrap">
        <label class="agree" style="flex:0 0 8.5em"><input type="checkbox" data-on="${i}" ${r ? 'checked' : ''}> ${DAYS[i]}</label>
        <input type="time" data-from="${i}" value="${r ? r[0] : '10:00'}" step="900" aria-label="${DAYS[i]} from"><span class="meta">to</span><input type="time" data-to="${i}" value="${r ? r[1] : '18:00'}" step="900" aria-label="${DAYS[i]} to"></div>` }).join('')}</div>
      <div class="fg"><label>Appointment length<select id="hLen">${[15, 20, 30, 45, 60, 90].map(n => `<option value="${n}"${n === cfg.slot_minutes ? ' selected' : ''}>${n} minutes</option>`).join('')}</select></label>
        <label>Visitors can book up to (days ahead)<input id="hAhead" type="number" min="1" max="180" value="${cfg.days_ahead}"></label>
        <label>Earliest booking (hours from now)<input id="hNotice" type="number" min="0" max="336" value="${cfg.min_notice_hours}"></label>
        <label class="wide">Meeting choices (one per line)<textarea id="hTypes">${B.esc(cfg.types.join('\n'))}</textarea></label></div>
      <h3 style="margin-top:6px">Days off</h3>
      <div class="list" id="hBlocks">${blocks.map(x => `<div class="row"><span>${B.esc(fmt(x.day + 'T12:00:00Z', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }))}${x.note ? ' · ' + B.esc(x.note) : ''}</span><button class="sm ghost" data-unblock="${x.day}">Remove</button></div>`).join('') || '<span class="meta">No days off set.</span>'}</div>
      <div class="fg"><label>Day off<input id="hDay" type="date" min="${dayKey(Date.now())}"></label><label>Reason (optional)<input id="hDayN" maxlength="200" placeholder="e.g. Christmas"></label>
        <div style="display:flex;align-items:end"><button id="hDayAdd" style="width:100%">Add day off</button></div></div>
      <p class="meta" style="margin:0">Existing appointments are kept when you change hours or add a day off.</p>
      <div class="bar"><button class="pri" id="hSave">Save hours</button><button data-close>Close</button></div>`, (b, close) => {
      b.querySelector('#hDayAdd').onclick = e => B.withBusy(e.target, async () => {
        const d = b.querySelector('#hDay').value; if (!d) throw Error('Choose a date');
        await insert('booking_blocks', { day: d, note: b.querySelector('#hDayN').value.trim() || null }, 'resolution=merge-duplicates,return=minimal');
        await loadAll(); close(); hoursDialog(); B.toast('Day off added');
      });
      b.querySelector('#hBlocks').onclick = e => { const d = e.target.dataset.unblock; if (d) B.withBusy(e.target, async () => { await B.api('/rest/v1/booking_blocks?day=eq.' + d, { method: 'DELETE' }); await loadAll(); close(); hoursDialog() }) };
      b.querySelector('#hSave').onclick = e => B.withBusy(e.target, async () => {
        const hours = {};
        for (let i = 0; i < 7; i++) {
          const on = b.querySelector(`[data-on="${i}"]`).checked, f = b.querySelector(`[data-from="${i}"]`).value, t = b.querySelector(`[data-to="${i}"]`).value;
          if (on && (!f || !t || f >= t)) throw Error(DAYS[i] + ': the end time must be after the start time');
          hours[i] = on ? [f, t] : null;
        }
        const types = [...new Set(b.querySelector('#hTypes').value.split('\n').map(s => s.trim()).filter(Boolean))].slice(0, 8);
        if (!types.length) throw Error('Add at least one meeting choice');
        const ahead = Math.round(+b.querySelector('#hAhead').value), notice = Math.round(+b.querySelector('#hNotice').value);
        if (!(ahead >= 1 && ahead <= 180)) throw Error('Days ahead must be 1 to 180');
        if (!(notice >= 0 && notice <= 336)) throw Error('Earliest booking must be 0 to 336 hours');
        const [s] = await patch('booking_settings', 'id=eq.1&select=*', { open: b.querySelector('#hOpen').checked, hours, slot_minutes: +b.querySelector('#hLen').value, days_ahead: ahead, min_notice_hours: notice, types, updated_at: new Date().toISOString() });
        cfg = s || cfg; close(); draw(); B.toast('Opening hours saved');
      });
    });
  }

  window.BMBbookingsBadge = badge;
  window.BMBbookings = async function (el, bridge) {
    B = bridge; app = el;
    app.innerHTML = '<p class="meta">Loading appointments…</p>';
    try { await loadAll() } catch (e) { app.innerHTML = `<div class="banner r">Could not load appointments: ${B.esc(e.message)}</div>`; return }
    draw();
    app.onclick = e => {
      const t = e.target.closest('button,a[data-client],a[data-act]'); if (!t) return;
      if (t.dataset.client) { e.preventDefault(); return B.openClient && B.openClient(t.dataset.client) }
      if (t.dataset.tab) { tab = t.dataset.tab; return draw() }
      if (t.id === 'bkAdd') return addDialog();
      if (t.id === 'bkHours') { if (!cfg) return B.toast('Settings not found: run the appointments database upgrade'); return hoursDialog() }
      if (t.dataset.act) return B.withBusy(t.tagName === 'A' ? null : t, () => setStatus(t.dataset.id, t.dataset.act));
      if (t.dataset.cancel) {
        const b = list.find(x => x.id === t.dataset.cancel);
        return B.dialog(`<p>Cancel ${B.esc(b.name)}'s appointment on ${B.esc(dayName(b.starts_at))} at ${B.esc(timeOf(b.starts_at))}? The time opens up for others to book.</p>
          <div class="bar"><button class="red" data-c="wa">Cancel and tell them on WhatsApp</button><button data-c="only">Cancel only</button><button data-close>Keep it</button></div>`, (d, close) => {
          d.onclick = ev => { const c = ev.target.dataset.c; if (!c) return; close(); if (c === 'wa') window.open(t.dataset.wa, '_blank', 'noopener'); B.withBusy(t, () => setStatus(b.id, 'Cancelled')) };
        });
      }
      if (t.dataset.note) {
        const b = list.find(x => x.id === t.dataset.note);
        return B.dialog(`<h3>Staff note for ${B.esc(b.name)}</h3><p class="meta" style="margin:0">Only staff see this.</p><textarea id="nT" maxlength="2000">${B.esc(b.staff_notes || '')}</textarea>
          <div class="bar"><button class="pri" id="nGo">Save note</button><button data-close>Cancel</button></div>`, (d, close) => {
          d.querySelector('#nGo').onclick = ev => B.withBusy(ev.target, async () => {
            const [n] = await patch('bookings', 'id=eq.' + b.id + '&select=*', { staff_notes: d.querySelector('#nT').value.trim() || null, updated_at: new Date().toISOString() });
            Object.assign(b, n); close(); draw();
          });
        });
      }
    };
  };
})();

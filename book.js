// Best Marriage Bureau: "Book an appointment" section of the website (index.html #book).
// Reads free times from the database function booking_slots and saves with book_appointment.
// Staff see, confirm and cancel bookings on the Appointments page of the dashboard (bookings.js).
(function () {
  const CFG = { url: 'https://hcthxebvafsrpebbsmvw.supabase.co', key: 'sb_publishable_wF0GGlgsDCxZyZeNi99a3g_6_8b_6QK' };
  const TZ = 'America/Toronto';
  const WA = 'https://wa.me/17058058181?text=';
  const root = document.getElementById('bookApp');
  if (!root) return;

  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (t, o) => new Date(t).toLocaleString('en-CA', { timeZone: TZ, ...o });
  const dayKey = t => fmt(t, { year: 'numeric', month: '2-digit', day: '2-digit' });
  const timeOf = t => fmt(t, { hour: 'numeric', minute: '2-digit' });
  const longDate = t => fmt(t, { weekday: 'long', month: 'long', day: 'numeric' });
  const myTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const sameTz = () => { const d = new Date(); return d.toLocaleString('en-CA', { timeZone: TZ }) === d.toLocaleString('en-CA', { timeZone: myTz }) };
  const yourTime = t => sameTz() ? '' : ' (' + new Date(t).toLocaleString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' your time)';

  async function rpc(name, body) {
    const r = await fetch(CFG.url + '/rest/v1/rpc/' + name, { method: 'POST', headers: { apikey: CFG.key, 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    let j = null; try { j = await r.json() } catch (e) {}
    if (!r.ok) { const e = Error((j && (j.message || j.hint)) || 'Could not reach the bureau. Please check your internet connection and try again.'); e.status = r.status; e.code = j && j.code; throw e }
    return j;
  }

  let opts = null, slots = [], days = [], st = { type: '', day: '', slot: '' }, busy = false;

  function fallback(msg) {
    root.innerHTML = `<div class="bk-card"><p>${esc(msg)}</p><div class="btns" style="margin-top:12px">
      <a class="btn pri" href="${WA + encodeURIComponent('Hello, I would like to book an appointment with Best Marriage Bureau.')}" target="_blank" rel="noopener">Book on WhatsApp</a>
      <a class="btn" href="tel:+17058058181">Call 705-805-8181</a></div></div>`;
  }

  async function start() {
    root.innerHTML = '<p class="bk-mute">Loading available times…</p>';
    try {
      opts = await rpc('booking_options');
      if (!opts || !opts.open) return fallback('Online booking is paused right now. Please book by WhatsApp or phone.');
      slots = (await rpc('booking_slots', {})).map(x => x.starts_at);
    } catch (e) {
      return fallback('Online booking is not available right now. Please book by WhatsApp or phone.');
    }
    days = [...new Set(slots.map(dayKey))];
    if (!st.type || !opts.types.includes(st.type)) st.type = opts.types[0];
    if (!days.includes(st.day)) st.day = days[0] || '';
    if (!slots.includes(st.slot)) st.slot = '';
    draw();
  }

  function draw() {
    if (!days.length) return fallback('There are no free times online in the next few weeks. Please book by WhatsApp or phone and we will find a time for you.');
    const daySlots = slots.filter(s => dayKey(s) === st.day);
    root.innerHTML = `
      <div class="bk-step"><h3><b>1</b>How would you like to meet?</h3>
        <div class="bk-pills" role="radiogroup" aria-label="Meeting type">${opts.types.map(t => `<button type="button" role="radio" aria-checked="${t === st.type}" class="bk-pill${t === st.type ? ' on' : ''}" data-type="${esc(t)}">${esc(t)}</button>`).join('')}</div></div>
      <div class="bk-step"><h3><b>2</b>Pick a day</h3>
        <div class="bk-days" role="radiogroup" aria-label="Day">${days.map(d => { const s0 = slots.find(s => dayKey(s) === d); return `<button type="button" role="radio" aria-checked="${d === st.day}" class="bk-day${d === st.day ? ' on' : ''}" data-day="${d}"><small>${esc(fmt(s0, { weekday: 'short' }))}</small><b>${esc(fmt(s0, { day: 'numeric' }))}</b><small>${esc(fmt(s0, { month: 'short' }))}</small></button>` }).join('')}</div></div>
      <div class="bk-step"><h3><b>3</b>Pick a time <span class="bk-mute">(Toronto time, ${opts.slot_minutes} minutes)</span></h3>
        <div class="bk-times" role="radiogroup" aria-label="Time">${daySlots.map(s => `<button type="button" role="radio" aria-checked="${s === st.slot}" class="bk-time${s === st.slot ? ' on' : ''}" data-slot="${esc(s)}">${esc(timeOf(s))}</button>`).join('')}</div></div>
      <form class="bk-step" id="bkForm" ${st.slot ? '' : 'hidden'}><h3><b>4</b>Your details</h3>
        <p class="bk-sel">${st.slot ? esc(st.type) + ' · ' + esc(longDate(st.slot)) + ' at ' + esc(timeOf(st.slot)) + ' Toronto time' + esc(yourTime(st.slot)) : ''}</p>
        <div class="bk-fields">
          <label>Your name<input name="name" required minlength="2" maxlength="100" autocomplete="name"></label>
          <label>Phone or WhatsApp<input name="phone" type="tel" required maxlength="30" autocomplete="tel" placeholder="e.g. 416-555-1234"></label>
          <label><span>Email <span class="bk-mute">(optional)</span></span><input name="email" type="email" maxlength="200" autocomplete="email"></label>
          <label class="wide"><span>Anything we should know? <span class="bk-mute">(optional)</span></span><textarea name="notes" maxlength="1000" rows="3" placeholder="e.g. Meeting for my son, we would like to talk about the Gold package"></textarea></label>
        </div>
        <p class="bk-err" id="bkErr" role="alert" hidden></p>
        <button class="btn pri" id="bkGo">Request this appointment</button>
        <p class="bk-mute" style="font-size:14px;margin-top:10px">We will call or WhatsApp you to confirm. Your details are used only to arrange this appointment (<a href="privacy.html">Privacy Policy</a>).</p>
      </form>`;
  }

  root.addEventListener('click', e => {
    const b = e.target.closest('[data-type],[data-day],[data-slot]');
    if (!b || busy) return;
    const keep = root.querySelector('#bkForm') ? Object.fromEntries(new FormData(root.querySelector('#bkForm'))) : null;
    if (b.dataset.type) st.type = b.dataset.type;
    if (b.dataset.day) { st.day = b.dataset.day; st.slot = '' }
    if (b.dataset.slot) st.slot = b.dataset.slot;
    draw();
    if (keep) for (const [k, v] of Object.entries(keep)) { const f = root.querySelector(`#bkForm [name="${k}"]`); if (f) f.value = v }
    const k = b.dataset.type ? 'type' : b.dataset.day ? 'day' : 'slot';
    root.querySelector(`[data-${k}="${CSS.escape(b.dataset[k])}"]`)?.focus({ preventScroll: true });
    if (k === 'slot') root.querySelector('#bkForm')?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' });
  });

  root.addEventListener('submit', async e => {
    e.preventDefault();
    if (busy) return;
    const f = new FormData(e.target), err = root.querySelector('#bkErr'), go = root.querySelector('#bkGo');
    busy = true; go.disabled = true; go.textContent = 'Booking…'; err.hidden = true;
    try {
      const r = await rpc('book_appointment', { p_start: st.slot, p_name: f.get('name'), p_phone: f.get('phone'), p_email: f.get('email') || null, p_type: st.type, p_notes: f.get('notes') || null });
      done(r, f.get('name'));
    } catch (x) {
      err.textContent = x.message; err.hidden = false; go.disabled = false; go.textContent = 'Request this appointment';
      if (/taken/i.test(x.message)) { const keep = Object.fromEntries(f); st.slot = ''; busy = false; await start(); for (const [k, v] of Object.entries(keep)) { const i = root.querySelector(`#bkForm [name="${k}"]`); if (i) i.value = v } const er = root.querySelector('#bkErr'); if (er) { er.textContent = x.message; er.hidden = false; root.querySelector('#bkForm').hidden = false } }
    } finally { busy = false }
  });

  function ics(r) {
    const z = t => new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const where = /office/i.test(r.meeting_type) ? '1332 Khalsa Dr\\, Unit 12\\, Mississauga\\, ON' : r.meeting_type;
    const body = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Best Marriage Bureau//Booking//EN', 'BEGIN:VEVENT', 'UID:' + r.ref + '@bestmarriagebureau.ca', 'DTSTAMP:' + z(Date.now()),
      'DTSTART:' + z(r.starts_at), 'DTEND:' + z(r.ends_at), 'SUMMARY:Best Marriage Bureau appointment', 'LOCATION:' + where,
      'DESCRIPTION:' + r.meeting_type + '. Booking ' + r.ref + '. Questions: 705-805-8181', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    return URL.createObjectURL(new Blob([body], { type: 'text/calendar' }));
  }

  function done(r, nm) {
    const when = longDate(r.starts_at) + ' at ' + timeOf(r.starts_at) + ' Toronto time';
    const msg = `Hello, I just booked an appointment on your website.\nName: ${nm}\n${r.meeting_type}\n${when}\nBooking ${r.ref}`;
    root.innerHTML = `<div class="bk-card bk-done" tabindex="-1">
      <svg viewBox="0 0 44 44" width="44" height="44" aria-hidden="true"><circle cx="22" cy="22" r="21" fill="#2a1f10"/><path d="M13 23l6 6 12-13" fill="none" stroke="#e2b04a" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>
      <h3>Thank you, your appointment is requested</h3>
      <p><b>${esc(when)}</b>${esc(yourTime(r.starts_at))}<br>${esc(r.meeting_type)}<br><span class="bk-mute">Booking number ${esc(r.ref)}</span></p>
      <p class="bk-mute">We will call or WhatsApp you to confirm. To change or cancel, call or WhatsApp 705-805-8181.</p>
      <div class="btns"><a class="btn pri" href="${WA + encodeURIComponent(msg)}" target="_blank" rel="noopener">Send us a WhatsApp</a><a class="btn" href="${ics(r)}" download="BMB-appointment.ics">Add to my calendar</a></div></div>`;
    root.querySelector('.bk-done').focus();
  }

  start();
})();

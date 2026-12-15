// Best Marriage Bureau — "Post videos" page of the staff dashboard (admin.html).
// Upload a video once, write one caption, post it to Facebook, Instagram, YouTube and TikTok now or at a set time.
// All platform sign-ins and posting happen in the Supabase server function "social"; this page never sees platform keys.
(function () {
  const CH = [
    { p: 'facebook', name: 'Facebook Page', provider: 'meta' },
    { p: 'instagram', name: 'Instagram', provider: 'meta' },
    { p: 'youtube', name: 'YouTube', provider: 'google' },
    { p: 'tiktok', name: 'TikTok', provider: 'tiktok' },
  ];
  const ST = { Waiting: '', Posting: '', Posted: ' g', Failed: ' r', Cancelled: '' };
  const pad = n => String(n).padStart(2, '0');
  const lsGet = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d } catch (e) { return d } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch (e) {} };
  const localInput = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  const nice = t => new Date(t).toLocaleString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const mb = n => (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB';
  let B, app, timer = null, info = { configured: {}, accounts: [] }, posts = [], tiktok = null, draft = null;

  const sfn = (action, b = {}) => B.api('/functions/v1/social', { method: 'POST', body: { action, ...b } });
  const connected = p => info.accounts.find(a => a.platform === p);
  const slots = () => lsGet('bmb_slots', ['09:00', '14:00', '20:00']);

  async function loadAll() {
    const [a, ps] = await Promise.all([
      sfn('accounts'),
      B.api('/rest/v1/social_posts?select=*,social_targets(*)&order=run_at.desc&limit=40'),
    ]);
    info = a; posts = ps || [];
  }

  function nextSlot(hhmm) {
    const [h, m] = hhmm.split(':').map(Number), d = new Date();
    d.setHours(h, m, 0, 0);
    if (d.getTime() < Date.now() + 2 * 60000) d.setDate(d.getDate() + 1);
    // skip a slot that already has a post at that time
    while (posts.some(p => Math.abs(new Date(p.run_at) - d) < 60000 && p.social_targets.some(t => t.status !== 'Cancelled'))) d.setDate(d.getDate() + 1);
    return d;
  }

  // ---------- page ----------
  async function page(appEl, bridge) {
    B = bridge; app = appEl;
    clearInterval(timer);
    app.innerHTML = '<p class="meta">Loading…</p>';
    const q = new URLSearchParams(location.search);
    if (q.has('social')) {
      history.replaceState(null, '', location.pathname);
      if (q.get('err')) B.toast(q.get('err'));
      if (q.get('ok') === 'meta-noig') B.toast('Facebook Page connected. No Instagram professional account is linked to that Page yet — see the setup guide, step 1.');
      else if (q.get('ok')) B.toast('Connected');
      if (q.get('pick')) setTimeout(() => pickPage(q.get('pick')), 300);
    }
    try { await loadAll() } catch (e) {
      app.innerHTML = `<div class="banner r">Could not load the posting page: ${B.esc(e.message)}. If this is new, the "social" server function and database update may not be installed yet (see SOCIAL-SETUP.md).</div>`;
      return;
    }
    if (connected('tiktok') && !tiktok) sfn('tiktok_creator').then(r => { tiktok = r; if (B.view() === 'social') drawTikTok() }).catch(e => { tiktok = { error: e.message }; if (B.view() === 'social') drawTikTok() });
    draw();
    timer = setInterval(() => {
      if (B.view() !== 'social') return clearInterval(timer);
      if (!posts.some(p => p.social_targets.some(t => t.status === 'Posting' || (t.status === 'Waiting' && new Date(t.next_at) < Date.now() + 60000)))) return;
      B.api('/rest/v1/social_posts?select=*,social_targets(*)&order=run_at.desc&limit=40').then(ps => { posts = ps || []; drawList() }).catch(() => {});
    }, 15000);
  }

  function draw() {
    const esc = B.esc, d = draft || (draft = { platforms: CH.filter(c => connected(c.p)).map(c => c.p), when: 'now' });
    const anyConnected = info.accounts.length > 0;
    app.innerHTML = `<h2 style="font-size:30px;margin-bottom:10px">Post videos</h2>
    ${anyConnected ? '' : '<div class="banner">No channels are connected yet. Scroll down to <b>Connected channels</b> and follow the setup guide first.</div>'}
    <form class="sec" id="sp"><h3>New post</h3>
      <div class="fg">
        <label class="wide">Video (MP4 or MOV, vertical 9:16 works best everywhere)<input type="file" id="sv" accept="video/mp4,video/quicktime,.mp4,.mov" required></label>
        <div class="wide meta" id="svinfo"></div>
        <label class="wide">Caption (used on every channel)<textarea id="scap" maxlength="2200" placeholder="Write the caption and hashtags once…">${esc(d.caption || '')}</textarea><span class="meta" id="scount"></span></label>
        <label class="wide">YouTube title (optional, up to 100 characters; the first line of the caption is used if empty)<input id="stitle" maxlength="100" value="${esc(d.title || '')}"></label>
      </div>
      <h3 style="margin-top:16px">Post to</h3>
      <div class="chk" id="splat">${CH.map(c => { const a = connected(c.p); return `<label title="${a ? esc(a.name) : 'Not connected'}"><input type="checkbox" value="${c.p}" ${a ? '' : 'disabled'} ${a && d.platforms.includes(c.p) ? 'checked' : ''}> ${c.name}${a ? ` <span class="meta">${esc(a.name || '')}</span>` : ' <span class="meta">(not connected)</span>'}</label>` }).join('')}
        <label title="Snapchat has no public posting tool"><input type="checkbox" disabled> Snapchat <span class="meta">(post by hand: use “Save for Snapchat” below)</span></label></div>
      <div id="stt"></div>
      <h3 style="margin-top:16px">When</h3>
      <div class="chk"><label><input type="radio" name="swhen" value="now" ${d.when === 'now' ? 'checked' : ''}> Post now</label><label><input type="radio" name="swhen" value="later" ${d.when === 'later' ? 'checked' : ''}> Schedule</label></div>
      <div id="slater" ${d.when === 'later' ? '' : 'hidden'} style="margin-top:8px"><div class="bar">${slots().map(s => `<button type="button" class="sm" data-slot="${s}">Next ${new Date('2000-01-01T' + s).toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' })}</button>`).join('')}<button type="button" class="sm ghost" id="sslots">Change my usual times</button></div>
        <label style="max-width:320px">Date and time (your computer's time zone)<input type="datetime-local" id="sat" value="${esc(d.at || '')}"></label></div>
      <div class="bar" style="margin-top:16px"><button class="pri" id="sgo">Post</button><span class="meta" id="sprog" role="status"></span></div>
    </form>
    <div class="sec"><h3>Scheduled and recent posts</h3><div class="list" id="slist"></div></div>
    <div class="sec"><h3>Connected channels</h3><div class="list" id="schan"></div>
      <p class="meta">First-time setup (free developer accounts for each platform) is explained step by step in <a href="https://github.com/bestmb13-coder/BMB/blob/main/SOCIAL-SETUP.md" target="_blank" rel="noopener" style="color:var(--gold2)">the setup guide</a>.</p></div>`;
    drawChannels(); drawList(); drawTikTok(); bind(); updateButton();
  }

  function drawChannels() {
    const esc = B.esc, el = document.getElementById('schan');
    el.innerHTML = CH.map(c => {
      const a = connected(c.p), ready = info.configured[c.provider];
      const action = !ready ? `<span class="tag r">Setup needed</span>` : a
        ? `<span class="bar" style="margin:0"><button class="sm" data-connect="${c.provider}">Reconnect</button><button class="sm ghost" data-disc="${c.p}">Disconnect</button></span>`
        : `<button class="sm pri" data-connect="${c.provider}">Connect</button>`;
      return `<div class="row"><div><b>${c.name}</b> ${a ? `<span class="tag g">Connected</span> <span class="meta">${esc(a.name || '')}</span>` : '<span class="meta">Not connected</span>'}</div>${action}</div>`;
    }).join('') + `<div class="row"><div><b>Snapchat</b> <span class="meta">Snapchat doesn't let outside tools post, so this one stays by hand.</span></div></div>`;
  }

  function drawTikTok() {
    const box = document.getElementById('stt');
    if (!box) return;
    const on = document.querySelector('#splat input[value="tiktok"]')?.checked;
    if (!on) { box.innerHTML = ''; return }
    const esc = B.esc, t = draft.tiktok || (draft.tiktok = { mode: lsGet('bmb_tt_mode', 'draft') });
    const labels = { PUBLIC_TO_EVERYONE: 'Everyone', MUTUAL_FOLLOW_FRIENDS: 'Friends', FOLLOWER_OF_CREATOR: 'Followers', SELF_ONLY: 'Only me' };
    const ci = tiktok || {};
    box.innerHTML = `<div class="sec" style="margin-top:12px"><h3>TikTok</h3>
      ${ci.error ? `<p class="n">${esc(ci.error)}</p>` : `<p class="meta">Posting as <b>${esc(ci.nickname || connected('tiktok')?.name || 'your TikTok account')}</b>${ci.max_seconds ? ` · videos up to ${Math.floor(ci.max_seconds / 60)} min ${ci.max_seconds % 60 ? (ci.max_seconds % 60) + ' s' : ''}` : ''}</p>`}
      <div class="chk"><label><input type="radio" name="ttmode" value="draft" ${t.mode === 'draft' ? 'checked' : ''}> Send to my TikTok app, I press Post there <span class="meta">(works right away)</span></label>
      <label><input type="radio" name="ttmode" value="direct" ${t.mode === 'direct' ? 'checked' : ''}> Post directly <span class="meta">(public only after TikTok approves your app)</span></label></div>
      ${t.mode === 'direct' ? `<div class="fg" style="margin-top:10px"><label>Who can see this video<select id="ttpriv" required><option value="">Choose…</option>${(ci.privacy || []).map(o => `<option value="${esc(o)}" ${t.privacy === o ? 'selected' : ''} ${o === 'SELF_ONLY' && t.branded ? 'disabled' : ''}>${esc(labels[o] || o)}</option>`).join('')}</select></label></div>
      <div class="chk" style="margin-top:8px"><span class="meta">Allow viewers to:</span>
        <label><input type="checkbox" id="ttcom" ${t.comment ? 'checked' : ''} ${ci.comment_disabled ? 'disabled' : ''}> Comment</label>
        <label><input type="checkbox" id="ttduet" ${t.duet ? 'checked' : ''} ${ci.duet_disabled ? 'disabled' : ''}> Duet</label>
        <label><input type="checkbox" id="ttstitch" ${t.stitch ? 'checked' : ''} ${ci.stitch_disabled ? 'disabled' : ''}> Stitch</label></div>
      <div class="chk" style="margin-top:8px"><label><input type="checkbox" id="ttpromo" ${t.promo ? 'checked' : ''}> This video promotes a brand, product or service</label></div>
      ${t.promo ? `<div class="chk" style="margin-top:6px;padding-inline-start:26px"><label><input type="checkbox" id="ttyour" ${t.yourBrand ? 'checked' : ''}> Your brand <span class="meta">(labelled “Promotional content”)</span></label><label><input type="checkbox" id="ttbranded" ${t.branded ? 'checked' : ''}> Branded content <span class="meta">(labelled “Paid partnership”)</span></label></div>` : ''}
      <p class="meta" style="margin-top:8px">By posting, you agree to TikTok's <a href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/en" target="_blank" rel="noopener" style="color:var(--gold2)">Music Usage Confirmation</a>${t.branded ? ' and <a href="https://www.tiktok.com/legal/page/global/bc-policy/en" target="_blank" rel="noopener" style="color:var(--gold2)">Branded Content Policy</a>' : ''}. TikTok may take a few minutes to process the video before it appears on your profile.</p>` : ''}
    </div>`;
    box.querySelectorAll('[name=ttmode]').forEach(r => r.onchange = () => { t.mode = r.value; lsSet('bmb_tt_mode', r.value); drawTikTok(); updateButton() });
    const bindCk = (id, k) => { const e = document.getElementById(id); if (e) e.onchange = () => { t[k] = e.checked; if (k === 'promo' || k === 'branded') { if (k === 'promo' && !e.checked) { t.yourBrand = t.branded = false } if (t.branded && t.privacy === 'SELF_ONLY') t.privacy = ''; drawTikTok() } updateButton() } };
    bindCk('ttcom', 'comment'); bindCk('ttduet', 'duet'); bindCk('ttstitch', 'stitch'); bindCk('ttpromo', 'promo'); bindCk('ttyour', 'yourBrand'); bindCk('ttbranded', 'branded');
    const pv = document.getElementById('ttpriv'); if (pv) pv.onchange = () => { t.privacy = pv.value; updateButton() };
  }

  function drawList() {
    const esc = B.esc, el = document.getElementById('slist');
    if (!el) return;
    const name = p => CH.find(c => c.p === p)?.name || p;
    el.innerHTML = posts.length ? posts.map(p => {
      const ts = [...p.social_targets].sort((a, b) => CH.findIndex(c => c.p === a.platform) - CH.findIndex(c => c.p === b.platform));
      const waiting = ts.some(t => t.status === 'Waiting' && !t.step), busy = ts.some(t => t.status === 'Posting');
      const future = new Date(p.run_at) > Date.now();
      return `<div class="row" style="align-items:flex-start"><div style="flex:1 1 320px">
        <b>${future && waiting ? 'Scheduled for ' : ''}${esc(nice(p.run_at))}</b> <span class="meta">${esc(p.video_name || 'video')}${p.video_size ? ' · ' + mb(p.video_size) : ''}</span>
        <div class="meta" style="white-space:pre-wrap;max-height:3.2em;overflow:hidden">${esc(p.caption || p.title || '')}</div>
        <div class="tags">${ts.map(t => `<span class="tag${ST[t.status]}" title="${esc(t.error || t.state?.note || '')}">${esc(name(t.platform))}: ${t.status === 'Posting' ? 'Posting…' : esc(t.status)}</span>${t.result_url ? ` <a class="sm" href="${esc(t.result_url)}" target="_blank" rel="noopener" style="color:var(--gold2);font-size:13px">Open</a>` : ''}${t.status === 'Failed' || t.status === 'Cancelled' ? ` <button type="button" class="sm ghost" data-retry="${t.id}">Retry</button>` : ''}`).join(' ')}</div>
        ${ts.filter(t => t.error || t.state?.note).map(t => `<div class="${t.error ? 'n' : 'meta'}" style="font-size:13px;margin-top:4px">${esc(name(t.platform))}: ${esc(t.error || t.state.note)}</div>`).join('')}
      </div><div class="bar" style="margin:0">${p.video_path ? `<button type="button" class="sm" data-snap="${p.id}">Save for Snapchat</button>` : ''}${p.caption ? `<button type="button" class="sm ghost" data-copy="${p.id}">Copy caption</button>` : ''}${waiting && !busy ? `<button type="button" class="sm ghost" data-cancel="${p.id}">Cancel</button>` : ''}${!busy ? `<button type="button" class="sm ghost" data-del="${p.id}">Delete</button>` : ''}</div></div>`;
    }).join('') : '<div class="empty">Nothing posted yet.</div>';
  }

  function chosen() { return [...document.querySelectorAll('#splat input:checked')].map(i => i.value) }
  function updateButton() {
    const b = document.getElementById('sgo'); if (!b) return;
    const n = chosen().length, later = document.querySelector('[name=swhen]:checked')?.value === 'later', at = document.getElementById('sat')?.value;
    b.textContent = n ? (later ? (at ? `Schedule for ${nice(new Date(at))} on ${n} channel${n > 1 ? 's' : ''}` : 'Pick a time') : `Post now to ${n} channel${n > 1 ? 's' : ''}`) : 'Pick at least one channel';
  }

  function bind() {
    const esc = B.esc;
    const cap = document.getElementById('scap'), cnt = document.getElementById('scount'), vid = document.getElementById('sv');
    const count = () => { const n = cap.value.length; cnt.textContent = `${n} / 2,200 characters` + (n > 2200 ? ' (too long)' : '') }; count();
    cap.oninput = () => { draft.caption = cap.value; count() };
    document.getElementById('stitle').oninput = e => draft.title = e.target.value;
    vid.onchange = () => {
      const f = vid.files[0], el = document.getElementById('svinfo'); el.innerHTML = ''; if (!f) return;
      const v = document.createElement('video'), u = URL.createObjectURL(f); v.preload = 'metadata'; v.muted = true; v.src = u;
      v.onloadedmetadata = () => {
        const s = Math.round(v.duration), w = v.videoWidth, h = v.videoHeight, warn = [];
        if (s > 90) warn.push('Longer than 90 seconds: Facebook will post it as a regular Page video instead of a Reel.');
        if (s > 180) warn.push('Longer than 3 minutes: YouTube will post it as a normal video, not a Short.');
        if (s > 900) warn.push('Longer than 15 minutes: Instagram will refuse it.');
        if (tiktok?.max_seconds && s > tiktok.max_seconds) warn.push(`Longer than your TikTok limit (${tiktok.max_seconds} seconds).`);
        if (w && h && w >= h) warn.push('This video is not vertical. It will still post, but Reels, Shorts and TikTok look best at 9:16.');
        el.innerHTML = `${esc(f.name)} · ${mb(f.size)} · ${Math.floor(s / 60)}:${pad(s % 60)}${w ? ` · ${w}×${h}` : ''}` + warn.map(x => `<div class="n">${esc(x)}</div>`).join('');
        URL.revokeObjectURL(u);
      };
      v.onerror = () => { el.textContent = `${f.name} · ${mb(f.size)}`; URL.revokeObjectURL(u) };
      if (f.size > 50 * 1048576) el.insertAdjacentHTML('beforeend', '<div class="n">Over 50 MB. The free Supabase plan only takes videos up to 50 MB; export at 1080p to make it smaller, or upgrade Supabase to Pro.</div>');
    };
    document.getElementById('splat').onchange = () => { draft.platforms = chosen(); drawTikTok(); updateButton() };
    document.querySelectorAll('[name=swhen]').forEach(r => r.onchange = () => { draft.when = r.value; document.getElementById('slater').hidden = r.value !== 'later'; if (r.value === 'later' && !document.getElementById('sat').value) { document.getElementById('sat').value = draft.at = localInput(nextSoonest()) } updateButton() });
    document.getElementById('sat').oninput = e => { draft.at = e.target.value; updateButton() };
    document.querySelectorAll('[data-slot]').forEach(b => b.onclick = () => { document.getElementById('sat').value = draft.at = localInput(nextSlot(b.dataset.slot)); updateButton() });
    document.getElementById('sslots').onclick = () => B.dialog(`<h3>Your usual posting times</h3><p class="meta">These make the “Next …” buttons. Saved on this computer.</p>${slots().map((s, i) => `<label>Time ${i + 1}<input type="time" data-t value="${s}"></label>`).join('')}<div class="bar"><button class="pri" data-save>Save</button><button data-close>Cancel</button></div>`, (box, close) => {
      box.querySelector('[data-save]').onclick = () => { lsSet('bmb_slots', [...box.querySelectorAll('[data-t]')].map(i => i.value).filter(Boolean)); close(); draw() };
    });
    document.getElementById('sp').onsubmit = e => { e.preventDefault(); submit(e.submitter || document.getElementById('sgo')) };
    app.onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      const d = b.dataset;
      if (d.connect) B.withBusy(b, async () => { const r = await sfn('connect', { provider: d.connect, back: location.origin + location.pathname }); location.href = r.url });
      else if (d.disc) B.confirmBox(d.disc === 'facebook' || d.disc === 'instagram' ? 'Disconnect Facebook and Instagram? Scheduled posts to them will fail until you connect again.' : 'Disconnect this channel? Scheduled posts to it will fail until you connect again.', 'Disconnect', () => B.withBusy(b, async () => { await sfn('disconnect', { platform: d.disc }); if (d.disc === 'tiktok') tiktok = null; await refresh() }));
      else if (d.retry) B.withBusy(b, async () => { await sfn('retry', { target_id: d.retry }); B.toast('Trying again'); await refresh() });
      else if (d.cancel) B.confirmBox('Cancel this scheduled post on every channel?', 'Cancel post', () => B.withBusy(b, async () => { await sfn('cancel', { post_id: d.cancel }); await refresh() }));
      else if (d.del) B.confirmBox('Remove this post from the list and delete the stored video? Anything already posted stays on the channels.', 'Delete', () => B.withBusy(b, async () => { await sfn('delete', { post_id: d.del }); await refresh() }));
      else if (d.copy) { const p = posts.find(x => x.id === d.copy); navigator.clipboard?.writeText(p.caption).then(() => B.toast('Caption copied'), () => B.toast('Could not copy')) }
      else if (d.snap) B.withBusy(b, async () => {
        const p = posts.find(x => x.id === d.snap);
        const r = await B.api('/storage/v1/object/sign/social-videos/' + p.video_path, { method: 'POST', body: { expiresIn: 600 } });
        navigator.clipboard?.writeText(p.caption || '').catch(() => {});
        const a = document.createElement('a'); a.href = B.CFG.url + '/storage/v1' + r.signedURL + '&download=' + encodeURIComponent(p.video_name || 'video.mp4'); document.body.append(a); a.click(); a.remove();
        B.toast('Video downloading and caption copied. Open Snapchat on your phone to post it.');
      });
    };
  }
  function nextSoonest() { return slots().map(nextSlot).sort((a, b) => a - b)[0] || new Date(Date.now() + 3600000) }

  async function refresh() { await loadAll(); draw() }

  async function pickPage(k) {
    let r; try { r = await sfn('meta_pages', { k }) } catch (e) { return B.toast(e.message) }
    const esc = B.esc;
    B.dialog(`<h3>Which Facebook Page?</h3><p class="meta">You manage more than one Page. Pick the bureau's Page. Its linked Instagram account is connected too.</p><div class="list">${r.pages.map(p => `<button class="row" style="text-align:start" data-pg="${esc(p.id)}"><span><b>${esc(p.name)}</b><br><span class="meta">${p.instagram ? 'Instagram: @' + esc(p.instagram) : 'No Instagram linked'}</span></span></button>`).join('')}</div><div class="bar"><button data-close>Cancel</button></div>`, (box, close) => {
      box.onclick = e => { const b = e.target.closest('[data-pg]'); if (!b) return; B.withBusy(b, async () => { const x = await sfn('meta_pick', { k, page_id: b.dataset.pg }); close(); B.toast(x.instagram ? 'Facebook and Instagram connected' : 'Facebook connected (no Instagram linked to that Page)'); await refresh() }) };
    });
  }

  // ---------- post ----------
  async function submit(btn) {
    const f = document.getElementById('sv').files[0], platforms = chosen(), prog = document.getElementById('sprog');
    if (!f) return B.toast('Choose a video first');
    if (!/\.(mp4|mov)$/i.test(f.name)) return B.toast('Use an MP4 or MOV video');
    if (!platforms.length) return B.toast('Pick at least one channel');
    const later = document.querySelector('[name=swhen]:checked').value === 'later';
    let runAt = new Date();
    if (later) {
      const v = document.getElementById('sat').value; if (!v) return B.toast('Pick a date and time');
      runAt = new Date(v); if (runAt < Date.now() - 60000) return B.toast('That time has already passed');
    }
    const t = draft.tiktok || {};
    if (platforms.includes('tiktok') && t.mode === 'direct') {
      if (!t.privacy) return B.toast('Choose who can see the TikTok video');
      if (t.promo && !t.yourBrand && !t.branded) return B.toast('TikTok: tick “Your brand” or “Branded content”, or untick the promotion box');
    }
    const caption = document.getElementById('scap').value.trim();
    btn.disabled = true;
    try {
      await B.fresh();
      const ext = /\.mov$/i.test(f.name) ? 'mov' : 'mp4';
      const path = runAt.getFullYear() + '-' + pad(runAt.getMonth() + 1) + '/' + crypto.randomUUID() + '.' + ext;
      await new Promise((res, rej) => {
        const x = new XMLHttpRequest();
        x.open('POST', B.CFG.url + '/storage/v1/object/social-videos/' + path);
        x.setRequestHeader('apikey', B.CFG.key); x.setRequestHeader('Authorization', 'Bearer ' + B.sess().access_token);
        x.setRequestHeader('Content-Type', ext === 'mov' ? 'video/quicktime' : 'video/mp4'); x.setRequestHeader('x-upsert', 'false');
        x.upload.onprogress = e => { if (e.lengthComputable) prog.textContent = `Uploading video… ${Math.round(e.loaded / e.total * 100)}%` };
        x.onload = () => { if (x.status < 300) return res(); let m = ''; try { const j = JSON.parse(x.responseText); m = j.message || j.error } catch (e) {} rej(Error(/exceeded|too large|413/i.test(m + x.status) ? 'The video is too large for your Supabase plan (50 MB on the free plan).' : 'Upload failed: ' + (m || x.status))) };
        x.onerror = () => rej(Error('Upload failed. Check your internet connection and try again.'));
        x.send(f);
      });
      prog.textContent = later ? 'Scheduling…' : 'Starting to post…';
      await sfn('create', {
        video_path: path, video_name: f.name, video_size: f.size, caption, title: document.getElementById('stitle').value.trim(),
        platforms, run_at: runAt.toISOString(),
        options: { tiktok: { mode: t.mode, privacy: t.privacy, comment: t.comment, duet: t.duet, stitch: t.stitch, yourBrand: t.promo && t.yourBrand, branded: t.promo && t.branded } },
      });
      B.toast(later ? 'Scheduled for ' + nice(runAt) : 'Posting now. Each channel shows “Posted” when it is done (usually 1 to 5 minutes).');
      draft = null;
      await refresh();
    } catch (e) { prog.textContent = ''; B.toast(e.message) } finally { btn.disabled = false }
  }

  window.BMBsocial = page;
})();

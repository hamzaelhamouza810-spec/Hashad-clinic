/* Hashad Clinic — standalone client (vanilla JS, no build step).
   Capacitor-compatible: this folder (public/) is the web client (www/). */
'use strict';

const app = document.getElementById('app');
const SECTIONS = {
  children: { label: 'أطفال', desc: 'مسالك الأطفال' },
  tumors: { label: 'أورام', desc: 'أورام المسالك البولية' },
  women: { label: 'سيدات', desc: 'مسالك السيدات' },
  andro: { label: 'ذكوره وعقم وبروستاتا', desc: 'ذكوره وعقم وبروستاتا' },
  other: { label: 'اخري', desc: 'باقي شكاوى المسالك' },
};

const S = {
  view: 'home',
  section: null,
  patientToken: localStorage.getItem('hashad.patientToken') || '',
  patient: null,
  doctorToken: sessionStorage.getItem('hashad.doctorToken') || '',
  docTab: 'dash',
  chatSection: 'other',
  docConvId: null,
  poll: null,
  hasPin: null,
};

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fmtTime(iso) {
  if (!iso) return '';
  try { return new Date(iso).toLocaleString('ar-EG-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' }); }
  catch { return iso; }
}
function fmtDate(iso) {
  if (!iso) return '';
  try { return new Date(iso).toLocaleDateString('ar-EG-u-nu-latn', { dateStyle: 'medium' }); }
  catch { return iso; }
}
function bufToB64url(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlToBuf(s) {
  s = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}
function jsonToPublicKeyOptions(options) {
  const o = { ...options, challenge: b64urlToBuf(options.challenge) };
  if (o.allowCredentials) o.allowCredentials = o.allowCredentials.map((c) => ({ ...c, id: b64urlToBuf(c.id) }));
  if (o.excludeCredentials) o.excludeCredentials = o.excludeCredentials.map((c) => ({ ...c, id: b64urlToBuf(c.id) }));
  if (o.user && o.user.id) o.user = { ...o.user, id: b64urlToBuf(o.user.id) };
  return o;
}
function credentialToJson(cred) {
  const r = cred.response;
  const out = { id: cred.id, rawId: bufToB64url(cred.rawId), type: cred.type, response: {} };
  if (r.attestationObject) out.response.attestationObject = bufToB64url(r.attestationObject);
  if (r.clientDataJSON) out.response.clientDataJSON = bufToB64url(r.clientDataJSON);
  if (r.authenticatorData) out.response.authenticatorData = bufToB64url(r.authenticatorData);
  if (r.signature) out.response.signature = bufToB64url(r.signature);
  if (r.userHandle) out.response.userHandle = bufToB64url(r.userHandle);
  if (cred.authenticatorAttachment) out.authenticatorAttachment = cred.authenticatorAttachment;
  return out;
}
function stopPoll() { if (S.poll) { clearInterval(S.poll); S.poll = null; } }
function startPoll(fn, ms) { stopPoll(); S.poll = setInterval(fn, ms); }

async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (opts.token) headers.Authorization = 'Bearer ' + opts.token;
  const res = await fetch(path, { method: opts.method || 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.message || data.error || 'حصل خطأ'); e.code = res.status; e.data = data; throw e; }
  return data;
}
function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}
function showErr(msg) {
  const el = document.getElementById('errbox');
  if (el) { el.textContent = msg; el.style.display = 'block'; }
  else alert(msg);
}
function topbar(title, sub, rightHtml) {
  return `<div class="topbar"><div class="inner"><div><h1>${esc(title)}</h1><div class="sub">${esc(sub || '')}</div></div><div>${rightHtml || ''}</div></div></div>`;
}
function adHtml(a, token) {
  // Public ad images (/ad-images/) need no token; old private ones do.
  const img = a.image_url ? (a.image_url.startsWith('/ad-images/')
    ? `<img src="${esc(a.image_url)}" alt="">`
    : `<img src="${esc(a.image_url)}${a.image_url.includes('?') ? '&' : '?'}token=${encodeURIComponent(token || '')}" alt="">`) : '';
  const link = a.link ? `<div style="margin-top:6px"><a href="${esc(a.link)}" target="_blank" rel="noopener">افتح الرابط</a></div>` : '';
  return `<div class="ad"><div class="ad-label">إعلان</div><div class="ad-title">${esc(a.title)}</div>
    ${a.text ? `<div>${esc(a.text)}</div>` : ''}${img}${link}
    ${a.is_medicine ? `<div class="med-note">إعلان — وليس توصية طبية من الدكتور</div>` : ''}</div>`;
}
async function loadAds(placement) {
  try {
    const t = S.patientToken ? '&token=' + encodeURIComponent(S.patientToken) : '';
    const d = await api('/api/ads?placement=' + placement + t);
    return (d.ads || []).map((a) => adHtml(a, S.patientToken)).join('');
  } catch { return ''; }
}

// ---------------- HOME ----------------
async function viewHome() {
  stopPoll();
  S.view = 'home';
  const ads = await loadAds('home');
  app.innerHTML = topbar('Hashad Clinic', 'الشات مفتوح 24 ساعة — والدكتور بيرد خلال 24 ساعة', '') +
    `<div class="wrap">
      <div class="card center"><h2>اختار القسم حسب شكوتك</h2>
      <p class="muted">دوس على الدايرة المناسبة، وبعدين سجّل باسمك ورقم تليفونك.</p></div>
      <div class="circles">${Object.entries(SECTIONS).map(([k, v]) => `
        <button class="circle" onclick="pickSection('${k}')">
          <div class="t">${v.label}</div><div class="d">${v.desc}</div>
        </button>`).join('')}</div>
      ${ads}
      <div class="card center">
        <p>سجّلت قبل كده؟ <button class="linkbtn" onclick="viewReturning()">دخول برقمي</button></p>
        <p class="muted small">الحالات الطارئة: علّم رسالتك إنها طارئة والدكتور هيرد عليك فورًا.</p>
      </div>
      <div class="footer">Hashad clinic - عيادة الدكتور عبدالمنعم حشاد للمسالك البولية</div>
    </div>`;
}
function pickSection(key) {
  S.section = key;
  S.chatSection = key;
  if (S.patientToken) { viewPatient(); return; }
  viewRegister();
}
async function viewRegister() {
  stopPoll();
  S.view = 'register';
  const sec = SECTIONS[S.section] || SECTIONS.other;
  app.innerHTML = topbar('تسجيل مريض جديد', 'قسم: ' + sec.label, `<button onclick="viewHome()">رجوع</button>`) +
    `<div class="wrap"><div class="card">
      <h2>سجّل باسمك ورقم تليفونك</h2>
      <div class="err" id="errbox" style="display:none"></div>
      <div class="field"><label>الاسم</label><input id="f-name" type="text" placeholder="اسمك الكامل" autocomplete="name"></div>
      <div class="field"><label>رقم الموبايل</label><input id="f-phone" type="tel" dir="ltr" style="text-align:right" placeholder="+201001234567" autocomplete="tel">
      <div class="hint">بنفس الرقم تقدر ترجع تدخل بعد كده وترجع كل بياناتك.</div></div>
      <div style="background:#fff8e1;border:1px solid #e0a800;border-radius:10px;padding:12px;margin:14px 0;font-size:15px;line-height:1.8">أي استفسار أونلاين بدون كشف طبي مني هو نصيحة لا تغني عن الكشف الطبي، وأنه في الحالات الطارئة التوجه لأقرب مستشفى هو الحل الأفضل ١٠٠٪</div>
      <label style="display:flex;gap:8px;align-items:flex-start;font-size:16px;line-height:1.6;margin-bottom:12px;cursor:pointer"><input id="f-agree" type="checkbox" style="width:20px;height:20px;margin-top:3px;flex-shrink:0"> أوافق على ما سبق</label>
      <button class="btn" onclick="doRegister()">دخول</button>
      <p class="center" style="margin-top:12px"><button class="linkbtn" onclick="viewReturning()">سجّلت قبل كده؟ دخول برقمي</button></p>
    </div></div>`;
  document.getElementById('f-name').focus();
}
async function doRegister() {
  const name = document.getElementById('f-name').value.trim();
  const phone = document.getElementById('f-phone').value.trim();
  if (!document.getElementById('f-agree').checked) { showErr('لازم توافق على التنبيه الأول عشان تكمل التسجيل'); return; }
  try {
    const d = await api('/api/patient/register', { method: 'POST', body: { name, phone, section: S.section || 'other', agree: true } });
    S.patientToken = d.token;
    S.patient = d.patient;
    localStorage.setItem('hashad.patientToken', d.token);
    viewPatient();
  } catch (e) { showErr(e.message); }
}
async function viewReturning() {
  stopPoll();
  S.view = 'returning';
  app.innerHTML = topbar('دخول برقمك', 'المريض اللي سجّل قبل كده', `<button onclick="viewHome()">رجوع</button>`) +
    `<div class="wrap"><div class="card">
      <h2>دخول برقم تليفونك</h2>
      <p class="muted">اكتب نفس الرقم اللي سجّلت بيه، وكل بياناتك ومحادثاتك ومواعيدك هترجع.</p>
      <div class="err" id="errbox" style="display:none"></div>
      <div class="field"><label>رقم الموبايل</label><input id="f-phone" type="tel" dir="ltr" style="text-align:right" placeholder="+201001234567"></div>
      <button class="btn" onclick="doLogin()">دخول</button>
    </div></div>`;
  document.getElementById('f-phone').focus();
}
async function doLogin() {
  const phone = document.getElementById('f-phone').value.trim();
  try {
    const d = await api('/api/patient/login', { method: 'POST', body: { phone } });
    S.patientToken = d.token;
    S.patient = d.patient;
    localStorage.setItem('hashad.patientToken', d.token);
    viewPatient();
  } catch (e) { showErr(e.message); }
}
function patientLogout() {
  S.patientToken = '';
  S.patient = null;
  localStorage.removeItem('hashad.patientToken');
  viewHome();
}

// ---------------- PATIENT ----------------
async function viewPatient(tab) {
  stopPoll();
  S.view = 'patient';
  S.ptab = tab || S.ptab || 'chat';
  try {
    const me = await api('/api/patient/me', { token: S.patientToken });
    S.patient = me.patient;
  } catch { patientLogout(); return; }
  const ads = S.ptab === 'chat' ? '' : await loadAds('home');
  const p = S.patient;
  app.innerHTML = topbar('أهلًا ' + p.name, 'Hashad Clinic', `<button onclick="patientLogout()">خروج</button>`) +
    `<div class="wrap">
      <div class="tabs">
        <button class="${S.ptab === 'chat' ? 'on' : ''}" onclick="viewPatient('chat')">المحادثة</button>
        <button class="${S.ptab === 'appts' ? 'on' : ''}" onclick="viewPatient('appts')">مواعيدي</button>
        <button class="${S.ptab === 'rems' ? 'on' : ''}" onclick="viewPatient('rems')">تذكيراتي</button>
        <button class="${S.ptab === 'faqs' ? 'on' : ''}" onclick="viewPatient('faqs')">الأسئلة الشائعة</button>
        <button class="${S.ptab === 'rate' ? 'on' : ''}" onclick="viewPatient('rate')">قيّم زيارتك</button>
      </div>
      <div id="ptab-body"></div>
      ${ads}
    </div>`;
  if (S.ptab === 'chat') renderPatientChat();
  else if (S.ptab === 'appts') renderPatientAppts();
  else if (S.ptab === 'rems') renderPatientRems();
  else if (S.ptab === 'faqs') renderPatientFaqs();
  else renderPatientRate();
}
function sectionPicker(current) {
  return `<div class="field"><label>القسم</label><select id="chat-section" onchange="S.chatSection=this.value;renderPatientChat()">
    ${Object.entries(SECTIONS).map(([k, v]) => `<option value="${k}" ${k === current ? 'selected' : ''}>${v.label}</option>`).join('')}
  </select></div>`;
}
async function renderPatientChat() {
  const body = document.getElementById('ptab-body');
  if (!body) return;
  const sec = S.chatSection;
  let data;
  try { data = await api('/api/patient/conversation?section=' + sec, { token: S.patientToken }); }
  catch (e) { body.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  const chatAds = await loadAds('chat');
  const msgs = data.messages.map((m) => {
    const att = m.attachment_url ? `<img class="att" src="${esc(m.attachment_url)}?token=${encodeURIComponent(S.patientToken)}" alt="روشتة">` : '';
    const urg = m.urgent ? '<span class="urgent-tag">طارئة</span>' : '';
    const who = m.sender === 'patient' ? 'me' : 'them';
    return `<div class="msg ${who}">${m.body ? esc(m.body) : ''}${att}${urg}<div class="meta">${fmtTime(m.created_at)}</div></div>`;
  }).join('') || '<p class="muted center">لسه مفيش رسايل هنا — اكتب شكوتك تحت.</p>';
  body.innerHTML = `
    ${sectionPicker(sec)}
    <div class="card"><div class="chat" id="chat-box">${msgs}</div></div>
    ${chatAds}
    <div class="chatbox">
      <div class="err" id="errbox" style="display:none"></div>
      <div class="checkrow"><input type="checkbox" id="f-urgent"><label for="f-urgent"><b style="color:var(--red)">دي حالة طارئة</b> — الدكتور هيرد فورًا</label></div>
      <div class="row"><input type="text" id="f-msg" placeholder="اكتب رسالتك…" autocomplete="off">
      <button class="btn send" onclick="sendPatientMessage()">إرسال</button></div>
      <div style="margin-top:8px"><label class="linkbtn" for="f-photo">📎 ارفع صورة روشتة أو تحليل</label>
      <input type="file" id="f-photo" accept="image/*" style="display:none"></div>
      <div id="photo-preview" class="muted small"></div>
    </div>`;
  const box = document.getElementById('chat-box');
  if (box) box.scrollTop = box.scrollHeight;
  const input = document.getElementById('f-msg');
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendPatientMessage(); });
  document.getElementById('f-photo').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const dataUrl = await fileToDataUrl(f);
      const up = await api('/api/upload', { method: 'POST', token: S.patientToken, body: { dataUrl, filename: f.name } });
      document.getElementById('photo-preview').innerHTML = 'الصورة اترفعت — هتتبعت مع رسالتك الجاية. <span id="att-url" data-url="' + esc(up.url) + '"></span>';
    } catch (err) { showErr(err.message); }
  });
  startPoll(() => { if (S.view === 'patient' && S.ptab === 'chat') renderPatientChat(); }, 10000);
}
async function sendPatientMessage() {
  const input = document.getElementById('f-msg');
  const body = input.value.trim();
  const urgent = document.getElementById('f-urgent').checked;
  const attEl = document.getElementById('att-url');
  const attachmentUrl = attEl ? attEl.getAttribute('data-url') : '';
  if (!body && !attachmentUrl) return;
  try {
    await api('/api/patient/message', { method: 'POST', token: S.patientToken, body: { section: S.chatSection, body, urgent, attachmentUrl } });
    renderPatientChat();
  } catch (e) { showErr(e.message); }
}
async function renderPatientAppts() {
  const body = document.getElementById('ptab-body');
  if (!body) return;
  let appts = [];
  try { appts = (await api('/api/patient/appointments', { token: S.patientToken })).appointments; } catch (e) { body.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  body.innerHTML = `
    <div class="card"><h2>احجز معاد</h2>
      <div class="err" id="errbox" style="display:none"></div>
      <div class="field"><label>القسم</label><select id="b-section">
        ${Object.entries(SECTIONS).map(([k, v]) => `<option value="${k}" ${k === S.chatSection ? 'selected' : ''}>${v.label}</option>`).join('')}
      </select></div>
      <div class="field"><label>التاريخ والوقت</label><input id="b-dt" type="datetime-local"></div>
      <button class="btn" onclick="bookAppt()">احجز</button>
      <p class="muted small">المعاد لازم يكون في المستقبل، ومينفعش تحجز نفس المعاد مرتين.</p>
    </div>
    <h3>مواعيدي</h3>
    ${appts.length ? appts.map((a) => `
      <div class="item"><div class="spread"><div><div class="title">${esc(SECTIONS[a.section]?.label || a.section)}</div>
      <div class="meta">${fmtTime(a.datetime)} — ${a.status === 'pending' ? 'في الانتظار' : a.status === 'confirmed' ? 'مؤكد' : 'ملغي'}</div></div>
      ${(a.status === 'pending' || a.status === 'confirmed') ? `<button class="btn small danger" onclick="cancelAppt(${a.id})">إلغاء</button>` : ''}</div></div>`).join('')
    : '<p class="muted">مفيش مواعيد لسه.</p>'}`;
}
async function renderPatientRems() {
  const body = document.getElementById('ptab-body');
  if (!body) return;
  let rems = [];
  try { rems = (await api('/api/patient/reminders', { token: S.patientToken })).reminders; } catch (e) { body.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  body.innerHTML = rems.length ? rems.map((r) => `
    <div class="item"><div class="title">${r.kind === 'med' ? '💊 دواء' : '🗓️ متابعة'}</div>
    <div>${esc(r.text)}</div><div class="meta">${fmtTime(r.due_at)}</div></div>`).join('')
    : '<p class="muted center">مفيش تذكيرات ليك دلوقتي — الدكتور هيبعتلك تذكير بمعاد الدوا أو المتابعة.</p>';
}
async function bookAppt() {
  const section = document.getElementById('b-section').value;
  const datetime = document.getElementById('b-dt').value;
  try {
    await api('/api/patient/appointments', { method: 'POST', token: S.patientToken, body: { section, datetime } });
    renderPatientAppts();
  } catch (e) { showErr(e.message); }
}
async function cancelAppt(id) {
  if (!confirm('تلغي المعاد ده؟')) return;
  try { await api('/api/patient/appointments/' + id + '/cancel', { method: 'POST', token: S.patientToken }); renderPatientAppts(); }
  catch (e) { showErr(e.message); }
}
async function renderPatientFaqs() {
  const body = document.getElementById('ptab-body');
  if (!body) return;
  let faqs = [];
  try { faqs = (await api('/api/faqs?section=' + S.chatSection)).faqs; } catch { /* ignore */ }
  body.innerHTML = faqs.length ? faqs.map((f) => `
    <div class="item"><div class="title">${esc(f.question)}</div><div style="margin-top:6px;line-height:1.7">${esc(f.answer)}</div></div>`).join('')
    : '<p class="muted center">لسه مفيش أسئلة شائعة في القسم ده.</p>';
}
function renderPatientRate() {
  const body = document.getElementById('ptab-body');
  if (!body) return;
  body.innerHTML = `
    <div class="card center"><h2>قيّم زيارتك</h2>
      <p class="muted">تقييمك بيوصل للدكتور بس، عشان يطوّر من نفسه — مش ظاهر لأي مريض تاني.</p>
      <div class="err" id="errbox" style="display:none"></div>
      <div class="stars" id="stars">${[1, 2, 3, 4, 5].map((n) => `<span data-n="${n}" onclick="setStars(${n})">★</span>`).join('')}</div>
      <div class="field" style="text-align:right"><label>تعليق (اختياري)</label><textarea id="r-comment" rows="3"></textarea></div>
      <button class="btn" onclick="sendRating()">إرسال التقييم</button>
      <div id="rate-ok"></div>
    </div>`;
  S.stars = 0;
}
function setStars(n) {
  S.stars = n;
  document.querySelectorAll('#stars span').forEach((el) => el.classList.toggle('on', parseInt(el.dataset.n, 10) <= n));
}
async function sendRating() {
  if (!S.stars) { showErr('اختار عدد النجوم الأول'); return; }
  try {
    await api('/api/patient/rating', { method: 'POST', token: S.patientToken, body: { stars: S.stars, comment: document.getElementById('r-comment').value } });
    document.getElementById('rate-ok').innerHTML = '<div class="okmsg">شكرًا — وصل تقييمك للدكتور.</div>';
  } catch (e) { showErr(e.message); }
}

// ---------------- DOCTOR LOGIN ----------------
async function goDoctorLogin() {
  stopPoll();
  S.view = 'doctorLogin';
  let status;
  try { status = await api('/api/doctor/status'); } catch { status = { hasPin: true }; }
  S.hasPin = status.hasPin;
  S.pin = '';
  app.innerHTML = topbar('دخول الدكتور', 'Hashad Clinic', `<button onclick="viewHome()">رجوع</button>`) +
    `<div class="wrap"><div class="card center">
      <h2>${status.hasPin ? 'اكتب رمز الدكتور' : 'ظبط رمز الدكتور لأول مرة'}</h2>
      <p class="muted">${status.hasPin ? 'ادخل بالبصمة، أو بالرمز لو البصمة مش متاحة.' : 'اختار رمز من 4 لـ 8 أرقام (احتياطي للبصمة)، وبعد الدخول سجّل بصمتك من الإعدادات.'}</p>
      <div class="err" id="errbox" style="display:none"></div>
      <div class="pin-dots" id="pin-dots">${[0, 1, 2, 3, 4, 5, 6, 7].map(() => '<span></span>').join('')}</div>
      <div class="pinpad">
        ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button onclick="pinPress('${n}')">${n}</button>`).join('')}
        <button onclick="pinClear()">مسح</button>
        <button onclick="pinPress('0')">0</button>
        <button onclick="pinSubmit()">دخول</button>
      </div>
      ${window.PublicKeyCredential ? `<button class="btn" onclick="loginWithFingerprint()" style="margin-top:12px">🔒 دخول بالبصمة</button>
      <p class="muted small">البصمة هي طريقة الدخول الأساسية — لو مش مسجلة، ادخل بالرمز الأول وسجّلها من الإعدادات.</p>` : ''}
    </div></div>`;
  updatePinDots();
}
function updatePinDots() {
  const dots = document.querySelectorAll('#pin-dots span');
  dots.forEach((d, i) => d.classList.toggle('f', i < (S.pin || '').length));
}
function pinPress(d) {
  if ((S.pin || '').length >= 8) return;
  S.pin = (S.pin || '') + d;
  updatePinDots();
}
function pinClear() { S.pin = ''; updatePinDots(); }
async function pinSubmit() {
  if (!S.pin || S.pin.length < 4) { showErr('الرمز لازم يكون 4 أرقام على الأقل'); return; }
  try {
    const ep = S.hasPin ? '/api/doctor/login' : '/api/doctor/setup';
    const d = await api(ep, { method: 'POST', body: { pin: S.pin } });
    S.doctorToken = d.token;
    sessionStorage.setItem('hashad.doctorToken', d.token);
    S.pin = '';
    goDoctor('dash');
  } catch (e) { showErr(e.message); pinClear(); }
}
async function loginWithFingerprint() {
  try {
    const { options, challengeId } = await api('/api/doctor/webauthn/login-options', { method: 'POST' });
    const cred = await navigator.credentials.get({ publicKey: jsonToPublicKeyOptions(options) });
    const d = await api('/api/doctor/webauthn/login-verify', { method: 'POST', body: { challengeId, assertion: credentialToJson(cred) } });
    S.doctorToken = d.token;
    sessionStorage.setItem('hashad.doctorToken', d.token);
    goDoctor('dash');
  } catch (e) { showErr(e.message || 'مقدرتش أدخل بالبصمة — جرّب بالرمز'); }
}
async function registerFingerprint() {
  try {
    const { options, challengeId } = await docApi('/api/doctor/webauthn/register-options', { method: 'POST' });
    const cred = await navigator.credentials.create({ publicKey: jsonToPublicKeyOptions(options) });
    await docApi('/api/doctor/webauthn/register-verify', { method: 'POST', body: { challengeId, attestation: credentialToJson(cred) } });
    alert('اتسجّلت البصمة — من دلوقتي تقدر تدخل بيها');
    renderDocSettings(document.getElementById('doc-body'));
  } catch (e) { showErr(e.message || 'مقدرتش أسجّل البصمة'); }
}
async function deletePasskey(id) {
  if (!confirm('تحذف البصمة دي؟')) return;
  try { await docApi('/api/doctor/webauthn/passkeys/' + id, { method: 'DELETE' }); renderDocSettings(document.getElementById('doc-body')); }
  catch (e) { showErr(e.message); }
}
function doctorLogout() {
  api('/api/doctor/logout', { method: 'POST', token: S.doctorToken }).catch(() => {});
  S.doctorToken = '';
  sessionStorage.removeItem('hashad.doctorToken');
  viewHome();
}

// ---------------- DOCTOR DASHBOARD ----------------
function goDoctor(tab) {
  stopPoll();
  S.view = 'doctor';
  S.docTab = tab || 'dash';
  S.docConvId = null;
  renderDoctorShell();
  renderDoctorTab();
}
function renderDoctorShell() {
  const tabs = [
    ['dash', 'لوحة'], ['inbox', 'الرسايل'], ['cases', 'الحالات'], ['appts', 'المواعيد'],
    ['rems', 'التذكيرات'], ['faqs', 'الأسئلة الشائعة'], ['ads', 'الإعلانات'], ['ratings', 'التقييمات'], ['settings', 'الإعدادات'],
  ];
  app.innerHTML = topbar('لوحة الدكتور', 'Hashad Clinic', `<button onclick="doctorLogout()">خروج</button>`) +
    `<div class="wrap wide">
      <div class="tabs">${tabs.map(([k, l]) => `<button class="${S.docTab === k ? 'on' : ''}" onclick="goDoctor('${k}')">${l}</button>`).join('')}</div>
      <div id="doc-body"></div>
    </div>`;
}
function renderDoctorTab() {
  const b = document.getElementById('doc-body');
  if (!b) return;
  if (S.docTab === 'dash') renderDocDash(b);
  else if (S.docTab === 'inbox') renderDocInbox(b);
  else if (S.docTab === 'cases') renderDocCases(b);
  else if (S.docTab === 'appts') renderDocAppts(b);
  else if (S.docTab === 'rems') renderDocRems(b);
  else if (S.docTab === 'faqs') renderDocFaqs(b);
  else if (S.docTab === 'ads') renderDocAds(b);
  else if (S.docTab === 'ratings') renderDocRatings(b);
  else if (S.docTab === 'settings') renderDocSettings(b);
}
function docApi(path, opts = {}) { return api(path, { ...opts, token: S.doctorToken }); }
function errBox() { return `<div class="err" id="errbox" style="display:none"></div>`; }

async function renderDocDash(b) {
  try {
    const s = await docApi('/api/doctor/stats');
    const perSec = (rows) => Object.entries(SECTIONS).map(([k, v]) => {
      const r = (rows || []).find((x) => x.section === k);
      return `<div class="stat"><div class="n">${r ? r.c : 0}</div><div class="l">${v.label}</div></div>`;
    }).join('');
    b.innerHTML = `
      <div class="stats">
        <div class="stat"><div class="n">${s.patientsToday}</div><div class="l">مرضى جدد النهاردة</div></div>
        <div class="stat"><div class="n ${s.waitingMessages ? 'red' : ''}">${s.waitingMessages}</div><div class="l">رسايل مستنية</div></div>
        <div class="stat"><div class="n ${s.urgentWaiting ? 'red' : ''}">${s.urgentWaiting}</div><div class="l">رسايل طارئة مستنية</div></div>
        <div class="stat"><div class="n">${s.pendingAppointments}</div><div class="l">مواعيد في الانتظار</div></div>
        <div class="stat"><div class="n">${s.ratingsAvg ?? '—'}</div><div class="l">متوسط التقييم (${s.ratingsCount} تقييم)</div></div>
        <div class="stat"><div class="n">${s.upcomingFollowups.length}</div><div class="l">متابعات قربت (7 أيام)</div></div>
      </div>
      <h3>المحادثات حسب الدايرة</h3><div class="stats">${perSec(s.conversationsPerSection)}</div>
      <h3>الحالات حسب الدايرة</h3><div class="stats">${perSec(s.casesPerSection)}</div>
      <h3>متابعات قربت</h3>
      ${s.upcomingFollowups.length ? s.upcomingFollowups.map((c) => `
        <div class="item"><div class="title">${esc(c.name)}</div><div class="meta">${esc(SECTIONS[c.section]?.label || '')} — متابعة ${fmtDate(c.followup_date)} — ${esc(c.diagnosis || '')}</div></div>`).join('')
        : '<p class="muted">مفيش متابعات قريبة.</p>'}`;
  } catch (e) { b.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
async function renderDocInbox(b) {
  try {
    const d = await docApi('/api/doctor/inbox');
    if (!d.inbox.length) { b.innerHTML = '<p class="muted center">لسه مفيش رسايل.</p>'; return; }
    b.innerHTML = d.inbox.map((c) => `
      <div class="item ${c.urgent_unread ? 'urgent' : ''}" onclick="openDocConv(${c.id})" style="cursor:pointer">
        <div class="spread"><div class="title">${esc(c.name)} <span class="badge grey">${esc(SECTIONS[c.section]?.label || c.section)}</span></div>
        <div>${c.urgent_unread ? `<span class="badge red">طارئة مستنية (${c.urgent_unread})</span>` : c.unread ? `<span class="badge amber">غير مقروء (${c.unread})</span>` : ''}</div></div>
        <div class="meta">${esc(c.phone)} — ${esc(c.last_body || '')}</div>
        <div class="meta">${fmtTime(c.last_at)}</div>
      </div>`).join('');
    startPoll(() => { if (S.view === 'doctor' && S.docTab === 'inbox' && !S.docConvId) renderDocInbox(b); }, 15000);
  } catch (e) { b.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
async function openDocConv(id) {
  S.docConvId = id;
  const b = document.getElementById('doc-body');
  try {
    await docApi('/api/doctor/conversation/' + id + '/read', { method: 'POST' });
    const d = await docApi('/api/doctor/conversation/' + id);
    const c = d.conversation;
    b.innerHTML = `
      <button class="linkbtn" onclick="S.docConvId=null;renderDocInbox(document.getElementById('doc-body'))">← رجوع للرسايل</button>
      <div class="card"><h2>${esc(c.name)} <span class="badge grey">${esc(SECTIONS[c.section]?.label || c.section)}</span></h2>
      <p class="muted">${esc(c.phone)}</p>
      <div class="chat">${d.messages.map((m) => {
        const att = m.attachment_url ? `<img class="att" src="${esc(m.attachment_url)}?token=${encodeURIComponent(S.doctorToken)}" alt="روشتة">` : '';
        const urg = m.urgent ? '<span class="urgent-tag">طارئة</span>' : '';
        const who = m.sender === 'doctor' ? 'me' : 'them';
        return `<div class="msg ${who}">${m.body ? esc(m.body) : ''}${att}${urg}<div class="meta">${fmtTime(m.created_at)}</div></div>`;
      }).join('') || '<p class="muted">مفيش رسايل.</p>'}</div>
      <div class="chatbox"><div class="err" id="errbox" style="display:none"></div>
      <div class="row"><input type="text" id="d-reply" placeholder="اكتب ردك…" autocomplete="off">
      <button class="btn send" onclick="sendDoctorReply(${c.id})">إرسال</button></div></div>
      <p style="margin-top:10px"><button class="linkbtn" onclick="openPatientFile(${c.patient_id})">افتح الملف الطبي للمريض</button></p>
      </div>`;
    document.getElementById('d-reply').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendDoctorReply(c.id); });
    startPoll(() => { if (S.view === 'doctor' && S.docConvId === id) openDocConv(id); }, 12000);
  } catch (e) { b.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
async function sendDoctorReply(convId) {
  const input = document.getElementById('d-reply');
  const body = input.value.trim();
  if (!body) return;
  try { await docApi('/api/doctor/message', { method: 'POST', body: { conversationId: convId, body } }); openDocConv(convId); }
  catch (e) { showErr(e.message); }
}
async function openPatientFile(patientId) {
  const b = document.getElementById('doc-body');
  try {
    const d = await docApi('/api/doctor/patient/' + patientId);
    const p = d.patient;
    b.innerHTML = `
      <button class="linkbtn" onclick="goDoctor('inbox')">← رجوع</button>
      <div class="card"><h2>الملف الطبي — ${esc(p.name)}</h2><p class="muted">${esc(p.phone)} — مسجل من ${fmtDate(p.created_at)}</p><div style="margin-top:8px"><button class="btn small danger" onclick="deletePatient(${p.id}, '${esc(p.name).replace(/'/g, "")}')">حذف المريض وكل بياناته</button></div></div>
      <h3>الحالات والزيارات</h3>
      ${d.cases.length ? d.cases.map((c) => `
        <div class="item"><div class="title">${esc(c.diagnosis || 'حالة بدون تشخيص')} <span class="badge grey">${esc(SECTIONS[c.section]?.label || '')}</span></div>
        <div class="meta">السن: ${c.age ?? '—'} — متابعة: ${c.followup_date ? fmtDate(c.followup_date) : '—'}</div>
        <div>${esc(c.notes || '')}</div>
        ${c.visits.map((v) => `<div class="meta">زيارة ${fmtDate(v.visit_date)}: ${esc(v.notes || '')}${v.prescription_url ? ` — <a href="${esc(v.prescription_url)}?token=${encodeURIComponent(S.doctorToken)}" target="_blank">الروشتة</a>` : ''}</div>`).join('')}
        <div style="margin-top:8px" class="rowflex">
          <button class="btn small" onclick="toggleVisitForm(${c.id})">إضافة زيارة</button>
          <button class="btn small" onclick="toggleCaseEdit(${c.id})">تعديل الحالة</button>
          <button class="btn small danger" onclick="deleteCase(${c.id}, ${p.id})">حذف الحالة</button>
        </div>
        <div id="visit-form-${c.id}" style="display:none;margin-top:8px">
          <div class="field"><label>تاريخ الزيارة</label><input type="date" id="v-date-${c.id}" value="${new Date().toISOString().slice(0, 10)}"></div>
          <div class="field"><label>ملاحظات الزيارة</label><textarea id="v-notes-${c.id}" rows="2"></textarea></div>
          <div class="field"><label>صورة روشتة (اختياري)</label><input type="file" id="v-photo-${c.id}" accept="image/*"></div>
          <button class="btn small" onclick="addVisit(${c.id}, ${p.id})">حفظ الزيارة</button>
        </div>
        <div id="case-edit-${c.id}" style="display:none;margin-top:8px">
          <div class="field"><label>التشخيص</label><input id="e-diag-${c.id}" value="${esc(c.diagnosis || '')}"></div>
          <div class="field"><label>ملاحظات</label><textarea id="e-notes-${c.id}" rows="2">${esc(c.notes || '')}</textarea></div>
          <div class="rowflex">
            <div class="field" style="flex:1"><label>السن</label><input id="e-age-${c.id}" type="number" value="${c.age ?? ''}"></div>
            <div class="field" style="flex:2"><label>تاريخ المتابعة</label><input id="e-follow-${c.id}" type="date" value="${c.followup_date || ''}"></div>
          </div>
          <button class="btn small" onclick="saveCaseEdit(${c.id}, ${p.id})">حفظ التعديل</button>
        </div></div>`).join('')
        : '<p class="muted">مفيش حالات مسجلة للمريض ده.</p>'}
      <h3>المواعيد</h3>
      ${d.appointments.length ? d.appointments.map((a) => `<div class="item"><div class="meta">${esc(SECTIONS[a.section]?.label || '')} — ${fmtTime(a.datetime)} — ${a.status}</div></div>`).join('') : '<p class="muted">مفيش مواعيد.</p>'}
      <h3>التذكيرات</h3>
      ${d.reminders.length ? d.reminders.map((r) => `<div class="item"><div class="meta">${r.kind === 'med' ? 'دواء' : 'متابعة'} — ${esc(r.text)} — ${fmtDate(r.due_at)} ${r.done ? '(تم)' : ''}</div></div>`).join('') : '<p class="muted">مفيش تذكيرات.</p>'}
      <h3>التقييمات</h3>
      ${d.ratings.length ? d.ratings.map((r) => `<div class="item"><div class="title">${'★'.repeat(r.stars)}${'☆'.repeat(5 - r.stars)}</div><div>${esc(r.comment || '')}</div><div class="meta">${fmtTime(r.created_at)}</div></div>`).join('') : '<p class="muted">مفيش تقييمات.</p>'}`;
  } catch (e) { b.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
function toggleVisitForm(id) { const el = document.getElementById('visit-form-' + id); if (el) el.style.display = el.style.display === 'none' ? 'block' : 'none'; }
function toggleCaseEdit(id) { const el = document.getElementById('case-edit-' + id); if (el) el.style.display = el.style.display === 'none' ? 'block' : 'none'; }
async function addVisit(caseId, patientId) {
  let prescriptionUrl = '';
  const file = document.getElementById('v-photo-' + caseId).files[0];
  try {
    if (file) {
      const dataUrl = await fileToDataUrl(file);
      const up = await api('/api/upload', { method: 'POST', token: S.doctorToken, body: { dataUrl } });
      prescriptionUrl = up.url;
    }
    await docApi('/api/doctor/cases/' + caseId + '/visits', { method: 'POST', body: {
      visitDate: document.getElementById('v-date-' + caseId).value,
      notes: document.getElementById('v-notes-' + caseId).value,
      prescriptionUrl,
    } });
    openPatientFile(patientId);
  } catch (e) { showErr(e.message); }
}
async function saveCaseEdit(caseId, patientId) {
  try {
    await docApi('/api/doctor/cases/' + caseId, { method: 'PUT', body: {
      diagnosis: document.getElementById('e-diag-' + caseId).value,
      notes: document.getElementById('e-notes-' + caseId).value,
      age: document.getElementById('e-age-' + caseId).value,
      followupDate: document.getElementById('e-follow-' + caseId).value,
    } });
    openPatientFile(patientId);
  } catch (e) { showErr(e.message); }
}
async function deletePatient(patientId, name) {
  if (!confirm('تحذف المريض ' + name + ' وكل بياناته (الحالات والرسايل والمواعيد)؟ مفيش تراجع.')) return;
  try { await docApi('/api/doctor/patient/' + patientId, { method: 'DELETE' }); goDoctor('cases'); }
  catch (e) { showErr(e.message); }
}
async function deleteCase(caseId, patientId) {
  if (!confirm('تحذف الحالة دي وزياراتها؟ مفيش تراجع.')) return;
  try { await docApi('/api/doctor/cases/' + caseId, { method: 'DELETE' }); openPatientFile(patientId); }
  catch (e) { showErr(e.message); }
}
async function renderDocCases(b) {
  const q = S.caseQuery || '';
  let patients = [];
  try { patients = (await docApi('/api/doctor/patients?q=' + encodeURIComponent(q))).patients; } catch (e) { b.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  b.innerHTML = `
    <div class="card"><h2>إضافة حالة</h2>${errBox()}
      <div class="field"><label>الاسم</label><input id="c-name"></div>
      <div class="field"><label>التليفون</label><input id="c-phone" dir="ltr" style="text-align:right" placeholder="+201001234567"></div>
      <div class="rowflex">
        <div class="field" style="flex:1"><label>السن</label><input id="c-age" type="number" min="0" max="120"></div>
        <div class="field" style="flex:2"><label>القسم</label><select id="c-section">
          ${Object.entries(SECTIONS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}</select></div>
      </div>
      <div class="field"><label>التشخيص</label><input id="c-diag"></div>
      <div class="field"><label>ملاحظات</label><textarea id="c-notes" rows="2"></textarea></div>
      <div class="field"><label>تاريخ المتابعة</label><input id="c-follow" type="date"></div>
      <button class="btn" onclick="addCase()">حفظ الحالة</button>
    </div>
    <div class="field"><input id="case-search" placeholder="ابحث بالاسم أو التليفون…" value="${esc(q)}" oninput="S.caseQuery=this.value;renderDocCases(document.getElementById('doc-body'))"></div>
    <h3>المرضى المسجلين (${patients.length})</h3>
    ${patients.map((p) => `
      <div class="item"><div class="spread"><div><div class="title">${esc(p.name)}</div><div class="meta">${esc(p.phone)} — مسجل ${fmtDate(p.created_at)}</div></div>
      <button class="btn small" onclick="openPatientFile(${p.id})">الملف الطبي</button></div></div>`).join('') || '<p class="muted">مفيش مرضى.</p>'}`;
}
async function addCase() {
  const body = {
    name: document.getElementById('c-name').value,
    phone: document.getElementById('c-phone').value,
    age: document.getElementById('c-age').value,
    section: document.getElementById('c-section').value,
    diagnosis: document.getElementById('c-diag').value,
    notes: document.getElementById('c-notes').value,
    followupDate: document.getElementById('c-follow').value,
  };
  try {
    await docApi('/api/doctor/cases', { method: 'POST', body });
    renderDocCases(document.getElementById('doc-body'));
  } catch (e) { showErr(e.message); }
}
async function renderDocAppts(b) {
  try {
    const d = await docApi('/api/doctor/appointments');
    const rows = d.appointments;
    b.innerHTML = rows.length ? rows.map((a) => `
      <div class="item"><div class="spread"><div><div class="title">${esc(a.name)} <span class="badge grey">${esc(SECTIONS[a.section]?.label || '')}</span></div>
      <div class="meta">${fmtTime(a.datetime)} — ${a.status === 'pending' ? 'في الانتظار' : a.status === 'confirmed' ? 'مؤكد' : 'ملغي'}</div></div>
      <div class="rowflex">
        ${a.status === 'pending' ? `<button class="btn small" onclick="apptAct(${a.id},'confirm')">تأكيد</button>` : ''}
        ${a.status !== 'cancelled' ? `<button class="btn small danger" onclick="apptAct(${a.id},'cancel')">إلغاء</button>` : ''}
      </div></div></div>`).join('') : '<p class="muted center">مفيش مواعيد.</p>';
  } catch (e) { b.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
async function apptAct(id, act) {
  try { await docApi('/api/doctor/appointments/' + id + '/' + act, { method: 'POST' }); renderDocAppts(document.getElementById('doc-body')); }
  catch (e) { showErr(e.message); }
}
async function renderDocRems(b) {
  try {
    const [rems, pats] = await Promise.all([docApi('/api/doctor/reminders'), docApi('/api/doctor/patients')]);
    b.innerHTML = `
      <div class="card"><h2>تذكير جديد</h2>${errBox()}
        <div class="field"><label>المريض</label><select id="r-patient">
          ${pats.patients.map((p) => `<option value="${p.id}">${esc(p.name)} — ${esc(p.phone)}</option>`).join('') || '<option value="">مفيش مرضى لسه</option>'}
        </select></div>
        <div class="field"><label>النوع</label><select id="r-kind"><option value="med">دواء</option><option value="followup">متابعة</option></select></div>
        <div class="field"><label>النص</label><input id="r-text" placeholder="مثال: خد الدواء بعد الأكل"></div>
        <div class="field"><label>المعاد</label><input id="r-due" type="datetime-local"></div>
        <button class="btn" onclick="addReminder()">حفظ التذكير</button>
      </div>
      ${rems.reminders.map((r) => `
        <div class="item"><div class="spread"><div><div class="title">${esc(r.name)} — ${r.kind === 'med' ? 'دواء' : 'متابعة'}</div>
        <div class="meta">${esc(r.text)} — ${fmtTime(r.due_at)} ${r.done ? '— تم' : ''}</div></div>
        <button class="btn small danger" onclick="delReminder(${r.id})">حذف</button></div></div>`).join('') || '<p class="muted">مفيش تذكيرات.</p>'}`;
  } catch (e) { b.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
async function addReminder() {
  try {
    await docApi('/api/doctor/reminders', { method: 'POST', body: {
      patientId: parseInt(document.getElementById('r-patient').value, 10),
      kind: document.getElementById('r-kind').value,
      text: document.getElementById('r-text').value,
      dueAt: document.getElementById('r-due').value,
    } });
    renderDocRems(document.getElementById('doc-body'));
  } catch (e) { showErr(e.message); }
}
async function delReminder(id) {
  try { await docApi('/api/doctor/reminders/' + id, { method: 'DELETE' }); renderDocRems(document.getElementById('doc-body')); }
  catch (e) { showErr(e.message); }
}
async function renderDocFaqs(b) {
  try {
    const d = await docApi('/api/doctor/faqs');
    b.innerHTML = `
      <div class="card"><h2>سؤال شائع جديد</h2>${errBox()}
        <div class="field"><label>القسم</label><select id="f-section"><option value="all">كل الأقسام</option>
          ${Object.entries(SECTIONS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}</select></div>
        <div class="field"><label>السؤال</label><input id="f-q"></div>
        <div class="field"><label>الإجابة</label><textarea id="f-a" rows="3"></textarea></div>
        <button class="btn" onclick="addFaq()">حفظ</button>
      </div>
      ${d.faqs.map((f) => `
        <div class="item"><div class="title">${esc(f.question)} <span class="badge grey">${f.section === 'all' ? 'كل الأقسام' : esc(SECTIONS[f.section]?.label || '')}</span></div>
        <div>${esc(f.answer)}</div>
        <div style="margin-top:8px"><button class="btn small danger" onclick="delFaq(${f.id})">حذف</button></div></div>`).join('') || '<p class="muted">مفيش أسئلة شائعة.</p>'}`;
  } catch (e) { b.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
async function addFaq() {
  try {
    await docApi('/api/doctor/faqs', { method: 'POST', body: {
      section: document.getElementById('f-section').value,
      question: document.getElementById('f-q').value,
      answer: document.getElementById('f-a').value,
    } });
    renderDocFaqs(document.getElementById('doc-body'));
  } catch (e) { showErr(e.message); }
}
async function delFaq(id) {
  try { await docApi('/api/doctor/faqs/' + id, { method: 'DELETE' }); renderDocFaqs(document.getElementById('doc-body')); }
  catch (e) { showErr(e.message); }
}
async function renderDocAds(b) {
  try {
    const [d, pats] = await Promise.all([docApi('/api/doctor/ads'), docApi('/api/doctor/patients')]);
    const plist = pats.patients;
    b.innerHTML = `
      <div class="card"><h2>إعلان جديد</h2>${errBox()}
        <div class="field"><label>العنوان</label><input id="a-title"></div>
        <div class="field"><label>النص</label><textarea id="a-text" rows="2"></textarea></div>
        <div class="field"><label>رابط (اختياري)</label><input id="a-link" dir="ltr" style="text-align:right" placeholder="https://…"></div>
        <div class="field"><label>صورة الإعلان (اختياري)</label><input type="file" id="a-img" accept="image/*"></div>
        <div class="rowflex">
          <div class="field" style="flex:1"><label>يظهر فين</label><select id="a-place"><option value="both">الرئيسية والشات</option><option value="home">الرئيسية بس</option><option value="chat">الشات بس</option></select></div>
          <div class="field" style="flex:1"><label>نوع الإعلان</label><select id="a-med"><option value="0">منتج / طبيب آخر</option><option value="1">دواء (يظهر كإعلان واضح)</option></select></div>
        </div>
        <div class="field"><label>يظهر لمين؟ (سيب الكل فاضي = كل المرضى)</label>
          <div style="max-height:140px;overflow:auto;border:1px solid var(--line);border-radius:10px;padding:8px">
          ${plist.map((p) => `<label style="display:block;padding:4px 0"><input type="checkbox" class="a-target" value="${p.id}"> ${esc(p.name)} — ${esc(p.phone)}</label>`).join('') || '<span class="muted">مفيش مرضى لسه</span>'}
          </div></div>
        <button class="btn" onclick="addAd()">حفظ الإعلان</button>
      </div>
      ${d.ads.map((a) => `
        <div class="item"><div class="spread"><div><div class="title">${esc(a.title)} ${a.active ? '<span class="badge green">شغال</span>' : '<span class="badge grey">مطفي</span>'}</div>
        <div class="meta">${a.placement === 'both' ? 'الرئيسية والشات' : a.placement === 'home' ? 'الرئيسية' : 'الشات'} — ${a.is_medicine ? 'دواء' : 'عام'} — يستهدف: ${a.targets.length ? a.targets.length + ' مريض' : 'كل المرضى'}</div></div>
        <div class="rowflex">
          <button class="btn small" onclick="toggleAd(${a.id}, ${a.active ? 0 : 1})">${a.active ? 'إطفاء' : 'تشغيل'}</button>
          <button class="btn small danger" onclick="delAd(${a.id})">حذف</button>
        </div></div></div>`).join('') || '<p class="muted">مفيش إعلانات.</p>'}`;
  } catch (e) { b.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
async function addAd() {
  let imageUrl = '';
  const file = document.getElementById('a-img').files[0];
  try {
    if (file) {
      const dataUrl = await fileToDataUrl(file);
      const up = await api('/api/upload', { method: 'POST', token: S.doctorToken, body: { dataUrl, filename: file.name, scope: 'ad' } });
      imageUrl = up.url;
    }
    const targets = [...document.querySelectorAll('.a-target:checked')].map((el) => parseInt(el.value, 10));
    await docApi('/api/doctor/ads', { method: 'POST', body: {
      title: document.getElementById('a-title').value,
      text: document.getElementById('a-text').value,
      link: document.getElementById('a-link').value,
      imageUrl, placement: document.getElementById('a-place').value,
      isMedicine: document.getElementById('a-med').value === '1',
      targets,
    } });
    renderDocAds(document.getElementById('doc-body'));
  } catch (e) { showErr(e.message); }
}
async function toggleAd(id, active) {
  try { await docApi('/api/doctor/ads/' + id, { method: 'PUT', body: { active: !!active } }); renderDocAds(document.getElementById('doc-body')); }
  catch (e) { showErr(e.message); }
}
async function delAd(id) {
  if (!confirm('تحذف الإعلان ده؟')) return;
  try { await docApi('/api/doctor/ads/' + id, { method: 'DELETE' }); renderDocAds(document.getElementById('doc-body')); }
  catch (e) { showErr(e.message); }
}
async function renderDocRatings(b) {
  try {
    const d = await docApi('/api/doctor/ratings');
    b.innerHTML = `
      <div class="card"><h2>تقييمات المرضى — للدكتور بس</h2>
      <p>المتوسط: <b>${d.avg ?? '—'}</b> من 5 (${d.count} تقييم)</p></div>
      ${d.ratings.map((r) => `
        <div class="item"><div class="title">${esc(r.name)} — ${'★'.repeat(r.stars)}${'☆'.repeat(5 - r.stars)}</div>
        <div>${esc(r.comment || '')}</div><div class="meta">${fmtTime(r.created_at)}</div></div>`).join('') || '<p class="muted">مفيش تقييمات لسه.</p>'}`;
  } catch (e) { b.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
async function renderDocSettings(b) {
  let pushN = 0;
  try { pushN = (await docApi('/api/doctor/push-status')).subscriptions; } catch { /* ignore */ }
  const pushSupported = ('serviceWorker' in navigator) && ('PushManager' in window);
  b.innerHTML = `
    <div class="card"><h2>إشعارات الطوارئ</h2>
      <p>عشان رسايل الطوارئ توصلك حتى والتطبيق مقفول، فعّل الإشعارات على تليفونك من هنا.</p>
      <p class="muted">الأجهزة المشتركة في الإشعارات حاليًا: <b>${pushN}</b></p>
      ${pushSupported
        ? `<button class="btn" onclick="enablePush()">تفعيل إشعارات الطوارئ على الجهاز ده</button>`
        : `<p class="err">المتصفح ده مش بيدعم إشعارات الويب — جرّب من كروم على أندرويد، أو ضيف التطبيق للشاشة الرئيسية على آيفون.</p>`}
      <p class="muted small">ملحوظة: الإشعار بيوصلك من المتصفح نفسه، من غير واتساب ومن غير ما رقمك يظهر لحد.</p>
    </div>
    <div class="card"><h2>دخول بالبصمة</h2>
      <p class="muted">البصمة هي طريقة الدخول الأساسية للدكتور — سجّل بصمة جهازك هنا، وبعدها تدخل بيها من غير ما تكتب الرمز. الرمز بيفضل احتياطي لو البصمة مش متاحة.</p>
      <div id="passkey-list">جارٍ التحميل…</div>
      ${window.PublicKeyCredential
        ? `<button class="btn" onclick="registerFingerprint()">تسجيل بصمة جديدة</button>`
        : `<p class="err">المتصفح ده مش بيدعم البصمة (WebAuthn) — ادخل بالرمز.</p>`}
    </div>
    <div class="card"><h2>اسم العيادة</h2>${errBox()}
      <div class="field"><label>الاسم الظاهر للمرضى</label><input id="clinic-name" value=""></div>
      <button class="btn" onclick="saveClinicName()">حفظ الاسم</button>
    </div>
    <div class="card"><h2>نسخة احتياطية</h2>
      <p class="muted">نزّل نسخة من كل بيانات العيادة (مرضى، رسايل، حالات، مواعيد، إعلانات) واحتفظ بيها في مكان آمن — مهمة لو حصل أي مشكلة في الاستضافة.</p>
      <div class="rowflex">
        <button class="btn" onclick="downloadBackup()">تنزيل نسخة احتياطية</button>
        <label class="btn" for="restore-file" style="text-align:center;cursor:pointer">استعادة نسخة…</label>
        <input type="file" id="restore-file" accept="application/json" style="display:none">
      </div>
    </div>
    <div class="card"><h2>تغيير رمز الدكتور</h2>${errBox()}
      <div class="field"><label>الرمز القديم</label><input id="cp-old" type="password" inputmode="numeric" dir="ltr" style="text-align:right"></div>
      <div class="field"><label>الرمز الجديد (4 لـ 8 أرقام)</label><input id="cp-new" type="password" inputmode="numeric" dir="ltr" style="text-align:right"></div>
      <button class="btn" onclick="changePin()">تغيير الرمز</button>
    </div>
    <div class="card"><h2>الخصوصية</h2>
      <p class="muted">الملف الطبي والتقييمات للدكتور بس. بيانات المرضى مش بتتشارك مع المعلنين، والإعلانات مش بتظهر فيها بيانات طبية.</p>
    </div>`;
  // Load passkeys + clinic name after render.
  try {
    const st = await docApi('/api/doctor/status');
    const cn = document.getElementById('clinic-name');
    if (cn) cn.value = st.clinicName || '';
  } catch { /* ignore */ }
  try {
    const pk = await docApi('/api/doctor/webauthn/passkeys');
    const list = document.getElementById('passkey-list');
    if (list) {
      list.innerHTML = pk.passkeys.length ? pk.passkeys.map((p) => `
        <div class="item"><div class="spread"><div><div class="title">بصمة مسجلة</div>
        <div class="meta">اتسجلت ${fmtDate(p.created_at)}</div></div>
        <button class="btn small danger" onclick="deletePasskey(${p.id})">حذف</button></div></div>`).join('')
        : '<p class="muted">لسه مفيش بصمة مسجلة.</p>';
    }
  } catch { const list = document.getElementById('passkey-list'); if (list) list.innerHTML = '<p class="muted">مقدرتش أجيب البصمات المسجلة.</p>'; }
  const rf = document.getElementById('restore-file');
  if (rf) rf.addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const backup = JSON.parse(await f.text());
      await docApi('/api/doctor/restore', { method: 'POST', body: { backup } });
      alert('اترجّعت النسخة الاحتياطية');
      renderDocSettings(document.getElementById('doc-body'));
    } catch (err) { showErr(err.message || 'مقدرتش أرجّع النسخة'); }
  });
}
async function saveClinicName() {
  try {
    await docApi('/api/doctor/settings', { method: 'POST', body: { clinicName: document.getElementById('clinic-name').value } });
    alert('اتحفظ اسم العيادة');
  } catch (e) { showErr(e.message); }
}
async function downloadBackup() {
  try {
    const dump = await docApi('/api/doctor/backup');
    const blob = new Blob([JSON.stringify(dump, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'hashad-clinic-backup-' + new Date().toISOString().slice(0, 10) + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } catch (e) { showErr(e.message); }
}
async function changePin() {
  try {
    await docApi('/api/doctor/change-pin', { method: 'POST', body: {
      oldPin: document.getElementById('cp-old').value,
      newPin: document.getElementById('cp-new').value,
    } });
    alert('اتغيّر الرمز — ادخل بيه من جديد');
    doctorLogout();
  } catch (e) { showErr(e.message); }
}
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const arr = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
  return arr;
}
async function enablePush() {
  try {
    if (Notification.permission !== 'granted') {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { alert('لازم تسمح بالإشعارات من المتصفح'); return; }
    }
    const reg = await navigator.serviceWorker.register('/sw.js');
    const { publicKey } = await api('/api/vapid-public-key');
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) });
    await docApi('/api/doctor/push-subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
    alert('اتفعّلت إشعارات الطوارئ على الجهاز ده');
    renderDocSettings(document.getElementById('doc-body'));
  } catch (e) { alert('مقدرتش أفعّل الإشعارات: ' + e.message); }
}

// ---------------- INIT ----------------
(async function init() {
  // Private doctor entry: only via the #doctor link, never shown in the UI.
  if (location.hash === '#doctor') { goDoctorLogin(); return; }
  window.addEventListener('hashchange', () => {
    if (location.hash === '#doctor') goDoctorLogin();
  });
  if (S.patientToken) {
    try {
      const me = await api('/api/patient/me', { token: S.patientToken });
      S.patient = me.patient;
      viewPatient('chat');
      return;
    } catch { S.patientToken = ''; localStorage.removeItem('hashad.patientToken'); }
  }
  viewHome();
})();

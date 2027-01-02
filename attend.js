// 주일 출석: 이름표 QR → (주일 09:00 전이면 +1) → 남은 달란트 표시
// 점수 판정은 구글 서버가 함. 여기서는 찍은 즉시 이름을 띄우고 뒤에서 모아 보냄 (줄이 밀리지 않게)
const $ = (id) => document.getElementById(id);
const COOLDOWN_MS = 2500;
const QUEUE_KEY = 'att_queue';
const ROSTER_KEY = 'pos_roster';
const DAYS = ['일', '월', '화', '수', '목', '금', '토'];

let settings = getSettings();
let queue = load(QUEUE_KEY, []);                 // 아직 시트에 못 보낸 스캔 [{ code, at }]
let roster = new Map(load(ROSTER_KEY, []).map((p) => [p.code, p]));
let rule = { start: '2027-01-10', cutoff: '09:00:00', point: 1 };
let clockOffset = 0;                             // 서버 시각 - 이 기기 시각
let recent = [];                                 // [{ code, at, state, r }]
let shownCode = null;
let resultTimer = null;
let sending = false;
let offline = false;
const today = new Map();                         // code → 오늘 기록
const lastSeen = new Map();

const serverNow = () => new Date(Date.now() + clockOffset);
const hm = (t) => String(t || '').slice(0, 5);

// ---------- 시계 / 안내 ----------
function phaseOf(d) {
  if (dateKey(d) < rule.start) return 'before';
  if (d.getDay() !== 0) return 'weekday';
  return dateTimeText(d).slice(11) < rule.cutoff ? 'open' : 'late';
}

function tick() {
  const d = serverNow();
  $('clock').textContent = dateTimeText(d).slice(11);
  const p = phaseOf(d);
  let cls = p;
  let text;
  if (p === 'before') {
    const [, m, day] = rule.start.split('-').map(Number);
    text = `${m}월 ${day}일 주일부터 적립 시작 · 지금은 달란트만 보여줘요`;
  } else if (p === 'weekday') {
    text = `${DAYS[d.getDay()]}요일 · 달란트만 보여줘요`;
  } else if (p === 'late') {
    text = `${Number(rule.cutoff.slice(0, 2))}시가 지났어요 · 달란트만 보여줘요`;
  } else {
    const [h, m] = rule.cutoff.split(':').map(Number);
    const left = Math.ceil((h * 3600 + m * 60 - (d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds())) / 60);
    if (left <= 10) cls = 'soon';
    text = left > 60 ? `${h}시 전에 찍으면 +${rule.point} 달란트` : `+${rule.point} 달란트까지 ${left}분 남았어요`;
  }
  $('phase').className = 'phase ' + cls;
  if ($('phaseText').textContent !== text) $('phaseText').textContent = text;
}

// ---------- 화면 ----------
function who(code, r) {
  const p = r && r.name ? r : roster.get(code);
  return p ? { grade: p.grade, name: p.name } : { grade: '', name: '확인 중…' };
}

function showIdle() {
  shownCode = null;
  $('result').className = 'result idle';
  $('result').innerHTML = '이름표 QR을 비추면<br>이름과 남은 달란트가 나와요';
}

function showResult(cls, code, state, r) {
  const w = who(code, r);
  shownCode = code;
  $('result').className = 'result ' + cls;
  $('result').innerHTML = `<div class="r-grade">${escapeHtml(w.grade)}</div><div class="r-who">${escapeHtml(w.name)}</div>
    <div class="r-state">${escapeHtml(state)}</div>
    ${r && r.ok ? `<div class="r-bal">남은 달란트<b>${Number(r.balance).toLocaleString('ko-KR')}</b></div>` : ''}`;
  clearTimeout(resultTimer);
  resultTimer = setTimeout(showIdle, 12000);
}

function showServerResult(item, r) {
  if (!r.ok) return showResult('err', item.code, '등록되지 않은 이름표예요', { name: '선생님께 말해주세요', grade: '' });
  if (r.already) return showResult(r.point ? '' : 'late', r.code, `오늘은 ${hm(r.time)}에 이미 찍었어요`, r);
  if (r.point) return showResult('plus', r.code, `+${r.point} 달란트`, r);
  if (!r.started) return showResult('', r.code, '적립은 아직 시작 전이에요', r);
  return showResult('late', r.code, r.kind === '평일' ? '주일이 아니라 적립은 없어요' : `${hm(r.time)} 도착 · 적립은 9시 전까지`, r);
}

function renderRecent() {
  $('recentList').innerHTML = recent.slice(0, 40).map((x) => {
    const w = who(x.code, x.r);
    const wait = !x.r;
    const tag = wait ? '전송 중' : !x.r.ok ? '미등록' : x.r.already ? '이미' : x.r.point ? '+' + x.r.point : '0';
    const cls = wait ? '' : !x.r.ok ? 'err' : x.r.point && !x.r.already ? 'plus' : '';
    return `<li><time>${dateTimeText(new Date(x.at + clockOffset)).slice(11, 16)}</time>
      <span class="nm"><small>${escapeHtml(w.grade)}</small>${escapeHtml(x.r && !x.r.ok ? x.code : w.name)}</span>
      <span class="bal">${x.r && x.r.ok ? won(x.r.balance) : ''}</span><span class="tag-p ${cls}">${tag}</span></li>`;
  }).join('');
  const n = [...today.values()].filter((t) => t.point).length;
  $('counts').textContent = today.size ? `오늘 ${today.size}명 · 9시 전 ${n}명` : '';
}

function updateStatus() {
  let text = '시트 연결됨';
  let cls = 'ok';
  if (!settings.key) { text = '비밀번호 필요'; cls = 'warn'; }
  else if (isTestMode()) { text = '테스트 모드'; cls = 'test'; }
  else if (offline || !navigator.onLine) { text = '인터넷 끊김 · 찍은 시각은 저장돼요'; cls = 'warn'; }
  if (queue.length) text += ` · 전송 중 ${queue.length}명`;
  $('syncStatus').textContent = text;
  $('syncStatus').className = 'sync-status ' + cls;
}

// ---------- 스캔 → 전송 ----------
function onScan(text) {
  const now = Date.now();
  text = String(text).trim();
  const seen = lastSeen.get(text) || 0;
  lastSeen.set(text, now); // 계속 대고 있으면 다시 인식하지 않음
  if (now - seen < COOLDOWN_MS || !settings.key) return;

  const code = parseCustomerCode(text);
  if (!code) {
    beep(false);
    flash('flash-err');
    return showResult('err', '', '학생 이름표가 아니에요', { name: '다른 QR이에요', grade: '' });
  }
  beep(true);
  flash('flash-ok');
  if (!queue.some((q) => q.code === code)) {
    queue.push({ code, at: now });
    save(QUEUE_KEY, queue);
    recent = recent.filter((x) => x.code !== code);
    recent.unshift({ code, at: now, r: null });
  }
  showResult('', code, '찍혔어요 · 확인 중');
  renderRecent();
  send();
}

async function send() {
  if (sending || !queue.length || !settings.key) return updateStatus();
  sending = true;
  updateStatus();
  const batch = queue.slice(0, 40);
  const sentAt = Date.now();
  const res = await api('attend', { items: batch.map((q) => ({ code: q.code, age: sentAt - q.at })), device: settings.device });
  sending = false;
  offline = res.error === 'NETWORK';
  if (res.ok) {
    queue = queue.filter((q) => !batch.includes(q));
    save(QUEUE_KEY, queue);
    batch.forEach((item, i) => {
      const r = res.results[i];
      if (r.ok && r.started) today.set(r.code, { time: r.time, point: r.point });
      const row = recent.find((x) => x.code === item.code);
      if (row) row.r = r;
      if (shownCode === item.code) showServerResult(item, r);
    });
    renderRecent();
    updateStatus();
    if (queue.length) send();
    return;
  }
  updateStatus();
  if (res.error === 'BAD_KEY') return askKey('비밀번호가 바뀌었어요. 다시 넣어주세요.');
  if (shownCode === batch[batch.length - 1].code) {
    showResult('', shownCode, offline ? '찍은 시각을 저장했어요 · 연결되면 자동 적립' : apiErrorText(res));
  }
  setTimeout(send, 5000);
}

// ---------- 시작 / 비밀번호 ----------
async function loadToday() {
  const t0 = Date.now();
  const r = await api('attendToday');
  if (!r.ok) return r;
  clockOffset = Math.round(r.now - (t0 + Date.now()) / 2);
  if (Math.abs(clockOffset) < 1500) clockOffset = 0; // 통신 지연 정도는 무시
  rule = { start: r.start, cutoff: r.cutoff, point: r.point };
  roster = new Map(r.people.map((p) => [p.code, p]));
  save(ROSTER_KEY, r.people);
  today.clear();
  r.records.forEach((x) => today.set(x.code, x));
  tick();
  renderRecent();
  return r;
}

function askKey(msg = '') {
  $('keyErr').textContent = msg;
  $('keyModal').classList.remove('hidden');
  $('keyInput').focus();
}

$('keyForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const key = $('keyInput').value.trim().toUpperCase();
  if (!key) return;
  $('keyBtn').disabled = true;
  $('keyErr').textContent = '확인 중…';
  const r = await api('ping', {}, { key });
  $('keyBtn').disabled = false;
  if (!r.ok) { $('keyErr').textContent = apiErrorText(r); return; }
  saveSettings({ key });
  settings = getSettings();
  $('keyModal').classList.add('hidden');
  start();
});

async function start() {
  updateStatus();
  const r = await loadToday();
  if (r.error === 'BAD_KEY') return askKey('저장된 비밀번호가 맞지 않아요.');
  if (!r.ok && r.error !== 'NETWORK') showToast(apiErrorText(r), 'error');
  offline = r.error === 'NETWORK';
  send();
}

// ---------- 소리 / 카메라 ----------
let audioCtx = null;
function getAudio() {
  if (!audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) audioCtx = new Ctx();
  }
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}
['pointerdown', 'keydown'].forEach((ev) => window.addEventListener(ev, getAudio, { once: true }));

function tone(freq, delay, dur) {
  const ctx = getAudio();
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  const t = ctx.currentTime + delay;
  osc.type = 'square';
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.18, t);
  gain.gain.setValueAtTime(0.18, t + dur - 0.01);
  gain.gain.linearRampToValueAtTime(0, t + dur);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + dur);
}
function beep(ok) {
  if (ok) return tone(2700, 0, 0.11);
  tone(420, 0, 0.14);
  tone(420, 0.2, 0.14);
}
function flash(cls) {
  const el = $('cameraPanel');
  el.classList.remove('flash-ok', 'flash-err');
  void el.offsetWidth;
  el.classList.add(cls);
}

const IS_MOBILE = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
let facing = load('pos_facing', IS_MOBILE ? 'environment' : 'user');
let scanner = null;

function cameraMsg(html) {
  $('cameraMsg').innerHTML = html + '<button onclick="location.reload()">다시 시도</button>';
  $('cameraMsg').classList.remove('hidden');
}

async function startCamera() {
  $('cameraMsg').classList.add('hidden');
  $('cameraPanel').classList.toggle('mirror', facing === 'user');
  $('switchCamBtn').textContent = facing === 'user' ? '📷 후면 카메라로' : '🤳 전면 카메라로';
  if (typeof Html5Qrcode === 'undefined') return cameraMsg('<div>QR 인식 기능을 불러오지 못했어요.<br>인터넷 연결을 확인해주세요.</div>');
  if (!scanner) {
    scanner = new Html5Qrcode('reader', {
      verbose: false,
      formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
      experimentalFeatures: { useBarCodeDetectorIfSupported: true },
    });
  }
  const hd = { width: { ideal: 1280 }, height: { ideal: 720 } };
  const denied = (e) => /NotAllowed|Permission|denied/i.test(String((e && (e.name || e.message)) || e));
  const deniedMsg = '<div><b>카메라 권한이 꺼져 있어요.</b><br>주소창 왼쪽 아이콘 → 카메라 → 허용으로 바꿔주세요.</div>';
  try {
    await scanner.start({ facingMode: facing }, { fps: 12, videoConstraints: { facingMode: facing, ...hd } }, onScan, () => {});
  } catch (err) {
    if (denied(err)) return cameraMsg(deniedMsg);
    try {
      const cams = await Html5Qrcode.getCameras();
      if (!cams.length) throw new Error('NoCamera');
      await scanner.start(cams[0].id, { fps: 12, videoConstraints: { deviceId: { exact: cams[0].id }, ...hd } }, onScan, () => {});
    } catch (err2) {
      cameraMsg(denied(err2) ? deniedMsg : '<div>카메라를 찾을 수 없거나 다른 프로그램이 쓰고 있어요.</div>');
    }
  }
}

$('switchCamBtn').addEventListener('click', async () => {
  facing = facing === 'user' ? 'environment' : 'user';
  save('pos_facing', facing);
  if (scanner && scanner.isScanning) { try { await scanner.stop(); } catch (e) { /* 무시 */ } }
  startCamera();
});

window.addEventListener('online', () => { offline = false; send(); });
window.addEventListener('offline', updateStatus);
// 화면이 꺼지지 않게
async function keepAwake() { try { await navigator.wakeLock.request('screen'); } catch (e) { /* 미지원 */ } }
document.addEventListener('visibilitychange', () => { if (!document.hidden) { keepAwake(); if (settings.key) loadToday(); } });

showIdle();
tick();
setInterval(tick, 1000);
keepAwake();
startCamera();
if (settings.key) start(); else { updateStatus(); askKey(); }

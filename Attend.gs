/**
 * 주일 출석 달란트 — Code.gs 와 같은 프로젝트에서 함께 동작
 *  - 출석체크 : 날짜를 고르면 학년별 현황 + 아직 안 찍은 친구
 *  - 출석부   : 학생 × 주일 표 (✅ 9시 전 / ⏰ 9시 이후)
 *  - 출석기록 : 언제 찍었는지 요일·시각 원본 기록
 */
const ATTEND = { start: '2027-01-10', cutoff: '09:00:00', point: 1, tz: 'Asia/Seoul', title: '신44년 주일 출석부' };
const SHEET_LOG = '출석기록';
const SHEET_BOOK = '출석부';
const SHEET_CHECK = '출석체크';
const LOG_HEADER = ['날짜', '요일', '찍은 시각', '학년', '이름', '구분', '적립', '기기', '코드', '기록번호'];
const KIND_OK = '9시 전';
const KIND_LATE = '9시 이후';
const KIND_WEEKDAY = '평일';
const COL_ATT = 7;      // 참가자 G열 = 출석 달란트
const BOOK_HEAD = 3;    // 출석부 머리글 줄 수
const BOOK_FIXED = 5;   // 코드·학년·이름·9시 전·9시 이후
const BOOK_MAX = 60;    // 날짜 칸 (1년 = 52주)
const GRADE_COLORS = ['#dbeafe', '#e0e7ff', '#ede9fe', '#fce7f3', '#ffedd5', '#dcfce7'];

function attendMenu_() {
  SpreadsheetApp.getUi().createMenu('주일 출석')
    .addItem('출석 탭 준비하기 / 명단 바뀐 뒤 새로고침', 'setupAttend')
    .addItem('출석기록 기준으로 달란트 다시 계산', 'recalcAttend')
    .addToUi();
}

// ---------- 시간 규칙 (항상 구글 서버 시각 기준) ----------
function attendRule_(at) {
  const date = Utilities.formatDate(at, ATTEND.tz, 'yyyy-MM-dd');
  const time = Utilities.formatDate(at, ATTEND.tz, 'HH:mm:ss');
  const dow = Number(Utilities.formatDate(at, ATTEND.tz, 'u')) % 7; // 0 = 일요일
  const sunday = dow === 0;
  const ontime = sunday && time < ATTEND.cutoff;
  return {
    date, time, sunday,
    day: ['일', '월', '화', '수', '목', '금', '토'][dow] + '요일',
    started: date >= ATTEND.start,
    kind: !sunday ? KIND_WEEKDAY : ontime ? KIND_OK : KIND_LATE,
    point: ontime ? ATTEND.point : 0,
  };
}

// ---------- 웹앱: 여러 명을 한 번에 처리 ----------
function attend_(req) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const people = ss.getSheetByName(SHEET_PEOPLE);
  const log = ss.getSheetByName(SHEET_LOG);
  if (!log) return { ok: false, error: 'NOT_READY' };
  const now = Date.now();
  const rows = people.getLastRow() > 1 ? people.getRange(2, 1, people.getLastRow() - 1, COL_ATT).getValues() : [];
  const index = {};
  rows.forEach((r, i) => { if (r[0]) index[String(r[0]).toUpperCase()] = i; });
  const done = {};
  if (log.getLastRow() > 1) {
    log.getRange(2, 1, log.getLastRow() - 1, LOG_HEADER.length).getDisplayValues().forEach((r) => {
      done[r[9]] = { time: r[2], kind: r[5], point: Number(r[6]) || 0 };
    });
  }

  const added = [];
  const results = (req.items || []).slice(0, 60).map((item) => {
    const code = String(item.code || '').toUpperCase();
    const i = index[code];
    if (i === undefined) return { ok: false, error: 'UNKNOWN_CODE', code };
    const r = rows[i];
    // 인터넷이 끊겼다 늦게 도착해도 실제로 찍은 시각으로 판정 (최대 12시간 전까지)
    const age = Math.min(Math.max(Number(item.age) || 0, 0), 12 * 3600 * 1000);
    const rule = attendRule_(new Date(now - age));
    const key = rule.date + '|' + code;
    const before = done[key];
    let rec = before;
    if (!rec) {
      rec = { time: rule.time, kind: rule.kind, point: rule.started ? rule.point : 0 };
      if (rule.started) {
        done[key] = rec;
        added.push({ rule, r, code, key });
        if (rec.point) {
          r[6] = (Number(r[6]) || 0) + rec.point;
          people.getRange(i + 2, COL_ATT).setValue(r[6]);
        }
      }
    }
    return {
      ok: true, code, grade: String(r[1]), name: String(r[2]),
      time: rec.time, kind: rec.kind, point: rec.point, already: Boolean(before) && !sameScan_(before.time, rule.time), started: rule.started,
      balance: (Number(r[3]) || 0) + (Number(r[6]) || 0) - (Number(r[4]) || 0),
    };
  });

  if (added.length) {
    log.getRange(log.getLastRow() + 1, 1, added.length, LOG_HEADER.length).setValues(added.map((a) => [
      a.rule.date, a.rule.day, a.rule.time, a.r[1], a.r[2], a.rule.kind, a.rule.point, String(req.device || ''), a.code, a.key,
    ]));
    writeBook_(ss, added.filter((a) => a.rule.sunday));
    SpreadsheetApp.flush();
  }
  return { ok: true, now, results };
}

// 응답만 못 받고 다시 보낸 같은 스캔이면 '이미 찍음'이 아니라 처음 결과를 그대로 돌려줌
function sameScan_(a, b) {
  const sec = (t) => String(t).split(':').reduce((x, y) => x * 60 + Number(y), 0);
  return Math.abs(sec(a) - sec(b)) <= 20;
}

function attendToday_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const log = ss.getSheetByName(SHEET_LOG);
  if (!log) return { ok: false, error: 'NOT_READY' };
  const today = Utilities.formatDate(new Date(), ATTEND.tz, 'yyyy-MM-dd');
  const n = log.getLastRow() - 1;
  const take = Math.min(n, 700);
  const records = take > 0
    ? log.getRange(n + 2 - take, 1, take, LOG_HEADER.length).getDisplayValues().filter((r) => r[0] === today)
      .map((r) => ({ code: r[8], time: r[2], kind: r[5], point: Number(r[6]) || 0 }))
    : [];
  return { ok: true, now: Date.now(), start: ATTEND.start, cutoff: ATTEND.cutoff, point: ATTEND.point, records, people: roster_().people };
}

// ---------- 출석부 표에 표시 ----------
function bookMark_(kind, time) { return (kind === KIND_OK ? '✅ ' : '⏰ ') + String(time).slice(0, 5); }

function writeBook_(ss, added) {
  const book = ss.getSheetByName(SHEET_BOOK);
  if (!book || !added.length) return;
  const tz = ss.getSpreadsheetTimeZone();
  const heads = book.getRange(2, BOOK_FIXED + 1, 1, BOOK_MAX).getValues()[0]
    .map((v) => (v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : String(v)));
  const n = book.getLastRow() - BOOK_HEAD;
  const codes = n > 0 ? book.getRange(BOOK_HEAD + 1, 1, n, 1).getValues().map((r) => String(r[0])) : [];
  added.forEach((a) => {
    let c = heads.indexOf(a.rule.date);
    if (c < 0) {
      c = heads.indexOf('');
      if (c < 0) return;
      heads[c] = a.rule.date;
      book.getRange(2, BOOK_FIXED + 1 + c).setValue(a.rule.date);
    }
    const row = codes.indexOf(a.code);
    if (row < 0) return; // 명단에 새로 추가된 친구 → 메뉴의 새로고침 때 들어감
    book.getRange(BOOK_HEAD + 1 + row, BOOK_FIXED + 1 + c).setValue(bookMark_(a.rule.kind, a.rule.time));
  });
}

// ---------- 탭 만들기 (여러 번 눌러도 기록은 지워지지 않음) ----------
function setupAttend() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const people = ss.getSheetByName(SHEET_PEOPLE);
  people.getRange('G1').setValue('출석 달란트').setFontWeight('bold').setBackground('#dcfce7');
  // 잔액 = 지급 + 출석 - 사용
  people.getRange('F1').setFormula('={"잔액";ARRAYFORMULA(IF(C2:C="","",N(D2:D)+N(G2:G)-N(E2:E)))}');

  const log = ss.getSheetByName(SHEET_LOG) || ss.insertSheet(SHEET_LOG);
  log.getRange(1, 1, 1, LOG_HEADER.length).setValues([LOG_HEADER])
    .setFontWeight('bold').setFontColor('#ffffff').setBackground('#1e3a5f').setHorizontalAlignment('center');
  log.setFrozenRows(1);
  log.setRowHeight(1, 32);
  log.getRange('A2:A').setNumberFormat('yyyy-mm-dd');
  log.getRange('C2:C').setNumberFormat('hh:mm:ss');
  log.getRange('A2:J').setHorizontalAlignment('center');
  [110, 80, 100, 70, 130, 90, 60, 100, 100, 180].forEach((w, i) => log.setColumnWidth(i + 1, w));
  const kinds = log.getRange('F2:F');
  log.setConditionalFormatRules([
    textRule_(kinds, KIND_OK, '#dcfce7', '#166534'),
    textRule_(kinds, KIND_LATE, '#ffedd5', '#9a3412'),
    textRule_(kinds, KIND_WEEKDAY, '#f1f5f9', '#475569'),
  ]);
  if (!log.getFilter()) log.getRange('A1:J').createFilter();
  log.hideColumns(9, 2);

  buildBook_(ss);
  buildCheck_(ss);
  SpreadsheetApp.flush();
}

function textRule_(range, text, bg, color) {
  return SpreadsheetApp.newConditionalFormatRule().whenTextStartsWith(text)
    .setBackground(bg).setFontColor(color).setRanges([range]).build();
}

function peopleRows_(ss) {
  const s = ss.getSheetByName(SHEET_PEOPLE);
  return s.getLastRow() > 1 ? s.getRange(2, 1, s.getLastRow() - 1, 3).getValues().filter((r) => r[0] && r[2]) : [];
}

function buildBook_(ss) {
  const people = peopleRows_(ss);
  const grades = [...new Set(people.map((r) => String(r[1])))];
  const log = ss.getSheetByName(SHEET_LOG);
  const recs = log.getLastRow() > 1 ? log.getRange(2, 1, log.getLastRow() - 1, LOG_HEADER.length).getDisplayValues().filter((r) => r[1] === '일요일') : [];
  const dates = [...new Set([ATTEND.start, ...recs.map((r) => r[0])])].sort().slice(-BOOK_MAX);
  const marks = {};
  recs.forEach((r) => { marks[r[0] + '|' + r[8]] = bookMark_(r[5], r[2]); });

  const book = ss.getSheetByName(SHEET_BOOK) || ss.insertSheet(SHEET_BOOK);
  book.clear();
  const cols = BOOK_FIXED + BOOK_MAX;
  const needRows = people.length + BOOK_HEAD;
  if (book.getMaxColumns() < cols) book.insertColumnsAfter(book.getMaxColumns(), cols - book.getMaxColumns());
  if (book.getMaxRows() < needRows) book.insertRowsAfter(book.getMaxRows(), needRows - book.getMaxRows());

  book.getRange(1, 2).setValue('⛪ ' + ATTEND.title + '    ✅ 9시 전   ⏰ 9시 이후   빈칸 = 안 찍음');
  book.getRange(1, 1, 1, cols).setBackground('#1e3a5f').setFontColor('#ffffff').setFontWeight('bold').setFontSize(13);
  book.getRange(2, 1, 1, BOOK_FIXED).setValues([['코드', '학년', '이름', '✅ 9시 전', '⏰ 9시 이후']]);
  book.getRange(2, BOOK_FIXED + 1, 1, BOOK_MAX).setNumberFormat('m"/"d');
  book.getRange(2, BOOK_FIXED + 1, 1, dates.length).setValues([dates]);
  book.getRange(2, 1, 1, cols).setBackground('#e2e8f0').setFontWeight('bold');
  const last = needRows;
  book.getRange(3, 2, 1, 2).setValues([['합계', people.length + '명']]);
  book.getRange(3, 4).setFormula(`=SUM(D4:D${last})`);
  book.getRange(3, 5).setFormula(`=SUM(E4:E${last})`);
  book.getRange(3, BOOK_FIXED + 1, 1, BOOK_MAX).setFormulaR1C1(`=IF(R2C="","",COUNTIF(R4C:R${last}C,"✅*")&"명")`);
  book.getRange(3, 1, 1, cols).setBackground('#f8fafc').setFontWeight('bold').setFontColor('#1e3a5f');

  if (people.length) {
    const n = people.length;
    book.getRange(4, 1, n, 3).setValues(people.map((r) => [r[0], r[1], r[2]]));
    book.getRange(4, 4, n, 1).setFormulaR1C1(`=COUNTIF(RC6:RC${cols},"✅*")`);
    book.getRange(4, 5, n, 1).setFormulaR1C1(`=COUNTIF(RC6:RC${cols},"⏰*")`);
    book.getRange(4, BOOK_FIXED + 1, n, dates.length).setValues(people.map((r) => dates.map((d) => marks[d + '|' + r[0]] || '')));
    book.getRange(4, 2, n, 1).setBackgrounds(people.map((r) => [GRADE_COLORS[grades.indexOf(String(r[1])) % GRADE_COLORS.length]])).setFontWeight('bold');
    book.getRange(4, 3, n, 1).setFontWeight('bold');
    const body = book.getRange(4, BOOK_FIXED + 1, n, BOOK_MAX);
    book.setConditionalFormatRules([textRule_(body, '✅', '#dcfce7', '#166534'), textRule_(body, '⏰', '#ffedd5', '#9a3412')]);
    book.getRange(2, 1, n + 2, cols).setBorder(true, true, true, true, true, true, '#e2e8f0', SpreadsheetApp.BorderStyle.SOLID);
  }
  book.getRange(2, 1, book.getMaxRows() - 1, cols).setHorizontalAlignment('center').setVerticalAlignment('middle');
  book.setFrozenRows(BOOK_HEAD);
  book.setFrozenColumns(BOOK_FIXED);
  book.setRowHeight(1, 38);
  book.setColumnWidth(2, 60);
  book.setColumnWidth(3, 120);
  book.setColumnWidths(4, 2, 85);
  book.setColumnWidths(BOOK_FIXED + 1, BOOK_MAX, 82);
  book.hideColumns(1);
  book.setTabColor('#16a34a');
}

function buildCheck_(ss) {
  const grades = [...new Set(peopleRows_(ss).map((r) => String(r[1])))];
  const s = ss.getSheetByName(SHEET_CHECK) || ss.insertSheet(SHEET_CHECK, 0);
  s.clear();
  s.setHiddenGridlines(true);
  const L = `'${SHEET_LOG}'!`;
  const P = `'${SHEET_PEOPLE}'!`;
  const g = grades.length;
  const w = Math.max(6, g);

  s.getRange(1, 1, 1, w).setBackground('#1e3a5f').setFontColor('#ffffff').setFontWeight('bold').setFontSize(16);
  s.getRange('A1').setValue('⛪ 주일 출석 체크');
  s.setRowHeight(1, 46);
  s.getRange('A2').setValue('날짜 고르기 →').setFontWeight('bold').setHorizontalAlignment('right');
  s.getRange('B2').setNumberFormat('yyyy-mm-dd').setBackground('#fef9c3').setFontWeight('bold').setHorizontalAlignment('center')
    .setDataValidation(SpreadsheetApp.newDataValidation().requireDate().setAllowInvalid(false).build());
  s.getRange('C2').setFormula(`=IF(B2<>"",B2,IF(COUNTIF(${L}B2:B,"일요일")=0,DATE(${ATTEND.start.split('-').map(Number).join(',')}),MAXIFS(${L}A2:A,${L}B2:B,"일요일")))`)
    .setNumberFormat('m"월 "d"일 현황"').setFontWeight('bold').setFontSize(13).setHorizontalAlignment('center');
  s.getRange('D2').setValue('노란 칸을 비워두면 가장 최근 주일이 나와요').setFontColor('#64748b').setFontSize(10);
  s.setRowHeight(2, 34);

  s.getRange(4, 1, 1, 6).setValues([['학년', '전체', '✅ 9시 전', '⏰ 9시 이후', '안 찍음', '9시 전 비율']])
    .setBackground('#e2e8f0').setFontWeight('bold');
  grades.forEach((name, i) => {
    const r = 5 + i;
    s.getRange(r, 1).setValue(name).setBackground(GRADE_COLORS[i % GRADE_COLORS.length]).setFontWeight('bold');
    s.getRange(r, 2, 1, 5).setFormulas([[
      `=COUNTIFS(${P}B2:B,A${r},${P}C2:C,"<>")`,
      `=COUNTIFS(${L}A2:A,$C$2,${L}D2:D,A${r},${L}F2:F,"${KIND_OK}")`,
      `=COUNTIFS(${L}A2:A,$C$2,${L}D2:D,A${r},${L}F2:F,"${KIND_LATE}")`,
      `=MAX(0,B${r}-COUNTIFS(${L}A2:A,$C$2,${L}D2:D,A${r}))`,
      `=IF(B${r}=0,0,C${r}/B${r})`,
    ]]);
  });
  const t = 5 + g;
  s.getRange(t, 1).setValue('합계');
  s.getRange(t, 2, 1, 5).setFormulas([[...'BCDE'].map((c) => `=SUM(${c}5:${c}${t - 1})`).concat(`=IF(B${t}=0,0,C${t}/B${t})`)]);
  s.getRange(t, 1, 1, 6).setBackground('#f1f5f9').setFontWeight('bold');
  s.getRange(5, 6, g + 1, 1).setNumberFormat('0%');
  s.getRange(4, 1, g + 2, 6).setHorizontalAlignment('center').setFontSize(12)
    .setBorder(true, true, true, true, true, true, '#cbd5e1', SpreadsheetApp.BorderStyle.SOLID);
  s.setRowHeights(4, g + 2, 30);

  const m = t + 2;
  s.getRange(m, 1).setValue('🔎 아직 안 찍은 친구').setFontWeight('bold').setFontSize(13);
  grades.forEach((name, i) => {
    const c = i + 1;
    const col = String.fromCharCode(64 + c);
    s.getRange(m + 1, c).setValue(name).setBackground(GRADE_COLORS[i % GRADE_COLORS.length]).setFontWeight('bold').setHorizontalAlignment('center');
    s.getRange(m + 2, c).setFormula(
      `=IFERROR(FILTER(${P}C2:C,${P}B2:B=${col}${m + 1},${P}A2:A<>"",COUNTIFS(${L}I2:I,${P}A2:A,${L}A2:A,$C$2)=0),"모두 찍음 🎉")`);
  });
  s.getRange(m + 2, 1, 150, w).setHorizontalAlignment('center').setFontSize(11);
  s.setColumnWidths(1, w, 125);
  s.setFrozenRows(2);
  s.setTabColor('#f59e0b');
}

// 출석기록을 손으로 고치거나 지운 뒤 누르면 출석 달란트·출석부가 기록과 똑같이 맞춰짐
function recalcAttend() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const log = ss.getSheetByName(SHEET_LOG);
  const people = ss.getSheetByName(SHEET_PEOPLE);
  const sum = {};
  if (log.getLastRow() > 1) {
    log.getRange(2, 1, log.getLastRow() - 1, LOG_HEADER.length).getValues().forEach((r) => {
      if (r[8]) sum[r[8]] = (sum[r[8]] || 0) + (Number(r[6]) || 0);
    });
  }
  const n = people.getLastRow() - 1;
  if (n > 0) {
    const codes = people.getRange(2, 1, n, 1).getValues();
    people.getRange(2, COL_ATT, n, 1).setValues(codes.map((r) => [r[0] ? (sum[r[0]] || 0) : '']));
  }
  buildBook_(ss);
}

/* ==========================================================================
   우리 반 스마트 출결 · 학급 키오스크 메인 애플리케이션 로직
   - 구형 아이패드 Safari (ES5 호환) 완벽 지원
   - 전면 카메라 2초 카운트다운 촬영 / 지각 기준시간 필터 / 학부모 SMS 연동 / 익명 낙서장
   ========================================================================== */
(function (window, document) {
  'use strict';

  var DAY_NAMES = ['일', '월', '화', '수', '목', '금', '토'];
  var ANON_ADJ = ['배고픈', '졸린', '신난', '설레는', '열공중인', '행복한', '급식기다리는', '씩씩한', '따뜻한', '엉뚱한'];
  var ANON_NOUN = ['수달', '붕어빵', '다람쥐', '쿼카', '참새', '펭귄', '고슴도치', '토끼', '북극곰', '귤'];
  var BAD_WORDS = ['시발', '씨발', '병신', '존나', '개새', '꺼져', '죽어', '미친놈', '바보야'];

  // 교시 시간표 기준 (현재 교시 자동 하이라이트용)
  var PERIOD_TIMES = [
    { period: 1, start: '08:40', end: '09:30' },
    { period: 2, start: '09:40', end: '10:30' },
    { period: 3, start: '10:40', end: '11:30' },
    { period: 4, start: '11:40', end: '12:30' },
    { period: 5, start: '13:30', end: '14:20' },
    { period: 6, start: '14:30', end: '15:20' },
    { period: 7, start: '15:30', end: '16:20' }
  ];

  var state = window.KioskDB.loadState();
  var selectedTimetableDay = getDefaultSchoolDay();
  var activeStream = null;
  var countdownTimer = null;
  var autoCloseTimer = null;
  var selectedLeaveStudent = null;
  var selectedLeaveType = '조퇴';
  var selectedLeaveReasonChip = '병원 진료';
  var teacherAuthenticated = false;
  var activeTeacherTab = 'notices';
  var teacherViewDate = window.KioskDB.getDateKey(new Date());
  var photoFilterMode = 'all'; // 'all' | 'late'

  function pad2(n) {
    return window.KioskDB.pad2(n);
  }

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getDefaultSchoolDay() {
    var dow = new Date().getDay();
    if (dow >= 1 && dow <= 5) return dow;
    return 1; // 주말에는 월요일 시간표 기본 표시
  }

  function getCurrentTimeHMS(d) {
    var now = d || new Date();
    return pad2(now.getHours()) + ':' + pad2(now.getMinutes()) + ':' + pad2(now.getSeconds());
  }

  function getCurrentTimeHM(d) {
    var now = d || new Date();
    return pad2(now.getHours()) + ':' + pad2(now.getMinutes());
  }

  // 요구사항: 오늘의 날짜 "00월 00일 (한글자 요일)" 포맷
  function formatHeaderDate(d) {
    var now = d || new Date();
    var m = pad2(now.getMonth() + 1);
    var day = pad2(now.getDate());
    var yoil = DAY_NAMES[now.getDay()];
    return m + '월 ' + day + '일 (' + yoil + ')';
  }

  function maskPhone(phone) {
    if (!phone) return '미등록';
    var clean = String(phone).replace(/[^0-9]/g, '');
    if (clean.length >= 10) {
      return clean.slice(0, 3) + '-****-' + clean.slice(clean.length - 4);
    }
    return '등록됨';
  }

  function cleanPhoneDigits(phone) {
    return String(phone || '').replace(/[^0-9]/g, '');
  }

  function showToast(msg) {
    var el = document.getElementById('toastBanner');
    if (!el) return;
    el.textContent = msg;
    el.className = 'toast-banner show';
    if (window._toastTimer) clearTimeout(window._toastTimer);
    window._toastTimer = setTimeout(function () {
      el.className = 'toast-banner';
    }, 3000);
  }

  // 부드러운 카메라 셔터/알림 효과음 (외부 오디오 파일 불필요, 구형 Safari WebKit Audio 호환)
  function playBeep(freq, durationMs) {
    try {
      var AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!window._sharedAudioCtx) {
        window._sharedAudioCtx = new AudioCtx();
      }
      var ctx = window._sharedAudioCtx;
      if (ctx.state === 'suspended' && ctx.resume) {
        ctx.resume();
      }
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq || 880;
      gain.gain.value = 0.08;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(0);
      setTimeout(function () {
        try {
          osc.stop(0);
        } catch (e) {}
      }, durationMs || 90);
    } catch (e) {}
  }

  /* ========================================================================
     상단 메인 대시보드 렌더링 (날짜, 공지사항, 생일 D-Day, 학급일정 D-Day, 시간표, 급식)
     ======================================================================== */
  function updateClockAndHeader() {
    var now = new Date();
    var dateEl = document.getElementById('todayDateText');
    var clockEl = document.getElementById('liveClockText');
    var classBadgeEl = document.getElementById('classBadgeText');
    var statusPillEl = document.getElementById('attendanceSummaryPill');
    var pendingDotEl = document.getElementById('pendingLeaveDot');
    var adminSubEl = document.getElementById('adminClassSubtitle');

    if (dateEl) dateEl.textContent = formatHeaderDate(now);
    if (clockEl) clockEl.textContent = getCurrentTimeHMS(now);
    if (classBadgeEl) classBadgeEl.textContent = state.settings.className || '우리 반';
    applyClassTheme();
    if (adminSubEl) {
      adminSubEl.textContent =
        (state.settings.schoolName || '') + ' ' + (state.settings.className || '') +
        ' · 공지사항 · 학급일정 · 시간표 · 급식메뉴 · 출결 통합 관리';
    }

    var todayKey = window.KioskDB.getDateKey(now);
    var todayRecords = getAttendanceByDate(todayKey);
    var uniqueCheckedCount = countUniqueStudentsCheckedIn(todayRecords);
    var totalStudents = state.students.length;

    if (statusPillEl) {
      if (state.settings.checkinMode === 'instant_button') {
        statusPillEl.textContent = '오늘 출석 ' + todayRecords.length + '명';
      } else {
        statusPillEl.textContent = '출석 ' + uniqueCheckedCount + ' / ' + totalStudents + '명';
      }
    }

    var nextOrderEl = document.getElementById('nextOrderBadge');
    if (nextOrderEl) {
      nextOrderEl.textContent = '다음은 ' + (todayRecords.length + 1) + '번째 출석!';
    }

    var todayLeaves = 0;
    for (var i = 0; i < state.leaveRequests.length; i++) {
      if (state.leaveRequests[i].dateKey === todayKey) todayLeaves++;
    }
    if (pendingDotEl) {
      if (todayLeaves > 0) {
        pendingDotEl.style.display = 'inline-block';
        pendingDotEl.textContent = String(todayLeaves);
      } else {
        pendingDotEl.style.display = 'none';
      }
    }
  }

  function renderNotices() {
    var cardEl = document.getElementById('noticeSectionCard');
    var listEl = document.getElementById('mainNoticeList');
    if (!cardEl || !listEl) return;

    var notices = state.notices || [];
    var activeList = [];
    for (var i = 0; i < notices.length; i++) {
      if (notices[i].active !== false) {
        activeList.push(notices[i]);
      }
    }

    // 중요(필독) 공지가 상단에 오도록 정렬
    activeList.sort(function (a, b) {
      if (!!a.important === !!b.important) return 0;
      return a.important ? -1 : 1;
    });

    if (activeList.length === 0) {
      cardEl.style.display = 'none';
      return;
    }

    cardEl.style.display = '';
    var html = '';
    for (var k = 0; k < activeList.length; k++) {
      var n = activeList[k];
      var rowClass = n.important ? 'notice-row is-important' : 'notice-row';
      var badge = n.important
        ? '<span class="notice-pin-badge">필독</span>'
        : '<span class="notice-normal-dot">공지</span>';
      html +=
        '<li class="' + rowClass + '">' +
        badge +
        '<span style="word-break:break-word;">' + escapeHtml(n.text) + '</span>' +
        '</li>';
    }
    listEl.innerHTML = html;
  }

  function calcBirthdayDiffDays(mmdd, now) {
    if (!mmdd || mmdd.indexOf('-') === -1) return 999;
    var parts = mmdd.split('-');
    var m = parseInt(parts[0], 10);
    var d = parseInt(parts[1], 10);
    if (isNaN(m) || isNaN(d)) return 999;

    var startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var target = new Date(now.getFullYear(), m - 1, d);
    if (target.getTime() < startToday.getTime()) {
      target = new Date(now.getFullYear() + 1, m - 1, d);
    }
    return Math.round((target.getTime() - startToday.getTime()) / 86400000);
  }

  function calcScheduleDiffDays(yyyyMmDd, now) {
    if (!yyyyMmDd) return 999;
    var parts = yyyyMmDd.split('-');
    if (parts.length !== 3) return 999;
    var y = parseInt(parts[0], 10);
    var m = parseInt(parts[1], 10);
    var d = parseInt(parts[2], 10);
    var startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var target = new Date(y, m - 1, d);
    return Math.round((target.getTime() - startToday.getTime()) / 86400000);
  }

  function renderCombinedEvents() {
    var listEl = document.getElementById('combinedUpcomingList');
    if (!listEl) return;
    var now = new Date();

    // 1) 다가오는 친구 생일 수집 (가장 가까운 최대 3명)
    var bdays = [];
    for (var i = 0; i < state.students.length; i++) {
      var st = state.students[i];
      var bDiff = calcBirthdayDiffDays(st.birthday, now);
      if (bDiff <= 60) bdays.push({ student: st, diff: bDiff });
    }
    if (bdays.length === 0) {
      for (var j = 0; j < state.students.length; j++) {
        bdays.push({ student: state.students[j], diff: calcBirthdayDiffDays(state.students[j].birthday, now) });
      }
    }
    bdays.sort(function (a, b) { return a.diff - b.diff; });
    var topBdays = bdays.slice(0, 3);

    // 2) 다가오는 학급 일정 수집 (가장 가까운 최대 3개)
    var scheds = [];
    for (var s = 0; s < state.schedules.length; s++) {
      var sc = state.schedules[s];
      var sDiff = calcScheduleDiffDays(sc.date, now);
      if (sDiff >= 0) scheds.push({ sc: sc, diff: sDiff });
    }
    scheds.sort(function (a, b) { return a.diff - b.diff; });
    var topScheds = scheds.slice(0, 3);

    // 3) 하나로 합쳐 D-Day 임박 순 정렬
    var merged = [];
    for (var b = 0; b < topBdays.length; b++) {
      merged.push({
        kind: 'birthday',
        chipText: '🎂 생일',
        title: topBdays[b].student.name + ' 생일',
        dateSub: String(topBdays[b].student.birthday || '').replace('-', '/'),
        diff: topBdays[b].diff,
        todayBadge: '오늘 생일 🎉'
      });
    }
    for (var c = 0; c < topScheds.length; c++) {
      merged.push({
        kind: 'schedule',
        chipText: '📌 일정',
        title: topScheds[c].sc.title,
        dateSub: String(topScheds[c].sc.date || '').slice(5).replace('-', '/'),
        diff: topScheds[c].diff,
        todayBadge: 'D-Day'
      });
    }

    merged.sort(function (a, b) {
      if (a.diff !== b.diff) return a.diff - b.diff;
      return a.kind === 'schedule' ? -1 : 1;
    });

    if (merged.length === 0) {
      listEl.innerHTML = '<li class="compact-item"><span class="item-main-label">예정된 학급 일정 및 생일 정보가 없습니다</span></li>';
      return;
    }

    var html = '';
    for (var k = 0; k < merged.length; k++) {
      var entry = merged[k];
      var badgeClass = 'dday-badge';
      var badgeText = 'D-' + entry.diff;
      var rowClass = 'compact-item';

      if (entry.diff === 0) {
        badgeClass = 'dday-badge today';
        badgeText = entry.todayBadge;
        rowClass = 'compact-item highlight-today';
      } else if (entry.diff <= 7) {
        badgeClass = 'dday-badge urgent';
      }

      html +=
        '<li class="' + rowClass + '">' +
        '<span class="item-main-label">' +
        '<span class="event-type-chip ' + entry.kind + '">' + entry.chipText + '</span>' +
        '<span class="item-title-txt">' + escapeHtml(entry.title) + '</span>' +
        '<span class="item-date-sub">(' + escapeHtml(entry.dateSub) + ')</span>' +
        '</span>' +
        '<span class="' + badgeClass + '">' + badgeText + '</span>' +
        '</li>';
    }
    listEl.innerHTML = html;
  }

  function renderBirthdays() {
    renderCombinedEvents();
  }

  function renderSchedules() {
    renderCombinedEvents();
  }

  function getActivePeriodNumber() {
    var now = new Date();
    var dow = now.getDay();
    if (dow === 0 || dow === 6) return -1;
    var hm = getCurrentTimeHM(now);
    for (var i = 0; i < PERIOD_TIMES.length; i++) {
      if (hm >= PERIOD_TIMES[i].start && hm <= PERIOD_TIMES[i].end) {
        return PERIOD_TIMES[i].period;
      }
    }
    return -1;
  }

  function renderTimetable() {
    var gridEl = document.getElementById('timetableGrid');
    var tabsWrap = document.getElementById('timetableDayTabs');
    var noteEl = document.getElementById('timetableStatusTag');
    if (!gridEl || !tabsWrap) return;

    var actualDow = new Date().getDay();
    if (noteEl) {
      if (actualDow === 0 || actualDow === 6) {
        noteEl.textContent = '주말 · ' + DAY_NAMES[selectedTimetableDay] + '요일 미리보기';
      } else if (selectedTimetableDay === actualDow) {
        noteEl.textContent = '오늘 (' + DAY_NAMES[actualDow] + ')';
      } else {
        noteEl.textContent = DAY_NAMES[selectedTimetableDay] + '요일 시간표';
      }
    }

    var tabButtons = tabsWrap.querySelectorAll('.day-tab-btn');
    for (var t = 0; t < tabButtons.length; t++) {
      var btnDay = parseInt(tabButtons[t].getAttribute('data-day'), 10);
      tabButtons[t].className = btnDay === selectedTimetableDay ? 'day-tab-btn active' : 'day-tab-btn';
    }

    var dayPeriods = state.timetable[selectedTimetableDay] || [];
    var currentPeriod = selectedTimetableDay === actualDow ? getActivePeriodNumber() : -1;
    var html = '';

    for (var p = 0; p < 7; p++) {
      var info = dayPeriods[p] || { subj: '-', room: '' };
      var boxClass = p + 1 === currentPeriod ? 'period-box current-period' : 'period-box';
      html +=
        '<div class="' + boxClass + '">' +
        '<span class="period-num">' + (p + 1) + '교시</span>' +
        '<span class="period-subj">' + escapeHtml(info.subj) + '</span>' +
        '<span class="period-room">' + escapeHtml(formatTimetableRoomLabel(info.room || '')) + '</span>' +
        '</div>';
    }
    gridEl.innerHTML = html;
  }

  function formatTeacherMask(rawName) {
    var s = String(rawName || '').replace(/\s*선생님\s*$/g, '').trim();
    if (!s) return '';
    if (s.charAt(s.length - 1) === '*') return s;
    return s.length >= 2 ? (s.slice(0, 2) + '*') : (s + '*');
  }

  function formatTimetableRoomLabel(rawRoom) {
    var s = String(rawRoom || '').trim();
    if (!s) return '';
    if (/선생님\s*$/.test(s)) return formatTeacherMask(s);
    return s;
  }

  function renderMeal() {
    var listEl = document.getElementById('mealMenuList');
    var kcalEl = document.getElementById('mealKcalTag');
    var originEl = document.getElementById('mealOriginText');
    var titleEl = document.getElementById('mealSectionTitleText');
    if (!listEl) return;

    var meal = state.meal || { items: [], kcal: '', originNote: '' };
    if (titleEl) {
      var nowDt = new Date();
      var ymd = meal.mealDateYmd ? String(meal.mealDateYmd) : '';
      if (ymd.length === 8) {
        titleEl.textContent = parseInt(ymd.slice(4, 6), 10) + '월 ' + parseInt(ymd.slice(6, 8), 10) + '일 급식';
      } else {
        titleEl.textContent = (nowDt.getMonth() + 1) + '월 ' + nowDt.getDate() + '일 급식';
      }
    }
    if (kcalEl) kcalEl.textContent = meal.kcal || '중식';
    if (originEl) originEl.textContent = meal.originNote || '';

    if (!meal.items || meal.items.length === 0) {
      listEl.innerHTML = '<li class="meal-item">등록된 급식 메뉴가 없습니다</li>';
      return;
    }

    var html = '';
    for (var i = 0; i < meal.items.length; i++) {
      var m = meal.items[i];
      var cls = m.special ? 'meal-item special' : 'meal-item';
      html += '<li class="' + cls + '">' + escapeHtml(m.name) + '</li>';
    }
    listEl.innerHTML = html;
  }

  /* ========================================================================
     1. 출석 확인 기능 (버튼 누른 시간 즉시 기록 -> 2초 촬영 -> 확인/다시 촬영 -> N번째 안내 + 기록 삭제)
     ======================================================================== */
  function getAttendanceByDate(dateKey) {
    var list = [];
    for (var i = 0; i < state.attendance.length; i++) {
      if (state.attendance[i].dateKey === dateKey) {
        list.push(state.attendance[i]);
      }
    }
    list.sort(function (a, b) {
      return a.order - b.order;
    });
    return list;
  }

  function resequenceAttendanceOrders(dateKey) {
    var dayRecords = [];
    for (var i = 0; i < state.attendance.length; i++) {
      if (state.attendance[i].dateKey === dateKey) {
        dayRecords.push(state.attendance[i]);
      }
    }
    dayRecords.sort(function (a, b) {
      if (a.order !== b.order) return a.order - b.order;
      return String(a.pressedTime || '').localeCompare(String(b.pressedTime || ''));
    });
    for (var j = 0; j < dayRecords.length; j++) {
      dayRecords[j].order = j + 1;
    }
  }

  function deleteAttendanceRecord(recordId, callback) {
    var removed = null;
    var next = [];
    for (var i = 0; i < state.attendance.length; i++) {
      if (state.attendance[i].recordId === recordId) {
        removed = state.attendance[i];
      } else {
        next.push(state.attendance[i]);
      }
    }
    state.attendance = next;
    if (removed && removed.dateKey) {
      resequenceAttendanceOrders(removed.dateKey);
    }
    window.KioskDB.saveState(state);
    updateClockAndHeader();

    if (removed && removed.photoId && window.KioskDB.deletePhoto) {
      window.KioskDB.deletePhoto(removed.photoId, function () {
        if (callback) callback(removed);
      });
    } else {
      if (callback) callback(removed);
    }
  }

  function countUniqueStudentsCheckedIn(records) {
    var seen = {};
    var count = 0;
    for (var i = 0; i < records.length; i++) {
      var sid = records[i].studentId;
      if (sid && !seen[sid]) {
        seen[sid] = true;
        count++;
      }
    }
    return count;
  }

  function findStudentTodayCheckin(studentId, dateKey) {
    for (var i = 0; i < state.attendance.length; i++) {
      var r = state.attendance[i];
      if (r.dateKey === dateKey && r.studentId === studentId) {
        return r;
      }
    }
    return null;
  }

  function findStudentById(studentId) {
    for (var i = 0; i < state.students.length; i++) {
      if (state.students[i].id === studentId) {
        return state.students[i];
      }
    }
    return null;
  }

  function openCheckinFlow() {
    if (autoCloseTimer) {
      clearTimeout(autoCloseTimer);
      autoCloseTimer = null;
    }
    var modal = document.getElementById('checkinModal');
    if (!modal) return;
    modal.className = 'modal-backdrop open';

    if (state.settings.checkinMode === 'instant_button') {
      // 원터치 즉시 촬영 모드: 버튼 누른 즉시 시각 기록 후 2초 카운트다운 촬영
      startCameraCaptureSequence(null, getCurrentTimeHMS(new Date()));
    } else {
      renderCheckinStudentGrid();
    }
  }

  function renderCheckinStudentGrid() {
    if (autoCloseTimer) {
      clearTimeout(autoCloseTimer);
      autoCloseTimer = null;
    }
    stopCameraStream();
    var bodyEl = document.getElementById('checkinModalBody');
    var titleEl = document.getElementById('checkinModalTitle');
    if (!bodyEl) return;
    if (titleEl) titleEl.textContent = '📸 출석 확인 — 본인 번호·이름을 눌러주세요';

    var todayKey = window.KioskDB.getDateKey(new Date());
    var html =
      '<p style="margin:0 0 14px 0; font-size:0.9rem; color:#556070;">' +
      '이름을 누르면 <strong>누른 시각이 기록</strong>되고 <strong>2초 뒤 촬영</strong>됩니다. (이미 출석한 학생은 다시 눌러 <strong>기록을 지울 수 있습니다</strong>.)' +
      '</p>' +
      '<div class="student-select-grid">';

    for (var i = 0; i < state.students.length; i++) {
      var st = state.students[i];
      var existing = findStudentTodayCheckin(st.id, todayKey);
      var tileClass = existing ? 'student-tile-btn checked-in' : 'student-tile-btn';
      var statusChip = existing
        ? '<span class="st-status-chip">✓ ' + existing.order + '번째 출석 · 지우기</span>'
        : '<span class="st-status-chip" style="color:#6d7787;">터치하여 출석</span>';

      html +=
        '<button type="button" class="' + tileClass + '" data-checkin-sid="' + escapeHtml(st.id) + '">' +
        '<span class="st-num">' + pad2(st.num) + '번 · ' + escapeHtml(st.id) + '</span>' +
        '<span class="st-name">' + escapeHtml(st.name) + '</span>' +
        statusChip +
        '</button>';
    }
    html += '</div>';
    bodyEl.innerHTML = html;

    var btns = bodyEl.querySelectorAll('[data-checkin-sid]');
    for (var b = 0; b < btns.length; b++) {
      btns[b].addEventListener('click', function () {
        var sid = this.getAttribute('data-checkin-sid');
        handleStudentCheckinTap(sid);
      });
    }
  }

  function handleStudentCheckinTap(studentId) {
    var now = new Date();
    var todayKey = window.KioskDB.getDateKey(now);
    var pressedTimeStr = getCurrentTimeHMS(now); // 버튼을 누른 정확한 시간 기록!

    var student = findStudentById(studentId);
    var existing = findStudentTodayCheckin(studentId, todayKey);
    if (existing) {
      renderExistingCheckinManageView(student, existing);
      return;
    }

    if (!student) return;
    startCameraCaptureSequence(student, pressedTimeStr);
  }

  function renderExistingCheckinManageView(student, existing) {
    stopCameraStream();
    var bodyEl = document.getElementById('checkinModalBody');
    var titleEl = document.getElementById('checkinModalTitle');
    if (!bodyEl || !existing) return;
    if (titleEl) titleEl.textContent = '📸 이미 출석 등록된 학생 — 기록 확인 · 지우기';

    var stLabel = student
      ? (pad2(student.num) + '번 ' + student.name + ' (' + student.id + ')')
      : existing.studentName;

    bodyEl.innerHTML =
      '<div class="existing-checkin-box">' +
      '<div style="font-size:1.22rem; font-weight:900; color:#9c3b11; margin-bottom:8px;">' +
      escapeHtml(stLabel) +
      '</div>' +
      '<p style="margin:0 0 8px 0; font-size:1rem; font-weight:700; color:#2b3442;">' +
      '오늘 <strong style="color:#1f6b4e;">' + existing.order + '번째 (' + escapeHtml(existing.pressedTime) + ')</strong>로 이미 출석한 학생입니다.' +
      '</p>' +
      '<p style="margin:0 0 18px 0; font-size:0.86rem; color:#646f7f;">' +
      '잘못 눌렀거나 출석 등록을 취소하려면 아래 <strong>[출석 기록 지우기]</strong> 버튼을 눌러주세요.' +
      '</p>' +
      '<div style="display:grid; gap:10px; max-width:360px; margin:0 auto;">' +
      '<button type="button" id="deleteExistingCheckinBtn" class="danger-action-btn">🗑️ 출석 기록 지우기</button>' +
      (student
        ? '<button type="button" id="reshootExistingCheckinBtn" class="secondary-action-btn">🔄 기록 지우고 새로 다시 촬영하기</button>'
        : '') +
      '<button type="button" id="backToCheckinGridBtn" class="secondary-action-btn">← 학생 목록으로 돌아가기</button>' +
      '</div>' +
      '</div>';

    var delBtn = document.getElementById('deleteExistingCheckinBtn');
    if (delBtn) {
      delBtn.addEventListener('click', function () {
        deleteAttendanceRecord(existing.recordId, function () {
          showToast(existing.studentName + ' 학생의 오늘 출석 기록이 지워졌습니다.');
          renderCheckinStudentGrid();
        });
      });
    }

    var reshootBtn = document.getElementById('reshootExistingCheckinBtn');
    if (reshootBtn && student) {
      reshootBtn.addEventListener('click', function () {
        deleteAttendanceRecord(existing.recordId, function () {
          startCameraCaptureSequence(student, getCurrentTimeHMS(new Date()));
        });
      });
    }

    var backBtn = document.getElementById('backToCheckinGridBtn');
    if (backBtn) {
      backBtn.addEventListener('click', function () {
        renderCheckinStudentGrid();
      });
    }
  }

  function startCameraCaptureSequence(studentObj, pressedTimeStr) {
    if (autoCloseTimer) {
      clearTimeout(autoCloseTimer);
      autoCloseTimer = null;
    }
    stopCameraStream();

    var bodyEl = document.getElementById('checkinModalBody');
    var titleEl = document.getElementById('checkinModalTitle');
    if (!bodyEl) return;

    var targetLabel = studentObj ? (studentObj.num + '번 ' + studentObj.name) : '출석 촬영';
    if (titleEl) titleEl.textContent = '📸 ' + targetLabel + ' — 카메라를 바라봐 주세요 (2초 뒤 촬영)';

    bodyEl.innerHTML =
      '<div class="camera-stage-wrap">' +
      '<div class="camera-viewport" id="cameraViewport">' +
      '<video id="checkinVideo" class="camera-video" autoplay muted playsinline webkit-playsinline></video>' +
      '<div id="cameraFallbackNotice" class="camera-fallback-msg" style="display:none;">' +
      '카메라 권한 대기 또는 미리보기 환경입니다.<br/>2초 뒤 타임스탬프 인증 스냅샷으로 촬영됩니다.' +
      '</div>' +
      '<div class="countdown-overlay">' +
      '<div id="countdownNumber" class="countdown-big-num">2</div>' +
      '<div style="margin-top:8px; font-weight:700; font-size:0.95rem;">버튼 누른 시각: ' + escapeHtml(pressedTimeStr) + ' 기록됨</div>' +
      '</div>' +
      '<div id="shutterFlash" class="shutter-flash"></div>' +
      '</div>' +
      '<p style="margin:12px 0 0 0; font-size:0.85rem; color:#646f7f;">2초 촬영 후 사진을 확인하고 <strong>다시 촬영</strong>하거나 <strong>출석 완료</strong>를 선택할 수 있습니다.</p>' +
      '</div>';

    var videoEl = document.getElementById('checkinVideo');
    var fallbackEl = document.getElementById('cameraFallbackNotice');
    var cameraReady = false;

    function beginTwoSecondCountdown() {
      var remaining = 2;
      var numEl = document.getElementById('countdownNumber');
      if (numEl) numEl.textContent = String(remaining);
      playBeep(740, 80);

      if (countdownTimer) clearInterval(countdownTimer);
      countdownTimer = setInterval(function () {
        remaining -= 1;
        if (remaining > 0) {
          if (numEl) numEl.textContent = String(remaining);
          playBeep(740, 80);
        } else {
          clearInterval(countdownTimer);
          countdownTimer = null;
          if (numEl) numEl.textContent = '찰칵!';
          playBeep(1120, 140);
          var flashEl = document.getElementById('shutterFlash');
          if (flashEl) flashEl.className = 'shutter-flash active';
          var rawDataUrl = captureRawFrameAsDataUrl(videoEl, cameraReady);
          stopCameraStream();
          renderCaptureReviewScreen(studentObj, pressedTimeStr, rawDataUrl);
        }
      }, 1000);
    }

    // 구형/신형 iPad Safari 전면 카메라 호출
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      navigator.mediaDevices
        .getUserMedia({
          video: { facingMode: 'user', width: { ideal: 480 }, height: { ideal: 360 } },
          audio: false
        })
        .then(function (stream) {
          activeStream = stream;
          if (videoEl) {
            videoEl.setAttribute('playsinline', 'true');
            videoEl.setAttribute('webkit-playsinline', 'true');
            videoEl.muted = true;
            videoEl.srcObject = stream;
            var playPromise = videoEl.play();
            if (playPromise && playPromise.catch) {
              playPromise.catch(function () {});
            }
            cameraReady = true;
          }
          beginTwoSecondCountdown();
        })
        .catch(function () {
          if (videoEl) videoEl.style.display = 'none';
          if (fallbackEl) fallbackEl.style.display = 'block';
          beginTwoSecondCountdown();
        });
    } else {
      if (videoEl) videoEl.style.display = 'none';
      if (fallbackEl) fallbackEl.style.display = 'block';
      beginTwoSecondCountdown();
    }
  }

  function captureRawFrameAsDataUrl(videoEl, cameraReady) {
    try {
      var canvas = document.createElement('canvas');
      canvas.width = 360;
      canvas.height = 270;
      var ctx = canvas.getContext('2d');

      if (cameraReady && videoEl && videoEl.videoWidth > 0) {
        // 전면 카메라 좌우 반전 거울모드 캡처
        ctx.save();
        ctx.translate(canvas.width, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
        ctx.restore();
      } else {
        ctx.fillStyle = '#265c47';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = 'rgba(255,255,255,0.2)';
        ctx.beginPath();
        ctx.arc(180, 102, 40, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(180, 212, 66, Math.PI, 0, false);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.9)';
        ctx.font = 'bold 14px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('카메라 시뮬레이션 스냅샷', 180, 178);
      }

      return canvas.toDataURL('image/jpeg', 0.78);
    } catch (e) {
      return '';
    }
  }

  function stampWatermarkOnPhoto(rawDataUrl, labelText, pressedTimeStr, orderNum, callback) {
    if (!rawDataUrl) {
      callback(window.KioskDB.createSamplePhotoSvgDataUrl(labelText, pressedTimeStr, orderNum, '#265c47'));
      return;
    }
    try {
      var img = new Image();
      img.onload = function () {
        try {
          var canvas = document.createElement('canvas');
          canvas.width = 360;
          canvas.height = 270;
          var ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          ctx.fillStyle = 'rgba(0, 0, 0, 0.58)';
          ctx.fillRect(0, canvas.height - 38, canvas.width, 38);
          ctx.fillStyle = '#ffffff';
          ctx.font = 'bold 13px sans-serif';
          ctx.textAlign = 'left';
          ctx.fillText('#' + orderNum + '번째 · ' + labelText + ' · ' + pressedTimeStr, 12, canvas.height - 14);
          callback(canvas.toDataURL('image/jpeg', 0.74));
        } catch (err) {
          callback(rawDataUrl);
        }
      };
      img.onerror = function () {
        callback(window.KioskDB.createSamplePhotoSvgDataUrl(labelText, pressedTimeStr, orderNum, '#265c47'));
      };
      img.src = rawDataUrl;
    } catch (e) {
      callback(window.KioskDB.createSamplePhotoSvgDataUrl(labelText, pressedTimeStr, orderNum, '#265c47'));
    }
  }

  function renderCaptureReviewScreen(studentObj, pressedTimeStr, rawPhotoDataUrl) {
    var bodyEl = document.getElementById('checkinModalBody');
    var titleEl = document.getElementById('checkinModalTitle');
    if (!bodyEl) return;

    var whoText = studentObj
      ? (pad2(studentObj.num) + '번 ' + studentObj.name + ' (' + studentObj.id + ')')
      : '원터치 출석 촬영';
    if (titleEl) titleEl.textContent = '📸 촬영 사진 확인 — 다시 촬영하거나 출석을 완료해 주세요';

    var previewSrc = rawPhotoDataUrl || window.KioskDB.createSamplePhotoSvgDataUrl(whoText, pressedTimeStr, '?', '#265c47');

    bodyEl.innerHTML =
      '<div class="capture-review-card">' +
      '<img class="capture-preview-img" src="' + previewSrc + '" alt="촬영된 사진 미리보기" />' +
      '<div style="font-size:1.05rem; font-weight:800; color:#1d3b2f; margin-bottom:4px;">' +
      escapeHtml(whoText) +
      '</div>' +
      '<div style="font-size:0.9rem; font-weight:700; color:#355245;">' +
      '최초 버튼 누른 시각: <strong>' + escapeHtml(pressedTimeStr) + '</strong>' +
      '</div>' +
      '<p style="margin:6px 0 0 0; font-size:0.8rem; color:#5e7168;">' +
      '사진이 흔들렸다면 <strong>[다시 촬영하기]</strong>를 누르세요. 다시 찍어도 최초 누른 시각(' + escapeHtml(pressedTimeStr) + ')이 그대로 유지됩니다.' +
      '</p>' +
      '<div class="checkin-review-actions">' +
      '<button type="button" id="retakeCheckinPhotoBtn" class="secondary-action-btn">🔄 다시 촬영하기</button>' +
      '<button type="button" id="confirmCheckinPhotoBtn" class="primary-action-btn green">✅ 이 사진으로 출석 인정</button>' +
      '</div>' +
      '<div style="margin-top:10px;">' +
      '<button type="button" id="cancelCheckinReviewBtn" class="text-link-btn" style="color:#667080;">취소하고 돌아가기</button>' +
      '</div>' +
      '</div>';

    var retakeBtn = document.getElementById('retakeCheckinPhotoBtn');
    if (retakeBtn) {
      retakeBtn.addEventListener('click', function () {
        startCameraCaptureSequence(studentObj, pressedTimeStr);
      });
    }

    var confirmBtn = document.getElementById('confirmCheckinPhotoBtn');
    if (confirmBtn) {
      confirmBtn.addEventListener('click', function () {
        confirmBtn.disabled = true;
        confirmAndSaveCheckin(studentObj, pressedTimeStr, rawPhotoDataUrl);
      });
    }

    var cancelBtn = document.getElementById('cancelCheckinReviewBtn');
    if (cancelBtn) {
      cancelBtn.addEventListener('click', function () {
        if (state.settings.checkinMode === 'instant_button') {
          closeCheckinModal();
        } else {
          renderCheckinStudentGrid();
        }
      });
    }
  }

  function confirmAndSaveCheckin(studentObj, pressedTimeStr, rawPhotoDataUrl) {
    var todayKey = window.KioskDB.getDateKey(new Date());
    if (studentObj) {
      var dup = findStudentTodayCheckin(studentObj.id, todayKey);
      if (dup) {
        renderExistingCheckinManageView(studentObj, dup);
        return;
      }
    }

    var todayList = getAttendanceByDate(todayKey);
    var orderNum = todayList.length + 1;
    var studentLabel = studentObj ? (studentObj.num + '번 ' + studentObj.name) : ('미지정 #' + orderNum);

    stampWatermarkOnPhoto(rawPhotoDataUrl, studentLabel, pressedTimeStr, orderNum, function (finalPhotoDataUrl) {
      var photoId = 'photo_' + todayKey + '_' + Date.now() + '_' + orderNum;
      var newRecord = {
        recordId: 'att_' + Date.now() + '_' + orderNum,
        dateKey: todayKey,
        order: orderNum,
        studentId: studentObj ? studentObj.id : '',
        studentNum: studentObj ? studentObj.num : 0,
        studentName: studentObj ? studentObj.name : ('출석자 #' + orderNum),
        pressedTime: pressedTimeStr,
        photoId: photoId,
        isSample: false
      };

      window.KioskDB.savePhoto(photoId, finalPhotoDataUrl, function () {
        state.attendance.push(newRecord);
        window.KioskDB.saveState(state);
        updateClockAndHeader();
        showStudentOrderScreen(newRecord);
      });
    });
  }

  function showStudentOrderScreen(record) {
    var bodyEl = document.getElementById('checkinModalBody');
    var titleEl = document.getElementById('checkinModalTitle');
    if (!bodyEl) return;
    if (titleEl) titleEl.textContent = '✅ 출석이 완료되었습니다';

    var greetName = record.studentId ? (escapeHtml(record.studentName) + ' 학생,') : '반가워요!';

    // 학생 화면에는 촬영된 사진이 노출되지 않고 몇 번째 출석인지만 깔끔하게 안내
    bodyEl.innerHTML =
      '<div class="checkin-result-box">' +
      '<div style="font-size:1.15rem; font-weight:800; color:#234e3c;">' + greetName + ' 좋은 아침이에요!</div>' +
      '<div class="order-number-highlight">오늘 ' + record.order + '번째 출석입니다! 🎉</div>' +
      '<div style="font-size:0.95rem; font-weight:700; color:#3d554a; margin-bottom:18px;">' +
      '버튼을 누른 시각: <strong>' + escapeHtml(record.pressedTime) + '</strong>' +
      '</div>' +
      '<button type="button" id="finishCheckinNowBtn" class="primary-action-btn green" style="max-width:260px;">확인 (메인 화면으로)</button>' +
      '<div style="margin-top:10px; font-size:0.78rem; color:#697c72;">3초 뒤 자동으로 메인 화면으로 돌아갑니다</div>' +
      '</div>';

    var btn = document.getElementById('finishCheckinNowBtn');
    if (btn) {
      btn.addEventListener('click', closeCheckinModal);
    }

    if (autoCloseTimer) clearTimeout(autoCloseTimer);
    autoCloseTimer = setTimeout(function () {
      closeCheckinModal();
    }, 3000);
  }

  function stopCameraStream() {
    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
    if (activeStream) {
      try {
        var tracks = activeStream.getTracks();
        for (var i = 0; i < tracks.length; i++) {
          tracks[i].stop();
        }
      } catch (e) {}
      activeStream = null;
    }
  }

  function closeCheckinModal() {
    if (autoCloseTimer) {
      clearTimeout(autoCloseTimer);
      autoCloseTimer = null;
    }
    stopCameraStream();
    var modal = document.getElementById('checkinModal');
    if (modal) modal.className = 'modal-backdrop';
  }

  /* ========================================================================
     2. 조퇴 & 외출 신청 · 조퇴증(외출증) 서명 발급 · 학생/학부모 문자 발송 기능
     ======================================================================== */
  function ensureLeaveModalExists() {
    var existingModal = document.getElementById('leaveModal');
    if (existingModal) return existingModal;

    var wrap = document.createElement('div');
    wrap.id = 'leaveModal';
    wrap.className = 'modal-backdrop';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.innerHTML =
      '<div class="modal-panel">' +
      '<div class="modal-header">' +
      '<h3 id="leaveModalTitle" class="modal-title">🚪 조퇴 · 외출 신청</h3>' +
      '<button type="button" id="closeLeaveModalBtn" class="modal-close-btn">닫기</button>' +
      '</div>' +
      '<div id="leaveModalBody" class="modal-body"></div>' +
      '</div>';
    document.body.appendChild(wrap);

    var closeBtn = document.getElementById('closeLeaveModalBtn');
    if (closeBtn) {
      closeBtn.addEventListener('click', closeLeaveModal);
    }
    wrap.addEventListener('click', function (e) {
      if (e.target === wrap) closeLeaveModal();
    });
    return wrap;
  }

  function openLeaveModal() {
    selectedLeaveStudent = null;
    selectedLeaveType = '조퇴';
    selectedLeaveReasonChip = '병원 진료';

    var modal = ensureLeaveModalExists();
    var titleEl = document.getElementById('leaveModalTitle');
    if (titleEl) titleEl.textContent = '🚪 조퇴 · 외출 신청 (학번 선택)';
    modal.className = 'modal-backdrop open';
    renderLeaveModalContent();
  }

  function closeLeaveModal() {
    var modal = document.getElementById('leaveModal');
    if (modal) modal.className = 'modal-backdrop';
    if (window.FORCE_ADMIN_PAGE && activeTeacherTab === 'leaves') {
      renderTeacherLeavesPane();
    }
  }

  function getStudentPhoneForLeave(reqItem) {
    if (reqItem && reqItem.studentPhone) return reqItem.studentPhone;
    var st = reqItem ? findStudentById(reqItem.studentId) : null;
    return st && st.studentPhone ? st.studentPhone : '';
  }

  function findLeaveRequestById(reqId) {
    for (var i = 0; i < state.leaveRequests.length; i++) {
      if (state.leaveRequests[i].reqId === reqId) {
        return state.leaveRequests[i];
      }
    }
    return null;
  }

  function buildParentSmsMessage(student, leaveType, departTime, returnTime, reasonText) {
    var now = new Date();
    var dateLabel = pad2(now.getMonth() + 1) + '월 ' + pad2(now.getDate()) + '일';
    var timeDesc = leaveType === '외출' && returnTime ? (departTime + '~' + returnTime) : departTime;
    var tpl =
      state.settings.smsTemplate ||
      '[{school} {class} 출결안내] {name}({id}) 학생이 {date} {time} 사유({reason})로 [{type}]을 신청하였습니다. 확인 부탁드립니다. - 담임교사 드림';

    return tpl
      .replace('{school}', state.settings.schoolName || '')
      .replace('{class}', state.settings.className || '')
      .replace('{name}', student.name)
      .replace('{id}', student.id)
      .replace('{date}', dateLabel)
      .replace('{time}', timeDesc)
      .replace('{reason}', reasonText || '개인 사유')
      .replace('{type}', leaveType);
  }

  function buildStudentPassSmsMessage(reqItem, passUrl) {
    var passTitle = reqItem.type === '외출' ? '외출증' : '조퇴증';
    var schoolCls = ((state.settings.schoolName || '') + ' ' + (state.settings.className || '')).replace(/^\s+|\s+$/g, '');
    var timeDesc = reqItem.type === '외출' && reqItem.returnTime
      ? (reqItem.departTime + '~' + reqItem.returnTime)
      : reqItem.departTime;
    var msg =
      '[' + schoolCls + ' ' + passTitle + '] ' +
      reqItem.studentName + '(' + reqItem.studentId + ') ' +
      reqItem.type + ' 확인 완료 (' + reqItem.dateKey + ' ' + timeDesc + ' / 사유: ' + reqItem.reason + ')';
    if (passUrl) {
      msg += '\n▶ ' + passTitle + ' 이미지: ' + passUrl;
    }
    return msg;
  }

  function buildIosSmsHref(phone, bodyText) {
    var digits = cleanPhoneDigits(phone);
    // iOS 8+ ~ iPadOS 17 표준 SMS URI 포맷: sms:번호&body=내용
    return 'sms:' + digits + '&body=' + encodeURIComponent(bodyText);
  }

  function copyTextSilent(text) {
    if (!text) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).catch(function () {});
        return;
      }
    } catch (e) {}
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    } catch (e2) {}
  }

  function dataUrlToBlob(dataUrl) {
    try {
      var parts = String(dataUrl || '').split(',');
      if (parts.length < 2) return null;
      var mimeMatch = /:(.*?);/.exec(parts[0]);
      var mime = mimeMatch ? mimeMatch[1] : 'image/png';
      var binStr = window.atob(parts[1]);
      var len = binStr.length;
      var arr = new Uint8Array(len);
      for (var i = 0; i < len; i++) {
        arr[i] = binStr.charCodeAt(i);
      }
      return new Blob([arr], { type: mime });
    } catch (e) {
      return null;
    }
  }

  var LEAVE_STAMP_NOTICE = '신청 완료 후 아이패드를 담임 선생님께 가져가 서명을 받으세요.';

  function buildLeaveStampNoticeHtml(isLarge, customText) {
    var txt = customText || LEAVE_STAMP_NOTICE;
    return (
      '<div class="leave-stamp-notice' + (isLarge ? ' large' : '') + '" role="alert">' +
      '<span class="leave-stamp-icon" aria-hidden="true">🪪</span>' +
      '<span class="leave-stamp-text">' + escapeHtml(txt) + '</span>' +
      '</div>'
    );
  }

  function renderLeaveModalContent() {
    var bodyEl = document.getElementById('leaveModalBody');
    var titleEl = document.getElementById('leaveModalTitle');
    if (!bodyEl) return;
    if (titleEl) titleEl.textContent = '🚪 조퇴 · 외출 신청 (학번 선택)';

    var todayKey = window.KioskDB.getDateKey(new Date());
    var todayReqs = [];
    for (var r = 0; r < state.leaveRequests.length; r++) {
      if (state.leaveRequests[r].dateKey === todayKey) {
        todayReqs.push(state.leaveRequests[r]);
      }
    }

    var queueHtml = '';
    if (todayReqs.length > 0) {
      queueHtml +=
        '<div class="leave-today-queue-bar">' +
        '<div style="font-size:0.82rem; font-weight:800; color:#455060; margin-bottom:6px;">📋 오늘 신청된 조퇴·외출 내역 (서명받기 · 조퇴증 다시 열기)</div>' +
        '<div style="display:grid; gap:6px;">';
      for (var q = 0; q < todayReqs.length && q < 4; q++) {
        var item = todayReqs[q];
        var signed = !!item.passPhotoId;
        var passName = item.type === '외출' ? '외출증' : '조퇴증';
        queueHtml +=
          '<div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; background:#ffffff; border:1px solid #e6e0d3; border-radius:9px; padding:7px 10px; font-size:0.83rem;">' +
          '<span><strong>[' + escapeHtml(item.type) + '] ' + pad2(item.studentNum) + '번 ' + escapeHtml(item.studentName) + '</strong> (' + escapeHtml(item.departTime) + ' · ' + escapeHtml(item.reason) + ')</span>' +
          (signed
            ? '<button type="button" class="reason-chip active" style="margin:0; background:#1f6b4e; border-color:#1f6b4e; padding:5px 11px; font-size:0.78rem;" data-open-pass="' + escapeHtml(item.reqId) + '">🪪 ' + passName + ' 보기·발송</button>'
            : '<button type="button" class="reason-chip active" style="margin:0; background:#d95b26; border-color:#d95b26; padding:5px 11px; font-size:0.78rem;" data-sign-pass="' + escapeHtml(item.reqId) + '">✍️ 담임 서명받기</button>') +
          '</div>';
      }
      queueHtml += '</div></div>';
    }

    var html =
      buildLeaveStampNoticeHtml(false) +
      queueHtml +
      '<div style="margin-bottom:10px; display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap;">' +
      '<span style="font-size:0.92rem; font-weight:800; color:#232b38;">1단계. 본인 학번 버튼을 눌러주세요</span>' +
      '<input type="text" id="leaveIdQuickSearch" class="text-control" placeholder="학번 또는 이름 빠른 검색 (예: 10103)" style="max-width:250px; height:38px; font-size:0.84rem;" />' +
      '</div>' +
      '<div id="leaveStudentGrid" class="student-select-grid">';

    for (var i = 0; i < state.students.length; i++) {
      var st = state.students[i];
      var isSel = selectedLeaveStudent && selectedLeaveStudent.id === st.id;
      var cls = isSel ? 'student-tile-btn selected' : 'student-tile-btn';
      html +=
        '<button type="button" class="' + cls + '" data-leave-sid="' + escapeHtml(st.id) + '">' +
        '<span class="st-num">학번 ' + escapeHtml(st.id) + ' (' + pad2(st.num) + '번)</span>' +
        '<span class="st-name">' + escapeHtml(st.name) + '</span>' +
        '</button>';
    }
    html += '</div>';

    if (selectedLeaveStudent) {
      var curHM = getCurrentTimeHM(new Date());
      var chips = ['병원 진료', '몸살·두통(보건실)', '가정사', '대회·공결', '직접 입력'];
      var chipHtml = '';
      for (var c = 0; c < chips.length; c++) {
        var cActive = selectedLeaveReasonChip === chips[c] ? 'reason-chip active' : 'reason-chip';
        chipHtml += '<button type="button" class="' + cActive + '" data-rchip="' + escapeHtml(chips[c]) + '">' + escapeHtml(chips[c]) + '</button>';
      }

      html +=
        '<div class="form-section">' +
        '<div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:6px; margin-bottom:12px;">' +
        '<strong style="font-size:1.02rem; color:#b54212;">2단계. ' +
        escapeHtml(selectedLeaveStudent.id) + ' ' + escapeHtml(selectedLeaveStudent.name) +
        ' 학생 신청 정보</strong>' +
        '<span style="font-size:0.78rem; color:#667080;">학생: ' + escapeHtml(maskPhone(selectedLeaveStudent.studentPhone)) +
        ' · 학부모: ' + escapeHtml(maskPhone(selectedLeaveStudent.parentPhone)) + '</span>' +
        '</div>' +
        '<div class="type-toggle-row">' +
        '<button type="button" class="' + (selectedLeaveType === '조퇴' ? 'type-choice-btn active' : 'type-choice-btn') + '" data-ltype="조퇴">🏠 조퇴 신청</button>' +
        '<button type="button" class="' + (selectedLeaveType === '외출' ? 'type-choice-btn active' : 'type-choice-btn') + '" data-ltype="외출">🏥 외출 신청</button>' +
        '</div>' +
        '<div class="field-row">' +
        '<div>' +
        '<label class="field-label" for="leaveDepartTime">출발 예정 시각</label>' +
        '<input type="time" id="leaveDepartTime" class="text-control" value="' + curHM + '" />' +
        '</div>' +
        '<div>' +
        '<label class="field-label" for="leaveReturnTime">복귀 예정 시각 (외출 시)</label>' +
        '<input type="time" id="leaveReturnTime" class="text-control" value="15:30" ' + (selectedLeaveType === '조퇴' ? 'disabled style="opacity:0.5;"' : '') + ' />' +
        '</div>' +
        '</div>' +
        '<label class="field-label">신청 사유 선택</label>' +
        '<div class="reason-chips-row">' + chipHtml + '</div>' +
        '<input type="text" id="leaveReasonInput" class="text-control" value="' +
        escapeHtml(selectedLeaveReasonChip === '직접 입력' ? '' : selectedLeaveReasonChip) +
        '" placeholder="상세 사유를 입력해 주세요 (예: 치과 예약, 복통 등)" style="margin-bottom:14px;" />' +
        '<button type="button" id="submitLeaveBtn" class="primary-action-btn">📝 ' + escapeHtml(selectedLeaveType) + ' 신청하기 (담임 선생님 확인·서명 받기)</button>' +
        '</div>';
    }

    bodyEl.innerHTML = html;
    bindLeaveModalEvents();

    if (selectedLeaveStudent) {
      var formSec = bodyEl.querySelector('.form-section');
      if (formSec && formSec.scrollIntoView) {
        try {
          formSec.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } catch (e) {}
      }
    }
  }

  function bindLeaveModalEvents() {
    var bodyEl = document.getElementById('leaveModalBody');
    if (!bodyEl) return;

    var signQueueBtns = bodyEl.querySelectorAll('[data-sign-pass]');
    for (var sq = 0; sq < signQueueBtns.length; sq++) {
      signQueueBtns[sq].addEventListener('click', function () {
        var req = findLeaveRequestById(this.getAttribute('data-sign-pass'));
        if (req) renderLeaveTeacherVerifyAndSignScreen(req, false);
      });
    }

    var openPassBtns = bodyEl.querySelectorAll('[data-open-pass]');
    for (var op = 0; op < openPassBtns.length; op++) {
      openPassBtns[op].addEventListener('click', function () {
        var req = findLeaveRequestById(this.getAttribute('data-open-pass'));
        if (req) openIssuedLeavePassByReq(req);
      });
    }

    var searchInput = document.getElementById('leaveIdQuickSearch');
    if (searchInput) {
      searchInput.addEventListener('input', function () {
        var q = this.value.replace(/\s+/g, '');
        var tiles = bodyEl.querySelectorAll('[data-leave-sid]');
        for (var i = 0; i < tiles.length; i++) {
          var sid = tiles[i].getAttribute('data-leave-sid');
          var text = tiles[i].textContent || '';
          tiles[i].style.display = !q || sid.indexOf(q) !== -1 || text.indexOf(q) !== -1 ? '' : 'none';
        }
      });
    }

    var stuBtns = bodyEl.querySelectorAll('[data-leave-sid]');
    for (var i = 0; i < stuBtns.length; i++) {
      stuBtns[i].addEventListener('click', function () {
        var sid = this.getAttribute('data-leave-sid');
        selectedLeaveStudent = findStudentById(sid);
        renderLeaveModalContent();
      });
    }

    var typeBtns = bodyEl.querySelectorAll('[data-ltype]');
    for (var t = 0; t < typeBtns.length; t++) {
      typeBtns[t].addEventListener('click', function () {
        selectedLeaveType = this.getAttribute('data-ltype');
        renderLeaveModalContent();
      });
    }

    var chipBtns = bodyEl.querySelectorAll('[data-rchip]');
    for (var c = 0; c < chipBtns.length; c++) {
      chipBtns[c].addEventListener('click', function () {
        selectedLeaveReasonChip = this.getAttribute('data-rchip');
        var inputEl = document.getElementById('leaveReasonInput');
        if (inputEl) {
          inputEl.value = selectedLeaveReasonChip === '직접 입력' ? '' : selectedLeaveReasonChip;
          if (selectedLeaveReasonChip === '직접 입력') inputEl.focus();
        }
        var allChips = bodyEl.querySelectorAll('[data-rchip]');
        for (var k = 0; k < allChips.length; k++) {
          allChips[k].className = allChips[k] === this ? 'reason-chip active' : 'reason-chip';
        }
      });
    }

    var submitBtn = document.getElementById('submitLeaveBtn');
    if (submitBtn) {
      submitBtn.addEventListener('click', handleLeaveSubmit);
    }
  }

  function sendSmsWebhook(payload, callback) {
    var url = state.settings.smsWebhookUrl;
    if (!url) {
      callback(false, '웹훅 URL 미설정');
      return;
    }
    try {
      var xhr = new XMLHttpRequest();
      xhr.open('POST', url, true);
      xhr.setRequestHeader('Content-Type', 'application/json;charset=UTF-8');
      xhr.onreadystatechange = function () {
        if (xhr.readyState === 4) {
          if (xhr.status >= 200 && xhr.status < 300) {
            callback(true, '자동 발송 완료');
          } else {
            callback(false, '응답 코드 ' + xhr.status);
          }
        }
      };
      xhr.onerror = function () {
        callback(false, '네트워크 오류');
      };
      xhr.send(JSON.stringify(payload));
    } catch (e) {
      callback(false, '전송 예외 발생');
    }
  }

  function buildParentSmsSmsSafe(student, leaveType, departTime, returnTime, reason) {
    return buildParentSmsMessage(student, leaveType, departTime, returnTime, reason);
  }

  function handleLeaveSubmit() {
    if (!selectedLeaveStudent) return;
    var departEl = document.getElementById('leaveDepartTime');
    var returnEl = document.getElementById('leaveReturnTime');
    var reasonEl = document.getElementById('leaveReasonInput');

    var departTime = departEl ? departEl.value : getCurrentTimeHM(new Date());
    var returnTime = returnEl ? returnEl.value : '';
    var reason = reasonEl && reasonEl.value ? reasonEl.value.trim() : selectedLeaveReasonChip;

    if (!reason) {
      showToast('조퇴·외출 사유를 입력해 주세요.');
      return;
    }

    var smsMessage = buildParentSmsSmsSafe(selectedLeaveStudent, selectedLeaveType, departTime, returnTime, reason);
    var now = new Date();
    var reqItem = {
      reqId: 'lv_' + Date.now(),
      dateKey: window.KioskDB.getDateKey(now),
      requestedAt: getCurrentTimeHMS(now),
      studentId: selectedLeaveStudent.id,
      studentNum: selectedLeaveStudent.num,
      studentName: selectedLeaveStudent.name,
      studentPhone: selectedLeaveStudent.studentPhone || '',
      parentPhone: selectedLeaveStudent.parentPhone || '',
      type: selectedLeaveType,
      departTime: departTime,
      returnTime: selectedLeaveType === '외출' ? returnTime : '',
      reason: reason,
      smsText: smsMessage,
      smsStatus: '담임 서명 대기',
      signedAt: '',
      passPhotoId: '',
      passServerUrl: ''
    };

    state.leaveRequests.unshift(reqItem);
    window.KioskDB.saveState(state);
    updateClockAndHeader();

    // 웹훅 자동발송 모드 설정 시 백그라운드 웹훅 호출도 병행 지원
    if (state.settings.smsMode === 'webhook' && state.settings.smsWebhookUrl) {
      sendSmsWebhook(
        {
          to: cleanPhoneDigits(reqItem.parentPhone),
          studentId: reqItem.studentId,
          studentName: reqItem.studentName,
          type: reqItem.type,
          departTime: reqItem.departTime,
          returnTime: reqItem.returnTime,
          reason: reqItem.reason,
          message: smsMessage
        },
        function () {}
      );
    }

    // 학생이 아이패드를 들고 담임 선생님께 가서 비밀번호 입력 -> 서명 -> 조퇴증 발급 화면으로 즉시 전환
    renderLeaveTeacherVerifyAndSignScreen(reqItem, false);
  }

  function renderLeaveTeacherVerifyAndSignScreen(reqItem, isPinVerified) {
    var modal = ensureLeaveModalExists();
    modal.className = 'modal-backdrop open';

    var bodyEl = document.getElementById('leaveModalBody');
    var titleEl = document.getElementById('leaveModalTitle');
    if (!bodyEl || !reqItem) return;

    var passTitle = reqItem.type === '외출' ? '외출증' : '조퇴증';
    if (titleEl) titleEl.textContent = '🪪 담임 선생님 확인 · ' + passTitle + ' 발급';

    var studentPhone = getStudentPhoneForLeave(reqItem);
    var parentSmsHref = buildIosSmsHref(reqItem.parentPhone, reqItem.smsText);
    var timeSummary = reqItem.type === '외출' && reqItem.returnTime
      ? (reqItem.departTime + ' ~ ' + reqItem.returnTime)
      : (reqItem.departTime + ' 출발');

    var topNotice = isPinVerified
      ? '비밀번호 확인 완료! 아래 서명란에 서명하시면 ' + passTitle + ' 이미지가 생성됩니다.'
      : '학생은 지금 아이패드를 담임 선생님께 가져가 서명을 받으세요!';

    var html =
      buildLeaveStampNoticeHtml(false, topNotice) +
      '<div class="leave-summary-box">' +
      '<div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:6px;">' +
      '<strong style="font-size:1.06rem; color:#1d2533;">[' + escapeHtml(reqItem.type) + '] ' +
      pad2(reqItem.studentNum) + '번 ' + escapeHtml(reqItem.studentName) + ' (' + escapeHtml(reqItem.studentId) + ')</strong>' +
      '<span class="dday-badge urgent">' + escapeHtml(reqItem.smsStatus || '담임 서명 대기') + '</span>' +
      '</div>' +
      '<div style="font-size:0.88rem; color:#424d5e; line-height:1.55;">' +
      '예정 시각: <strong>' + escapeHtml(timeSummary) + '</strong> · 사유: <strong>' + escapeHtml(reqItem.reason) + '</strong><br/>' +
      '학생 연락처: <strong>' + escapeHtml(studentPhone || '미등록') + '</strong> · 학부모 연락처: <strong>' + escapeHtml(reqItem.parentPhone || '미등록') + '</strong>' +
      '</div>' +
      '</div>';

    if (!isPinVerified) {
      html +=
        '<div class="teacher-pin-verify-box">' +
        '<div style="font-size:1.05rem; font-weight:900; color:#8c3a10; margin-bottom:6px;">🔐 담임 선생님 관리자 비밀번호 입력</div>' +
        '<p style="margin:0 0 12px 0; font-size:0.84rem; color:#6b4f3a;">비밀번호를 입력하면 서명란이 열리며, 서명 완료 시 <strong>' + escapeHtml(passTitle) + ' 이미지 파일</strong>이 생성됩니다.</p>' +
        '<div style="display:flex; justify-content:center; gap:8px; flex-wrap:wrap; align-items:center;">' +
        '<input type="password" id="leaveTeacherPinInput" class="text-control" inputmode="numeric" maxlength="12" placeholder="관리자 비밀번호" style="max-width:210px; text-align:center; font-size:1.15rem; font-weight:800; letter-spacing:0.18em;" />' +
        '<button type="button" id="verifyLeavePinBtn" class="primary-action-btn green" style="max-width:210px; min-height:46px;">확인 · 서명란 열기</button>' +
        '</div>' +
        '</div>';
    } else {
      html +=
        '<div class="signature-pad-section">' +
        '<div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">' +
        '<strong style="font-size:0.98rem; color:#19543c;">✍️ 담임 선생님 서명란 (손가락 · 애플펜슬로 서명)</strong>' +
        '<button type="button" id="clearSignatureBtn" class="modal-close-btn" style="padding:5px 12px; font-size:0.8rem;">🧹 다시 쓰기</button>' +
        '</div>' +
        '<div class="signature-pad-wrap">' +
        '<canvas id="leaveSignatureCanvas" width="600" height="200" class="signature-canvas"></canvas>' +
        '<div class="signature-guide-line">담임교사 확인 서명</div>' +
        '</div>' +
        '<button type="button" id="completeSignAndIssueBtn" class="primary-action-btn green">' +
        '✅ 서명 완료 · ' + escapeHtml(passTitle) + ' 이미지 생성하기' +
        '</button>' +
        '</div>';
    }

    html +=
      '<div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-top:10px;">' +
      '<a href="' + escapeHtml(parentSmsHref) + '" class="pass-sms-btn parent-sms" style="width:auto; min-height:44px; padding:8px 16px; font-size:0.88rem;">📱 학부모 문자 발송 (' + escapeHtml(reqItem.parentPhone || '번호미등록') + ')</a>' +
      (window.FORCE_ADMIN_PAGE
        ? '<button type="button" id="backFromSignBtn" class="modal-close-btn">닫기</button>'
        : '<button type="button" id="backFromSignBtn" class="modal-close-btn">← 신청 화면으로</button>') +
      '</div>';

    bodyEl.innerHTML = html;

    var backBtn = document.getElementById('backFromSignBtn');
    if (backBtn) {
      backBtn.addEventListener('click', function () {
        if (window.FORCE_ADMIN_PAGE) {
          closeLeaveModal();
        } else {
          renderLeaveModalContent();
        }
      });
    }

    if (!isPinVerified) {
      var pinInput = document.getElementById('leaveTeacherPinInput');
      var verifyBtn = document.getElementById('verifyLeavePinBtn');
      var checkPinNow = function () {
        var entered = pinInput ? String(pinInput.value || '').trim() : '';
        var correctPin = String(state.settings.teacherPin || '0000');
        if (entered === correctPin) {
          playBeep(880, 90);
          renderLeaveTeacherVerifyAndSignScreen(reqItem, true);
        } else {
          showToast('관리자 비밀번호가 일치하지 않습니다.');
          if (pinInput) {
            pinInput.value = '';
            pinInput.focus();
          }
        }
      };
      if (verifyBtn) verifyBtn.addEventListener('click', checkPinNow);
      if (pinInput) {
        pinInput.addEventListener('keydown', function (e) {
          if (e.key === 'Enter' || e.keyCode === 13) {
            e.preventDefault();
            checkPinNow();
          }
        });
      }
    } else {
      var sigCanvas = document.getElementById('leaveSignatureCanvas');
      var sigPad = initSignaturePadCanvas(sigCanvas);

      var clearBtn = document.getElementById('clearSignatureBtn');
      if (clearBtn && sigPad) {
        clearBtn.addEventListener('click', function () {
          sigPad.clear();
        });
      }

      var doneSignBtn = document.getElementById('completeSignAndIssueBtn');
      if (doneSignBtn && sigPad) {
        doneSignBtn.addEventListener('click', function () {
          if (!sigPad.hasStroke()) {
            showToast('서명란에 담임 선생님 서명을 입력해 주세요.');
            return;
          }
          doneSignBtn.disabled = true;
          issueSignedLeavePass(reqItem, sigCanvas);
        });
      }
    }
  }

  function initSignaturePadCanvas(canvas) {
    if (!canvas) return null;
    var ctx = canvas.getContext('2d');
    var drawing = false;
    var hasInk = false;
    var lastPt = null;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3.6;
    ctx.strokeStyle = '#142030';

    function getCanvasPoint(evt) {
      var rect = canvas.getBoundingClientRect();
      var clientX = 0;
      var clientY = 0;
      if (evt.touches && evt.touches.length > 0) {
        clientX = evt.touches[0].clientX;
        clientY = evt.touches[0].clientY;
      } else if (evt.changedTouches && evt.changedTouches.length > 0) {
        clientX = evt.changedTouches[0].clientX;
        clientY = evt.changedTouches[0].clientY;
      } else {
        clientX = evt.clientX;
        clientY = evt.clientY;
      }
      var scaleX = rect.width > 0 ? (canvas.width / rect.width) : 1;
      var scaleY = rect.height > 0 ? (canvas.height / rect.height) : 1;
      return {
        x: (clientX - rect.left) * scaleX,
        y: (clientY - rect.top) * scaleY
      };
    }

    function startStroke(evt) {
      if (evt && evt.preventDefault) evt.preventDefault();
      drawing = true;
      hasInk = true;
      lastPt = getCanvasPoint(evt);
      ctx.beginPath();
      ctx.fillStyle = '#142030';
      ctx.arc(lastPt.x, lastPt.y, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }

    function moveStroke(evt) {
      if (!drawing) return;
      if (evt && evt.preventDefault) evt.preventDefault();
      var pt = getCanvasPoint(evt);
      ctx.beginPath();
      ctx.moveTo(lastPt.x, lastPt.y);
      ctx.lineTo(pt.x, pt.y);
      ctx.stroke();
      lastPt = pt;
    }

    function endStroke(evt) {
      if (!drawing) return;
      if (evt && evt.preventDefault) evt.preventDefault();
      drawing = false;
      lastPt = null;
    }

    canvas.addEventListener('mousedown', startStroke);
    canvas.addEventListener('mousemove', moveStroke);
    canvas.addEventListener('mouseup', endStroke);
    canvas.addEventListener('mouseleave', endStroke);

    try {
      canvas.addEventListener('touchstart', startStroke, { passive: false });
      canvas.addEventListener('touchmove', moveStroke, { passive: false });
      canvas.addEventListener('touchend', endStroke, { passive: false });
      canvas.addEventListener('touchcancel', endStroke, { passive: false });
    } catch (e) {
      canvas.addEventListener('touchstart', startStroke);
      canvas.addEventListener('touchmove', moveStroke);
      canvas.addEventListener('touchend', endStroke);
    }

    return {
      clear: function () {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        hasInk = false;
      },
      hasStroke: function () {
        return hasInk;
      }
    };
  }

  function drawRoundedRectPath(ctx, x, y, w, h, r) {
    var radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  function wrapCanvasText(ctx, text, maxWidth) {
    var str = String(text || '');
    if (!str) return ['-'];
    var lines = [];
    var current = '';
    for (var i = 0; i < str.length; i++) {
      var ch = str.charAt(i);
      var testLine = current + ch;
      if (ctx.measureText(testLine).width > maxWidth && current.length > 0) {
        lines.push(current);
        current = ch;
        if (lines.length >= 2) {
          lines[1] = lines[1] + '…';
          return lines;
        }
      } else {
        current = testLine;
      }
    }
    if (current) lines.push(current);
    return lines;
  }

  function formatKoreanDateFull(dateKeyStr) {
    var parts = String(dateKeyStr || '').split('-');
    if (parts.length === 3) {
      return parts[0] + '년 ' + parts[1] + '월 ' + parts[2] + '일';
    }
    var now = new Date();
    return now.getFullYear() + '년 ' + pad2(now.getMonth() + 1) + '월 ' + pad2(now.getDate()) + '일';
  }

  function generateLeavePassPngDataUrl(reqItem, signatureCanvas) {
    var canvas = document.createElement('canvas');
    var W = 720;
    var H = 920;
    canvas.width = W;
    canvas.height = H;
    var ctx = canvas.getContext('2d');

    var isOuting = reqItem.type === '외출';
    var passTitleSpaced = isOuting ? '외  출  증' : '조  퇴  증';
    var passTitlePlain = isOuting ? '외출증' : '조퇴증';
    var schoolName = state.settings.schoolName || '우리학교';
    var className = state.settings.className || '1학년 1반';
    var primaryHex = isOuting ? '#1d5b8c' : '#1f6b4e';
    var softBgHex = isOuting ? '#f2f7fc' : '#f1f8f4';
    var borderSubHex = isOuting ? '#b7d1e8' : '#b7d8c8';

    // 1. 배경 용지 및 이중 테두리
    ctx.fillStyle = '#fffdf9';
    ctx.fillRect(0, 0, W, H);

    ctx.strokeStyle = primaryHex;
    ctx.lineWidth = 8;
    drawRoundedRectPath(ctx, 22, 22, W - 44, H - 44, 24);
    ctx.stroke();

    ctx.strokeStyle = borderSubHex;
    ctx.lineWidth = 2;
    drawRoundedRectPath(ctx, 34, 34, W - 68, H - 68, 18);
    ctx.stroke();

    // 2. 상단 학교·학급 배지 및 제목
    ctx.fillStyle = primaryHex;
    drawRoundedRectPath(ctx, 210, 62, W - 420, 42, 21);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 20px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(schoolName + ' · ' + className, W / 2, 90);

    ctx.fillStyle = '#16202e';
    ctx.font = '900 56px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
    ctx.fillText(passTitleSpaced, W / 2, 172);

    ctx.fillStyle = '#687385';
    ctx.font = '600 16px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
    ctx.fillText('발급번호 ' + String(reqItem.reqId || '').toUpperCase() + '  |  신청시각 ' + (reqItem.requestedAt || ''), W / 2, 206);

    // 3. 학생 및 조퇴·외출 상세 정보 표
    var tableX = 64;
    var tableY = 232;
    var tableW = W - 128;
    var rowH = 68;
    var timeText = isOuting && reqItem.returnTime
      ? (reqItem.departTime + ' 출발 ~ ' + reqItem.returnTime + ' 복귀 예정')
      : (reqItem.departTime + ' 조퇴 출발');

    var rows = [
      { label: '학번 / 번호', val: reqItem.studentId + '  (' + className + ' ' + pad2(reqItem.studentNum) + '번)' },
      { label: '성       명', val: reqItem.studentName },
      { label: '허 가 구 분', val: reqItem.type + ' (' + passTitlePlain + ')' },
      { label: '예 정 시 각', val: reqItem.dateKey + '   ' + timeText },
      { label: '신 청 사 유', val: reqItem.reason || '-' }
    ];

    var totalTableH = rowH * rows.length + 18;
    ctx.fillStyle = '#ffffff';
    drawRoundedRectPath(ctx, tableX, tableY, tableW, totalTableH, 16);
    ctx.fill();
    ctx.strokeStyle = '#d7dfd9';
    ctx.lineWidth = 2;
    ctx.stroke();

    for (var r = 0; r < rows.length; r++) {
      var ry = tableY + r * rowH;
      var curH = r === rows.length - 1 ? (rowH + 18) : rowH;

      // 좌측 항목명 배경
      ctx.fillStyle = softBgHex;
      ctx.fillRect(tableX + 2, ry + (r === 0 ? 2 : 0), 168, curH - (r === rows.length - 1 ? 2 : 0));

      if (r > 0) {
        ctx.strokeStyle = '#e4eae6';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(tableX + 2, ry);
        ctx.lineTo(tableX + tableW - 2, ry);
        ctx.stroke();
      }

      ctx.strokeStyle = '#dce5df';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(tableX + 170, ry);
      ctx.lineTo(tableX + 170, ry + curH);
      ctx.stroke();

      ctx.fillStyle = '#334155';
      ctx.font = 'bold 20px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(rows[r].label, tableX + 86, ry + 42);

      ctx.fillStyle = r === 2 ? primaryHex : '#141d2b';
      ctx.font = (r === 1 || r === 2 ? '900 24px ' : 'bold 21px ') + '"Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
      ctx.textAlign = 'left';

      if (r === rows.length - 1) {
        ctx.font = 'bold 20px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
        var wrapped = wrapCanvasText(ctx, rows[r].val, tableW - 206);
        if (wrapped.length === 1) {
          ctx.fillText(wrapped[0], tableX + 190, ry + 48);
        } else {
          ctx.fillText(wrapped[0], tableX + 190, ry + 36);
          ctx.fillText(wrapped[1], tableX + 190, ry + 66);
        }
      } else {
        ctx.fillText(rows[r].val, tableX + 190, ry + 43);
      }
    }

    // 4. 확인 문구 및 발급일자
    var confirmY = tableY + totalTableH + 44;
    ctx.fillStyle = '#1c2533';
    ctx.font = 'bold 23px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('위 학생의 ' + reqItem.type + '을(를) 확인·허가합니다.', W / 2, confirmY);

    ctx.fillStyle = '#475569';
    ctx.font = 'bold 20px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
    ctx.fillText(formatKoreanDateFull(reqItem.dateKey), W / 2, confirmY + 36);

    // 5. 담임교사 친필 서명 + 확인 직인 박스
    var signBoxX = 110;
    var signBoxY = confirmY + 56;
    var signBoxW = W - 220;
    var signBoxH = 142;

    ctx.fillStyle = '#f8faf9';
    drawRoundedRectPath(ctx, signBoxX, signBoxY, signBoxW, signBoxH, 16);
    ctx.fill();
    ctx.strokeStyle = borderSubHex;
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = '#334155';
    ctx.font = 'bold 21px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('담임교사 확인 (서명)', signBoxX + 26, signBoxY + 80);

    // 붉은색 담임확인 도장 원형 마크
    var sealCx = signBoxX + signBoxW - 66;
    var sealCy = signBoxY + 71;
    ctx.save();
    ctx.strokeStyle = 'rgba(198, 40, 40, 0.78)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(sealCx, sealCy, 40, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(sealCx, sealCy, 34, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(198, 40, 40, 0.82)';
    ctx.font = '900 14px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('담임교사', sealCx, sealCy - 5);
    ctx.fillText('확 인 인', sealCx, sealCy + 15);
    ctx.restore();

    // 담임 선생님 실제 서명 캔버스 합성
    if (signatureCanvas) {
      try {
        ctx.drawImage(signatureCanvas, signBoxX + 205, signBoxY + 10, 250, 122);
      } catch (e) {}
    }

    // 6. 하단 교문 제시 안내
    ctx.fillStyle = '#526071';
    ctx.font = 'bold 16px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('※ 교문 통과 시 본 ' + passTitlePlain + ' 이미지를 지킴이실에 제시해 주세요.', W / 2, H - 52);

    return canvas.toDataURL('image/png');
  }

  function uploadPassPngToServer(pngDataUrl, callback) {
    if (!window.location || (window.location.protocol !== 'http:' && window.location.protocol !== 'https:')) {
      callback('');
      return;
    }
    try {
      var xhr = new XMLHttpRequest();
      xhr.open('POST', 'api/pass', true);
      xhr.setRequestHeader('Content-Type', 'application/json;charset=UTF-8');
      var passKey = window.KioskDB.getSyncKey ? window.KioskDB.getSyncKey() : '';
      if (passKey) xhr.setRequestHeader('X-Kiosk-Key', passKey);
      xhr.onreadystatechange = function () {
        if (xhr.readyState === 4) {
          if (xhr.status >= 200 && xhr.status < 300) {
            try {
              var parsed = JSON.parse(xhr.responseText || '{}');
              if (parsed && parsed.ok && parsed.urlPath) {
                var origin = window.location.origin || (window.location.protocol + '//' + window.location.host);
                callback(origin + parsed.urlPath);
                return;
              }
            } catch (e) {}
          }
          callback('');
        }
      };
      xhr.onerror = function () {
        callback('');
      };
      xhr.send(JSON.stringify({ imageDataUrl: pngDataUrl }));
    } catch (err) {
      callback('');
    }
  }

  function issueSignedLeavePass(reqItem, signatureCanvas) {
    var pngDataUrl = generateLeavePassPngDataUrl(reqItem, signatureCanvas);
    var passPhotoId = 'pass_' + reqItem.reqId + '_' + Date.now();
    var passTitle = reqItem.type === '외출' ? '외출증' : '조퇴증';

    reqItem.passPhotoId = passPhotoId;
    reqItem.signedAt = getCurrentTimeHMS(new Date());
    reqItem.smsStatus = passTitle + ' 발급완료';

    window.KioskDB.savePhoto(passPhotoId, pngDataUrl, function () {
      window.KioskDB.saveState(state);
      updateClockAndHeader();
      playBeep(1040, 130);
      renderIssuedLeavePassScreen(reqItem, pngDataUrl);

      // 서버(/api/pass)에 조퇴증 PNG를 업로드하여 문자 링크 발송도 즉시 작동하도록 연동
      uploadPassPngToServer(pngDataUrl, function (hostedUrl) {
        if (hostedUrl) {
          reqItem.passServerUrl = hostedUrl;
          window.KioskDB.saveState(state);
          var directLinkEl = document.getElementById('directStudentSmsLink');
          if (directLinkEl) {
            var stPhone = getStudentPhoneForLeave(reqItem);
            var updatedMsg = buildStudentPassSmsMessage(reqItem, hostedUrl);
            directLinkEl.setAttribute('href', buildIosSmsHref(stPhone, updatedMsg));
          }
        }
      });
    });
  }

  function openIssuedLeavePassByReq(reqItem) {
    if (!reqItem) return;
    if (!reqItem.passPhotoId) {
      renderLeaveTeacherVerifyAndSignScreen(reqItem, !!window.FORCE_ADMIN_PAGE && teacherAuthenticated);
      return;
    }
    window.KioskDB.getPhoto(reqItem.passPhotoId, function (dataUrl) {
      if (dataUrl) {
        renderIssuedLeavePassScreen(reqItem, dataUrl);
      } else if (reqItem.passServerUrl) {
        renderIssuedLeavePassScreen(reqItem, reqItem.passServerUrl);
      } else {
        showToast('저장된 조퇴증 이미지를 찾을 수 없어 재서명 화면을 엽니다.');
        renderLeaveTeacherVerifyAndSignScreen(reqItem, !!window.FORCE_ADMIN_PAGE && teacherAuthenticated);
      }
    });
  }

  function shareOrSendPassImageToStudent(reqItem, pngDataUrl) {
    var passTitle = reqItem.type === '외출' ? '외출증' : '조퇴증';
    var studentPhone = getStudentPhoneForLeave(reqItem);
    var studentDigits = cleanPhoneDigits(studentPhone);
    var fileName = passTitle + '_' + reqItem.studentId + '_' + reqItem.studentName + '.png';
    var smsText = buildStudentPassSmsMessage(reqItem, reqItem.passServerUrl || '');

    if (studentDigits) {
      copyTextSilent(studentDigits);
    }

    // iPadOS / iOS Safari Web Share API (PNG 이미지 파일 직접 첨부 -> 메시지 앱 선택)
    var blob = dataUrlToBlob(pngDataUrl);
    if (blob && typeof window.File === 'function' && navigator.share) {
      try {
        var pngFile = new File([blob], fileName, { type: 'image/png' });
        var shareData = {
          files: [pngFile],
          title: passTitle + ' (' + reqItem.studentName + ')',
          text: smsText
        };
        if (!navigator.canShare || navigator.canShare({ files: [pngFile] })) {
          if (studentPhone) {
            showToast('학생 연락처(' + studentPhone + ') 복사됨 — 공유 창에서 [메시지]를 누르고 붙여넣어 전송하세요!');
          }
          navigator.share(shareData).catch(function () {});
          return;
        }
      } catch (e) {}
    }

    // 구형 iPad 또는 파일 공유 미지원 브라우저 폴백: PNG 이미지 자동 저장 + 학생 번호 SMS 문자창 바로 연결
    try {
      var dl = document.createElement('a');
      dl.href = pngDataUrl;
      dl.download = fileName;
      document.body.appendChild(dl);
      dl.click();
      document.body.removeChild(dl);
    } catch (e2) {}

    window.location.href = buildIosSmsHref(studentPhone, smsText);
  }

  function renderIssuedLeavePassScreen(reqItem, pngDataUrl) {
    var modal = ensureLeaveModalExists();
    modal.className = 'modal-backdrop open';

    var bodyEl = document.getElementById('leaveModalBody');
    var titleEl = document.getElementById('leaveModalTitle');
    if (!bodyEl || !reqItem) return;

    var passTitle = reqItem.type === '외출' ? '외출증' : '조퇴증';
    if (titleEl) titleEl.textContent = '✅ ' + passTitle + ' 발급 완료 — 학생·학부모 문자 발송';

    var studentPhone = getStudentPhoneForLeave(reqItem);
    var parentPhone = reqItem.parentPhone || '';
    var studentSmsMsg = buildStudentPassSmsMessage(reqItem, reqItem.passServerUrl || '');
    var studentDirectSmsHref = buildIosSmsHref(studentPhone, studentSmsMsg);
    var parentSmsHref = buildIosSmsHref(parentPhone, reqItem.smsText);
    var fileName = passTitle + '_' + reqItem.studentId + '_' + reqItem.studentName + '.png';

    bodyEl.innerHTML =
      '<div class="leave-pass-result-wrap">' +
      '<div style="font-size:1.22rem; font-weight:900; color:#19583f; margin-bottom:6px;">' +
      '🪪 ' + escapeHtml(reqItem.studentName) + '(' + escapeHtml(reqItem.studentId) + ') ' + escapeHtml(passTitle) + ' 생성 완료!' +
      '</div>' +
      '<p style="margin:0 0 12px 0; font-size:0.84rem; color:#4b5b53;">' +
      '아래 버튼으로 <strong>학생에게 ' + escapeHtml(passTitle) + ' 이미지 문자</strong>를 보내고, <strong>학부모님께 안내 문자</strong>를 발송하세요.' +
      '</p>' +
      '<img class="leave-pass-preview-img" src="' + pngDataUrl + '" alt="발급된 ' + escapeHtml(passTitle) + ' 이미지" />' +
      '<div class="pass-sms-action-stack">' +
      '<button type="button" id="sharePassImageStudentBtn" class="pass-sms-btn student-primary">' +
      '🖼️ 학생 문자로 ' + escapeHtml(passTitle) + ' 이미지 파일 발송 (' + escapeHtml(studentPhone || '번호미등록') + ')' +
      '</button>' +
      '<a id="directStudentSmsLink" href="' + escapeHtml(studentDirectSmsHref) + '" class="pass-sms-btn student-direct">' +
      '📩 학생 번호(' + escapeHtml(studentPhone || '미등록') + ') 문자창 바로 열기 (' + escapeHtml(passTitle) + ' 링크 포함)' +
      '</a>' +
      '<a href="' + escapeHtml(parentSmsHref) + '" class="pass-sms-btn parent-sms">' +
      '📱 학부모님께 문자 발송 (' + escapeHtml(parentPhone || '미등록') + ')' +
      '</a>' +
      '</div>' +
      '<div style="background:#ffffff; border:1px solid #dfe7e2; border-radius:11px; padding:10px 12px; text-align:left; font-size:0.8rem; color:#374151; max-width:480px; margin:12px auto 14px auto;">' +
      '<strong style="display:block; margin-bottom:3px; color:#8c421e;">[학부모 발송 문자 내용]</strong>' +
      escapeHtml(reqItem.smsText) +
      '</div>' +
      '<div style="display:flex; justify-content:center; gap:10px; flex-wrap:wrap;">' +
      '<a href="' + pngDataUrl + '" download="' + escapeHtml(fileName) + '" class="modal-close-btn" style="text-decoration:none; display:inline-flex; align-items:center;">💾 ' + escapeHtml(passTitle) + ' 이미지 저장</a>' +
      '<button type="button" id="resignLeavePassBtn" class="modal-close-btn">✍️ 다시 서명하기</button>' +
      '<button type="button" id="closeLeaveDoneBtn" class="primary-action-btn green" style="max-width:200px; min-height:44px; font-size:0.95rem;">완료 (닫기)</button>' +
      '</div>' +
      '</div>';

    var shareStudentBtn = document.getElementById('sharePassImageStudentBtn');
    if (shareStudentBtn) {
      shareStudentBtn.addEventListener('click', function () {
        shareOrSendPassImageToStudent(reqItem, pngDataUrl);
      });
    }

    var resignBtn = document.getElementById('resignLeavePassBtn');
    if (resignBtn) {
      resignBtn.addEventListener('click', function () {
        renderLeaveTeacherVerifyAndSignScreen(reqItem, true);
      });
    }

    var closeBtn = document.getElementById('closeLeaveDoneBtn');
    if (closeBtn) {
      closeBtn.addEventListener('click', closeLeaveModal);
    }
  }

  /* ========================================================================
     3. 익명 낙서장 · 방명록 기능
     ======================================================================== */
  function generateAnonNickname() {
    var adj = ANON_ADJ[Math.floor(Math.random() * ANON_ADJ.length)];
    var noun = ANON_NOUN[Math.floor(Math.random() * ANON_NOUN.length)];
    return adj + ' ' + noun;
  }

  function containsBadWords(text) {
    var normalized = String(text || '').replace(/\s+/g, '');
    for (var i = 0; i < BAD_WORDS.length; i++) {
      if (normalized.indexOf(BAD_WORDS[i]) !== -1) return true;
    }
    return false;
  }

  function addDoodleEntry(text, moodValue) {
    var trimmed = String(text || '').trim();
    if (!trimmed) {
      showToast('낙서장에 남길 내용을 입력해 주세요!');
      return false;
    }
    if (trimmed.length > 120) {
      showToast('120자 이내로 작성해 주세요.');
      return false;
    }
    if (containsBadWords(trimmed)) {
      showToast('따뜻하고 고운 말로 바꿔서 적어볼까요? 😊');
      return false;
    }

    var tones = ['yellow', 'mint', 'peach', 'sky'];
    var item = {
      id: 'd_' + Date.now(),
      nickname: generateAnonNickname(),
      tone: tones[state.doodles.length % tones.length],
      mood: moodValue || '💬 한마디',
      text: trimmed,
      createdAt: getCurrentTimeHM(new Date()),
      likes: 0
    };

    state.doodles.unshift(item);
    if (state.doodles.length > 60) {
      state.doodles = state.doodles.slice(0, 60);
    }
    window.KioskDB.saveState(state);
    renderMainDoodleWall();
    renderFullDoodleModalList();
    showToast('익명 낙서장에 남겼어요! ✏️');
    return true;
  }

  function renderMainDoodleWall() {
    var wallEl = document.getElementById('mainDoodleWall');
    if (!wallEl) return;

    var previewCount = 3;
    var items = state.doodles.slice(0, previewCount);
    if (items.length === 0) {
      wallEl.innerHTML =
        '<div class="doodle-note"><p class="doodle-note-text">첫 번째 익명 방명록 주인공이 되어보세요! 😊</p></div>';
      return;
    }

    var html = '';
    for (var i = 0; i < items.length; i++) {
      var d = items[i];
      html +=
        '<div class="doodle-note tone-' + escapeHtml(d.tone) + '">' +
        '<p class="doodle-note-text">' + escapeHtml(d.text) + '</p>' +
        '<div class="doodle-note-meta">' +
        '<span>' + escapeHtml(d.mood) + ' · ' + escapeHtml(d.nickname) + ' (' + escapeHtml(d.createdAt) + ')</span>' +
        '<button type="button" class="doodle-like-btn" data-like-id="' + escapeHtml(d.id) + '">❤️ ' + (d.likes || 0) + '</button>' +
        '</div>' +
        '</div>';
    }
    wallEl.innerHTML = html;

    var likeBtns = wallEl.querySelectorAll('[data-like-id]');
    for (var b = 0; b < likeBtns.length; b++) {
      likeBtns[b].addEventListener('click', function () {
        handleDoodleLike(this.getAttribute('data-like-id'));
      });
    }
  }

  function handleDoodleLike(doodleId) {
    for (var i = 0; i < state.doodles.length; i++) {
      if (state.doodles[i].id === doodleId) {
        state.doodles[i].likes = (state.doodles[i].likes || 0) + 1;
        break;
      }
    }
    window.KioskDB.saveState(state);
    renderMainDoodleWall();
    renderFullDoodleModalList();
  }

  function openFullDoodleModal() {
    var modal = document.getElementById('doodleModal');
    if (!modal) return;
    modal.className = 'modal-backdrop open';
    renderFullDoodleModalList();
  }

  function renderFullDoodleModalList() {
    var container = document.getElementById('fullDoodleList');
    if (!container) return;

    var html = '';
    for (var i = 0; i < state.doodles.length; i++) {
      var d = state.doodles[i];
      html +=
        '<div class="doodle-note tone-' + escapeHtml(d.tone) + '">' +
        '<p class="doodle-note-text">' + escapeHtml(d.text) + '</p>' +
        '<div class="doodle-note-meta">' +
        '<span>' + escapeHtml(d.mood) + ' · ' + escapeHtml(d.nickname) + ' · ' + escapeHtml(d.createdAt) + '</span>' +
        '<button type="button" class="doodle-like-btn" data-modal-like-id="' + escapeHtml(d.id) + '">❤️ ' + (d.likes || 0) + '</button>' +
        '</div>' +
        '</div>';
    }
    container.innerHTML = html || '<p>아직 작성된 글이 없습니다.</p>';

    var btns = container.querySelectorAll('[data-modal-like-id]');
    for (var b = 0; b < btns.length; b++) {
      btns[b].addEventListener('click', function () {
        handleDoodleLike(this.getAttribute('data-modal-like-id'));
      });
    }
  }

  /* ========================================================================
     전용 관리자 페이지 (학급 공지사항 · 다가오는 학급일정 · 시간표 · 급식 · 출결 통합 관리)
     ======================================================================== */
  function openAdminPage() {
    var kioskView = document.getElementById('studentKioskView');
    var adminView = document.getElementById('adminPageView');
    if (kioskView) kioskView.style.display = 'none';
    if (adminView) adminView.style.display = 'block';
    teacherViewDate = window.KioskDB.getDateKey(new Date());
    renderAdminPageContent();
    if (window.KioskDB.getSyncStatus) updateSyncStatusUi(window.KioskDB.getSyncStatus());
    if (window.KioskDB.syncNow) window.KioskDB.syncNow();
    window.scrollTo(0, 0);
  }

  function closeAdminPage() {
    teacherAuthenticated = false;
    var kioskView = document.getElementById('studentKioskView');
    var adminView = document.getElementById('adminPageView');
    if (adminView) adminView.style.display = 'none';
    if (kioskView) kioskView.style.display = '';
    if (window.location.hash === '#admin') {
      try {
        history.replaceState(null, '', window.location.pathname + window.location.search);
      } catch (e) {}
    }
    refreshAllMainWidgets();
  }

  function isAfterCutoff(pressedTimeHMS, cutoffHM) {
    var cutoffHMS = (cutoffHM || '08:10') + ':00';
    return pressedTimeHMS > cutoffHMS;
  }

  function calcMinutesLateText(pressedTimeHMS, cutoffHM) {
    var pParts = pressedTimeHMS.split(':');
    var cParts = (cutoffHM || '08:10').split(':');
    if (pParts.length < 2 || cParts.length < 2) return '';
    var pSec = parseInt(pParts[0], 10) * 3600 + parseInt(pParts[1], 10) * 60 + parseInt(pParts[2] || '0', 10);
    var cSec = parseInt(cParts[0], 10) * 3600 + parseInt(cParts[1], 10) * 60;
    var diff = pSec - cSec;
    if (diff <= 0) return '';
    var mins = Math.floor(diff / 60);
    var secs = diff % 60;
    if (mins === 0) return '+' + secs + '초 늦음';
    return '+' + mins + '분 ' + secs + '초 늦음';
  }

  function renderAdminPageContent() {
    var bodyEl = document.getElementById('adminPageBody');
    if (!bodyEl) return;

    if (!teacherAuthenticated) {
      bodyEl.innerHTML =
        '<div class="admin-content-card" style="max-width:420px; margin:36px auto; text-align:center;">' +
        '<div style="font-size:2.4rem; margin-bottom:8px;">🔒</div>' +
        '<h2 style="margin:0 0 6px 0; font-size:1.25rem; font-weight:800;">담임 선생님 관리자 인증</h2>' +
        '<p style="margin:0 0 18px 0; font-size:0.88rem; color:#667080;">공지사항·일정·시간표·급식 편집 및 출석 촬영 사진 열람을 위해 비밀번호를 입력해 주세요.</p>' +
        '<input type="password" id="teacherPinInput" inputmode="numeric" maxlength="8" class="text-control" placeholder="비밀번호 입력" style="text-align:center; font-size:1.3rem; letter-spacing:0.25em; height:52px; margin-bottom:12px;" />' +
        '<button type="button" id="teacherPinSubmitBtn" class="primary-action-btn green">관리자 페이지 열기</button>' +
        '</div>';

      var pinInput = document.getElementById('teacherPinInput');
      var pinBtn = document.getElementById('teacherPinSubmitBtn');
      var checkPin = function () {
        var val = pinInput ? pinInput.value : '';
        if (val === (state.settings.teacherPin || '0000')) {
          teacherAuthenticated = true;
          renderAdminPageContent();
        } else {
          showToast('비밀번호가 일치하지 않습니다.');
          if (pinInput) pinInput.value = '';
        }
      };
      if (pinBtn) pinBtn.addEventListener('click', checkPin);
      if (pinInput) {
        pinInput.focus();
        pinInput.addEventListener('keydown', function (e) {
          if (e.keyCode === 13) checkPin();
        });
      }
      return;
    }

    var navItems = [
      { key: 'notices', label: '📢 학급 공지사항' },
      { key: 'schedules', label: '📌 다가오는 학급일정' },
      { key: 'timetable', label: '📚 시간표 관리' },
      { key: 'meal', label: '🍱 급식메뉴 관리' },
      { key: 'attendance', label: '📋 조회시간 출결·사진' },
      { key: 'leaves', label: '🚪 조퇴·외출 대장 (' + state.leaveRequests.length + ')' },
      { key: 'doodles', label: '✏️ 익명 낙서장 관리' },
      { key: 'settings', label: '⚙️ 명렬표·문자·보안' }
    ];

    var navHtml = '';
    for (var n = 0; n < navItems.length; n++) {
      var ni = navItems[n];
      navHtml +=
        '<button type="button" class="' + (activeTeacherTab === ni.key ? 'admin-nav-btn active' : 'admin-nav-btn') + '" data-atab="' + ni.key + '">' +
        escapeHtml(ni.label) +
        '</button>';
    }

    bodyEl.innerHTML =
      '<div class="admin-layout-grid">' +
      '<nav class="admin-sidebar" aria-label="관리자 메뉴">' + navHtml + '</nav>' +
      '<section class="admin-content-card"><div id="teacherTabPane"></div></section>' +
      '</div>';

    var navBtns = bodyEl.querySelectorAll('[data-atab]');
    for (var i = 0; i < navBtns.length; i++) {
      navBtns[i].addEventListener('click', function () {
        activeTeacherTab = this.getAttribute('data-atab');
        renderAdminPageContent();
      });
    }

    if (activeTeacherTab === 'notices') {
      renderAdminNoticesPane();
    } else if (activeTeacherTab === 'schedules') {
      renderAdminSchedulesPane();
    } else if (activeTeacherTab === 'timetable') {
      renderAdminTimetablePane();
    } else if (activeTeacherTab === 'meal') {
      renderAdminMealPane();
    } else if (activeTeacherTab === 'attendance') {
      renderTeacherAttendancePane();
    } else if (activeTeacherTab === 'leaves') {
      renderTeacherLeavesPane();
    } else if (activeTeacherTab === 'doodles') {
      renderTeacherDoodlesPane();
    } else {
      renderTeacherSettingsPane();
    }
  }

  /* 1) 학급 공지사항 관리 페이지 */
  function renderAdminNoticesPane() {
    var pane = document.getElementById('teacherTabPane');
    if (!pane) return;
    if (!state.notices) state.notices = [];

    var listHtml = '';
    if (state.notices.length === 0) {
      listHtml = '<p style="color:#677282; font-size:0.9rem;">등록된 학급 공지사항이 없습니다. 위 입력창에서 새 공지를 추가해 보세요.</p>';
    } else {
      for (var i = 0; i < state.notices.length; i++) {
        var nt = state.notices[i];
        var isShown = nt.active !== false;
        listHtml +=
          '<div class="admin-item-row" style="' + (!isShown ? 'opacity:0.55;' : '') + '">' +
          '<div style="display:flex; align-items:center; gap:8px; min-width:0; margin-right:10px;">' +
          (nt.important
            ? '<span class="notice-pin-badge">필독</span>'
            : '<span class="notice-normal-dot">일반</span>') +
          '<span style="font-weight:700; word-break:break-word;">' + escapeHtml(nt.text) + '</span>' +
          '</div>' +
          '<div style="display:flex; align-items:center; gap:6px; flex-shrink:0;">' +
          '<button type="button" class="reason-chip" style="margin:0; padding:5px 10px; font-size:0.78rem;" data-toggle-imp="' + escapeHtml(nt.id) + '">' +
          (nt.important ? '일반으로' : '★ 필독 지정') + '</button>' +
          '<button type="button" class="reason-chip" style="margin:0; padding:5px 10px; font-size:0.78rem;" data-toggle-vis="' + escapeHtml(nt.id) + '">' +
          (isShown ? '🟢 노출중' : '⚪ 숨김') + '</button>' +
          '<button type="button" class="text-link-btn" style="color:#b83714;" data-del-notice="' + escapeHtml(nt.id) + '">삭제</button>' +
          '</div>' +
          '</div>';
      }
    }

    pane.innerHTML =
      '<h2 class="admin-section-title">📢 학급 공지사항 관리</h2>' +
      '<p class="admin-section-desc">작성한 공지사항은 키오스크 메인 화면 최상단 [학급 공지사항] 영역에 즉시 표시됩니다.</p>' +
      '<form id="adminAddNoticeForm" class="admin-form-box">' +
      '<label class="field-label" for="newNoticeInput">새 공지사항 작성</label>' +
      '<div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">' +
      '<label style="display:inline-flex; align-items:center; gap:5px; font-size:0.86rem; font-weight:800; color:#b54212; background:#fff1e8; border:1px solid #f0c5ab; padding:9px 12px; border-radius:10px; cursor:pointer;">' +
      '<input type="checkbox" id="newNoticeImportantCheck" checked /> 필독 강조' +
      '</label>' +
      '<input type="text" id="newNoticeInput" class="text-control" style="flex:1; min-width:220px;" maxlength="140" placeholder="예: 내일 3교시 체육 수행평가 — 체육복 꼭 챙겨오세요!" />' +
      '<button type="submit" class="modal-close-btn" style="background:#1f6b4e; color:#fff; border-color:#1f6b4e; height:44px; padding:0 18px;">+ 공지 등록</button>' +
      '</div>' +
      '</form>' +
      '<div>' + listHtml + '</div>';

    document.getElementById('adminAddNoticeForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var inp = document.getElementById('newNoticeInput');
      var imp = document.getElementById('newNoticeImportantCheck');
      var txt = inp ? inp.value.trim() : '';
      if (!txt) {
        showToast('공지 내용을 입력해 주세요.');
        return;
      }
      var now = new Date();
      state.notices.unshift({
        id: 'nt_' + Date.now(),
        important: !!(imp && imp.checked),
        text: txt,
        active: true,
        createdAt: pad2(now.getMonth() + 1) + '/' + pad2(now.getDate())
      });
      window.KioskDB.saveState(state);
      renderNotices();
      renderAdminNoticesPane();
      showToast('새 학급 공지사항이 등록되었습니다!');
    });

    var impBtns = pane.querySelectorAll('[data-toggle-imp]');
    for (var a = 0; a < impBtns.length; a++) {
      impBtns[a].addEventListener('click', function () {
        var id = this.getAttribute('data-toggle-imp');
        for (var k = 0; k < state.notices.length; k++) {
          if (state.notices[k].id === id) state.notices[k].important = !state.notices[k].important;
        }
        window.KioskDB.saveState(state);
        renderNotices();
        renderAdminNoticesPane();
      });
    }

    var visBtns = pane.querySelectorAll('[data-toggle-vis]');
    for (var v = 0; v < visBtns.length; v++) {
      visBtns[v].addEventListener('click', function () {
        var id = this.getAttribute('data-toggle-vis');
        for (var k = 0; k < state.notices.length; k++) {
          if (state.notices[k].id === id) {
            state.notices[k].active = state.notices[k].active === false ? true : false;
          }
        }
        window.KioskDB.saveState(state);
        renderNotices();
        renderAdminNoticesPane();
      });
    }

    var delBtns = pane.querySelectorAll('[data-del-notice]');
    for (var d = 0; d < delBtns.length; d++) {
      delBtns[d].addEventListener('click', function () {
        var id = this.getAttribute('data-del-notice');
        var next = [];
        for (var k = 0; k < state.notices.length; k++) {
          if (state.notices[k].id !== id) next.push(state.notices[k]);
        }
        state.notices = next;
        window.KioskDB.saveState(state);
        renderNotices();
        renderAdminNoticesPane();
        showToast('공지사항을 삭제했습니다.');
      });
    }
  }

  /* 2) 다가오는 학급일정 (D-Day) 관리 페이지 */
  function renderAdminSchedulesPane() {
    var pane = document.getElementById('teacherTabPane');
    if (!pane) return;

    var now = new Date();
    var defaultDate = window.KioskDB.getDateKey(now);
    var sorted = state.schedules.slice().sort(function (a, b) {
      return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
    });

    var rowsHtml = '';
    if (sorted.length === 0) {
      rowsHtml = '<p style="color:#677282; font-size:0.9rem;">등록된 학급 일정이 없습니다. 시험기간·체험학습·방학식 등을 추가해 보세요.</p>';
    } else {
      for (var i = 0; i < sorted.length; i++) {
        var sc = sorted[i];
        var diff = calcScheduleDiffDays(sc.date, now);
        var ddayLabel = diff === 0 ? 'D-Day' : diff > 0 ? ('D-' + diff) : ('종료 (D+' + Math.abs(diff) + ')');
        var badgeCls = diff === 0 ? 'dday-badge today' : (diff > 0 && diff <= 7 ? 'dday-badge urgent' : 'dday-badge');

        rowsHtml +=
          '<div class="admin-item-row">' +
          '<div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">' +
          '<span class="' + badgeCls + '">' + ddayLabel + '</span>' +
          '<strong style="font-size:0.95rem;">' + escapeHtml(sc.title) + '</strong>' +
          '<span style="font-size:0.84rem; color:#677282; font-variant-numeric:tabular-nums;">(' + escapeHtml(sc.date) + ')</span>' +
          '</div>' +
          '<button type="button" class="text-link-btn" style="color:#b83714;" data-del-sched="' + escapeHtml(sc.id) + '">삭제</button>' +
          '</div>';
      }
    }

    pane.innerHTML =
      '<h2 class="admin-section-title">📌 다가오는 학급일정 (D-Day) 관리</h2>' +
      '<p class="admin-section-desc">날짜와 일정 이름을 입력해 추가하면, 메인 화면에서 오늘 기준 남은 디데이(D-Day)가 자동으로 계산되어 표시됩니다.</p>' +
      '<form id="adminAddScheduleForm" class="admin-form-box">' +
      '<div style="display:grid; grid-template-columns:170px 1fr auto; gap:8px; align-items:end;">' +
      '<div><label class="field-label" for="newSchedDate">날짜 선택</label><input type="date" id="newSchedDate" class="text-control" value="' + escapeHtml(defaultDate) + '" /></div>' +
      '<div><label class="field-label" for="newSchedTitle">학급 일정명</label><input type="text" id="newSchedTitle" class="text-control" maxlength="60" placeholder="예: 2학기 기말고사 시작, 학급 단합대회, 방학식" /></div>' +
      '<button type="submit" class="modal-close-btn" style="background:#1f6b4e; color:#fff; border-color:#1f6b4e; height:44px; padding:0 18px;">+ 일정 추가</button>' +
      '</div>' +
      '</form>' +
      '<div>' + rowsHtml + '</div>';

    document.getElementById('adminAddScheduleForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var dVal = document.getElementById('newSchedDate').value;
      var tVal = document.getElementById('newSchedTitle').value.trim();
      if (!dVal || !tVal) {
        showToast('날짜와 일정 이름을 모두 입력해 주세요.');
        return;
      }
      state.schedules.push({
        id: 'ev_' + Date.now(),
        date: dVal,
        title: tVal
      });
      window.KioskDB.saveState(state);
      renderSchedules();
      renderAdminSchedulesPane();
      showToast('새 학급 일정이 추가되었습니다!');
    });

    var delBtns = pane.querySelectorAll('[data-del-sched]');
    for (var d = 0; d < delBtns.length; d++) {
      delBtns[d].addEventListener('click', function () {
        var id = this.getAttribute('data-del-sched');
        var next = [];
        for (var k = 0; k < state.schedules.length; k++) {
          if (state.schedules[k].id !== id) next.push(state.schedules[k]);
        }
        state.schedules = next;
        window.KioskDB.saveState(state);
        renderSchedules();
        renderAdminSchedulesPane();
        showToast('일정을 삭제했습니다.');
      });
    }
  }

  function renderTeacherAttendancePane() {
    var pane = document.getElementById('teacherTabPane');
    if (!pane) return;

    var records = getAttendanceByDate(teacherViewDate);
    var cutoff = state.settings.lateCutoffTime || '08:10';

    var checkedMap = {};
    var lateRecords = [];
    var hasSample = false;

    for (var i = 0; i < records.length; i++) {
      var r = records[i];
      if (r.isSample) hasSample = true;
      if (r.studentId) checkedMap[r.studentId] = r;
      if (isAfterCutoff(r.pressedTime, cutoff)) {
        lateRecords.push(r);
      }
    }

    var absentStudents = [];
    for (var s = 0; s < state.students.length; s++) {
      if (!checkedMap[state.students[s].id]) {
        absentStudents.push(state.students[s]);
      }
    }

    var absentHtml = '';
    if (absentStudents.length === 0) {
      absentHtml = '<span style="color:#1f6b4e; font-weight:700; font-size:0.9rem;">🎉 전원 출석 완료! 미출석 학생이 없습니다.</span>';
    } else {
      for (var a = 0; a < absentStudents.length; a++) {
        var ast = absentStudents[a];
        var phoneTip = '학생: ' + (ast.studentPhone || '-') + ' / 학부모: ' + (ast.parentPhone || '-');
        absentHtml += '<span class="person-pill absent" title="' + escapeHtml(phoneTip) + '">' + pad2(ast.num) + '번 ' + escapeHtml(ast.name) + '</span>';
      }
    }

    var lateHtml = '';
    if (lateRecords.length === 0) {
      lateHtml = '<span style="color:#1f6b4e; font-weight:700; font-size:0.9rem;">기준 시간(' + escapeHtml(cutoff) + ') 이후에 온 학생이 없습니다.</span>';
    } else {
      for (var l = 0; l < lateRecords.length; l++) {
        var lr = lateRecords[l];
        var diffLabel = calcMinutesLateText(lr.pressedTime, cutoff);
        lateHtml +=
          '<span class="person-pill late">' +
          escapeHtml(lr.studentName) + ' · ' + escapeHtml(lr.pressedTime) + ' (' + escapeHtml(diffLabel) + ')' +
          '</span>';
      }
    }

    var sampleBanner = hasSample
      ? '<div style="background:#eef6fc; border:1px solid #bdd9f2; border-radius:12px; padding:10px 14px; margin-bottom:14px; display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; font-size:0.84rem;">' +
        '<span>💡 현재 조회 테스트를 위한 <strong>샘플 출석 기록</strong>이 포함되어 있습니다.</span>' +
        '<button type="button" id="clearSampleRecordsBtn" style="border:none; background:#235c96; color:#fff; border-radius:8px; padding:6px 12px; font-weight:700; font-size:0.8rem;">샘플 기록 비우고 실제 운영 시작</button>' +
        '</div>'
      : '';

    var displayedPhotos = photoFilterMode === 'late' ? lateRecords : records;

    var html =
      sampleBanner +
      '<div class="cutoff-control-bar">' +
      '<div style="display:flex; align-items:center; flex-wrap:wrap; gap:8px;">' +
      '<label style="font-size:0.86rem; font-weight:800;">조회 날짜:</label>' +
      '<input type="date" id="teacherDateInput" class="text-control" value="' + escapeHtml(teacherViewDate) + '" style="width:155px; height:38px;" />' +
      '<label style="font-size:0.86rem; font-weight:800; margin-left:8px;">⏰ 지각 기준 시각:</label>' +
      '<input type="time" id="teacherCutoffInput" class="text-control" value="' + escapeHtml(cutoff) + '" style="width:130px; height:38px;" />' +
      '<button type="button" class="reason-chip" data-preset-cut="08:10" style="margin:0;">08:10</button>' +
      '<button type="button" class="reason-chip" data-preset-cut="08:20" style="margin:0;">08:20</button>' +
      '<button type="button" class="reason-chip" data-preset-cut="08:30" style="margin:0;">08:30</button>' +
      '</div>' +
      '<button type="button" id="exportAttendanceCsvBtn" class="modal-close-btn" style="background:#1f6b4e; color:#fff; border-color:#1f6b4e;">📥 엑셀(CSV) 저장</button>' +
      '</div>' +
      '<div class="stats-summary-grid">' +
      '<div class="stat-card"><div class="stat-label">전체 재적 인원</div><div class="stat-value">' + state.students.length + '명</div></div>' +
      '<div class="stat-card"><div class="stat-label">출석 완료 인원</div><div class="stat-value" style="color:#1f6b4e;">' + records.length + '명</div></div>' +
      '<div class="stat-card absent-focus"><div class="stat-label">미출석 (안 온 학생)</div><div class="stat-value" style="color:#b83714;">' + absentStudents.length + '명</div></div>' +
      '<div class="stat-card late-focus"><div class="stat-label">' + escapeHtml(cutoff) + ' 이후 출석</div><div class="stat-value" style="color:#a55c06;">' + lateRecords.length + '명</div></div>' +
      '</div>' +
      '<div style="display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-bottom:18px;">' +
      '<div style="background:#fff9f7; border:1px solid #f2d2c7; border-radius:14px; padding:13px 15px;">' +
      '<strong style="font-size:0.92rem; color:#9c2c0e;">🚨 아직 안 온 학생 (' + absentStudents.length + '명)</strong>' +
      '<div class="absent-badges-wrap">' + absentHtml + '</div>' +
      '</div>' +
      '<div style="background:#fffcf4; border:1px solid #efe0b4; border-radius:14px; padding:13px 15px;">' +
      '<strong style="font-size:0.92rem; color:#8f5407;">⏱️ 기준 시각(' + escapeHtml(cutoff) + ')보다 늦게 온 학생 (' + lateRecords.length + '명)</strong>' +
      '<div class="absent-badges-wrap">' + lateHtml + '</div>' +
      '</div>' +
      '</div>' +
      '<div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:10px;">' +
      '<strong style="font-size:0.98rem;">📸 촬영 이미지 & 버튼 누른 시간 기록 (' + displayedPhotos.length + '건 · 담임 전용)</strong>' +
      '<div>' +
      '<button type="button" class="' + (photoFilterMode === 'all' ? 'reason-chip active' : 'reason-chip') + '" data-pfilter="all" style="margin:0 6px 0 0;">전체 보기</button>' +
      '<button type="button" class="' + (photoFilterMode === 'late' ? 'reason-chip active' : 'reason-chip') + '" data-pfilter="late" style="margin:0;">지각자만 보기</button>' +
      '</div>' +
      '</div>' +
      '<div id="teacherPhotoGrid" class="photo-records-grid"></div>';

    pane.innerHTML = html;

    var photoGrid = document.getElementById('teacherPhotoGrid');
    if (displayedPhotos.length === 0) {
      photoGrid.innerHTML = '<p style="color:#6d7685; font-size:0.9rem;">해당 조건의 출석 촬영 기록이 없습니다.</p>';
    } else {
      var cardsHtml = '';
      for (var p = 0; p < displayedPhotos.length; p++) {
        var rec = displayedPhotos[p];
        var lateFlag = isAfterCutoff(rec.pressedTime, cutoff);
        var cardCls = lateFlag ? 'photo-record-card is-late' : 'photo-record-card';
        cardsHtml +=
          '<div class="' + cardCls + '">' +
          '<img id="thumb_' + escapeHtml(rec.recordId) + '" class="photo-thumb" alt="출석 촬영본" src="" />' +
          '<div class="photo-meta">' +
          '<div style="display:flex; justify-content:space-between; align-items:center;">' +
          '<strong style="font-size:0.92rem;">#' + rec.order + '번째 · ' + escapeHtml(rec.studentName) + '</strong>' +
          (lateFlag
            ? '<span class="dday-badge urgent">지각</span>'
            : '<span class="dday-badge" style="background:#e7f5ee; color:#1c6649;">정상</span>') +
          '</div>' +
          '<div style="font-size:0.82rem; color:#556070; margin-top:4px; font-variant-numeric:tabular-nums;">버튼 시각: <strong>' +
          escapeHtml(rec.pressedTime) +
          '</strong></div>' +
          '<div style="margin-top:6px; text-align:right;">' +
          '<button type="button" class="text-link-btn" style="color:#b83714; font-size:0.75rem;" data-del-rec="' + escapeHtml(rec.recordId) + '">기록 삭제</button>' +
          '</div>' +
          '</div>' +
          '</div>';
      }
      photoGrid.innerHTML = cardsHtml;

      // 비동기 IndexedDB 이미지 로드
      for (var q = 0; q < displayedPhotos.length; q++) {
        (function (recItem) {
          window.KioskDB.getPhoto(recItem.photoId, function (dataUrl) {
            var img = document.getElementById('thumb_' + recItem.recordId);
            if (img && dataUrl) img.src = dataUrl;
          });
        })(displayedPhotos[q]);
      }
    }

    bindTeacherAttendanceEvents();
  }

  function bindTeacherAttendanceEvents() {
    var dateIn = document.getElementById('teacherDateInput');
    if (dateIn) {
      dateIn.addEventListener('change', function () {
        teacherViewDate = this.value || window.KioskDB.getDateKey(new Date());
        renderTeacherAttendancePane();
      });
    }

    var cutoffIn = document.getElementById('teacherCutoffInput');
    if (cutoffIn) {
      cutoffIn.addEventListener('change', function () {
        state.settings.lateCutoffTime = this.value || '08:10';
        window.KioskDB.saveState(state);
        renderTeacherAttendancePane();
      });
    }

    var presets = document.querySelectorAll('[data-preset-cut]');
    for (var i = 0; i < presets.length; i++) {
      presets[i].addEventListener('click', function () {
        state.settings.lateCutoffTime = this.getAttribute('data-preset-cut');
        window.KioskDB.saveState(state);
        renderTeacherAttendancePane();
      });
    }

    var filters = document.querySelectorAll('[data-pfilter]');
    for (var f = 0; f < filters.length; f++) {
      filters[f].addEventListener('click', function () {
        photoFilterMode = this.getAttribute('data-pfilter');
        renderTeacherAttendancePane();
      });
    }

    var clearSampleBtn = document.getElementById('clearSampleRecordsBtn');
    if (clearSampleBtn) {
      clearSampleBtn.addEventListener('click', function () {
        window.KioskDB.resetToCleanClassroom(state);
        updateClockAndHeader();
        renderTeacherAttendancePane();
        showToast('샘플 출석 기록을 모두 비웠습니다. 지금부터 실제 출결이 기록됩니다!');
      });
    }

    var delBtns = document.querySelectorAll('[data-del-rec]');
    for (var d = 0; d < delBtns.length; d++) {
      delBtns[d].addEventListener('click', function () {
        var rid = this.getAttribute('data-del-rec');
        deleteAttendanceRecord(rid, function (removed) {
          renderTeacherAttendancePane();
          if (removed) {
            showToast(removed.studentName + ' 학생의 출석 기록이 삭제되었습니다.');
          }
        });
      });
    }

    var csvBtn = document.getElementById('exportAttendanceCsvBtn');
    if (csvBtn) {
      csvBtn.addEventListener('click', exportAttendanceCsv);
    }
  }

  function exportAttendanceCsv() {
    var records = getAttendanceByDate(teacherViewDate);
    var cutoff = state.settings.lateCutoffTime || '08:10';
    var checkedMap = {};
    for (var i = 0; i < records.length; i++) {
      if (records[i].studentId) checkedMap[records[i].studentId] = records[i];
    }

    var lines = ['날짜,번호,학번,이름,출석순번,버튼누른시각,판정(기준 ' + cutoff + ')'];
    for (var s = 0; s < state.students.length; s++) {
      var st = state.students[s];
      var rec = checkedMap[st.id];
      if (rec) {
        var status = isAfterCutoff(rec.pressedTime, cutoff) ? '지각(기준시간이후)' : '정상출석';
        lines.push([teacherViewDate, st.num, st.id, st.name, rec.order + '번째', rec.pressedTime, status].join(','));
      } else {
        lines.push([teacherViewDate, st.num, st.id, st.name, '-', '-', '미출석'].join(','));
      }
    }

    var csvContent = '\uFEFF' + lines.join('\r\n');
    var blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '출결현황_' + teacherViewDate + '.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    showToast('엑셀(CSV) 파일이 다운로드되었습니다.');
  }

  function renderTeacherLeavesPane() {
    var pane = document.getElementById('teacherTabPane');
    if (!pane) return;

    if (state.leaveRequests.length === 0) {
      pane.innerHTML = '<p style="color:#677282; padding:20px 0;">접수된 조퇴·외출 신청 내역이 없습니다.</p>';
      return;
    }

    var html = '<div style="display:grid; gap:10px;">';
    for (var i = 0; i < state.leaveRequests.length; i++) {
      var lv = state.leaveRequests[i];
      var stPhone = getStudentPhoneForLeave(lv);
      var smsHref = buildIosSmsHref(lv.parentPhone, lv.smsText);
      var passTitle = lv.type === '외출' ? '외출증' : '조퇴증';
      var isSigned = !!lv.passPhotoId;
      var badgeStyle = isSigned ? 'background:#e7f5ee; color:#1c6649;' : '';

      html +=
        '<div style="border:1px solid #e4dfd3; border-radius:13px; padding:13px 16px; background:#faf8f4;">' +
        '<div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; margin-bottom:6px;">' +
        '<strong style="font-size:0.98rem;">[' + escapeHtml(lv.type) + '] ' +
        pad2(lv.studentNum) + '번 ' + escapeHtml(lv.studentName) + ' (' + escapeHtml(lv.studentId) + ')</strong>' +
        '<span class="' + (isSigned ? 'dday-badge' : 'dday-badge urgent') + '" style="' + badgeStyle + '">' + escapeHtml(lv.smsStatus || '담임 서명 대기') + '</span>' +
        '</div>' +
        '<div style="font-size:0.85rem; color:#455060; margin-bottom:6px; line-height:1.5;">' +
        '신청일시: ' + escapeHtml(lv.dateKey) + ' ' + escapeHtml(lv.requestedAt) +
        ' · 예정시각: <strong>' + escapeHtml(lv.departTime) + (lv.returnTime ? '~' + escapeHtml(lv.returnTime) : '') + '</strong>' +
        ' · 사유: <strong>' + escapeHtml(lv.reason) + '</strong><br/>' +
        '학생 연락처: <strong>' + escapeHtml(stPhone || '미등록') + '</strong>' +
        ' · 학부모 연락처: <strong>' + escapeHtml(lv.parentPhone || '미등록') + '</strong>' +
        '</div>' +
        '<div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-top:8px;">' +
        '<div style="display:flex; align-items:center; flex-wrap:wrap; gap:8px;">' +
        (isSigned
          ? '<button type="button" data-admin-open-pass="' + escapeHtml(lv.reqId) + '" style="border:none; background:#1f6b4e; color:#fff; padding:6px 13px; border-radius:8px; font-size:0.82rem; font-weight:700; cursor:pointer;">🪪 ' + passTitle + ' 보기 · 학생문자</button>'
          : '<button type="button" data-admin-sign-pass="' + escapeHtml(lv.reqId) + '" style="border:none; background:#1c64ec; color:#fff; padding:6px 13px; border-radius:8px; font-size:0.82rem; font-weight:700; cursor:pointer;">✍️ 서명 · ' + passTitle + ' 발급</button>') +
        '<a href="' + escapeHtml(smsHref) + '" style="background:#d95b26; color:#fff; text-decoration:none; padding:6px 13px; border-radius:8px; font-size:0.82rem; font-weight:700;">📱 학부모 문자 발송(메시지앱)</a>' +
        '</div>' +
        '<button type="button" class="text-link-btn" style="color:#b83714;" data-del-leave="' + escapeHtml(lv.reqId) + '">삭제</button>' +
        '</div>' +
        '</div>';
    }
    html += '</div>';
    pane.innerHTML = html;

    var signBtns = pane.querySelectorAll('[data-admin-sign-pass]');
    for (var s = 0; s < signBtns.length; s++) {
      signBtns[s].addEventListener('click', function () {
        var req = findLeaveRequestById(this.getAttribute('data-admin-sign-pass'));
        if (req) renderLeaveTeacherVerifyAndSignScreen(req, !!teacherAuthenticated);
      });
    }

    var openBtns = pane.querySelectorAll('[data-admin-open-pass]');
    for (var o = 0; o < openBtns.length; o++) {
      openBtns[o].addEventListener('click', function () {
        var req = findLeaveRequestById(this.getAttribute('data-admin-open-pass'));
        if (req) openIssuedLeavePassByReq(req);
      });
    }

    var delBtns = pane.querySelectorAll('[data-del-leave]');
    for (var d = 0; d < delBtns.length; d++) {
      delBtns[d].addEventListener('click', function () {
        var id = this.getAttribute('data-del-leave');
        var removed = null;
        var next = [];
        for (var k = 0; k < state.leaveRequests.length; k++) {
          if (state.leaveRequests[k].reqId === id) {
            removed = state.leaveRequests[k];
          } else {
            next.push(state.leaveRequests[k]);
          }
        }
        state.leaveRequests = next;
        window.KioskDB.saveState(state);
        if (removed && removed.passPhotoId && window.KioskDB.deletePhoto) {
          window.KioskDB.deletePhoto(removed.passPhotoId);
        }
        updateClockAndHeader();
        renderTeacherLeavesPane();
      });
    }
  }

  function renderTeacherDoodlesPane() {
    var pane = document.getElementById('teacherTabPane');
    if (!pane) return;

    var html =
      '<div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">' +
      '<span style="font-size:0.88rem; color:#5e6878;">익명 보장을 위해 작성자 학번은 저장되지 않으며, 부적절한 게시글만 삭제할 수 있습니다.</span>' +
      '<button type="button" id="clearAllDoodlesBtn" class="modal-close-btn" style="color:#b83714;">전체 비우기</button>' +
      '</div>' +
      '<div style="display:grid; gap:8px;">';

    for (var i = 0; i < state.doodles.length; i++) {
      var d = state.doodles[i];
      html +=
        '<div style="display:flex; justify-content:space-between; align-items:center; padding:10px 14px; border:1px solid #e6e0d3; border-radius:10px; background:#fff;">' +
        '<div><strong>[' + escapeHtml(d.nickname) + ']</strong> ' + escapeHtml(d.text) + ' <span style="font-size:0.78rem; color:#778191;">(' + escapeHtml(d.createdAt) + ')</span></div>' +
        '<button type="button" class="text-link-btn" style="color:#b83714;" data-del-doodle="' + escapeHtml(d.id) + '">삭제</button>' +
        '</div>';
    }
    html += '</div>';
    pane.innerHTML = html;

    var clearBtn = document.getElementById('clearAllDoodlesBtn');
    if (clearBtn) {
      clearBtn.addEventListener('click', function () {
        state.doodles = [];
        window.KioskDB.saveState(state);
        renderMainDoodleWall();
        renderTeacherDoodlesPane();
        showToast('낙서장을 비웠습니다.');
      });
    }

    var delBtns = pane.querySelectorAll('[data-del-doodle]');
    for (var b = 0; b < delBtns.length; b++) {
      delBtns[b].addEventListener('click', function () {
        var id = this.getAttribute('data-del-doodle');
        var next = [];
        for (var k = 0; k < state.doodles.length; k++) {
          if (state.doodles[k].id !== id) next.push(state.doodles[k]);
        }
        state.doodles = next;
        window.KioskDB.saveState(state);
        renderMainDoodleWall();
        renderTeacherDoodlesPane();
      });
    }
  }

  function formatPeriodEditValue(item) {
    if (!item || !item.subj || item.subj === '-') return '';
    if (item.room && item.room !== '교실') {
      return item.subj + '(' + item.room + ')';
    }
    return item.subj;
  }

  function parsePeriodEditValue(rawStr) {
    var s = String(rawStr || '').trim();
    if (!s) return { subj: '-', room: '' };
    var openIdx = s.indexOf('(');
    var closeIdx = s.lastIndexOf(')');
    if (openIdx > 0 && closeIdx > openIdx) {
      return {
        subj: s.slice(0, openIdx).trim(),
        room: s.slice(openIdx + 1, closeIdx).trim()
      };
    }
    return { subj: s, room: '교실' };
  }

  function buildNeisConnectBoxHtml(modeType) {
    var savedSchoolBadge = state.settings.neisSchoolCode
      ? ('연동 완료: ' + escapeHtml(state.settings.schoolName || '') + ' (' + escapeHtml(state.settings.neisOfficeCode) + ' / ' + escapeHtml(state.settings.neisSchoolCode) + ')')
      : '학교 이름을 검색해 선택하면 자동 불러오기가 활성화됩니다';

    return (
      '<div style="background:#f1f7f4; border:1px solid #c9e0d3; border-radius:14px; padding:14px 16px; margin-bottom:16px;">' +
      '<div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:8px;">' +
      '<strong style="font-size:0.94rem; color:#19583f;">🏫 나이스(NEIS) 우리 학교 연동 (선택 · 자동 불러오기)</strong>' +
      '<span style="font-size:0.78rem; color:#3d6b58; font-weight:700;">' + savedSchoolBadge + '</span>' +
      '</div>' +
      '<div style="display:grid; grid-template-columns:1fr auto; gap:8px; margin-bottom:8px;">' +
      '<input type="text" id="neisSchoolSearchQuery" class="text-control" placeholder="학교 이름 검색 (예: 경기고등학교, 서현중학교)" value="' + escapeHtml(state.settings.schoolName || '') + '" />' +
      '<button type="button" id="neisSchoolSearchBtn" class="modal-close-btn" style="background:#1f6b4e; color:#fff; border-color:#1f6b4e;">🔍 학교 검색</button>' +
      '</div>' +
      '<div id="neisSchoolSearchResults" style="margin-bottom:8px;"></div>' +
      (modeType === 'timetable'
        ? '<div style="display:grid; grid-template-columns:90px 90px 1fr auto; gap:8px; align-items:end;">' +
          '<div><label class="field-label">학년</label><input type="number" id="neisGradeInput" class="text-control" value="' + escapeHtml(state.settings.neisGrade || '1') + '" /></div>' +
          '<div><label class="field-label">반</label><input type="number" id="neisClassNumInput" class="text-control" value="' + escapeHtml(state.settings.neisClassNum || '1') + '" /></div>' +
          '<div><label class="field-label">인증키 (선택)</label><input type="text" id="tmNeisKeyInput" class="text-control" placeholder="비워도 기본 조회 가능" value="' + escapeHtml(state.settings.neisApiKey || '') + '" /></div>' +
          '<button type="button" id="pullNeisTimetableNowBtn" class="modal-close-btn" style="background:#ffffff; color:#1f6b4e; border-color:#8ac4a8; height:44px;">📚 이번 주 시간표 불러오기</button>' +
          '</div>'
        : '<div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">' +
          '<label style="display:inline-flex; align-items:center; gap:6px; font-size:0.85rem; font-weight:700; cursor:pointer;">' +
          '<input type="checkbox" id="neisAutoSyncCheck" ' + (state.settings.neisAutoDailySync ? 'checked' : '') + ' /> 매일 아침 오늘의 급식 자동 갱신 켜기' +
          '</label>' +
          '<button type="button" id="pullNeisMealNowBtn" class="modal-close-btn" style="background:#ffffff; color:#1f6b4e; border-color:#8ac4a8;">🍱 오늘 나이스 급식 지금 불러오기</button>' +
          '</div>') +
      '</div>'
    );
  }



  /* ------------------------------------------------------------------------
     ⚡ 컴시간알리미 시간표 자동 가져오기
     - 컴시간 서버(http://comci.net:4082)는 암호화 + 토큰 + CORS 미지원이라
       브라우저(아이패드)가 직접 읽을 수 없으므로, 함께 제공되는 server.js
       (/api/comcigan) 가 대신 긁어와 깔끔한 JSON 으로 돌려줍니다.
     ------------------------------------------------------------------------ */
  function getComciganApiBase() {
    var custom = String(state.settings.comciganProxyUrl || '').replace(/\s+/g, '');
    if (custom) return custom.replace(/\/+$/, '');
    return 'api/comcigan';
  }

  function comciganRequest(params, onOk, onFail) {
    var qs = [];
    for (var k in params) {
      if (params.hasOwnProperty(k)) qs.push(encodeURIComponent(k) + '=' + encodeURIComponent(params[k]));
    }
    var base = getComciganApiBase();
    var url = base + (base.indexOf('?') === -1 ? '?' : '&') + qs.join('&');
    try {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.timeout = 25000;
      xhr.onreadystatechange = function () {
        if (xhr.readyState !== 4) return;
        var data = null;
        try { data = JSON.parse(xhr.responseText); } catch (e) {}
        if (xhr.status === 200 && data && data.ok) {
          onOk(data);
        } else if (data && data.error) {
          onFail(data.error);
        } else if (xhr.status === 0 || xhr.status === 404) {
          onFail('컴시간 연결 서버(server.js)에 연결할 수 없습니다. 앱을 server.js 로 실행했는지, 또는 아래 "연결 서버 주소"가 맞는지 확인해 주세요.');
        } else {
          onFail('컴시간 연결 서버 응답 오류 (HTTP ' + xhr.status + ')');
        }
      };
      xhr.ontimeout = function () { onFail('컴시간 서버 응답이 너무 늦습니다. 잠시 후 다시 시도해 주세요.'); };
      xhr.send();
    } catch (err) {
      onFail('네트워크 요청 중 오류가 발생했습니다.');
    }
  }

  function buildComciganBoxHtml() {
    var badge = state.settings.comciganSchoolCode
      ? '연결된 학교: ' + escapeHtml(state.settings.comciganSchoolName || '') + ' (컴시간 코드 ' + escapeHtml(state.settings.comciganSchoolCode) + ')'
      : '학교를 검색해 선택해 주세요';
    var lastSync = state.timetableSource
      ? '<div style="font-size:0.76rem; color:#5b4a8a; margin-top:6px;">마지막 불러오기: ' + escapeHtml(state.timetableSource) + '</div>'
      : '';

    return (
      '<div style="background:#f4f1fb; border:1px solid #d6cdf0; border-radius:14px; padding:14px 16px; margin-bottom:16px;">' +
      '<div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:8px;">' +
      '<strong style="font-size:0.94rem; color:#47338a;">⚡ 컴시간알리미에서 시간표 자동 가져오기 (추천)</strong>' +
      '<span style="font-size:0.78rem; color:#5b4a8a; font-weight:700;">' + badge + '</span>' +
      '</div>' +
      '<div style="display:grid; grid-template-columns:1fr auto; gap:8px; margin-bottom:8px;">' +
      '<input type="text" id="comciganSearchQuery" class="text-control" placeholder="컴시간 학교 검색 (예: 한국고)" value="" />' +
      '<button type="button" id="comciganSearchBtn" class="modal-close-btn" style="background:#5b3fc4; color:#fff; border-color:#5b3fc4;">🔍 컴시간 학교 검색</button>' +
      '</div>' +
      '<div id="comciganSearchResults" style="margin-bottom:8px;"></div>' +
      '<div style="display:grid; grid-template-columns:90px 90px 1fr; gap:8px; align-items:end; margin-bottom:8px;">' +
      '<div><label class="field-label">학년</label><input type="number" id="comciganGradeInput" class="text-control" value="' + escapeHtml(state.settings.neisGrade || '1') + '" /></div>' +
      '<div><label class="field-label">반</label><input type="number" id="comciganClassInput" class="text-control" value="' + escapeHtml(state.settings.neisClassNum || '1') + '" /></div>' +
      '<button type="button" id="pullComciganNowBtn" class="modal-close-btn" style="background:#5b3fc4; color:#fff; border-color:#5b3fc4; height:44px;">⚡ 컴시간에서 이번 주 시간표 가져오기</button>' +
      '</div>' +
      '<label style="display:inline-flex; align-items:center; gap:6px; font-size:0.85rem; font-weight:700; cursor:pointer; margin-bottom:6px;">' +
      '<input type="checkbox" id="comciganAutoSyncCheck" ' + (state.settings.comciganAutoSync ? 'checked' : '') + ' /> 매일 아침 시간표 자동 갱신 (변경·교체 수업 반영, 실패 시 나이스 시간표로 대체)' +
      '</label>' +
      '<details style="margin-top:4px;">' +
      '<summary style="font-size:0.8rem; font-weight:700; color:#5b4a8a; cursor:pointer;">고급: 컴시간 연결 서버 주소 (아이패드 배포용)</summary>' +
      '<input type="text" id="comciganProxyUrlInput" class="text-control" style="margin-top:6px;" placeholder="비워두면 이 앱 서버(/api/comcigan) 사용 · 예: https://내앱.onrender.com/api/comcigan" value="' + escapeHtml(state.settings.comciganProxyUrl || '') + '" />' +
      '</details>' +
      lastSync +
      '</div>'
    );
  }

  function saveComciganFields() {
    var gEl = document.getElementById('comciganGradeInput');
    var cEl = document.getElementById('comciganClassInput');
    var pEl = document.getElementById('comciganProxyUrlInput');
    var aEl = document.getElementById('comciganAutoSyncCheck');
    if (gEl && gEl.value) state.settings.neisGrade = gEl.value.trim();
    if (cEl && cEl.value) state.settings.neisClassNum = cEl.value.trim();
    if (pEl) state.settings.comciganProxyUrl = pEl.value.trim();
    if (aEl) state.settings.comciganAutoSync = !!aEl.checked;
    window.KioskDB.saveState(state);
  }

  function searchComciganSchools() {
    var qEl = document.getElementById('comciganSearchQuery');
    var resBox = document.getElementById('comciganSearchResults');
    if (!qEl || !resBox) return;
    var q = qEl.value.replace(/^\s+|\s+$/g, '');
    if (q.length < 2) {
      showToast('학교 이름을 2글자 이상 입력해 주세요.');
      return;
    }
    saveComciganFields();
    resBox.innerHTML = '<div style="font-size:0.82rem; color:#5b4a8a;">컴시간알리미에서 학교를 검색하고 있습니다...</div>';
    comciganRequest(
      { action: 'search', q: q },
      function (data) {
        var list = data.schools || [];
        if (!list.length) {
          resBox.innerHTML = '<div style="font-size:0.82rem; color:#b83714;">컴시간에 등록된 학교가 없습니다. (일과진행을 사용하는 학교만 검색됩니다)</div>';
          return;
        }
        var h = '<div style="display:flex; flex-wrap:wrap; gap:6px;">';
        for (var i = 0; i < list.length; i++) {
          h +=
            '<button type="button" class="reason-chip" style="margin:0; background:#fff;" ' +
            'data-comci-code="' + escapeHtml(String(list[i].code)) + '" ' +
            'data-comci-name="' + escapeHtml(list[i].name + ' (' + list[i].region + ')') + '">' +
            '✓ [' + escapeHtml(list[i].region) + '] ' + escapeHtml(list[i].name) +
            '</button>';
        }
        h += '</div>';
        resBox.innerHTML = h;
        var btns = resBox.querySelectorAll('[data-comci-code]');
        for (var b = 0; b < btns.length; b++) {
          btns[b].addEventListener('click', function () {
            state.settings.comciganSchoolCode = this.getAttribute('data-comci-code');
            state.settings.comciganSchoolName = this.getAttribute('data-comci-name');
            window.KioskDB.saveState(state);
            showToast(state.settings.comciganSchoolName + ' 컴시간 연결 완료! 시간표를 가져옵니다.');
            fetchComciganTimetable(false);
          });
        }
      },
      function (msg) {
        resBox.innerHTML = '<div style="font-size:0.82rem; color:#b83714;">' + escapeHtml(msg) + '</div>';
      }
    );
  }

  function fetchComciganTimetable(silentAuto) {
    var code = state.settings.comciganSchoolCode;
    var grade = state.settings.neisGrade || '1';
    var classNm = state.settings.neisClassNum || '1';
    if (!code) {
      if (!silentAuto) showToast('먼저 컴시간 학교 검색으로 우리 학교를 선택해 주세요!');
      return;
    }
    if (!silentAuto) showToast('컴시간알리미에서 ' + grade + '학년 ' + classNm + '반 시간표를 가져오는 중...');

    comciganRequest(
      { action: 'timetable', code: code, grade: grade, classNum: classNm },
      function (res) {
        var tt = res.data || {};
        var nextTT = { 1: [], 2: [], 3: [], 4: [], 5: [] };
        var filled = 0;
        for (var d = 1; d <= 5; d++) {
          for (var p = 0; p < 7; p++) nextTT[d][p] = { subj: '-', room: '' };
          var dayList = (tt.days && tt.days[d]) || [];
          for (var i = 0; i < dayList.length; i++) {
            var idx = parseInt(dayList[i].period, 10) - 1;
            if (idx >= 0 && idx < 7) {
              nextTT[d][idx] = {
                subj: dayList[i].subject || '-',
                room: dayList[i].teacher ? formatTeacherMask(dayList[i].teacher) : ''
              };
              filled++;
            }
          }
        }
        if (!filled) {
          if (!silentAuto) showToast('컴시간에 이번 주 ' + grade + '학년 ' + classNm + '반 시간표가 비어 있습니다.');
          return;
        }
        state.timetable = nextTT;
        state.timetableSyncedDateKey = window.KioskDB.getDateKey(new Date());
        state.timetableSource =
          '컴시간알리미 · ' + (tt.weekStart ? tt.weekStart + ' 주간' : '이번 주') +
          (tt.updatedAt ? ' · 학교 수정일 ' + tt.updatedAt : '');
        window.KioskDB.saveState(state);
        renderTimetable();
        if (activeTeacherTab === 'timetable') renderAdminTimetablePane();
        if (!silentAuto) showToast('컴시간알리미에서 ' + grade + '학년 ' + classNm + '반 시간표를 가져왔습니다!');
      },
      function (msg) {
        if (silentAuto) {
          // 자동 갱신 실패 시 나이스 공식 시간표로 대체 (서버 없이 아이패드에서 바로 동작)
          if (state.settings.neisSchoolCode) fetchNeisWeekTimetable(true);
          return;
        }
        showToast('컴시간 불러오기 실패: ' + msg);
      }
    );
  }

  function checkDailyAutoTimetableSync() {
    var todayKey = window.KioskDB.getDateKey(new Date());
    if (state.timetableSyncedDateKey === todayKey) return;
    if (state.settings.comciganAutoSync && state.settings.comciganSchoolCode) {
      fetchComciganTimetable(true);
    } else if (state.settings.neisAutoDailySync && state.settings.neisSchoolCode) {
      fetchNeisWeekTimetable(true);
    }
  }

  /* 3) 시간표 관리 페이지 */
  function renderAdminTimetablePane() {
    var pane = document.getElementById('teacherTabPane');
    if (!pane) return;

    var tableRowsHtml = '';
    for (var p = 0; p < 7; p++) {
      tableRowsHtml +=
        '<tr>' +
        '<td style="font-weight:800; font-size:0.84rem; text-align:center; background:#f5f2ea; padding:6px 8px; border:1px solid #e2dcd0; white-space:nowrap;">' + (p + 1) + '교시</td>';
      for (var d = 1; d <= 5; d++) {
        var dayArr = state.timetable[d] || [];
        var val = formatPeriodEditValue(dayArr[p]);
        tableRowsHtml +=
          '<td style="padding:4px; border:1px solid #e2dcd0;">' +
          '<input type="text" class="text-control" data-tt-day="' + d + '" data-tt-per="' + p + '" value="' + escapeHtml(val) + '" placeholder="과목(교실)" style="height:38px; padding:0 8px; font-size:0.86rem;" />' +
          '</td>';
      }
      tableRowsHtml += '</tr>';
    }

    pane.innerHTML =
      '<h2 class="admin-section-title">📚 시간표 관리</h2>' +
      '<p class="admin-section-desc">컴시간알리미에서 우리 반 시간표를 자동으로 긁어오거나, 나이스 시간표를 불러오거나, 아래 표에 직접 입력할 수 있습니다. 이동수업은 <strong>과학(실험실)</strong>처럼 적어주세요.</p>' +
      buildComciganBoxHtml() +
      '<details style="margin-bottom:16px;">' +
      '<summary style="font-weight:800; font-size:0.88rem; cursor:pointer; color:#19583f; margin-bottom:8px;">🏫 나이스(NEIS) 공식 시간표로 불러오기 (서버 없이 아이패드에서 바로 동작 · 클릭하여 펼치기)</summary>' +
      buildNeisConnectBoxHtml('timetable') +
      '</details>' +
      '<div style="overflow-x:auto; margin-bottom:16px;">' +
      '<table style="width:100%; border-collapse:collapse; min-width:540px;">' +
      '<thead><tr style="background:#f5f2ea; font-size:0.85rem;">' +
      '<th style="padding:8px; border:1px solid #e2dcd0; width:64px;">교시</th>' +
      '<th style="padding:8px; border:1px solid #e2dcd0;">월</th>' +
      '<th style="padding:8px; border:1px solid #e2dcd0;">화</th>' +
      '<th style="padding:8px; border:1px solid #e2dcd0;">수</th>' +
      '<th style="padding:8px; border:1px solid #e2dcd0;">목</th>' +
      '<th style="padding:8px; border:1px solid #e2dcd0;">금</th>' +
      '</tr></thead>' +
      '<tbody>' + tableRowsHtml + '</tbody>' +
      '</table>' +
      '</div>' +
      '<button type="button" id="saveTimetableOnlyBtn" class="primary-action-btn green">💾 시간표 저장하기</button>';

    document.getElementById('comciganSearchBtn').addEventListener('click', searchComciganSchools);
    document.getElementById('comciganSearchQuery').addEventListener('keydown', function (e) {
      if (e.keyCode === 13) { e.preventDefault(); searchComciganSchools(); }
    });
    document.getElementById('pullComciganNowBtn').addEventListener('click', function () {
      saveComciganFields();
      fetchComciganTimetable(false);
    });
    document.getElementById('comciganAutoSyncCheck').addEventListener('change', function () {
      saveComciganFields();
      showToast(this.checked ? '매일 아침 시간표 자동 갱신이 켜졌습니다.' : '시간표 자동 갱신이 해제되었습니다.');
    });
    document.getElementById('comciganProxyUrlInput').addEventListener('change', saveComciganFields);

    document.getElementById('neisSchoolSearchBtn').addEventListener('click', searchNeisSchoolsByName);
    document.getElementById('neisSchoolSearchQuery').addEventListener('keydown', function (e) {
      if (e.keyCode === 13) { e.preventDefault(); searchNeisSchoolsByName(); }
    });
    document.getElementById('pullNeisTimetableNowBtn').addEventListener('click', function () {
      saveNeisSubFieldsOnly();
      fetchNeisWeekTimetable();
    });
    document.getElementById('saveTimetableOnlyBtn').addEventListener('click', function () {
      saveNeisSubFieldsOnly();
      var inputs = document.querySelectorAll('[data-tt-day]');
      var nextTimetable = { 1: [], 2: [], 3: [], 4: [], 5: [] };
      for (var i = 0; i < inputs.length; i++) {
        var day = parseInt(inputs[i].getAttribute('data-tt-day'), 10);
        var per = parseInt(inputs[i].getAttribute('data-tt-per'), 10);
        nextTimetable[day][per] = parsePeriodEditValue(inputs[i].value);
      }
      state.timetable = nextTimetable;
      window.KioskDB.saveState(state);
      renderTimetable();
      showToast('요일별 시간표가 저장되었습니다!');
    });
  }

  /* 4) 급식메뉴 관리 페이지 */
  function renderAdminMealPane() {
    var pane = document.getElementById('teacherTabPane');
    if (!pane) return;

    var items = state.meal.items || [];
    var itemRowsHtml = '';
    if (items.length === 0) {
      itemRowsHtml = '<p style="color:#677282; font-size:0.88rem;">등록된 급식 메뉴가 없습니다. 위에서 메뉴를 추가하거나 나이스 급식을 불러오세요.</p>';
    } else {
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        itemRowsHtml +=
          '<div class="admin-item-row">' +
          '<div style="display:flex; align-items:center; gap:8px;">' +
          (it.special ? '<span class="dday-badge today">★ 인기메뉴</span>' : '<span class="dday-badge">메뉴</span>') +
          '<strong style="font-size:0.94rem;">' + escapeHtml(it.name) + '</strong>' +
          '</div>' +
          '<div style="display:flex; align-items:center; gap:6px;">' +
          '<button type="button" class="reason-chip" style="margin:0; padding:4px 10px; font-size:0.78rem;" data-toggle-meal-star="' + i + '">' +
          (it.special ? '일반으로' : '★ 인기 강조') + '</button>' +
          '<button type="button" class="text-link-btn" style="color:#b83714;" data-del-meal-idx="' + i + '">삭제</button>' +
          '</div>' +
          '</div>';
      }
    }

    var bulkLines = [];
    for (var b = 0; b < items.length; b++) bulkLines.push(items[b].name);

    pane.innerHTML =
      '<h2 class="admin-section-title">🍱 급식메뉴 관리</h2>' +
      '<p class="admin-section-desc">나이스(NEIS) 학교 검색으로 매일 자동 갱신하거나, 아래에서 메뉴를 직접 추가·수정할 수 있습니다.</p>' +
      buildNeisConnectBoxHtml('meal') +
      '<form id="adminAddSingleMealForm" class="admin-form-box">' +
      '<label class="field-label" for="singleMealNameInput">개별 메뉴 빠른 추가</label>' +
      '<div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">' +
      '<label style="display:inline-flex; align-items:center; gap:5px; font-size:0.85rem; font-weight:800; color:#8a480a; background:#fff7eb; border:1px solid #f3d7ad; padding:9px 12px; border-radius:10px; cursor:pointer;">' +
      '<input type="checkbox" id="singleMealSpecialCheck" /> ★ 인기메뉴 강조' +
      '</label>' +
      '<input type="text" id="singleMealNameInput" class="text-control" style="flex:1; min-width:180px;" placeholder="예: 수제치즈돈까스, 샤인머스캣" />' +
      '<button type="submit" class="modal-close-btn" style="background:#1f6b4e; color:#fff; border-color:#1f6b4e; height:44px; padding:0 16px;">+ 메뉴 추가</button>' +
      '</div>' +
      '</form>' +
      '<div style="margin-bottom:16px;">' + itemRowsHtml + '</div>' +
      '<details style="background:#faf8f4; border:1px solid #e6e0d3; border-radius:12px; padding:12px 14px; margin-bottom:16px;">' +
      '<summary style="font-weight:800; font-size:0.88rem; cursor:pointer;">📋 식단표 여러 줄 한 번에 붙여넣기 / 칼로리·원산지 수정 (클릭하여 펼치기)</summary>' +
      '<div style="margin-top:12px;">' +
      '<div class="field-row">' +
      '<div><label class="field-label">칼로리 / 구분 표시</label><input type="text" id="tmMealKcalInput" class="text-control" value="' + escapeHtml(state.meal.kcal || '중식') + '" /></div>' +
      '<div><label class="field-label">하단 원산지·알레르기 문구</label><input type="text" id="tmMealOriginInput" class="text-control" value="' + escapeHtml(state.meal.originNote || '') + '" /></div>' +
      '</div>' +
      '<label class="field-label">한 줄에 메뉴 1개씩 붙여넣기 (★ 포함 시 인기메뉴)</label>' +
      '<textarea id="tmMealItemsTextarea" class="textarea-control" style="min-height:105px; margin-bottom:10px;">' + escapeHtml(bulkLines.join('\n')) + '</textarea>' +
      '<button type="button" id="saveMealBulkBtn" class="primary-action-btn green">💾 일괄 입력 내용으로 급식 저장</button>' +
      '</div>' +
      '</details>';

    document.getElementById('neisSchoolSearchBtn').addEventListener('click', searchNeisSchoolsByName);
    document.getElementById('neisSchoolSearchQuery').addEventListener('keydown', function (e) {
      if (e.keyCode === 13) { e.preventDefault(); searchNeisSchoolsByName(); }
    });
    var autoChk = document.getElementById('neisAutoSyncCheck');
    if (autoChk) {
      autoChk.addEventListener('change', function () {
        state.settings.neisAutoDailySync = !!this.checked;
        window.KioskDB.saveState(state);
        showToast(this.checked ? '매일 아침 급식 자동 갱신이 켜졌습니다.' : '급식 자동 갱신이 해제되었습니다.');
      });
    }
    document.getElementById('pullNeisMealNowBtn').addEventListener('click', function () {
      saveNeisSubFieldsOnly();
      fetchNeisTodayMeal(false);
    });

    document.getElementById('adminAddSingleMealForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var nameIn = document.getElementById('singleMealNameInput');
      var spChk = document.getElementById('singleMealSpecialCheck');
      var nm = nameIn ? nameIn.value.trim() : '';
      if (!nm) { showToast('추가할 메뉴 이름을 입력해 주세요.'); return; }
      var isSp = !!(spChk && spChk.checked);
      if (isSp && nm.indexOf('★') === -1) nm += ' ★';
      state.meal.items.push({ name: nm, special: isSp || nm.indexOf('★') !== -1 });
      window.KioskDB.saveState(state);
      renderMeal();
      renderAdminMealPane();
      showToast('급식 메뉴가 추가되었습니다!');
    });

    var starBtns = pane.querySelectorAll('[data-toggle-meal-star]');
    for (var s = 0; s < starBtns.length; s++) {
      starBtns[s].addEventListener('click', function () {
        var idx = parseInt(this.getAttribute('data-toggle-meal-star'), 10);
        var item = state.meal.items[idx];
        if (!item) return;
        item.special = !item.special;
        if (item.special && item.name.indexOf('★') === -1) item.name = item.name + ' ★';
        if (!item.special) item.name = item.name.replace(/\s*★/g, '');
        window.KioskDB.saveState(state);
        renderMeal();
        renderAdminMealPane();
      });
    }

    var delBtns = pane.querySelectorAll('[data-del-meal-idx]');
    for (var d = 0; d < delBtns.length; d++) {
      delBtns[d].addEventListener('click', function () {
        var idx = parseInt(this.getAttribute('data-del-meal-idx'), 10);
        state.meal.items.splice(idx, 1);
        window.KioskDB.saveState(state);
        renderMeal();
        renderAdminMealPane();
      });
    }

    document.getElementById('saveMealBulkBtn').addEventListener('click', function () {
      state.meal.kcal = document.getElementById('tmMealKcalInput').value.trim() || '중식';
      state.meal.originNote = document.getElementById('tmMealOriginInput').value.trim();
      var lines = document.getElementById('tmMealItemsTextarea').value.split('\n');
      var parsed = [];
      for (var m = 0; m < lines.length; m++) {
        var ln = lines[m].trim();
        if (ln) parsed.push({ name: ln, special: ln.indexOf('★') !== -1 });
      }
      state.meal.items = parsed;
      window.KioskDB.saveState(state);
      renderMeal();
      renderAdminMealPane();
      showToast('급식 메뉴가 저장되었습니다!');
    });
  }

  function saveNeisSubFieldsOnly() {
    var gEl = document.getElementById('neisGradeInput');
    var cEl = document.getElementById('neisClassNumInput');
    var kEl = document.getElementById('tmNeisKeyInput');
    var aEl = document.getElementById('neisAutoSyncCheck');
    if (gEl) state.settings.neisGrade = gEl.value.trim() || '1';
    if (cEl) state.settings.neisClassNum = cEl.value.trim() || '1';
    if (kEl) state.settings.neisApiKey = kEl.value.trim();
    if (aEl) state.settings.neisAutoDailySync = !!aEl.checked;
    window.KioskDB.saveState(state);
  }

  function searchNeisSchoolsByName() {
    var qEl = document.getElementById('neisSchoolSearchQuery');
    var resBox = document.getElementById('neisSchoolSearchResults');
    if (!qEl || !resBox) return;
    var q = qEl.value.trim();
    if (!q) {
      showToast('검색할 학교 이름을 입력해 주세요.');
      return;
    }
    var apiKey = document.getElementById('tmNeisKeyInput') ? document.getElementById('tmNeisKeyInput').value.trim() : (state.settings.neisApiKey || '');
    resBox.innerHTML = '<div style="font-size:0.82rem; color:#496157;">나이스에서 학교를 검색하고 있습니다...</div>';

    var url =
      'https://open.neis.go.kr/hub/schoolInfo?Type=json&pIndex=1&pSize=8&SCHUL_NM=' +
      encodeURIComponent(q) +
      (apiKey ? '&KEY=' + encodeURIComponent(apiKey) : '');

    try {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.onreadystatechange = function () {
        if (xhr.readyState === 4) {
          if (xhr.status === 200) {
            try {
              var data = JSON.parse(xhr.responseText);
              var rows = data.schoolInfo && data.schoolInfo[1] && data.schoolInfo[1].row;
              if (!rows || rows.length === 0) {
                resBox.innerHTML = '<div style="font-size:0.82rem; color:#b83714;">검색 결과가 없습니다. 정확한 학교명을 입력해 보세요.</div>';
                return;
              }
              var h = '<div style="display:flex; flex-wrap:wrap; gap:6px;">';
              for (var i = 0; i < rows.length; i++) {
                var r = rows[i];
                h +=
                  '<button type="button" class="reason-chip" style="margin:0; background:#fff;" ' +
                  'data-pick-office="' + escapeHtml(r.ATPT_OFCDC_SC_CODE) + '" ' +
                  'data-pick-code="' + escapeHtml(r.SD_SCHUL_CODE) + '" ' +
                  'data-pick-name="' + escapeHtml(r.SCHUL_NM) + '" ' +
                  'data-pick-kind="' + escapeHtml(r.SCHUL_KND_SC_NM || '고등학교') + '">' +
                  '✓ [' + escapeHtml(r.LCTN_SC_NM || '') + '] ' + escapeHtml(r.SCHUL_NM) +
                  '</button>';
              }
              h += '</div>';
              resBox.innerHTML = h;

              var pickBtns = resBox.querySelectorAll('[data-pick-code]');
              for (var b = 0; b < pickBtns.length; b++) {
                pickBtns[b].addEventListener('click', function () {
                  state.settings.neisOfficeCode = this.getAttribute('data-pick-office');
                  state.settings.neisSchoolCode = this.getAttribute('data-pick-code');
                  state.settings.schoolName = this.getAttribute('data-pick-name');
                  state.settings.neisSchoolKind = this.getAttribute('data-pick-kind');
                  state.settings.neisAutoDailySync = true;
                  window.KioskDB.saveState(state);
                  showToast(state.settings.schoolName + ' 연동 완료!');
                  renderAdminPageContent();
                });
              }
            } catch (e) {
              resBox.innerHTML = '<div style="font-size:0.82rem; color:#b83714;">학교 목록 응답을 해석할 수 없습니다.</div>';
            }
          } else {
            resBox.innerHTML = '<div style="font-size:0.82rem; color:#b83714;">나이스 서버에 연결할 수 없습니다 (인터넷 연결 확인).</div>';
          }
        }
      };
      xhr.send();
    } catch (err) {
      resBox.innerHTML = '<div style="font-size:0.82rem; color:#b83714;">네트워크 요청 중 오류가 발생했습니다.</div>';
    }
  }

  function fetchNeisWeekTimetable(silentAuto) {
    var notify = function (msg) { if (!silentAuto) showToast(msg); };
    var office = state.settings.neisOfficeCode;
    var school = state.settings.neisSchoolCode;
    var apiKey = state.settings.neisApiKey || '';
    var grade = state.settings.neisGrade || '1';
    var classNm = state.settings.neisClassNum || '1';
    var kind = state.settings.neisSchoolKind || '고등학교';

    if (!office || !school) {
      notify('먼저 위에서 학교 이름을 검색해 우리 학교를 선택해 주세요!');
      return;
    }

    var endpoint = 'hisTimetable';
    if (kind.indexOf('초등') !== -1) endpoint = 'elsTimetable';
    else if (kind.indexOf('중학') !== -1) endpoint = 'misTimetable';

    var now = new Date();
    var dow = now.getDay();
    var diffToMon = dow === 0 ? 1 : dow === 6 ? 2 : (1 - dow);
    var monDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diffToMon);
    var friDate = new Date(monDate.getFullYear(), monDate.getMonth(), monDate.getDate() + 4);
    var fromYmd = monDate.getFullYear() + pad2(monDate.getMonth() + 1) + pad2(monDate.getDate());
    var toYmd = friDate.getFullYear() + pad2(friDate.getMonth() + 1) + pad2(friDate.getDate());

    var url =
      'https://open.neis.go.kr/hub/' + endpoint + '?Type=json&pIndex=1&pSize=100' +
      '&ATPT_OFCDC_SC_CODE=' + encodeURIComponent(office) +
      '&SD_SCHUL_CODE=' + encodeURIComponent(school) +
      '&GRADE=' + encodeURIComponent(grade) +
      '&CLASS_NM=' + encodeURIComponent(classNm) +
      '&TI_FROM_YMD=' + fromYmd +
      '&TI_TO_YMD=' + toYmd +
      (apiKey ? '&KEY=' + encodeURIComponent(apiKey) : '');

    try {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.onreadystatechange = function () {
        if (xhr.readyState === 4 && xhr.status === 200) {
          try {
            var data = JSON.parse(xhr.responseText);
            var block = data[endpoint];
            var rows = block && block[1] && block[1].row;
            if (!rows || rows.length === 0) {
              notify('해당 학년·반의 이번 주 나이스 시간표 데이터가 없습니다.');
              return;
            }
            var nextTT = { 1: [], 2: [], 3: [], 4: [], 5: [] };
            for (var d = 1; d <= 5; d++) {
              for (var p = 0; p < 7; p++) nextTT[d][p] = { subj: '-', room: '' };
            }
            for (var i = 0; i < rows.length; i++) {
              var r = rows[i];
              var ymd = String(r.ALL_TI_YMD || '');
              if (ymd.length === 8) {
                var dt = new Date(parseInt(ymd.slice(0, 4), 10), parseInt(ymd.slice(4, 6), 10) - 1, parseInt(ymd.slice(6, 8), 10));
                var wday = dt.getDay();
                var perIdx = parseInt(r.PERIO, 10) - 1;
                if (wday >= 1 && wday <= 5 && perIdx >= 0 && perIdx < 7) {
                  nextTT[wday][perIdx] = { subj: r.ITRT_CNTNT || '-', room: '교실' };
                }
              }
            }
            state.timetable = nextTT;
            state.timetableSyncedDateKey = window.KioskDB.getDateKey(new Date());
            state.timetableSource = "나이스(NEIS) 공식 시간표 · " + fromYmd + "~" + toYmd;
            window.KioskDB.saveState(state);
            renderTimetable();
            if (activeTeacherTab === 'timetable') renderAdminTimetablePane();
            notify(grade + '학년 ' + classNm + '반 이번 주 시간표를 불러왔습니다!');
          } catch (e) {
            notify('시간표 데이터 해석 중 오류가 발생했습니다.');
          }
        }
      };
      xhr.send();
    } catch (err) {
      notify('네트워크 연결을 확인해 주세요.');
    }
  }

  /* 반별 테마 색상 (settings.themeColor) */
  var CLASS_THEMES = [{ id: 'green', name: '초록', color: '#1f6b4e' }, { id: 'blue', name: '파랑', color: '#1f4f8b' }, { id: 'navy', name: '남색', color: '#283a6b' }, { id: 'teal', name: '청록', color: '#12707a' }, { id: 'purple', name: '보라', color: '#5b3c8c' }, { id: 'pink', name: '분홍', color: '#b03a6a' }, { id: 'red', name: '빨강', color: '#a8332f' }, { id: 'orange', name: '주황', color: '#b85a12' }, { id: 'brown', name: '갈색', color: '#6b4a2f' }, { id: 'charcoal', name: '차콜', color: '#3a4350' }];
  var appliedThemeId = '';

  function findTheme(id) {
    for (var i = 0; i < CLASS_THEMES.length; i++) {
      if (CLASS_THEMES[i].id === id) return CLASS_THEMES[i];
    }
    return CLASS_THEMES[0];
  }

  function applyClassTheme() {
    var theme = findTheme(state && state.settings ? state.settings.themeColor : '');
    if (theme.id === appliedThemeId) return;
    appliedThemeId = theme.id;
    var root = document.documentElement;
    var cls = String(root.className || '').replace(/\s*theme-[a-z]+/g, '');
    root.className = (cls ? cls + ' ' : '') + 'theme-' + theme.id;
    var manifestMeta = document.querySelector('meta[name="theme-color"]');
    if (manifestMeta) manifestMeta.setAttribute('content', theme.id === 'green' ? '#f6f3ec' : theme.color);
  }

  function renderThemeSwatches(selectedId) {
    var html = '';
    for (var i = 0; i < CLASS_THEMES.length; i++) {
      var t = CLASS_THEMES[i];
      html +=
        '<button type="button" class="theme-swatch' + (t.id === selectedId ? ' active' : '') + '" data-theme-id="' + t.id + '">' +
        '<span class="dot" style="background-color:' + t.color + ';"></span>' + t.name + '</button>';
    }
    return html;
  }

  function renderTeacherSettingsPane() {
    var pane = document.getElementById('teacherTabPane');
    if (!pane) return;

    var studentLines = [];
    for (var i = 0; i < state.students.length; i++) {
      var s = state.students[i];
      studentLines.push([s.num, s.id, s.name, s.birthday, s.studentPhone || '', s.parentPhone || ''].join(', '));
    }

    var curSyncStatus = window.KioskDB.getSyncStatus ? window.KioskDB.getSyncStatus() : null;
    var curSyncKey = window.KioskDB.getSyncKey ? window.KioskDB.getSyncKey() : '';

    pane.innerHTML =
      '<h2 class="admin-section-title">⚙️ 학급 명렬표 · 문자 · 보안 설정</h2>' +
      '<p class="admin-section-desc">컴퓨터(PC) 관리자 페이지에서 명렬표·공지·일정·설정을 저장하면 같은 서버에 연결된 교실 아이패드에도 약 4초 내 자동 반영됩니다.</p>' +
      '<div class="admin-form-box" style="margin-bottom:16px; background:#f2f8f5; border:1px solid #cde3d8;">' +
      '<div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">' +
      '<div>' +
      '<div style="font-weight:800; font-size:0.95rem; color:#1d4d3a; margin-bottom:3px;">🔄 PC ↔ 교실 아이패드 실시간 연동 상태</div>' +
      '<div id="syncStatusText" style="font-size:0.86rem; color:#2d5a47; font-weight:700;">' + escapeHtml(getSyncStatusLabel(curSyncStatus)) + '</div>' +
      '</div>' +
      '<button type="button" id="manualSyncNowBtn" class="secondary-action-btn" style="padding:8px 14px; font-size:0.84rem;">🔄 지금 즉시 동기화</button>' +
      '</div>' +
      '<div style="margin-top:10px; padding-top:10px; border-top:1px dashed #c7ded2;">' +
      '<label class="field-label" for="setSyncKeyInput" style="margin-bottom:4px;">동기화 보안 키 (선택 — 서버 환경변수 KIOSK_SYNC_KEY 설정 시에만 입력)</label>' +
      '<input type="password" id="setSyncKeyInput" class="text-control" placeholder="기본값: 비워두면 같은 주소의 PC·아이패드가 바로 연동됩니다" value="' + escapeHtml(curSyncKey) + '" />' +
      '</div>' +
      '</div>' +
      '<div style="display:grid; gap:16px;">' +
      '<div class="field-row">' +
      '<div><label class="field-label">학교명</label><input type="text" id="setSchoolName" class="text-control" value="' + escapeHtml(state.settings.schoolName) + '" /></div>' +
      '<div><label class="field-label">학급명 (상단 표시)</label><input type="text" id="setClassName" class="text-control" value="' + escapeHtml(state.settings.className) + '" /></div>' +
      '</div>' +
      '<div><label class="field-label">🎨 우리 반 테마 색상 (누르면 바로 적용 · 교실 아이패드에도 자동 반영)</label>' +
      '<div id="themeSwatchList" class="theme-swatch-list">' + renderThemeSwatches(findTheme(state.settings.themeColor).id) + '</div></div>' +
      '<div class="field-row">' +
      '<div><label class="field-label">관리자 페이지 비밀번호 (PIN) — 초기값 0000은 반드시 변경하세요</label><input type="text" id="setTeacherPin" class="text-control" value="' + escapeHtml(state.settings.teacherPin) + '" /></div>' +
      '<div><label class="field-label">출석 버튼 작동 방식</label>' +
      '<select id="setCheckinMode" class="text-control">' +
      '<option value="select_student" ' + (state.settings.checkinMode === 'select_student' ? 'selected' : '') + '>학생 이름 터치 후 2초 촬영 (미출석·지각 자동분류 추천)</option>' +
      '<option value="instant_button" ' + (state.settings.checkinMode === 'instant_button' ? 'selected' : '') + '>이름 선택 없이 버튼 누르면 즉시 2초 촬영</option>' +
      '</select></div>' +
      '</div>' +
      '<div class="field-row">' +
      '<div><label class="field-label">학부모 문자 전송 방식</label>' +
      '<select id="setSmsMode" class="text-control">' +
      '<option value="sms_uri" ' + (state.settings.smsMode === 'sms_uri' ? 'selected' : '') + '>아이패드 기본 메시지(SMS) 앱 연동 (무료·아이폰 문자전달)</option>' +
      '<option value="webhook" ' + (state.settings.smsMode === 'webhook' ? 'selected' : '') + '>웹훅 URL 자동 발송 (솔라피·알리고·구글 앱스 스크립트)</option>' +
      '<option value="teacher_queue" ' + (state.settings.smsMode === 'teacher_queue' ? 'selected' : '') + '>담임 확인 후 발송 대기열 저장</option>' +
      '</select></div>' +
      '<div><label class="field-label">자동 문자 웹훅 URL (선택) — 주소 끝에 ?secret=비밀코드 를 붙이세요</label><input type="url" id="setWebhookUrl" class="text-control" placeholder="https://script.google.com/macros/s/.../exec" value="' + escapeHtml(state.settings.smsWebhookUrl || '') + '" /></div>' +
      '</div>' +
      '<div>' +
      (window.KioskDB.getClassInfo && window.KioskDB.getClassInfo()
        ? '<div style="margin-bottom:8px; padding:10px 12px; background:#f5f7fb; border:1px solid #d6deea; border-radius:10px; font-size:0.84rem; color:#33415c; line-height:1.55;">' +
          '📋 이 명렬표는 <b>학년 통합 명단</b>과 같은 데이터입니다. 여기서 고쳐도, ' +
          '<a href="/roster.html" target="_blank" rel="noopener" style="color:#1f6b4e; font-weight:800;">학년 통합 명단 관리</a>에서 고쳐도 서로 자동 반영됩니다. ' +
          '· <a href="/?pick=1" style="color:#1f6b4e; font-weight:800;">다른 반 선택</a></div>'
        : '') +
      '<label class="field-label">학생 명렬표 일괄 편집 — 현재 ' + state.students.length + '명 (한 줄에 한 명: 번호, 학번, 이름, 생일MM-DD, 학생연락처, 학부모연락처)</label>' +
      '<textarea id="setStudentsText" class="textarea-control" style="min-height:280px; font-family:monospace; line-height:1.55;">' + escapeHtml(studentLines.join('\n')) + '</textarea>' +
      '</div>' +
      '<button type="button" id="saveAllSettingsBtn" class="primary-action-btn green">💾 명렬표 및 기본 설정 저장하기 (아이패드 자동 반영)</button>' +
      '</div>';

    var syncBtn = document.getElementById('manualSyncNowBtn');
    if (syncBtn) {
      syncBtn.addEventListener('click', function () {
        if (window.KioskDB.syncNow) {
          window.KioskDB.syncNow();
          showToast('서버와 최신 데이터를 동기화합니다...');
        }
      });
    }

    // 동기화 키는 입력칸에서 벗어나거나 Enter 를 누르면 바로 적용 (아래 '저장' 버튼을 누르지 않아도 됨)
    var keyInputEl = document.getElementById('setSyncKeyInput');
    if (keyInputEl) {
      var applyKey = function () {
        var prev = window.KioskDB.getSyncKey ? window.KioskDB.getSyncKey() : '';
        var next = keyInputEl.value.replace(/[^\x21-\x7e]/g, '');
        if (next === prev) return;
        window.KioskDB.setSyncKey(next);
        showToast(next ? '동기화 키를 저장했어요. 서버와 연결하는 중입니다...' : '동기화 키를 지웠습니다.');
      };
      keyInputEl.addEventListener('change', applyKey);
      keyInputEl.addEventListener('keydown', function (e) {
        if (e.keyCode === 13) {
          applyKey();
          keyInputEl.blur();
        }
      });
    }

    var swatchWrap = document.getElementById('themeSwatchList');
    if (swatchWrap) {
      var swatches = swatchWrap.getElementsByTagName('button');
      for (var sw = 0; sw < swatches.length; sw++) {
        swatches[sw].addEventListener('click', function () {
          var tid = this.getAttribute('data-theme-id');
          state.settings.themeColor = tid;
          window.KioskDB.saveState(state);
          applyClassTheme();
          var all = swatchWrap.getElementsByTagName('button');
          for (var x = 0; x < all.length; x++) {
            all[x].className = all[x].getAttribute('data-theme-id') === tid ? 'theme-swatch active' : 'theme-swatch';
          }
          showToast('테마 색상을 ' + findTheme(tid).name + '(으)로 바꿨어요! 교실 아이패드에도 자동 반영됩니다.');
        });
      }
    }

    var saveBtn = document.getElementById('saveAllSettingsBtn');
    if (saveBtn) {
      saveBtn.addEventListener('click', saveTeacherSettingsFromForm);
    }
  }

  function saveTeacherSettingsFromForm() {
    var syncKeyInput = document.getElementById('setSyncKeyInput');
    if (syncKeyInput && window.KioskDB.setSyncKey) {
      var prevKey = window.KioskDB.getSyncKey ? window.KioskDB.getSyncKey() : '';
      var nextKey = syncKeyInput.value.trim();
      if (nextKey !== prevKey) {
        window.KioskDB.setSyncKey(nextKey);
      }
    }

    state.settings.schoolName = document.getElementById('setSchoolName').value.trim() || '우리학교';
    state.settings.className = document.getElementById('setClassName').value.trim() || '우리 반';
    state.settings.teacherPin = document.getElementById('setTeacherPin').value.trim() || '0000';
    state.settings.checkinMode = document.getElementById('setCheckinMode').value;
    state.settings.smsMode = document.getElementById('setSmsMode').value;
    state.settings.smsWebhookUrl = document.getElementById('setWebhookUrl').value.trim();

    var stuRaw = document.getElementById('setStudentsText').value.split('\n');
    var parsedStudents = [];
    for (var i = 0; i < stuRaw.length; i++) {
      var line = stuRaw[i].trim();
      if (!line) continue;
      var cols = line.split(',');
      if (cols.length >= 3) {
        var hasBothPhones = cols.length >= 6;
        parsedStudents.push({
          num: parseInt(cols[0].trim(), 10) || (parsedStudents.length + 1),
          id: cols[1].trim(),
          name: cols[2].trim(),
          birthday: cols[3] ? cols[3].trim() : '01-01',
          studentPhone: hasBothPhones ? cols[4].trim() : '',
          parentPhone: hasBothPhones ? cols[5].trim() : (cols[4] ? cols[4].trim() : '')
        });
      }
    }
    if (parsedStudents.length > 0) {
      state.students = parsedStudents;
    }

    window.KioskDB.saveState(state);
    refreshAllMainWidgets();
    renderTeacherSettingsPane();
    showToast('학급 설정과 명렬표(' + state.students.length + '명)가 저장되었습니다! 교실 아이패드에도 자동 반영됩니다.');
  }

  function applyNeisMealRow(row, todayKey, isFallback, silentAuto) {
    var dishRaw = row.DDISH_NM || '';
    var dishes = dishRaw.split(/<br\s*\/?>/i);
    var cleanItems = [];
    for (var i = 0; i < dishes.length; i++) {
      var dName = dishes[i].replace(/\([0-9.]+\)/g, '').replace(/\s+/g, ' ').trim();
      if (dName) cleanItems.push({ name: dName, special: false });
    }
    var ymdStr = String(row.MLSV_YMD || '');
    state.meal.items = cleanItems;
    state.meal.mealDateYmd = ymdStr;
    state.meal.kcal = (isFallback ? '최근 등교일 · ' : '') + (row.MMEAL_SC_NM || '중식') + (row.CAL_INFO ? ' (' + row.CAL_INFO + ')' : '');
    state.meal.originNote =
      '나이스(NEIS) ' + (state.settings.schoolName || '') +
      (ymdStr.length === 8 ? ' · ' + ymdStr.slice(0, 4) + '.' + ymdStr.slice(4, 6) + '.' + ymdStr.slice(6, 8) : '');
    state.meal.syncedDateKey = todayKey;
    window.KioskDB.saveState(state);
    renderMeal();
    if (!silentAuto && activeTeacherTab === 'meal') {
      renderAdminMealPane();
    }
    if (!silentAuto) {
      showToast(
        isFallback
          ? '오늘은 급식이 없어 가장 최근 등교일(' + ymdStr.slice(4, 6) + '/' + ymdStr.slice(6, 8) + ') 나이스 급식을 불러왔습니다!'
          : '나이스 오늘의 급식 메뉴를 불러왔습니다!'
      );
    }
  }

  function pickLunchRow(rows) {
    if (!rows || !rows.length) return null;
    for (var i = 0; i < rows.length; i++) {
      if (String(rows[i].MMEAL_SC_CODE || '') === '2' || rows[i].MMEAL_SC_NM === '중식') {
        return rows[i];
      }
    }
    return rows[0];
  }

  function formatYmd(dt) {
    return dt.getFullYear() + pad2(dt.getMonth() + 1) + pad2(dt.getDate());
  }

  function fetchNeisFallbackMeal(office, school, apiKey, todayKey, silentAuto) {
    var now = new Date();
    var fromDt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 35);
    var toDt = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7);
    var url =
      'https://open.neis.go.kr/hub/mealServiceDietInfo?Type=json&pIndex=1&pSize=60' +
      '&ATPT_OFCDC_SC_CODE=' + encodeURIComponent(office) +
      '&SD_SCHUL_CODE=' + encodeURIComponent(school) +
      '&MMEAL_SC_CODE=2' +
      '&MLSV_FROM_YMD=' + formatYmd(fromDt) +
      '&MLSV_TO_YMD=' + formatYmd(toDt) +
      (apiKey ? '&KEY=' + encodeURIComponent(apiKey) : '');

    try {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.onreadystatechange = function () {
        if (xhr.readyState !== 4) return;
        if (xhr.status === 200) {
          try {
            var data = JSON.parse(xhr.responseText);
            var rows = data.mealServiceDietInfo && data.mealServiceDietInfo[1] && data.mealServiceDietInfo[1].row;
            if (rows && rows.length > 0) {
              var todayYmd = formatYmd(now);
              var chosen = rows[rows.length - 1];
              for (var i = rows.length - 1; i >= 0; i--) {
                if (String(rows[i].MLSV_YMD || '') <= todayYmd) {
                  chosen = rows[i];
                  break;
                }
              }
              applyNeisMealRow(chosen, todayKey, true, silentAuto);
              return;
            }
          } catch (e) {}
        }
        if (!silentAuto) showToast('오늘 날짜의 나이스 급식 정보가 없습니다 (주말·공휴일·방학 확인).');
      };
      xhr.send();
    } catch (err) {
      if (!silentAuto) showToast('네트워크 연결을 확인해 주세요.');
    }
  }

  function fetchNeisTodayMeal(silentAuto) {
    var office = state.settings.neisOfficeCode || '';
    var school = state.settings.neisSchoolCode || '';
    var apiKey = state.settings.neisApiKey || '';

    if (!office || !school) {
      if (!silentAuto) showToast('먼저 [학교 검색]으로 우리 학교를 선택해 주세요!');
      return;
    }

    var now = new Date();
    var todayKey = window.KioskDB.getDateKey(now);
    var ymd = formatYmd(now);
    var url =
      'https://open.neis.go.kr/hub/mealServiceDietInfo?Type=json&pIndex=1&pSize=5' +
      '&ATPT_OFCDC_SC_CODE=' + encodeURIComponent(office) +
      '&SD_SCHUL_CODE=' + encodeURIComponent(school) +
      '&MLSV_YMD=' + ymd +
      (apiKey ? '&KEY=' + encodeURIComponent(apiKey) : '');

    try {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.onreadystatechange = function () {
        if (xhr.readyState === 4) {
          if (xhr.status === 200) {
            try {
              var data = JSON.parse(xhr.responseText);
              var rows = data.mealServiceDietInfo && data.mealServiceDietInfo[1] && data.mealServiceDietInfo[1].row;
              if (rows && rows.length > 0) {
                applyNeisMealRow(pickLunchRow(rows), todayKey, false, silentAuto);
              } else {
                fetchNeisFallbackMeal(office, school, apiKey, todayKey, silentAuto);
              }
            } catch (e) {
              if (!silentAuto) showToast('급식 응답 파싱 중 오류가 발생했습니다.');
            }
          } else if (!silentAuto) {
            showToast('나이스 서버 연결에 실패했습니다.');
          }
        }
      };
      xhr.send();
    } catch (err) {
      if (!silentAuto) showToast('네트워크 연결을 확인해 주세요.');
    }
  }

  function checkDailyAutoMealSync() {
    if (state.settings.neisAutoDailySync && state.settings.neisSchoolCode) {
      var todayKey = window.KioskDB.getDateKey(new Date());
      if (state.meal.syncedDateKey !== todayKey) {
        fetchNeisTodayMeal(true);
      }
    }
  }

  /* ========================================================================
     초기화 및 이벤트 바인딩
     ======================================================================== */
  function refreshAllMainWidgets() {
    updateClockAndHeader();
    renderNotices();
    renderBirthdays();
    renderSchedules();
    renderTimetable();
    renderMeal();
    renderMainDoodleWall();
  }

  /* ========================================================================
     기기 간 동기화 (PC 관리자 페이지 ↔ 교실 아이패드)
     ======================================================================== */
  function isAdminFormBeingEdited(adminView) {
    var active = document.activeElement;
    if (active && adminView.contains(active) && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) {
      return true;
    }
    // 저장하지 않은 입력값이 남아 있으면 화면을 다시 그리지 않음 (입력 내용 보호)
    var fields = adminView.querySelectorAll('input, textarea, select');
    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      if (f.type === 'checkbox' || f.type === 'radio') {
        if (f.checked !== f.defaultChecked) return true;
      } else if (f.tagName === 'SELECT') {
        for (var o = 0; o < f.options.length; o++) {
          if (f.options[o].selected !== f.options[o].defaultSelected) return true;
        }
      } else if (f.type !== 'password' && f.value !== f.defaultValue) {
        return true;
      }
    }
    return false;
  }

  function handleRemoteStateUpdate() {
    refreshAllMainWidgets();

    // 학생용 모달이 열려 있을 때(카메라 촬영 진행 중이 아닌 선택 화면일 때만) 최신 명단·방명록 즉시 반영
    var checkinModal = document.getElementById('checkinModal');
    if (
      checkinModal &&
      checkinModal.className.indexOf('open') !== -1 &&
      !document.getElementById('checkinVideo') &&
      !document.getElementById('confirmCheckinPhotoBtn') &&
      !document.getElementById('finishCheckinNowBtn') &&
      !document.getElementById('deleteExistingCheckinBtn')
    ) {
      renderCheckinStudentGrid();
    }

    var doodleModal = document.getElementById('doodleModal');
    if (
      doodleModal &&
      doodleModal.className.indexOf('open') !== -1 &&
      document.activeElement !== document.getElementById('modalDoodleInput')
    ) {
      renderFullDoodleModalList();
    }

    var adminView = document.getElementById('adminPageView');
    var adminOpen = adminView && adminView.style.display !== 'none';
    if (!adminOpen || !teacherAuthenticated) return;
    if (isAdminFormBeingEdited(adminView)) {
      showToast('🔄 다른 기기에서 바뀐 내용이 있습니다. 작성 중인 내용을 저장하면 함께 반영됩니다.');
      return;
    }
    renderAdminPageContent();
    showToast('🔄 다른 기기(PC·아이패드)에서 변경된 내용이 반영되었습니다.');
  }

  function getSyncStatusLabel(st) {
    if (!st) return '';
    var icon = st.state === 'ok' ? '🟢' : st.state === 'need_key' ? '🔑' : st.state === 'idle' ? '⏳' : '🟠';
    return icon + ' ' + st.message + (st.state === 'ok' && st.lastSyncedAt ? ' · ' + st.lastSyncedAt : '');
  }

  function updateSyncStatusUi(st) {
    var label = getSyncStatusLabel(st);
    var statusEl = document.getElementById('syncStatusText');
    if (statusEl) statusEl.textContent = label;

    var bar = document.querySelector('#adminPageView .admin-top-bar');
    if (bar) {
      var badge = document.getElementById('adminSyncBadge');
      if (!badge) {
        badge = document.createElement('span');
        badge.id = 'adminSyncBadge';
        badge.style.cssText = 'font-size:0.78rem; font-weight:700; color:#d7dee8; margin-left:auto; margin-right:12px; white-space:nowrap;';
        bar.insertBefore(badge, bar.lastElementChild);
      }
      badge.textContent = st && st.state === 'ok' ? '🟢 PC·아이패드 동기화 중' : label;
    }

    // 학생용 화면 상단 학급 배지 옆 작은 연결 표시 (초록: 연결됨 / 주황: 연결 대기 / 빨강: 키 필요)
    var classBadgeEl = document.getElementById('classBadgeText');
    if (classBadgeEl && classBadgeEl.parentNode) {
      var dot = document.getElementById('kioskSyncDot');
      if (!dot) {
        dot = document.createElement('span');
        dot.id = 'kioskSyncDot';
        dot.style.cssText = 'display:inline-block; width:10px; height:10px; border-radius:50%; margin:0 10px 0 -8px; vertical-align:middle;';
        classBadgeEl.parentNode.insertBefore(dot, classBadgeEl.nextSibling);
      }
      var stName = st ? st.state : 'idle';
      dot.style.backgroundColor = stName === 'ok' ? '#3da17a' : stName === 'need_key' ? '#d64545' : stName === 'idle' ? '#c9c2b3' : '#e3a33b';
      dot.title = label;
    }

    renderSyncKeyBanner(st && st.state === 'need_key');
  }

  // 동기화 키가 없는(또는 틀린) 기기: 관리자 PIN 없이도 화면 위에서 바로 키를 입력해 연결
  function renderSyncKeyBanner(show) {
    var banner = document.getElementById('syncKeyBanner');
    if (!show) {
      if (banner) banner.parentNode.removeChild(banner);
      return;
    }
    if (banner) return;
    banner = document.createElement('div');
    banner.id = 'syncKeyBanner';
    banner.style.cssText =
      'position:fixed; left:12px; right:12px; bottom:12px; z-index:9999; background:#2b1f1f; color:#fff; border-radius:14px; ' +
      'padding:14px 16px; box-shadow:0 10px 30px rgba(0,0,0,0.35); font-size:0.9rem; line-height:1.5;';
    banner.innerHTML =
      '<div style="font-weight:800; margin-bottom:4px;">🔑 이 기기는 아직 서버와 연결되지 않았습니다</div>' +
      '<div style="opacity:0.85; margin-bottom:10px;">지금 보이는 명단·설정·비밀번호는 이 기기 안의 임시 값입니다. 담임 선생님이 우리 반 동기화 키(총관리자에게 받은 반 키)를 입력하면 다른 기기(PC·아이패드)와 같은 데이터로 바로 연결됩니다.</div>' +
      '<div style="display:flex; gap:8px; flex-wrap:wrap;">' +
      '<input type="password" id="syncKeyBannerInput" placeholder="동기화 키 입력" autocomplete="off" style="flex:1; min-width:180px; height:42px; border-radius:10px; border:0; padding:0 12px; font-size:1rem; color:#1d2533;" />' +
      '<button type="button" id="syncKeyBannerBtn" style="height:42px; padding:0 18px; border:0; border-radius:10px; background:#e3a33b; color:#1d2533; font-weight:800; font-size:0.95rem;">연결하기</button>' +
      '</div>';
    document.body.appendChild(banner);
    var submit = function () {
      var v = document.getElementById('syncKeyBannerInput').value.trim();
      if (!v) return;
      window.KioskDB.setSyncKey(v);
      showToast('동기화 키를 확인하는 중입니다...');
    };
    document.getElementById('syncKeyBannerBtn').addEventListener('click', submit);
    document.getElementById('syncKeyBannerInput').addEventListener('keydown', function (e) {
      if (e.keyCode === 13) submit();
    });
  }

  function initSimulatorBar() {
    var simBtns = document.querySelectorAll('[data-sim-mode]');
    for (var i = 0; i < simBtns.length; i++) {
      simBtns[i].addEventListener('click', function () {
        var mode = this.getAttribute('data-sim-mode');
        document.body.className = mode === 'portrait' ? 'sim-portrait' : mode === 'landscape' ? 'sim-landscape' : '';
        for (var j = 0; j < simBtns.length; j++) {
          simBtns[j].className = simBtns[j] === this ? 'sim-btn active' : 'sim-btn';
        }
      });
    }
    var hideSimBtn = document.getElementById('hideSimBarBtn');
    if (hideSimBtn) {
      hideSimBtn.addEventListener('click', function () {
        var bar = document.getElementById('deviceSimBar');
        if (bar) bar.style.display = 'none';
        document.body.className = '';
      });
    }
  }

  var lastAutoSyncAttemptAt = 0;
  function runThrottledAutoSync(force) {
    // 실패해도 매초 재시도하지 않도록 10분 간격으로만 자동 갱신 시도
    var nowMs = new Date().getTime();
    if (!force && nowMs - lastAutoSyncAttemptAt < 10 * 60 * 1000) return;
    lastAutoSyncAttemptAt = nowMs;
    checkDailyAutoMealSync();
    checkDailyAutoTimetableSync();
  }

  function init() {
    if (window.KioskDB.onRemoteUpdate) {
      window.KioskDB.onRemoteUpdate(handleRemoteStateUpdate);
    }
    if (window.KioskDB.onSyncStatus) {
      window.KioskDB.onSyncStatus(updateSyncStatusUi);
    }

    refreshAllMainWidgets();
    initSimulatorBar();
    runThrottledAutoSync(true);

    if (window.FORCE_ADMIN_PAGE || window.location.hash === '#admin') {
      openAdminPage();
    }

    // 1초 단위 시계 및 자정 경과 시 급식·시간표 자동 갱신
    var lastDateKeySeen = window.KioskDB.getDateKey(new Date());
    setInterval(function () {
      updateClockAndHeader();
      var nowKey = window.KioskDB.getDateKey(new Date());
      if (nowKey !== lastDateKeySeen) {
        lastDateKeySeen = nowKey;
        runThrottledAutoSync(true);
      } else {
        runThrottledAutoSync(false);
      }
    }, 1000);

    // 시간표 요일 탭 전환
    var dayTabs = document.querySelectorAll('#timetableDayTabs .day-tab-btn');
    for (var i = 0; i < dayTabs.length; i++) {
      dayTabs[i].addEventListener('click', function () {
        selectedTimetableDay = parseInt(this.getAttribute('data-day'), 10);
        renderTimetable();
      });
    }

    // 핵심 버튼 연결
    var btnCheckin = document.getElementById('openCheckinBtn');
    if (btnCheckin) btnCheckin.addEventListener('click', openCheckinFlow);

    var btnLeave = document.getElementById('openLeaveBtn');
    if (btnLeave) btnLeave.addEventListener('click', openLeaveModal);

    var btnAdmin = document.getElementById('openAdminPageBtn');
    if (btnAdmin) btnAdmin.addEventListener('click', openAdminPage);

    var btnBackKiosk = document.getElementById('backToKioskBtn');
    if (btnBackKiosk) btnBackKiosk.addEventListener('click', closeAdminPage);

    var btnCloseCheckin = document.getElementById('closeCheckinModalBtn');
    if (btnCloseCheckin) btnCloseCheckin.addEventListener('click', closeCheckinModal);

    var btnCloseLeave = document.getElementById('closeLeaveModalBtn');
    if (btnCloseLeave) btnCloseLeave.addEventListener('click', closeLeaveModal);

    // 익명 낙서장 빠른 등록 폼
    var quickDoodleForm = document.getElementById('quickDoodleForm');
    if (quickDoodleForm) {
      quickDoodleForm.addEventListener('submit', function (e) {
        e.preventDefault();
        var input = document.getElementById('quickDoodleInput');
        var mood = document.getElementById('quickDoodleMood');
        if (input && addDoodleEntry(input.value, mood ? mood.value : '💬 한마디')) {
          input.value = '';
        }
      });
    }

    var openFullDoodleBtn = document.getElementById('openFullDoodleBtn');
    if (openFullDoodleBtn) {
      openFullDoodleBtn.addEventListener('click', openFullDoodleModal);
    }

    var closeDoodleModalBtn = document.getElementById('closeDoodleModalBtn');
    if (closeDoodleModalBtn) {
      closeDoodleModalBtn.addEventListener('click', function () {
        var m = document.getElementById('doodleModal');
        if (m) m.className = 'modal-backdrop';
      });
    }

    var modalDoodleForm = document.getElementById('modalDoodleForm');
    if (modalDoodleForm) {
      modalDoodleForm.addEventListener('submit', function (e) {
        e.preventDefault();
        var input = document.getElementById('modalDoodleInput');
        var mood = document.getElementById('modalDoodleMood');
        if (input && addDoodleEntry(input.value, mood ? mood.value : '💬 한마디')) {
          input.value = '';
        }
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window, document);

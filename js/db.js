/* ==========================================================================
   구형 iPad Safari 호환 데이터 저장소 (IndexedDB + localStorage 폴백)
   - ES5 문법 준수 (iOS 12 ~ iPadOS 17+ 완벽 작동)
   - 출석 촬영 사진은 IndexedDB에 담임 전용으로 분리 저장
   ========================================================================== */
(function (window) {
  'use strict';

  /* ------------------------------------------------------------------------
     학년 공용 서버: 접속 주소 맨 앞의 반 ID(예: /1-4/)로 어느 반 키오스크인지 결정
     - 같은 아이패드·PC에서 여러 반을 열어도 섞이지 않도록 저장 키를 반별로 분리
     - 반 ID 없이 쓰던 이전 버전(1개 반 전용) 데이터는 해당 반을 처음 열 때 자동으로 옮겨옴
     ------------------------------------------------------------------------ */
  var CLASS_ID = (function () {
    try {
      var m = /^\/([1-9])-([1-9][0-9]?)\//.exec(String(window.location.pathname || ''));
      return m ? m[1] + '-' + m[2] : '';
    } catch (e) {
      return '';
    }
  })();
  var CLASS_INFO = CLASS_ID
    ? { id: CLASS_ID, grade: CLASS_ID.split('-')[0], classNum: CLASS_ID.split('-')[1], name: CLASS_ID.split('-')[0] + '학년 ' + CLASS_ID.split('-')[1] + '반' }
    : null;
  var API_BASE = CLASS_ID ? '/' + CLASS_ID + '/api/' : '/api/';
  var KEY_SUFFIX = CLASS_ID ? '::' + CLASS_ID : '';
  var LEGACY_STORAGE_KEY = 'homeroom_kiosk_state_v1';
  var LEGACY_SYNC_BASE_KEY = 'homeroom_kiosk_sync_base_v1';
  var LEGACY_MOVED_KEY = 'homeroom_kiosk_legacy_moved_to';
  var LEGACY_TARGET_KEY = 'homeroom_kiosk_legacy_target';
  var LAST_CLASS_KEY = 'homeroom_kiosk_last_class';

  var STORAGE_KEY = LEGACY_STORAGE_KEY + KEY_SUFFIX;
  var IDB_NAME = 'homeroom_kiosk_photos_db';
  var IDB_STORE = 'attendance_photos';
  var memoryPhotoFallback = {};

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function getDateKey(dateObj) {
    var d = dateObj || new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function addDays(baseDate, days) {
    var d = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate());
    d.setDate(d.getDate() + days);
    return d;
  }

  function formatMonthDay(dateObj) {
    return pad2(dateObj.getMonth() + 1) + '-' + pad2(dateObj.getDate());
  }

  function createSamplePhotoSvgDataUrl(name, timeText, orderNum, bgHex) {
    var svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="260" viewBox="0 0 360 260">' +
      '<rect width="360" height="260" fill="' + bgHex + '"/>' +
      '<circle cx="180" cy="98" r="42" fill="rgba(255,255,255,0.24)"/>' +
      '<path d="M112 214c10-38 38-58 68-58s58 20 68 58" fill="rgba(255,255,255,0.24)"/>' +
      '<rect x="14" y="14" width="110" height="28" rx="8" fill="rgba(0,0,0,0.45)"/>' +
      '<text x="24" y="33" fill="#ffffff" font-family="sans-serif" font-size="13" font-weight="bold">#' + orderNum + '번째 출석</text>' +
      '<rect x="0" y="212" width="360" height="48" fill="rgba(0,0,0,0.52)"/>' +
      '<text x="16" y="241" fill="#ffffff" font-family="sans-serif" font-size="14" font-weight="bold">' +
      name + ' · 버튼시각 ' + timeText +
      '</text>' +
      '</svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  function buildInitialState() {
    var now = new Date();
    var todayKey = getDateKey(now);

    // 예시 명렬표 (가상 학생 · 가상 번호) — 실제 명단은 관리자 페이지 또는 roster.html에서 붙여넣으세요
    var students = [
      { id: '10101', num: 1, name: '학생1', birthday: formatMonthDay(now), studentPhone: '010-0000-0101', parentPhone: '010-0000-0201' },
      { id: '10102', num: 2, name: '학생2', birthday: formatMonthDay(addDays(now, 3)), studentPhone: '010-0000-0102', parentPhone: '010-0000-0202' },
      { id: '10103', num: 3, name: '학생3', birthday: formatMonthDay(addDays(now, 8)), studentPhone: '010-0000-0103', parentPhone: '010-0000-0203' },
      { id: '10104', num: 4, name: '학생4', birthday: '04-09', studentPhone: '010-0000-0104', parentPhone: '010-0000-0204' },
      { id: '10105', num: 5, name: '학생5', birthday: '05-10', studentPhone: '010-0000-0105', parentPhone: '010-0000-0205' },
      { id: '10106', num: 6, name: '학생6', birthday: '06-11', studentPhone: '010-0000-0106', parentPhone: '010-0000-0206' },
      { id: '10107', num: 7, name: '학생7', birthday: '07-12', studentPhone: '010-0000-0107', parentPhone: '010-0000-0207' },
      { id: '10108', num: 8, name: '학생8', birthday: '08-13', studentPhone: '010-0000-0108', parentPhone: '010-0000-0208' },
      { id: '10109', num: 9, name: '학생9', birthday: '09-14', studentPhone: '010-0000-0109', parentPhone: '010-0000-0209' },
      { id: '10110', num: 10, name: '학생10', birthday: '10-15', studentPhone: '010-0000-0110', parentPhone: '010-0000-0210' },
      { id: '10111', num: 11, name: '학생11', birthday: '11-16', studentPhone: '010-0000-0111', parentPhone: '010-0000-0211' },
      { id: '10112', num: 12, name: '학생12', birthday: '12-17', studentPhone: '010-0000-0112', parentPhone: '010-0000-0212' },
      { id: '10113', num: 13, name: '학생13', birthday: '01-18', studentPhone: '010-0000-0113', parentPhone: '010-0000-0213' },
      { id: '10114', num: 14, name: '학생14', birthday: '02-19', studentPhone: '010-0000-0114', parentPhone: '010-0000-0214' },
      { id: '10115', num: 15, name: '학생15', birthday: '03-20', studentPhone: '010-0000-0115', parentPhone: '010-0000-0215' },
      { id: '10116', num: 16, name: '학생16', birthday: '04-21', studentPhone: '010-0000-0116', parentPhone: '010-0000-0216' },
      { id: '10117', num: 17, name: '학생17', birthday: '05-22', studentPhone: '010-0000-0117', parentPhone: '010-0000-0217' },
      { id: '10118', num: 18, name: '학생18', birthday: '06-23', studentPhone: '010-0000-0118', parentPhone: '010-0000-0218' },
      { id: '10119', num: 19, name: '학생19', birthday: '07-24', studentPhone: '010-0000-0119', parentPhone: '010-0000-0219' },
      { id: '10120', num: 20, name: '학생20', birthday: '08-05', studentPhone: '010-0000-0120', parentPhone: '010-0000-0220' }
    ];

    var schedules = [
      { id: 'ev1', title: '기말고사 시작', date: getDateKey(addDays(now, 6)) },
      { id: 'ev2', title: '학급 단합대회 · 영화관람', date: getDateKey(addDays(now, 13)) },
      { id: 'ev3', title: '학생부 세특 마감', date: getDateKey(addDays(now, 18)) },
      { id: 'ev4', title: '방학식', date: getDateKey(addDays(now, 25)) }
    ];

    // 예시 주간 시간표 (나이스·컴시간 연동 시 매일 아침 자동 갱신)
    var timetable = {
      1: [
        { subj: '통과d', room: '' },
        { subj: '국어', room: '' },
        { subj: '한사a', room: '' },
        { subj: '수학', room: '' },
        { subj: '미술', room: '' },
        { subj: '미술', room: '' },
        { subj: '영어a', room: '' }
      ],
      2: [
        { subj: '수학', room: '' },
        { subj: '통사a', room: '' },
        { subj: '미술', room: '' },
        { subj: '한사a', room: '' },
        { subj: '체육', room: '' },
        { subj: '영어a', room: '' },
        { subj: '-', room: '' }
      ],
      3: [
        { subj: '한사b', room: '' },
        { subj: '통사c', room: '' },
        { subj: '체육', room: '' },
        { subj: '통과c', room: '' },
        { subj: '수학', room: '' },
        { subj: '국어', room: '' },
        { subj: '-', room: '' }
      ],
      4: [
        { subj: '수학', room: '' },
        { subj: '영어a', room: '' },
        { subj: '통사b', room: '' },
        { subj: '통과a', room: '' },
        { subj: '과탐', room: '' },
        { subj: '국어', room: '' },
        { subj: '-', room: '' }
      ],
      5: [
        { subj: '진로1', room: '' },
        { subj: '통사d', room: '' },
        { subj: '영어b', room: '' },
        { subj: '국어', room: '' },
        { subj: '통과b', room: '' },
        { subj: '-', room: '' },
        { subj: '-', room: '' }
      ]
    };

    var meal = {
      title: '중식 메뉴',
      kcal: '845 kcal',
      originNote: '쌀·배추·돼지고기(국내산)',
      items: [
        { name: '차조현미밥', special: false },
        { name: '얼큰순두부찌개', special: false },
        { name: '치즈돈까스 & 수제소스 ★', special: true },
        { name: '쫄면야채무침', special: false },
        { name: '배추김치', special: false },
        { name: '샤인머스캣 푸딩 ★', special: true }
      ]
    };

    var sampleAttendance = [
      {
        recordId: 'demo_1',
        dateKey: todayKey,
        order: 1,
        studentId: '10101',
        studentNum: 1,
        studentName: '학생1',
        pressedTime: '07:54:12',
        photoId: 'photo_demo_1',
        isSample: true
      },
      {
        recordId: 'demo_2',
        dateKey: todayKey,
        order: 2,
        studentId: '10103',
        studentNum: 3,
        studentName: '학생3',
        pressedTime: '08:03:45',
        photoId: 'photo_demo_2',
        isSample: true
      },
      {
        recordId: 'demo_3',
        dateKey: todayKey,
        order: 3,
        studentId: '10105',
        studentNum: 5,
        studentName: '학생5',
        pressedTime: '08:08:08',
        photoId: 'photo_demo_3',
        isSample: true
      },
      {
        recordId: 'demo_4',
        dateKey: todayKey,
        order: 4,
        studentId: '10108',
        studentNum: 8,
        studentName: '학생8',
        pressedTime: '08:12:52',
        photoId: 'photo_demo_4',
        isSample: true
      },
      {
        recordId: 'demo_5',
        dateKey: todayKey,
        order: 5,
        studentId: '10102',
        studentNum: 2,
        studentName: '학생2',
        pressedTime: '08:16:19',
        photoId: 'photo_demo_5',
        isSample: true
      },
      {
        recordId: 'demo_6',
        dateKey: todayKey,
        order: 6,
        studentId: '10110',
        studentNum: 10,
        studentName: '학생10',
        pressedTime: '08:22:40',
        photoId: 'photo_demo_6',
        isSample: true
      }
    ];

    memoryPhotoFallback['photo_demo_1'] = createSamplePhotoSvgDataUrl('1번 학생1', '07:54:12', 1, '#2b6b54');
    memoryPhotoFallback['photo_demo_2'] = createSamplePhotoSvgDataUrl('3번 학생3', '08:03:45', 2, '#35597a');
    memoryPhotoFallback['photo_demo_3'] = createSamplePhotoSvgDataUrl('5번 학생5', '08:08:08', 3, '#5c4d7d');
    memoryPhotoFallback['photo_demo_4'] = createSamplePhotoSvgDataUrl('8번 학생8', '08:12:52', 4, '#2f686b');
    memoryPhotoFallback['photo_demo_5'] = createSamplePhotoSvgDataUrl('2번 학생2', '08:16:19', 5, '#8c5327');
    memoryPhotoFallback['photo_demo_6'] = createSamplePhotoSvgDataUrl('10번 학생10', '08:22:40', 6, '#873d3d');

    var doodles = [
      {
        id: 'd1',
        nickname: '배고픈 수달',
        tone: 'yellow',
        mood: '🍱 급식기대',
        text: '오늘 점심 치즈돈까스 실화냐!! 오전 수업 버틴다 🔥',
        createdAt: '07:58',
        likes: 5
      },
      {
        id: 'd2',
        nickname: '졸린 붕어빵',
        tone: 'mint',
        mood: '🎂 축하해요',
        text: '친구야 생일 진심으로 축하해!! 오늘 행복한 하루 보내 🎉',
        createdAt: '08:06',
        likes: 8
      },
      {
        id: 'd3',
        nickname: '익명 다람쥐',
        tone: 'sky',
        mood: '💪 시험응원',
        text: '기말고사 얼마 안 남았는데 우리 반 다들 감기 조심하고 화이팅하자!',
        createdAt: '08:15',
        likes: 4
      }
    ];

    var notices = [
      {
        id: 'nt_1',
        important: true,
        text: '내일 3교시 체육 수행평가 실시 — 체육복 꼭 챙겨오세요!',
        active: true,
        createdAt: formatMonthDay(now).replace('-', '/')
      },
      {
        id: 'nt_2',
        important: false,
        text: '가정통신문(학부모 상담주간 신청서) 금요일 종례 전까지 제출 바랍니다.',
        active: true,
        createdAt: formatMonthDay(now).replace('-', '/')
      }
    ];

    if (CLASS_INFO) {
      // 학년 공용 모드: 반마다 빈 학급으로 시작 (명렬표는 학년 통합 명단에서 자동으로 채워짐)
      students = [];
      sampleAttendance = [];
      doodles = [];
      schedules = [];
      notices = [
        {
          id: 'nt_1',
          important: false,
          text: CLASS_INFO.name + ' 학급 키오스크입니다. 공지사항은 관리자 페이지에서 수정하세요.',
          active: true,
          createdAt: formatMonthDay(now).replace('-', '/')
        }
      ];
      timetable = {};
      for (var td = 1; td <= 5; td++) {
        timetable[td] = [];
        for (var tp = 0; tp < 7; tp++) timetable[td].push({ subj: '-', room: '' });
      }
    }

    return {
      settings: {
        configVersion: 5,
        schoolName: '',
        className: CLASS_INFO ? CLASS_INFO.name : '1학년 1반',
        teacherPin: '0000',
        lateCutoffTime: '08:10',
        checkinMode: 'select_student', // 'select_student' 또는 'instant_button'
        smsMode: 'sms_uri', // 'sms_uri' | 'webhook' | 'teacher_queue'
        smsWebhookUrl: '',
        smsTemplate: '[{school} {class} 출결안내] {name}({id}) 학생이 {date} {time} 사유({reason})로 [{type}]을 신청하였습니다. 확인 부탁드립니다. - 담임교사 드림',
        // 나이스(NEIS) — 관리자 페이지에서 학교 검색으로 설정
        neisApiKey: '',
        neisOfficeCode: '',
        neisSchoolCode: '',
        neisSchoolKind: '고등학교',
        neisGrade: CLASS_INFO ? CLASS_INFO.grade : '1',
        neisClassNum: CLASS_INFO ? CLASS_INFO.classNum : '1',
        neisAutoDailySync: true,
        // 컴시간알리미 — 관리자 페이지에서 학교 검색으로 설정
        comciganProxyUrl: '', // 비우면 같은 서버의 /api/comcigan 사용
        comciganSchoolCode: '',
        comciganSchoolName: '',
        comciganAutoSync: true,
        themeColor: 'green' // 반별 테마 색상 (관리자 페이지 설정에서 변경)
      },
      notices: notices,
      students: students,
      schedules: schedules,
      timetable: timetable,
      meal: meal,
      attendance: sampleAttendance,
      leaveRequests: [],
      doodles: doodles
    };
  }

  function openPhotoDb(callback) {
    if (!window.indexedDB) {
      callback(null);
      return;
    }
    try {
      var req = window.indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = function (e) {
        var db = e.target.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'photoId' });
        }
      };
      req.onsuccess = function (e) {
        callback(e.target.result);
      };
      req.onerror = function () {
        callback(null);
      };
    } catch (err) {
      callback(null);
    }
  }

  /* ========================================================================
     기기 간 동기화 엔진 (PC 관리자 페이지 ↔ 교실 아이패드)
     - 서버(/api/state)에 학급 데이터 1벌을 두고, 각 기기는 4초마다 변경 여부를 확인합니다.
     - 두 기기가 동시에 고쳐도 덮어쓰지 않도록 3-way 병합합니다.
       · 출석/조퇴/공지/일정/낙서장: 항목(ID) 단위 병합
       · 학급 설정: 설정 항목 단위 병합
       · 명렬표/시간표/급식: 마지막으로 고친 기기 기준
     - 서버 데이터가 초기화되어도(무료 호스팅 재시작 등) 기기에 남은 사본으로 자동 복구됩니다.
     ======================================================================== */
  var SYNC_BASE_KEY = LEGACY_SYNC_BASE_KEY + KEY_SUFFIX;
  var SYNC_KEY_STORAGE = 'homeroom_kiosk_sync_key';
  var SYNC_POLL_MS = 4000;
  var SYNC_ID_KEYS = {
    attendance: 'recordId',
    leaveRequests: 'reqId',
    doodles: 'id',
    notices: 'id',
    schedules: 'id'
  };
  var SYNC_PREPEND_KEYS = { leaveRequests: true, doodles: true, notices: true };

  var liveState = null;
  var syncBase = null; // { epoch, rev, state }
  var syncInFlight = false;
  var syncAgain = false;
  var syncPushTimer = null;
  var syncPollTimer = null;
  var syncStarted = false;
  var remoteUpdateListeners = [];
  var syncStatusListeners = [];
  var syncStatus = { state: 'idle', message: '동기화 준비 중', lastSyncedAt: '', rev: 0 };

  function cloneJson(obj) {
    return obj === undefined ? undefined : JSON.parse(JSON.stringify(obj));
  }

  function stableStringify(value) {
    if (value === null || typeof value !== 'object') {
      return JSON.stringify(value === undefined ? null : value);
    }
    if (Object.prototype.toString.call(value) === '[object Array]') {
      var parts = [];
      for (var i = 0; i < value.length; i++) parts.push(stableStringify(value[i]));
      return '[' + parts.join(',') + ']';
    }
    var keys = [];
    for (var k in value) {
      if (value.hasOwnProperty(k) && value[k] !== undefined) keys.push(k);
    }
    keys.sort();
    var out = [];
    for (var j = 0; j < keys.length; j++) {
      out.push(JSON.stringify(keys[j]) + ':' + stableStringify(value[keys[j]]));
    }
    return '{' + out.join(',') + '}';
  }

  function sameValue(a, b) {
    return stableStringify(a) === stableStringify(b);
  }

  function unionKeys(a, b, c) {
    var seen = {};
    var keys = [];
    var objs = [a || {}, b || {}, c || {}];
    for (var i = 0; i < objs.length; i++) {
      for (var k in objs[i]) {
        if (objs[i].hasOwnProperty(k) && !seen[k]) {
          seen[k] = true;
          keys.push(k);
        }
      }
    }
    return keys;
  }

  function indexById(arr, idKey) {
    var map = {};
    if (!arr) return map;
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] && arr[i][idKey] !== undefined) map[arr[i][idKey]] = arr[i];
    }
    return map;
  }

  function mergeIdArray(baseArr, localArr, remoteArr, idKey, prepend) {
    baseArr = baseArr || [];
    localArr = localArr || [];
    remoteArr = remoteArr || [];
    var baseMap = indexById(baseArr, idKey);
    var localMap = indexById(localArr, idKey);
    var remoteMap = indexById(remoteArr, idKey);
    var result = [];
    var i;
    for (i = 0; i < remoteArr.length; i++) {
      var r = remoteArr[i];
      var id = r ? r[idKey] : undefined;
      var inBase = baseMap.hasOwnProperty(id);
      var inLocal = localMap.hasOwnProperty(id);
      if (inBase && !inLocal) continue; // 이 기기에서 삭제함
      if (inBase && inLocal && !sameValue(localMap[id], baseMap[id])) {
        result.push(localMap[id]); // 이 기기에서 수정함
      } else {
        result.push(r);
      }
    }
    var added = [];
    for (i = 0; i < localArr.length; i++) {
      var l = localArr[i];
      var lid = l ? l[idKey] : undefined;
      if (!baseMap.hasOwnProperty(lid) && !remoteMap.hasOwnProperty(lid)) added.push(l);
    }
    return prepend ? added.concat(result) : result.concat(added);
  }

  function normalizeAttendanceOrders(attArr) {
    if (!attArr || !attArr.length) return attArr || [];
    var byDate = {};
    var i;
    for (i = 0; i < attArr.length; i++) {
      var rec = attArr[i];
      if (!rec) continue;
      var dk = String(rec.dateKey || '');
      if (!byDate[dk]) byDate[dk] = [];
      byDate[dk].push(rec);
    }
    for (var dateKey in byDate) {
      if (!byDate.hasOwnProperty(dateKey)) continue;
      var list = byDate[dateKey];
      list.sort(function (a, b) {
        var ta = String(a.pressedTime || '');
        var tb = String(b.pressedTime || '');
        if (ta && tb && ta !== tb) return ta < tb ? -1 : 1;
        return (a.order || 0) - (b.order || 0);
      });
      for (var j = 0; j < list.length; j++) {
        list[j].order = j + 1;
      }
    }
    return attArr;
  }

  function mergeSectionTimestamps(a, b) {
    var out = {};
    var keys = unionKeys(a || {}, b || {}, {});
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var va = (a && typeof a[k] === 'number') ? a[k] : 0;
      var vb = (b && typeof b[k] === 'number') ? b[k] : 0;
      if (va > 0 || vb > 0) out[k] = va >= vb ? va : vb;
    }
    return out;
  }

  // 공통 기준(base)이 있을 때: 양쪽 변경사항을 모두 살리는 3-way 병합
  function mergeStates(base, local, remote) {
    base = base || {};
    local = local || {};
    remote = remote || {};
    var merged = {};
    var keys = unionKeys(base, local, remote);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k === '_sectionUpdatedAt') continue;
      if (SYNC_ID_KEYS[k]) {
        merged[k] = mergeIdArray(base[k], local[k], remote[k], SYNC_ID_KEYS[k], !!SYNC_PREPEND_KEYS[k]);
      } else if (k === 'settings') {
        var bs = base.settings || {};
        var ls = local.settings || {};
        var rs = remote.settings || {};
        var ms = {};
        var sKeys = unionKeys(bs, ls, rs);
        for (var s = 0; s < sKeys.length; s++) {
          var sk = sKeys[s];
          ms[sk] = !sameValue(ls[sk], bs[sk]) ? ls[sk] : rs[sk];
          if (ms[sk] === undefined) delete ms[sk];
        }
        merged.settings = ms;
      } else {
        var localChanged = !sameValue(local[k], base[k]);
        var remoteChanged = !sameValue(remote[k], base[k]);
        if (localChanged && remoteChanged) {
          var lts = (local._sectionUpdatedAt && local._sectionUpdatedAt[k]) || 0;
          var rts = (remote._sectionUpdatedAt && remote._sectionUpdatedAt[k]) || 0;
          merged[k] = lts >= rts ? local[k] : remote[k];
        } else {
          merged[k] = localChanged ? local[k] : remote[k];
        }
        if (merged[k] === undefined) delete merged[k];
      }
    }
    merged._sectionUpdatedAt = mergeSectionTimestamps(local._sectionUpdatedAt, remote._sectionUpdatedAt);
    if (merged.attendance) normalizeAttendanceOrders(merged.attendance);
    return cloneJson(merged);
  }

  // 처음 설치 시 들어 있는 예시 데이터 ID (다른 기기에서 지운 예시가 되살아나지 않도록 병합에서 제외)
  var BUILTIN_SAMPLE_IDS = {
    demo_1: 1, demo_2: 1, demo_3: 1, demo_4: 1, demo_5: 1, demo_6: 1,
    d1: 1, d2: 1, d3: 1, nt_1: 1, nt_2: 1, ev1: 1, ev2: 1, ev3: 1, ev4: 1
  };

  function withoutSamples(arr, idKey) {
    var out = [];
    if (!arr) return out;
    for (var i = 0; i < arr.length; i++) {
      var it = arr[i];
      if (!it || it.isSample || BUILTIN_SAMPLE_IDS.hasOwnProperty(it[idKey])) continue;
      out.push(it);
    }
    return out;
  }

  function hasAnyUserEdits(stateObj) {
    if (!stateObj) return false;
    if (syncBase && syncBase.rev > 0) return true;
    var meta = stateObj._sectionUpdatedAt || {};
    for (var k in meta) {
      if (meta.hasOwnProperty(k) && meta[k] > 0) return true;
    }
    if (withoutSamples(stateObj.attendance, 'recordId').length > 0) return true;
    if (stateObj.leaveRequests && stateObj.leaveRequests.length > 0) return true;
    return false;
  }

  // 공통 기준이 없을 때(처음 연결 · 서버 초기화 후):
  // - 명렬표/설정/시간표/급식은 더 최근에 수정된 기기(_sectionUpdatedAt) 값을 우선 채택하고,
  // - 출석·조퇴 기록 등은 양쪽 기기 내역을 지우지 않고 합칩니다.
  //  - trustRemote: 서버와 한 번도 동기화한 적 없는 기기(새 맥북·새 브라우저 등)는 명렬표·설정·PIN·시간표를
  //    서버 값으로 받고, 이 기기에서 새로 생긴 출석·조퇴·낙서 기록만 더함 (빈 초기값이 서버를 덮어쓰지 않도록)
  function joinStates(local, remote, trustRemote) {
    local = local || {};
    remote = remote || {};
    var merged = cloneJson(remote) || {};
    var lMeta = local._sectionUpdatedAt || {};
    var rMeta = remote._sectionUpdatedAt || {};
    var allKeys = unionKeys(local, remote, {});

    for (var i = 0; i < allKeys.length; i++) {
      var key = allKeys[i];
      if (key === '_sectionUpdatedAt') continue;
      if (SYNC_ID_KEYS[key]) {
        // 더 최근에 전체 비우기 등을 수행한 기기가 명확하면 그 기기 기준 + 신규 항목 병합
        var localClean = withoutSamples(local[key], SYNC_ID_KEYS[key]);
        var remoteClean = (rMeta[key] || 0) > 0 ? (remote[key] || []) : (remote[key] || []);
        if ((lMeta[key] || 0) > (rMeta[key] || 0) && (!local[key] || local[key].length === 0)) {
          merged[key] = withoutSamples(remoteClean, SYNC_ID_KEYS[key]);
        } else {
          merged[key] = mergeIdArray([], localClean, remoteClean, SYNC_ID_KEYS[key], !!SYNC_PREPEND_KEYS[key]);
        }
      } else {
        var lTs = lMeta[key] || 0;
        var rTs = rMeta[key] || 0;
        if (trustRemote && typeof remote[key] !== 'undefined') {
          merged[key] = cloneJson(remote[key]);
        } else if (lTs > rTs && typeof local[key] !== 'undefined') {
          merged[key] = cloneJson(local[key]);
        } else if (typeof remote[key] !== 'undefined') {
          merged[key] = cloneJson(remote[key]);
        } else if (typeof local[key] !== 'undefined') {
          merged[key] = cloneJson(local[key]);
        }
      }
    }

    merged._sectionUpdatedAt = trustRemote ? cloneJson(rMeta) : mergeSectionTimestamps(lMeta, rMeta);
    if (merged.attendance) normalizeAttendanceOrders(merged.attendance);
    return cloneJson(merged);
  }

  var EVER_SYNCED_KEY = 'homeroom_kiosk_ever_synced' + KEY_SUFFIX;
  function hasEverSynced() {
    try {
      return !!window.localStorage.getItem(EVER_SYNCED_KEY);
    } catch (e) {
      return false;
    }
  }

  function loadSyncBase() {
    try {
      var raw = window.localStorage.getItem(SYNC_BASE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && parsed.epoch && parsed.state) return parsed;
      }
    } catch (e) {}
    return null;
  }

  function storeSyncBase(epoch, rev, stateObj) {
    syncBase = { epoch: epoch, rev: rev, state: cloneJson(stateObj) };
    try {
      window.localStorage.setItem(EVER_SYNCED_KEY, '1');
      window.localStorage.setItem(SYNC_BASE_KEY, JSON.stringify(syncBase));
    } catch (e) {}
  }

  // 복사·붙여넣기 때 섞여 들어오는 공백·줄바꿈·보이지 않는 문자 제거 (헤더에 넣을 수 없는 문자가 있으면 요청 자체가 실패함)
  function cleanSyncKey(key) {
    return String(key || '').replace(/[^\x21-\x7e]/g, '');
  }

  function getSyncKey() {
    try {
      return cleanSyncKey(window.localStorage.getItem(SYNC_KEY_STORAGE) || '');
    } catch (e) {
      return '';
    }
  }

  function setSyncStatus(stateName, message) {
    syncStatus.state = stateName;
    syncStatus.message = message;
    if (stateName === 'ok') {
      var d = new Date();
      syncStatus.lastSyncedAt = pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
    }
    syncStatus.rev = syncBase ? syncBase.rev : 0;
    for (var i = 0; i < syncStatusListeners.length; i++) {
      try {
        syncStatusListeners[i](syncStatus);
      } catch (e) {}
    }
  }

  var lastNetError = ''; // 'timeout' | 'network' | 'client'

  // 콜백은 반드시 한 번만 호출 (시간 초과 시 onreadystatechange·ontimeout 이 둘 다 불리는 문제 방지)
  function syncRequest(method, url, body, callback) {
    var finished = false;
    function done(status, data, errKind) {
      if (finished) return;
      finished = true;
      lastNetError = status === 0 ? errKind || 'network' : '';
      try {
        callback(status, data);
      } catch (cbErr) {
        // 병합 중 예외가 나도 동기화 엔진이 멈추지 않도록
        syncInFlight = false;
        setSyncStatus('error', '동기화 처리 오류: ' + (cbErr && cbErr.message ? cbErr.message : cbErr));
      }
    }
    try {
      var xhr = new XMLHttpRequest();
      xhr.open(method, url, true);
      xhr.setRequestHeader('Content-Type', 'application/json');
      var key = getSyncKey();
      if (key) xhr.setRequestHeader('X-Kiosk-Key', key);
      // 무료 서버는 잠들었다 깨어날 때 30~60초 걸리므로 넉넉히 대기
      xhr.timeout = 70000;
      xhr.onreadystatechange = function () {
        if (xhr.readyState !== 4) return;
        if (xhr.status === 0) return; // 시간 초과·네트워크 오류는 아래 핸들러에서 처리
        var data = null;
        try {
          data = JSON.parse(xhr.responseText);
        } catch (e) {}
        done(xhr.status, data);
      };
      xhr.ontimeout = function () {
        done(0, null, 'timeout');
      };
      xhr.onerror = function () {
        done(0, null, 'network');
      };
      xhr.onabort = function () {
        done(0, null, 'network');
      };
      xhr.send(body ? JSON.stringify(body) : null);
    } catch (err) {
      done(0, null, 'client');
    }
  }

  function writeLocalOnly(stateObj) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(stateObj));
    } catch (e) {}
  }

  var lastLocalSnapshot = null;

  function stampChangedSections(stateObj) {
    if (!stateObj || typeof stateObj !== 'object') return;
    if (!lastLocalSnapshot) {
      lastLocalSnapshot = cloneJson(stateObj);
      return;
    }
    var nowTs = Date.now();
    var keys = unionKeys(lastLocalSnapshot, stateObj, {});
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k === '_sectionUpdatedAt') continue;
      if (!sameValue(stateObj[k], lastLocalSnapshot[k])) {
        if (!stateObj._sectionUpdatedAt || typeof stateObj._sectionUpdatedAt !== 'object') {
          stateObj._sectionUpdatedAt = {};
        }
        stateObj._sectionUpdatedAt[k] = nowTs;
      }
    }
    lastLocalSnapshot = cloneJson(stateObj);
  }

  // 서버에 명단만 있던 반(학년 통합 명단에서 미리 등록)과 합칠 때 빠진 기본 항목을 채움
  function fillMissingDefaults(stateObj) {
    if (!stateObj || typeof stateObj !== 'object') return stateObj;
    var fresh = buildInitialState();
    var k;
    delete stateObj._rosterOnly;
    for (k in fresh) {
      if (fresh.hasOwnProperty(k) && typeof stateObj[k] === 'undefined') stateObj[k] = fresh[k];
    }
    if (!stateObj.settings || typeof stateObj.settings !== 'object') stateObj.settings = {};
    for (k in fresh.settings) {
      if (fresh.settings.hasOwnProperty(k) && typeof stateObj.settings[k] === 'undefined') {
        stateObj.settings[k] = fresh.settings[k];
      }
    }
    return stateObj;
  }

  // 화면(app.js)이 들고 있는 state 객체를 그대로 유지한 채 내용만 교체
  function applyIntoLiveState(nextState) {
    if (!liveState) return;
    var k;
    for (k in liveState) {
      if (liveState.hasOwnProperty(k) && !nextState.hasOwnProperty(k)) delete liveState[k];
    }
    for (k in nextState) {
      if (nextState.hasOwnProperty(k)) liveState[k] = nextState[k];
    }
    lastLocalSnapshot = cloneJson(liveState);
    writeLocalOnly(liveState);
    for (var i = 0; i < remoteUpdateListeners.length; i++) {
      try {
        remoteUpdateListeners[i](liveState);
      } catch (e) {}
    }
  }

  function collectPhotoIds(stateObj) {
    var ids = [];
    var cutoff = getDateKey(addDays(new Date(), -45));
    var i;
    var att = (stateObj && stateObj.attendance) || [];
    for (i = 0; i < att.length; i++) {
      if (att[i].photoId && !att[i].isSample && String(att[i].dateKey || '') >= cutoff) ids.push(att[i].photoId);
    }
    var lv = (stateObj && stateObj.leaveRequests) || [];
    for (i = 0; i < lv.length; i++) {
      if (lv[i].passPhotoId && String(lv[i].dateKey || '') >= cutoff) ids.push(lv[i].passPhotoId);
    }
    return ids;
  }

  // 서버가 초기화된 경우, 이 기기에 남아 있는 최근 출석 사진·조퇴증을 서버로 다시 올려 복구
  function restoreMissingPhotosToServer() {
    if (!liveState) return;
    var ids = collectPhotoIds(liveState);
    if (!ids.length) return;
    syncRequest('POST', API_BASE + 'photos/missing', { ids: ids }, function (status, data) {
      if (status !== 200 || !data || !data.missing) return;
      var queue = data.missing.slice(0);
      (function next() {
        if (!queue.length) return;
        var pid = queue.shift();
        readLocalPhoto(pid, function (dataUrl) {
          if (dataUrl) {
            syncRequest('PUT', API_BASE + 'photo/' + encodeURIComponent(pid), { dataUrl: dataUrl }, function () {
              next();
            });
          } else {
            next();
          }
        });
      })();
    });
  }

  function pushState(stateToPush, baseEpoch, baseRev, done) {
    syncRequest('PUT', API_BASE + 'state', { epoch: baseEpoch, baseRev: baseRev, state: stateToPush }, function (status, data) {
      if (status === 200 && data && data.ok) {
        storeSyncBase(data.epoch, data.rev, stateToPush);
        setSyncStatus('ok', '동기화 완료');
        done(true, null);
      } else if (status === 409 && data && data.state) {
        done(false, data); // 다른 기기가 먼저 저장 → 다시 병합
      } else {
        handleSyncFailure(status, data);
        done(false, null);
      }
    });
  }

  function handleSyncFailure(status, data) {
    if (status === 401) {
      setSyncStatus('need_key', '동기화 키가 필요합니다 (관리자 페이지 → 명렬표·문자·보안에서 입력)');
    } else if (status === 404 || status === 405) {
      setSyncStatus('no_server', '동기화 서버가 없는 주소입니다 (이 기기 안에만 저장됨)');
    } else if (status === 0) {
      setSyncStatus(
        'offline',
        lastNetError === 'timeout'
          ? '서버 응답 대기 중 — 무료 서버가 깨어나는 중일 수 있어요 (최대 1분, 이 기기에 임시 저장됨)'
          : lastNetError === 'client'
          ? '이 기기에서 요청을 보내지 못했습니다 — 동기화 키를 다시 입력해 주세요'
          : '네트워크 연결 대기 중 (이 기기에 임시 저장됨)'
      );
    } else {
      setSyncStatus('error', (data && data.error) || '동기화 오류 (' + status + ')');
    }
  }

  function reconcileWithRemote(remote, attempt) {
    if (!liveState) return finishSync();
    var local = cloneJson(liveState);
    var knownBase = syncBase && syncBase.epoch === remote.epoch ? syncBase : null;
    var serverEmpty = !remote.state || !remote.rev;
    var merged;
    var rejoined = false;

    if (serverEmpty) {
      if (!hasAnyUserEdits(local)) {
        // 아직 아무 수정도 없는 새 브라우저면 초기 예시 데이터를 빈 서버에 덮어쓰지 않고 대기
        syncBase = { epoch: remote.epoch, rev: 0, state: cloneJson(local) };
        setSyncStatus('ok', '서버 연결됨');
        return finishSync();
      }
      merged = local; // 기존 학급 데이터가 있는 기기 → 비어 있는 서버를 자동 복구
      rejoined = true;
    } else if (knownBase) {
      merged = mergeStates(knownBase.state, local, remote.state);
    } else {
      merged = joinStates(local, remote.state, !hasEverSynced());
      rejoined = true;
    }

    merged = fillMissingDefaults(merged);
    if (!sameValue(merged, local)) {
      applyIntoLiveState(merged);
    }

    if (!serverEmpty && sameValue(merged, remote.state)) {
      storeSyncBase(remote.epoch, remote.rev, remote.state);
      setSyncStatus('ok', '동기화 완료');
      if (rejoined) restoreMissingPhotosToServer();
      return finishSync();
    }

    pushState(merged, remote.epoch, remote.rev || 0, function (ok, conflictData) {
      if (ok) {
        if (rejoined) restoreMissingPhotosToServer();
        return finishSync();
      }
      if (conflictData && attempt < 3) {
        return reconcileWithRemote(conflictData, attempt + 1);
      }
      finishSync();
    });
  }

  function finishSync() {
    syncInFlight = false;
    if (syncAgain) {
      syncAgain = false;
      runSync();
    }
  }

  var syncStartedAt = 0;
  function runSync() {
    if (!liveState) return;
    if (syncInFlight && Date.now() - syncStartedAt < 150000) {
      syncAgain = true;
      return;
    }
    syncInFlight = true;
    syncStartedAt = Date.now();
    var url = API_BASE + 'state?epoch=' + encodeURIComponent(syncBase ? syncBase.epoch : '') + '&rev=' + (syncBase ? syncBase.rev : -1);
    syncRequest('GET', url, null, function (status, data) {
      if (status !== 200 || !data || !data.ok) {
        handleSyncFailure(status, data);
        return finishSync();
      }
      if (data.changed === false) {
        // 서버는 그대로 → 이 기기에서 바뀐 것만 올리기
        if (syncBase && !sameValue(liveState, syncBase.state)) {
          var snapshot = cloneJson(liveState);
          return pushState(snapshot, syncBase.epoch, syncBase.rev, function (ok, conflictData) {
            if (!ok && conflictData) return reconcileWithRemote(conflictData, 1);
            finishSync();
          });
        }
        setSyncStatus('ok', '동기화 완료');
        return finishSync();
      }
      reconcileWithRemote(data, 1);
    });
  }

  function scheduleSyncPush() {
    if (!syncStarted) return;
    if (syncPushTimer) clearTimeout(syncPushTimer);
    syncPushTimer = setTimeout(function () {
      syncPushTimer = null;
      runSync();
    }, 600);
  }

  function startSyncEngine() {
    if (syncStarted) return;
    if (!window.XMLHttpRequest || String(window.location.protocol).indexOf('http') !== 0) {
      setSyncStatus('no_server', '파일로 직접 연 화면이라 동기화를 사용할 수 없습니다');
      return;
    }
    syncStarted = true;
    syncBase = loadSyncBase();
    runSync();
    syncPollTimer = setInterval(function () {
      if (document.hidden) return;
      runSync();
    }, SYNC_POLL_MS);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) runSync();
    });
    window.addEventListener('focus', function () {
      runSync();
    });
  }

  function readLocalPhoto(photoId, callback) {
    if (memoryPhotoFallback[photoId]) {
      callback(memoryPhotoFallback[photoId]);
      return;
    }
    openPhotoDb(function (db) {
      if (!db) {
        callback(null);
        return;
      }
      try {
        var tx = db.transaction([IDB_STORE], 'readonly');
        var store = tx.objectStore(IDB_STORE);
        var getReq = store.get(photoId);
        getReq.onsuccess = function () {
          var res = getReq.result ? getReq.result.dataUrl : null;
          if (res) memoryPhotoFallback[photoId] = res;
          db.close();
          callback(res);
        };
        getReq.onerror = function () {
          db.close();
          callback(null);
        };
      } catch (err) {
        callback(null);
      }
    });
  }

  function cacheLocalPhoto(photoId, dataUrl) {
    memoryPhotoFallback[photoId] = dataUrl;
    openPhotoDb(function (db) {
      if (!db) return;
      try {
        var tx = db.transaction([IDB_STORE], 'readwrite');
        tx.objectStore(IDB_STORE).put({ photoId: photoId, dataUrl: dataUrl, savedAt: Date.now() });
        tx.oncomplete = function () {
          db.close();
        };
        tx.onerror = function () {
          db.close();
        };
      } catch (err) {}
    });
  }

  // 이전 버전(1개 반 전용) 기기 데이터 → 이 반 저장 공간으로 1회 이동
  function migrateLegacyLocalData() {
    if (!CLASS_ID) return;
    try {
      var ls = window.localStorage;
      ls.setItem(LAST_CLASS_KEY, CLASS_ID);
      if (ls.getItem(STORAGE_KEY) || ls.getItem(LEGACY_MOVED_KEY)) return;
      var legacyRaw = ls.getItem(LEGACY_STORAGE_KEY);
      if (!legacyRaw) return;
      // 반 선택 화면(home.html)이 서버 설정·학급명을 보고 정한 반으로만 이전
      var chosen = ls.getItem(LEGACY_TARGET_KEY) || '';
      if (chosen !== CLASS_ID) return;
      ls.setItem(STORAGE_KEY, legacyRaw);
      var legacyBase = ls.getItem(LEGACY_SYNC_BASE_KEY);
      if (legacyBase) {
        ls.setItem(SYNC_BASE_KEY, legacyBase);
        ls.setItem('homeroom_kiosk_ever_synced' + KEY_SUFFIX, '1');
      }
      ls.setItem(LEGACY_MOVED_KEY, CLASS_ID);
      ls.removeItem(LEGACY_TARGET_KEY);
    } catch (e) {}
  }

  var KioskDB = {
    loadState: function () {
      var loaded = this._loadLocalState();
      liveState = loaded;
      lastLocalSnapshot = cloneJson(loaded);
      // app.js가 동기화 리스너를 등록할 시간을 준 뒤 서버 동기화 시작
      setTimeout(startSyncEngine, 0);
      return loaded;
    },

    _loadLocalState: function () {
      migrateLegacyLocalData();
      try {
        var raw = window.localStorage.getItem(STORAGE_KEY);
        if (raw) {
          var parsed = JSON.parse(raw);
          if (parsed && parsed.settings && parsed.students) {
            if (CLASS_INFO) fillMissingDefaults(parsed);
            if (!parsed.notices) {
              parsed.notices = buildInitialState().notices;
            }
            // 새 버전에서 추가된 설정 항목(컴시간 연동 등)을 기존 저장 데이터에 채워 넣기
            var defaults = buildInitialState().settings;
            for (var key in defaults) {
              if (defaults.hasOwnProperty(key) && typeof parsed.settings[key] === 'undefined') {
                parsed.settings[key] = defaults[key];
              }
            }
            // 기존 저장 데이터가 구버전인 경우 최신 학급 설정·명렬표·시간표(선생님 생략 마스킹 포함) 자동 반영
            if (!parsed.settings.configVersion || parsed.settings.configVersion < 5) {
              var freshState = buildInitialState();
              if (parsed.settings.className === '2학년 3반' || parsed.settings.className === '2학년 1반') {
                parsed.settings.className = '1학년 1반';
              }
              if (!parsed.settings.configVersion || parsed.settings.configVersion < 4) {
                parsed.settings.neisGrade = '1';
                parsed.settings.neisClassNum = '1';
              }
              if (parsed.settings.lateCutoffTime === '08:20') parsed.settings.lateCutoffTime = '08:10';
              if (!parsed.settings.configVersion || parsed.settings.configVersion < 3) {
                parsed.students = freshState.students;
                if (parsed.attendance) {
                  var realOnly = [];
                  for (var ai = 0; ai < parsed.attendance.length; ai++) {
                    if (!parsed.attendance[ai].isSample) realOnly.push(parsed.attendance[ai]);
                  }
                  parsed.attendance = realOnly.length > 0 ? realOnly : freshState.attendance;
                }
              }
              if (!parsed.settings.configVersion || parsed.settings.configVersion < 4) {
                parsed.timetable = freshState.timetable;
                parsed.timetableSyncedDateKey = '';
              } else if (parsed.timetable) {
                // 기존 시간표의 '박수 선생님' 형태를 '박수*'로 자동 변환
                for (var td = 1; td <= 5; td++) {
                  var arr = parsed.timetable[td];
                  if (!arr) continue;
                  for (var tp = 0; tp < arr.length; tp++) {
                    if (arr[tp] && arr[tp].room && /선생님\s*$/.test(arr[tp].room)) {
                      var baseNm = String(arr[tp].room).replace(/\s*선생님\s*$/g, '').trim();
                      arr[tp].room = baseNm ? (baseNm.slice(0, 2) + '*') : '';
                    }
                  }
                }
              }
              parsed.settings.configVersion = 5;
              writeLocalOnly(parsed);
            }
            return parsed;
          }
        }
      } catch (e) {
        // localStorage 접근 불가 시 메모리 기본값 반환
      }
      var initial = buildInitialState();
      writeLocalOnly(initial);
      return initial;
    },

    saveState: function (state) {
      if (liveState && state === liveState) {
        stampChangedSections(state);
      }
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch (e) {
        // 용량 초과 또는 프라이빗 모드 예외 안전 무시
      }
      if (liveState && state === liveState) {
        scheduleSyncPush();
      }
    },

    resetToCleanClassroom: function (state) {
      state.attendance = [];
      state.leaveRequests = [];
      this.saveState(state);
    },

    resetAllFactory: function () {
      var fresh = buildInitialState();
      if (liveState) {
        applyIntoLiveState(fresh);
        stampChangedSections(liveState);
        scheduleSyncPush();
        return liveState;
      }
      writeLocalOnly(fresh);
      return fresh;
    },

    savePhoto: function (photoId, dataUrl, callback) {
      memoryPhotoFallback[photoId] = dataUrl;
      // 다른 기기(교무실 PC 등)에서도 출석 사진·조퇴증을 볼 수 있도록 서버에도 업로드
      if (syncStarted && dataUrl) {
        syncRequest('PUT', API_BASE + 'photo/' + encodeURIComponent(photoId), { dataUrl: dataUrl }, function () {});
      }
      openPhotoDb(function (db) {
        if (!db) {
          if (callback) callback(true);
          return;
        }
        try {
          var tx = db.transaction([IDB_STORE], 'readwrite');
          var store = tx.objectStore(IDB_STORE);
          store.put({ photoId: photoId, dataUrl: dataUrl, savedAt: Date.now() });
          tx.oncomplete = function () {
            db.close();
            if (callback) callback(true);
          };
          tx.onerror = function () {
            db.close();
            if (callback) callback(false);
          };
        } catch (err) {
          if (callback) callback(false);
        }
      });
    },

    getPhoto: function (photoId, callback) {
      readLocalPhoto(photoId, function (localDataUrl) {
        if (localDataUrl || !syncStarted || !photoId) {
          callback(localDataUrl || null);
          return;
        }
        // 이 기기에 없으면 서버에서 불러와 캐시 (아이패드에서 찍은 사진을 PC에서 볼 때)
        syncRequest('GET', API_BASE + 'photo/' + encodeURIComponent(photoId), null, function (status, data) {
          if (status === 200 && data && data.dataUrl) {
            cacheLocalPhoto(photoId, data.dataUrl);
            callback(data.dataUrl);
          } else {
            callback(null);
          }
        });
      });
    },

    deletePhoto: function (photoId, callback) {
      if (!photoId) {
        if (callback) callback(true);
        return;
      }
      if (memoryPhotoFallback.hasOwnProperty(photoId)) {
        delete memoryPhotoFallback[photoId];
      }
      if (syncStarted) {
        syncRequest('DELETE', API_BASE + 'photo/' + encodeURIComponent(photoId), null, function () {});
      }
      openPhotoDb(function (db) {
        if (!db) {
          if (callback) callback(true);
          return;
        }
        try {
          var tx = db.transaction([IDB_STORE], 'readwrite');
          var store = tx.objectStore(IDB_STORE);
          store.delete(photoId);
          tx.oncomplete = function () {
            db.close();
            if (callback) callback(true);
          };
          tx.onerror = function () {
            db.close();
            if (callback) callback(false);
          };
        } catch (err) {
          if (callback) callback(false);
        }
      });
    },

    /* ---------------- 기기 간 동기화 API (app.js에서 사용) ---------------- */
    onRemoteUpdate: function (listener) {
      if (typeof listener === 'function') remoteUpdateListeners.push(listener);
    },

    onSyncStatus: function (listener) {
      if (typeof listener === 'function') {
        syncStatusListeners.push(listener);
        listener(syncStatus);
      }
    },

    getSyncStatus: function () {
      return syncStatus;
    },

    getSyncKey: getSyncKey,

    setSyncKey: function (key) {
      try {
        key = cleanSyncKey(key);
        if (key) {
          window.localStorage.setItem(SYNC_KEY_STORAGE, key);
        } else {
          window.localStorage.removeItem(SYNC_KEY_STORAGE);
        }
      } catch (e) {}
      runSync();
    },

    syncNow: function () {
      runSync();
    },

    getClassInfo: function () {
      return CLASS_INFO;
    },

    getDateKey: getDateKey,
    pad2: pad2,
    createSamplePhotoSvgDataUrl: createSamplePhotoSvgDataUrl
  };

  window.KioskDB = KioskDB;
})(window);

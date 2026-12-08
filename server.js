/**
 * 우리 반 스마트 출결 키오스크 서버 (정적 파일 + 컴시간알리미 프록시 API)
 * ---------------------------------------------------------------------------
 * 실행: node server.js   (기본 포트: process.env.PORT || 8080)
 *
 * 학년 공용 구조 (한 서버 = 한 학년 9개 반):
 *   GET /                         -> 반 선택 화면 (이 기기에서 마지막으로 연 반으로 자동 이동)
 *   GET /roster.html              -> 학년 통합 명단 관리 (모든 반 명렬표를 한 곳에서)
 *   GET /1-4/                     -> 1학년 4반 학생용 키오스크
 *   GET /1-4/admin.html           -> 1학년 4반 담임 관리자 페이지
 *   GET|PUT /1-4/api/state        -> 1학년 4반 기기 간 동기화 데이터
 *   GET|PUT /1-4/api/photo/:id    -> 1학년 4반 출석 사진
 *   GET /api/classes              -> 반 목록 · 사용 현황
 *   GET|PUT /api/roster           -> 학년 통합 명단 읽기/쓰기
 *   GET /api/health               -> 서버 상태 확인
 *   GET /api/comcigan?action=search&q=한국고
 *   GET /api/comcigan?action=timetable&code=12345&grade=2&classNum=3
 *
 * 환경변수: KIOSK_GRADE(기본 1) · KIOSK_CLASS_COUNT(기본 9) 또는 KIOSK_CLASSES="1-1,1-2,..."
 *           KIOSK_SYNC_KEY · KIOSK_ADMIN_KEY · KIOSK_SCHOOL_NAME · KIOSK_LEGACY_CLASS · DATA_DIR
 *
 * CORS 허용 헤더를 포함하므로, 이 서버를 Render / Railway / Cloudflare Tunnel 등
 * 무료 HTTPS 호스팅에 올려두면 아이패드 Safari에서도 컴시간 시간표와 카메라를
 * 함께 안정적으로 사용할 수 있습니다.
 */
'use strict';

var http = require('http');
var fs = require('fs');
var os = require('os');
var crypto = require('crypto');
var path = require('path');
var url = require('url');
var comcigan = require('./server/comcigan');

var PORT = parseInt(process.env.PORT, 10) || 8080;
var ROOT_DIR = __dirname;
var PASS_DIR = path.join(os.tmpdir(), 'homeroom-kiosk-passes');
var MAX_PASS_BODY_BYTES = 2600000; // 약 2.5MB

// ---------------------------------------------------------------------------
// 기기 간 동기화 저장소 (PC 관리자 페이지 ↔ 교실 아이패드 공용 데이터)
//  - DATA_DIR 환경변수로 저장 위치 지정 가능 (Render 유료 Persistent Disk 마운트 경로 등)
//  - 무료 플랜처럼 서버 디스크가 초기화되어도, 각 기기에 남아 있는 사본으로 자동 복구됩니다.
//  - KIOSK_SYNC_KEY 환경변수를 설정하면 해당 키를 아는 기기만 데이터에 접근할 수 있습니다.
// ---------------------------------------------------------------------------
var DATA_DIR = process.env.DATA_DIR || path.join(ROOT_DIR, '.data');
var CLASSES_DIR = path.join(DATA_DIR, 'classes');
var LEGACY_STATE_FILE = path.join(DATA_DIR, 'kiosk-state.json');
var LEGACY_PHOTO_DIR = path.join(DATA_DIR, 'photos');
var SYNC_KEY = String(process.env.KIOSK_SYNC_KEY || '').trim();
// 학년 통합 명단 관리 페이지(roster.html) 전용 키 — 비우면 KIOSK_SYNC_KEY 를 함께 사용
var ADMIN_KEY = String(process.env.KIOSK_ADMIN_KEY || '').trim() || SYNC_KEY;
var SCHOOL_NAME = String(process.env.KIOSK_SCHOOL_NAME || '우리학교').trim();
var MAX_STATE_BODY_BYTES = 6000000; // 약 6MB
var MAX_PHOTO_BODY_BYTES = 3200000; // 약 3MB
var MAX_PHOTO_FILES = 4000; // 반별 최대 사진 수
var MAX_ROSTER_STUDENTS = 60; // 반별 최대 학생 수

try {
  fs.mkdirSync(PASS_DIR, { recursive: true });
} catch (e) {}
try {
  fs.mkdirSync(CLASSES_DIR, { recursive: true });
} catch (e) {}

// ---------------------------------------------------------------------------
// 학급 목록: KIOSK_CLASSES="1-1,1-2,..." 로 직접 지정하거나
//            KIOSK_GRADE(기본 1) + KIOSK_CLASS_COUNT(기본 9) 로 자동 생성
//  - 학급 ID 형식: "학년-반" (예: 1-4) → 접속 주소 https://서버주소/1-4/
// ---------------------------------------------------------------------------
var CLASS_ID_RE = /^([1-9])-([1-9][0-9]?)$/;
var CLASS_LIST = (function buildClassList() {
  var raw = String(process.env.KIOSK_CLASSES || '').trim();
  var ids = [];
  if (raw) {
    raw.split(',').forEach(function (part) {
      var id = part.trim();
      if (CLASS_ID_RE.test(id) && ids.indexOf(id) === -1) ids.push(id);
    });
  }
  if (!ids.length) {
    var grade = parseInt(process.env.KIOSK_GRADE, 10) || 1;
    var count = parseInt(process.env.KIOSK_CLASS_COUNT, 10) || 9;
    for (var c = 1; c <= Math.min(count, 20); c++) ids.push(grade + '-' + c);
  }
  return ids.map(function (id) {
    var m = CLASS_ID_RE.exec(id);
    return { id: id, grade: m[1], classNum: m[2], name: m[1] + '학년 ' + m[2] + '반' };
  });
})();
var CLASS_MAP = {};
CLASS_LIST.forEach(function (c) {
  CLASS_MAP[c.id] = c;
});

function classIdFromName(name) {
  var m = /([1-9])\s*학년\s*([1-9][0-9]?)\s*반/.exec(String(name || ''));
  return m ? m[1] + '-' + m[2] : '';
}

var classStores = {};

function classDir(classId) {
  return path.join(CLASSES_DIR, classId);
}

function getClassStore(classId) {
  if (classStores[classId]) return classStores[classId];
  var store = { epoch: '', rev: 0, updatedAt: '', state: null };
  try {
    var parsed = JSON.parse(fs.readFileSync(path.join(classDir(classId), 'kiosk-state.json'), 'utf8'));
    if (parsed && parsed.epoch && typeof parsed.rev === 'number') store = parsed;
  } catch (e) {}
  if (!store.epoch) store.epoch = crypto.randomBytes(8).toString('hex');
  try {
    fs.mkdirSync(path.join(classDir(classId), 'photos'), { recursive: true });
  } catch (e) {}
  classStores[classId] = store;
  return store;
}

function persistClassStore(classId, skipBackup) {
  var store = classStores[classId];
  if (!store) return;
  try {
    fs.mkdirSync(classDir(classId), { recursive: true });
    var file = path.join(classDir(classId), 'kiosk-state.json');
    fs.writeFileSync(file + '.tmp', JSON.stringify(store));
    fs.renameSync(file + '.tmp', file);
  } catch (e) {
    console.error('[homeroom-kiosk] ' + classId + ' 동기화 데이터 저장 실패:', e && e.message);
  }
  if (!skipBackup) scheduleBackup(classId);
}

function persistAllClassStores() {
  Object.keys(classStores).forEach(function (id) {
    persistClassStore(id, true);
  });
}

/* ---------------------------------------------------------------------------
   영구 백업 (선택): 구글 앱스 스크립트 웹앱 → 구글 드라이브에 반별 데이터 JSON 보관
   - Render 무료 플랜은 재배포·절전(15분 무접속) 후 깨어날 때 서버 디스크가 비워집니다.
   - KIOSK_BACKUP_URL(웹앱 /exec 주소) + KIOSK_BACKUP_SECRET 을 설정하면
     서버가 켜질 때 드라이브에서 데이터를 불러오고, 바뀔 때마다 몇 초 안에 드라이브에 저장합니다.
   - 설정 방법: google-apps-script/kiosk-backup.gs 상단 주석 참고
   --------------------------------------------------------------------------- */
var BACKUP_URL = String(process.env.KIOSK_BACKUP_URL || '').trim();
var BACKUP_SECRET = String(process.env.KIOSK_BACKUP_SECRET || '').trim();
var BACKUP_ENABLED = !!(BACKUP_URL && BACKUP_SECRET && typeof fetch === 'function');
var backupStatus = { enabled: BACKUP_ENABLED, loaded: !BACKUP_ENABLED, lastLoadAt: '', lastSaveAt: '', lastError: '' };
var backupDirty = {};
var backupTimer = null;
var backupInFlight = false;

function scheduleBackup(classId) {
  if (!BACKUP_ENABLED) return;
  backupDirty[classId] = true;
  if (backupTimer) return;
  backupTimer = setTimeout(function () {
    backupTimer = null;
    flushBackup();
  }, 3000);
}

function flushBackup() {
  if (!BACKUP_ENABLED || backupInFlight) return Promise.resolve();
  var ids = Object.keys(backupDirty);
  if (!ids.length) return Promise.resolve();
  var payload = {};
  ids.forEach(function (id) {
    if (classStores[id] && classStores[id].state) payload[id] = classStores[id];
  });
  backupDirty = {};
  backupInFlight = true;
  return fetch(BACKUP_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ secret: BACKUP_SECRET, action: 'save', classes: payload }),
    redirect: 'follow'
  })
    .then(function (r) {
      return r.json();
    })
    .then(function (data) {
      if (!data || !data.ok) throw new Error((data && data.error) || '응답 오류');
      backupStatus.lastSaveAt = new Date().toISOString();
      backupStatus.lastError = '';
    })
    .catch(function (err) {
      backupStatus.lastError = '저장 실패: ' + (err && err.message);
      console.error('[homeroom-kiosk] 드라이브 백업 저장 실패:', err && err.message);
      ids.forEach(function (id) {
        backupDirty[id] = true;
      });
      if (!backupTimer) {
        backupTimer = setTimeout(function () {
          backupTimer = null;
          flushBackup();
        }, 30000);
      }
    })
    .then(function () {
      backupInFlight = false;
    });
}

var backupReady = (function loadBackup() {
  if (!BACKUP_ENABLED) return Promise.resolve();
  var controller = typeof AbortController === 'function' ? new AbortController() : null;
  var timer = setTimeout(function () {
    if (controller) controller.abort();
  }, 25000);
  var sep = BACKUP_URL.indexOf('?') === -1 ? '?' : '&';
  return fetch(BACKUP_URL + sep + 'action=load&secret=' + encodeURIComponent(BACKUP_SECRET), {
    redirect: 'follow',
    signal: controller ? controller.signal : undefined
  })
    .then(function (r) {
      return r.json();
    })
    .then(function (data) {
      if (!data || !data.ok) throw new Error((data && data.error) || '응답 오류');
      var restored = [];
      var classes = data.classes || {};
      Object.keys(classes).forEach(function (id) {
        if (!CLASS_MAP[id]) return;
        var remote = classes[id];
        if (!remote || !remote.epoch || typeof remote.rev !== 'number' || !remote.state) return;
        var local = getClassStore(id);
        var useRemote = !local.state || (local.epoch === remote.epoch && remote.rev > local.rev);
        if (useRemote) {
          classStores[id] = remote;
          persistClassStore(id, true);
          restored.push(id);
        }
      });
      backupStatus.lastLoadAt = new Date().toISOString();
      backupStatus.lastError = '';
      console.log('[homeroom-kiosk] 드라이브 백업에서 불러옴: ' + (restored.join(', ') || '(변경 없음)'));
    })
    .catch(function (err) {
      backupStatus.lastError = '불러오기 실패: ' + (err && err.message);
      console.error('[homeroom-kiosk] 드라이브 백업 불러오기 실패:', err && err.message);
    })
    .then(function () {
      clearTimeout(timer);
      backupStatus.loaded = true;
    });
})();

// 백업을 불러오기 전에는 반 데이터 API 응답을 잠시 대기 (빈 서버에 오래된 기기 데이터가 먼저 올라가지 않도록)
function whenBackupReady(fn) {
  if (backupStatus.loaded) return fn();
  backupReady.then(fn);
}

// 1개 반 전용이던 이전 버전 데이터(.data/kiosk-state.json, .data/photos)를 해당 반으로 이동
// 대상 반: KIOSK_LEGACY_CLASS 환경변수 → 없으면 저장된 학급명(예: "1학년 4반")에서 자동 추출
var LEGACY_CLASS_ID = String(process.env.KIOSK_LEGACY_CLASS || '').trim();
(function migrateLegacySingleClassData() {
  var legacy = null;
  try {
    legacy = JSON.parse(fs.readFileSync(LEGACY_STATE_FILE, 'utf8'));
  } catch (e) {}
  if (!legacy || !legacy.state) return;
  var target = CLASS_MAP[LEGACY_CLASS_ID] ? LEGACY_CLASS_ID : classIdFromName(legacy.state.settings && legacy.state.settings.className);
  if (!CLASS_MAP[target]) {
    console.warn('[homeroom-kiosk] 이전 버전 데이터의 반을 알 수 없어 이동하지 않았습니다. KIOSK_LEGACY_CLASS=1-4 처럼 지정하세요.');
    return;
  }
  LEGACY_CLASS_ID = target;
  var store = getClassStore(target);
  if (store.state) return;
  classStores[target] = legacy;
  persistClassStore(target);
  try {
    var photos = fs.readdirSync(LEGACY_PHOTO_DIR);
    photos.forEach(function (name) {
      try {
        fs.renameSync(path.join(LEGACY_PHOTO_DIR, name), path.join(classDir(target), 'photos', name));
      } catch (e) {}
    });
  } catch (e) {}
  try {
    fs.renameSync(LEGACY_STATE_FILE, LEGACY_STATE_FILE + '.migrated');
  } catch (e) {}
  console.log('[homeroom-kiosk] 이전 1개 반 데이터를 ' + target + ' 반으로 옮겼습니다.');
})();

var MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8'
};

var ALLOWED_ORIGIN = String(process.env.ALLOWED_ORIGIN || '').trim();

// 보안 헤더 + CORS 정책 (state/photo/pass 는 동일 출처만, comcigan/health 만 전체 허용)
function applySecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'self'; object-src 'none'; base-uri 'self'");
}

function setCorsHeaders(res) {
  var origin = res.corsOpen ? '*' : ALLOWED_ORIGIN;
  if (!origin) return;
  res.setHeader('Access-Control-Allow-Origin', origin);
  if (origin !== '*') res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Kiosk-Key, X-Kiosk-Admin-Key');
}

function sendJson(res, statusCode, payload) {
  setCorsHeaders(res);
  var body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function pruneOldPassFiles() {
  fs.readdir(PASS_DIR, function (err, files) {
    if (err || !files || files.length <= 300) return;
    var items = [];
    var pending = files.length;
    files.forEach(function (name) {
      var fp = path.join(PASS_DIR, name);
      fs.stat(fp, function (stErr, stat) {
        pending -= 1;
        if (!stErr && stat && stat.isFile()) {
          items.push({ path: fp, mtime: stat.mtimeMs || 0 });
        }
        if (pending === 0 && items.length > 300) {
          items.sort(function (a, b) {
            return a.mtime - b.mtime;
          });
          var removeCount = items.length - 300;
          for (var i = 0; i < removeCount; i++) {
            fs.unlink(items[i].path, function () {});
          }
        }
      });
    });
  });
}

// 조퇴증 이미지(학생 이름·사유 포함)는 7일 후 자동 삭제
var PASS_TTL_MS = 7 * 24 * 3600 * 1000;
function purgeExpiredPassFiles() {
  fs.readdir(PASS_DIR, function (err, files) {
    if (err || !files) return;
    var now = Date.now();
    files.forEach(function (name) {
      var fp = path.join(PASS_DIR, name);
      fs.stat(fp, function (stErr, stat) {
        if (!stErr && stat && stat.isFile() && now - stat.mtimeMs > PASS_TTL_MS) {
          fs.unlink(fp, function () {});
        }
      });
    });
  });
}
purgeExpiredPassFiles();
setInterval(purgeExpiredPassFiles, 3600 * 1000).unref();

// 컴시간 프록시 남용 방지 (IP당 분당 30회)
var rateBucket = {};
function clientIp(req) {
  var xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xf || (req.socket && req.socket.remoteAddress) || 'unknown';
}
function isRateLimited(req, limit) {
  var ip = clientIp(req);
  var minute = Math.floor(Date.now() / 60000);
  var b = rateBucket[ip];
  if (!b || b.minute !== minute) b = rateBucket[ip] = { minute: minute, count: 0 };
  b.count += 1;
  return b.count > limit;
}
setInterval(function () {
  rateBucket = {};
}, 10 * 60000).unref();

function handlePassPost(req, res) {
  var chunks = [];
  var total = 0;
  var aborted = false;

  req.on('data', function (chunk) {
    if (aborted) return;
    total += chunk.length;
    if (total > MAX_PASS_BODY_BYTES) {
      aborted = true;
      sendJson(res, 413, { ok: false, error: '이미지 용량이 너무 큽니다.' });
      try {
        req.destroy();
      } catch (e) {}
      return;
    }
    chunks.push(chunk);
  });

  req.on('end', function () {
    if (aborted) return;
    try {
      var raw = Buffer.concat(chunks).toString('utf8');
      var parsed = JSON.parse(raw || '{}');
      var dataUrl = String(parsed.imageDataUrl || '');
      var prefix = 'data:image/png;base64,';
      if (dataUrl.indexOf(prefix) !== 0) {
        sendJson(res, 400, { ok: false, error: '유효한 PNG 데이터 URL이 아닙니다.' });
        return;
      }
      var buf = Buffer.from(dataUrl.slice(prefix.length), 'base64');
      if (
        !buf ||
        buf.length < 24 ||
        buf.length > 2100000 ||
        buf[0] !== 0x89 ||
        buf[1] !== 0x50 ||
        buf[2] !== 0x4e ||
        buf[3] !== 0x47
      ) {
        sendJson(res, 400, { ok: false, error: '유효한 PNG 파일 형식이 아닙니다.' });
        return;
      }

      var token = crypto.randomBytes(12).toString('hex');
      var outPath = path.join(PASS_DIR, token + '.png');
      fs.mkdir(PASS_DIR, { recursive: true }, function () {
        fs.writeFile(outPath, buf, function (writeErr) {
          if (writeErr) {
            sendJson(res, 500, { ok: false, error: '조퇴증 이미지 저장 실패' });
            return;
          }
          pruneOldPassFiles();
          sendJson(res, 200, {
            ok: true,
            token: token,
            urlPath: '/api/pass/' + token + '.png'
          });
        });
      });
    } catch (e) {
      sendJson(res, 400, { ok: false, error: '요청 본문 파싱 실패' });
    }
  });

  req.on('error', function () {
    if (!aborted) {
      aborted = true;
      sendJson(res, 500, { ok: false, error: '네트워크 수신 오류' });
    }
  });
}

function handlePassGet(pathname, res) {
  var match = /^\/api\/pass\/([a-f0-9]{16,40})\.png$/.exec(pathname);
  if (!match) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }
  var filePath = path.join(PASS_DIR, match[1] + '.png');
  fs.stat(filePath, function (err, stat) {
    if (err || !stat || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Pass Image Not Found');
      return;
    }
    setCorsHeaders(res);
    res.writeHead(200, {
      'Content-Type': 'image/png',
      'Content-Length': stat.size,
      'Content-Disposition': 'inline; filename="leave-pass.png"',
      'Cache-Control': 'private, max-age=3600',
      'X-Robots-Tag': 'noindex, nofollow'
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

/* ---------------------------------------------------------------------------
   기기 간 동기화 API
   --------------------------------------------------------------------------- */
function safeKeyEqual(given, expected) {
  var a = Buffer.from(String(given || ''));
  var b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// 반별 동기화 키: 전체 키(KIOSK_SYNC_KEY)에서 반마다 다른 키를 만들어, 그 반 기기는 자기 반 데이터만 열 수 있게 함
//  - 전체 키는 모든 반에 통하고(총관리자 기기용), 반 키는 roster.html(총관리자)에서 확인해 담임에게 전달
function classSyncKey(classId) {
  if (!SYNC_KEY) return '';
  return crypto.createHmac('sha256', SYNC_KEY).update('class:' + classId).digest('hex').slice(0, 20);
}

// 키 무차별 대입 방지: 같은 IP에서 10분 동안 '서로 다른' 틀린 키가 20개를 넘으면 잠시 차단
//  - 학교는 여러 기기가 같은 IP를 쓰므로, 같은 틀린 키로 계속 재시도하는 기기 때문에 학교 전체가 막히지 않게 함
var authFailBucket = {};
function authBlocked(req) {
  var b = authFailBucket[clientIp(req)];
  return !!(b && b.count >= 20 && Date.now() - b.since < 10 * 60000);
}
function noteAuthFail(req, given) {
  var ip = clientIp(req);
  var b = authFailBucket[ip];
  if (!b || Date.now() - b.since > 10 * 60000) b = authFailBucket[ip] = { since: Date.now(), count: 0, seen: {} };
  var tag = crypto.createHash('sha256').update(String(given || '')).digest('hex').slice(0, 16);
  if (b.seen[tag]) return;
  b.seen[tag] = true;
  b.count += 1;
}
setInterval(function () {
  authFailBucket = {};
}, 30 * 60000).unref();

function isSyncAuthorized(req, classId) {
  if (!SYNC_KEY) return true;
  if (authBlocked(req)) return false;
  var given = req.headers['x-kiosk-key'];
  var ok = safeKeyEqual(given, SYNC_KEY) || (!!classId && safeKeyEqual(given, classSyncKey(classId)));
  if (!ok) noteAuthFail(req, given);
  return ok;
}

function isAdminAuthorized(req) {
  if (!ADMIN_KEY) return true;
  if (authBlocked(req)) return false;
  var givenAdmin = req.headers['x-kiosk-admin-key'];
  var ok = safeKeyEqual(givenAdmin, ADMIN_KEY);
  if (!ok) noteAuthFail(req, givenAdmin);
  return ok;
}

function sendAuthError(req, res, message) {
  if (authBlocked(req)) {
    sendJson(res, 429, { ok: false, error: '키 오류가 너무 많습니다. 10분 뒤 다시 시도하세요.' });
  } else {
    sendJson(res, 401, { ok: false, error: message, needKey: true });
  }
}

function readJsonBody(req, res, maxBytes, callback) {
  var chunks = [];
  var total = 0;
  var aborted = false;
  req.on('data', function (chunk) {
    if (aborted) return;
    total += chunk.length;
    if (total > maxBytes) {
      aborted = true;
      sendJson(res, 413, { ok: false, error: '요청 데이터가 너무 큽니다.' });
      try {
        req.destroy();
      } catch (e) {}
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', function () {
    if (aborted) return;
    var parsed;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    } catch (e) {
      sendJson(res, 400, { ok: false, error: '요청 본문 파싱 실패' });
      return;
    }
    callback(parsed || {});
  });
  req.on('error', function () {
    if (!aborted) {
      aborted = true;
      sendJson(res, 500, { ok: false, error: '네트워크 수신 오류' });
    }
  });
}

function buildStatePayload(store) {
  return {
    ok: true,
    changed: true,
    epoch: store.epoch,
    rev: store.rev,
    updatedAt: store.updatedAt,
    state: store.state
  };
}

function handleStateApi(req, res, query, classId) {
  if (!isSyncAuthorized(req, classId)) {
    sendAuthError(req, res, '동기화 키가 올바르지 않습니다.');
    return;
  }
  var store = getClassStore(classId);

  if (req.method === 'GET') {
    var knownRev = parseInt(query.rev, 10);
    if (String(query.epoch || '') === store.epoch && knownRev === store.rev) {
      sendJson(res, 200, { ok: true, changed: false, epoch: store.epoch, rev: store.rev });
      return;
    }
    sendJson(res, 200, buildStatePayload(store));
    return;
  }

  if (req.method === 'PUT' || req.method === 'POST') {
    readJsonBody(req, res, MAX_STATE_BODY_BYTES, function (body) {
      var st = body.state;
      if (!st || typeof st !== 'object' || !st.settings || !Array.isArray(st.students)) {
        sendJson(res, 400, { ok: false, error: '유효한 학급 데이터가 아닙니다.' });
        return;
      }
      var isEmptyServer = store.rev === 0 || !store.state;
      var sameEpoch = String(body.epoch || '') === store.epoch;
      var baseRev = parseInt(body.baseRev, 10);
      if (!isEmptyServer && (!sameEpoch || baseRev !== store.rev)) {
        // 다른 기기가 먼저 저장함 → 최신 데이터를 돌려주고 클라이언트에서 병합 후 재시도
        var conflict = buildStatePayload(store);
        conflict.ok = false;
        conflict.conflict = true;
        sendJson(res, 409, conflict);
        return;
      }
      store.state = st;
      store.rev = (store.rev || 0) + 1;
      store.updatedAt = new Date().toISOString();
      persistClassStore(classId);
      sendJson(res, 200, { ok: true, epoch: store.epoch, rev: store.rev, updatedAt: store.updatedAt });
    });
    return;
  }

  sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
}

/* ---------------------------------------------------------------------------
   학년 통합 명단 API (roster.html)
   - 각 반 명렬표는 그 반 학급 데이터(students)에 들어 있고, 이 API는 9개 반을 한 번에 읽고 씁니다.
   - 아직 아무도 열지 않은(미사용) 반도 명단만 미리 넣어 둘 수 있습니다.
   --------------------------------------------------------------------------- */
function cleanText(v, maxLen) {
  return String(v === undefined || v === null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, maxLen);
}

function sanitizeStudents(list, cls) {
  if (!Array.isArray(list)) return null;
  var out = [];
  for (var i = 0; i < list.length && out.length < MAX_ROSTER_STUDENTS; i++) {
    var s = list[i] || {};
    var name = cleanText(s.name, 30);
    if (!name) continue;
    var num = parseInt(s.num, 10) || out.length + 1;
    var id = cleanText(s.id, 12) || cls.grade + ('0' + cls.classNum).slice(-2) + ('0' + num).slice(-2);
    var bday = cleanText(s.birthday, 5);
    out.push({
      id: id,
      num: num,
      name: name,
      birthday: /^\d{2}-\d{2}$/.test(bday) ? bday : '',
      studentPhone: cleanText(s.studentPhone, 20),
      parentPhone: cleanText(s.parentPhone, 20)
    });
  }
  out.sort(function (a, b) {
    return a.num - b.num;
  });
  return out;
}

function classSummary(cls) {
  var store = getClassStore(cls.id);
  var st = store.state;
  var meta = (st && st._sectionUpdatedAt) || {};
  var inUse = !!(st && !st._rosterOnly);
  return {
    id: cls.id,
    grade: cls.grade,
    classNum: cls.classNum,
    name: cls.name,
    displayName: (st && st.settings && st.settings.className) || cls.name,
    inUse: inUse,
    studentCount: st && Array.isArray(st.students) ? st.students.length : 0,
    rosterUpdatedAt: meta.students || 0,
    updatedAt: store.updatedAt || ''
  };
}

function handleClassesApi(req, res) {
  sendJson(res, 200, {
    ok: true,
    schoolName: SCHOOL_NAME,
    legacyClassId: LEGACY_CLASS_ID,
    classes: CLASS_LIST.map(classSummary)
  });
}

function handleRosterApi(req, res) {
  if (!isAdminAuthorized(req)) {
    sendAuthError(req, res, '관리 키가 올바르지 않습니다.');
    return;
  }
  if (req.method === 'GET') {
    sendJson(res, 200, {
      ok: true,
      schoolName: SCHOOL_NAME,
      classes: CLASS_LIST.map(function (cls) {
        var sum = classSummary(cls);
        var st = getClassStore(cls.id).state;
        sum.students = st && Array.isArray(st.students) ? st.students : [];
        sum.teacherPin = st && st.settings && st.settings.teacherPin ? String(st.settings.teacherPin) : st ? '0000' : '';
        sum.classKey = classSyncKey(cls.id);
        return sum;
      })
    });
    return;
  }
  if (req.method === 'PUT' || req.method === 'POST') {
    readJsonBody(req, res, 2000000, function (body) {
      var incoming = body.classes || {};
      var pins = body.pins || {};
      var changed = [];
      var nowTs = Date.now();
      // 총관리자: 반별 담임 관리자 페이지 비밀번호(PIN) 확인·초기화
      for (var pinClass in pins) {
        if (!pins.hasOwnProperty(pinClass) || !CLASS_MAP[pinClass]) continue;
        var pin = cleanText(pins[pinClass], 8);
        if (!/^[0-9A-Za-z]{4,8}$/.test(pin)) continue;
        var pStore = getClassStore(pinClass);
        if (!pStore.state) {
          var pc = CLASS_MAP[pinClass];
          pStore.state = {
            _rosterOnly: true,
            settings: { className: pc.name, neisGrade: pc.grade, neisClassNum: pc.classNum },
            students: [],
            _sectionUpdatedAt: {}
          };
        }
        if (!pStore.state.settings) pStore.state.settings = {};
        if (pStore.state.settings.teacherPin === pin) continue;
        pStore.state.settings.teacherPin = pin;
        pStore.rev = (pStore.rev || 0) + 1;
        pStore.updatedAt = new Date().toISOString();
        persistClassStore(pinClass);
        if (changed.indexOf(pinClass) === -1) changed.push(pinClass);
      }
      for (var classId in incoming) {
        if (!incoming.hasOwnProperty(classId) || !CLASS_MAP[classId]) continue;
        var cls = CLASS_MAP[classId];
        var list = sanitizeStudents(incoming[classId], cls);
        if (!list) continue;
        var store = getClassStore(classId);
        if (!store.state) {
          // 아직 키오스크를 열지 않은 반: 명단만 담긴 최소 데이터 (처음 접속 시 기본 설정과 자동 합쳐짐)
          store.state = {
            _rosterOnly: true,
            settings: { className: cls.name, neisGrade: cls.grade, neisClassNum: cls.classNum },
            students: list,
            _sectionUpdatedAt: { students: nowTs }
          };
        } else {
          if (JSON.stringify(store.state.students || []) === JSON.stringify(list)) continue;
          store.state.students = list;
          if (!store.state._sectionUpdatedAt || typeof store.state._sectionUpdatedAt !== 'object') {
            store.state._sectionUpdatedAt = {};
          }
          store.state._sectionUpdatedAt.students = nowTs;
        }
        store.rev = (store.rev || 0) + 1;
        store.updatedAt = new Date().toISOString();
        persistClassStore(classId);
        changed.push(classId);
      }
      sendJson(res, 200, { ok: true, changed: changed });
    });
    return;
  }
  sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
}

var PHOTO_ID_RE = /^[A-Za-z0-9_\-]{1,120}$/;

function prunePhotoFiles(photoDir) {
  fs.readdir(photoDir, function (err, files) {
    if (err || !files || files.length <= MAX_PHOTO_FILES) return;
    var items = [];
    for (var i = 0; i < files.length; i++) {
      try {
        var fp = path.join(photoDir, files[i]);
        items.push({ path: fp, mtime: fs.statSync(fp).mtimeMs || 0 });
      } catch (e) {}
    }
    items.sort(function (a, b) {
      return a.mtime - b.mtime;
    });
    for (var j = 0; j < items.length - MAX_PHOTO_FILES; j++) {
      fs.unlink(items[j].path, function () {});
    }
  });
}

function handlePhotoApi(req, res, pathname, classId) {
  if (!isSyncAuthorized(req, classId)) {
    sendAuthError(req, res, '동기화 키가 올바르지 않습니다.');
    return;
  }
  getClassStore(classId); // 사진 폴더 생성 보장
  var photoDir = path.join(classDir(classId), 'photos');

  // 여러 사진 중 서버에 없는 것만 알려주기 (서버 초기화 후 아이패드 사본으로 복구할 때 사용)
  if (pathname === '/api/photos/missing' && req.method === 'POST') {
    readJsonBody(req, res, 200000, function (body) {
      var ids = Array.isArray(body.ids) ? body.ids.slice(0, 2000) : [];
      var missing = [];
      for (var i = 0; i < ids.length; i++) {
        var id = String(ids[i] || '');
        if (!PHOTO_ID_RE.test(id)) continue;
        if (!fs.existsSync(path.join(photoDir, id + '.json'))) missing.push(id);
      }
      sendJson(res, 200, { ok: true, missing: missing });
    });
    return;
  }

  var match = /^\/api\/photo\/([A-Za-z0-9_\-]{1,120})$/.exec(pathname);
  if (!match) {
    sendJson(res, 404, { ok: false, error: 'Not Found' });
    return;
  }
  var filePath = path.join(photoDir, match[1] + '.json');

  if (req.method === 'GET') {
    fs.readFile(filePath, 'utf8', function (err, raw) {
      if (err) {
        sendJson(res, 404, { ok: false, error: '사진이 없습니다.' });
        return;
      }
      try {
        sendJson(res, 200, { ok: true, dataUrl: JSON.parse(raw).dataUrl });
      } catch (e) {
        sendJson(res, 500, { ok: false, error: '사진 데이터 손상' });
      }
    });
    return;
  }

  if (req.method === 'PUT' || req.method === 'POST') {
    readJsonBody(req, res, MAX_PHOTO_BODY_BYTES, function (body) {
      var dataUrl = String(body.dataUrl || '');
      // 화면에 <img src="..."> 로 그대로 들어가므로 따옴표·꺾쇠 등 다른 문자가 섞인 값은 거부
      if (
        !/^data:image\/(jpeg|png);base64,[A-Za-z0-9+\/=]+$/.test(dataUrl) &&
        !/^data:image\/svg\+xml;charset=utf-8,[A-Za-z0-9%\-_.!~*()]+$/.test(dataUrl)
      ) {
        sendJson(res, 400, { ok: false, error: '유효한 이미지 데이터가 아닙니다.' });
        return;
      }
      fs.writeFile(filePath, JSON.stringify({ dataUrl: dataUrl, savedAt: Date.now() }), function (err) {
        if (err) {
          sendJson(res, 500, { ok: false, error: '사진 저장 실패' });
          return;
        }
        prunePhotoFiles(photoDir);
        sendJson(res, 200, { ok: true });
      });
    });
    return;
  }

  if (req.method === 'DELETE') {
    fs.unlink(filePath, function () {
      sendJson(res, 200, { ok: true });
    });
    return;
  }

  sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
}

function handleComciganApi(req, query, res) {
  if (isRateLimited(req, 30)) {
    sendJson(res, 429, { ok: false, error: '요청이 너무 잦습니다. 잠시 후 다시 시도하세요.' });
    return;
  }
  var action = String(query.action || '').trim();
  if (action === 'search') {
    var q = String(query.q || '').trim();
    comcigan
      .searchSchools(q)
      .then(function (schools) {
        sendJson(res, 200, { ok: true, schools: schools });
      })
      .catch(function (err) {
        sendJson(res, 500, { ok: false, error: err && err.message ? err.message : '학교 검색 실패' });
      });
    return;
  }

  if (action === 'timetable') {
    var code = query.code;
    var grade = query.grade;
    var classNum = query.classNum || query.class || query.cls;
    var week = query.week || 1;
    comcigan
      .getClassTimetable(code, grade, classNum, week)
      .then(function (data) {
        sendJson(res, 200, { ok: true, data: data });
      })
      .catch(function (err) {
        sendJson(res, 500, { ok: false, error: err && err.message ? err.message : '시간표 불러오기 실패' });
      });
    return;
  }

  sendJson(res, 400, {
    ok: false,
    error: 'action 파라미터가 필요합니다. (action=search&q=학교명 또는 action=timetable&code=코드&grade=학년&classNum=반)'
  });
}

function serveStaticFile(pathname, res) {
  var rel = pathname === '/' ? '/index.html' : pathname;
  try {
    rel = decodeURIComponent(rel);
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  // server/, node_modules/, package*.json 등 내부 서버 파일은 브라우저에 노출하지 않음
  var normalized = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
  var lowered = normalized.toLowerCase();
  var BLOCKED_DIRS = ['/server/', '/node_modules/', '/google-apps-script/'];
  var BLOCKED_FILES = ['/server.js', '/package.json', '/package-lock.json', '/render.yaml', '/readme.md'];
  var blocked = lowered.indexOf('/.') === 0 || path.extname(lowered) === '.gs' || BLOCKED_FILES.indexOf(lowered) !== -1;
  for (var bi = 0; bi < BLOCKED_DIRS.length; bi++) {
    if (lowered.indexOf(BLOCKED_DIRS[bi]) === 0) blocked = true;
  }
  if (blocked) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  var fullPath = path.join(ROOT_DIR, normalized);
  if (fullPath !== ROOT_DIR && fullPath.indexOf(ROOT_DIR + path.sep) !== 0) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.stat(fullPath, function (err, stat) {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    var ext = path.extname(fullPath).toLowerCase();
    var mime = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': ext === '.html' || ext === '.js' || ext === '.css' ? 'no-cache' : 'public, max-age=3600'
    });
    fs.createReadStream(fullPath).pipe(res);
  });
}

// 반 전용 주소(/1-4/...)로 들어온 요청: 앞의 반 ID를 떼고 같은 화면·API를 그 반 데이터로 제공
var SERVER_STARTED_AT = new Date().toISOString();
var CLASS_PATH_RE = /^\/([1-9]-[1-9][0-9]?)(\/.*)?$/;

var server = http.createServer(function (req, res) {
  var parsed = url.parse(req.url, true);
  var pathname = parsed.pathname || '/';
  var classId = '';

  var cm = CLASS_PATH_RE.exec(pathname);
  if (cm) {
    if (!CLASS_MAP[cm[1]]) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('등록되지 않은 반입니다.');
      return;
    }
    classId = cm[1];
    if (!cm[2]) {
      res.writeHead(302, { Location: '/' + classId + '/' + (parsed.search || '') });
      res.end();
      return;
    }
    pathname = cm[2];
  }

  res.corsOpen = pathname === '/api/comcigan' || pathname === '/api/health' || pathname === '/api/classes';
  applySecurityHeaders(res);

  if (req.method === 'OPTIONS') {
    setCorsHeaders(res);
    res.writeHead(204);
    res.end();
    return;
  }

  if (pathname === '/api/health') {
    sendJson(res, 200, {
      ok: true,
      service: 'homeroom-kiosk',
      classes: CLASS_LIST.length,
      syncKey: !!SYNC_KEY,
      backup: {
        enabled: backupStatus.enabled,
        loaded: backupStatus.loaded,
        lastLoadAt: backupStatus.lastLoadAt,
        lastSaveAt: backupStatus.lastSaveAt,
        error: backupStatus.lastError
      },
      startedAt: SERVER_STARTED_AT,
      time: new Date().toISOString()
    });
    return;
  }

  if (pathname === '/api/classes') {
    whenBackupReady(function () {
      handleClassesApi(req, res);
    });
    return;
  }

  if (pathname === '/api/roster') {
    whenBackupReady(function () {
      handleRosterApi(req, res);
    });
    return;
  }

  if (pathname === '/api/comcigan') {
    handleComciganApi(req, parsed.query || {}, res);
    return;
  }

  // 반 데이터 API: 반 주소(/1-4/api/state) 또는 ?cls=1-4, 둘 다 없으면 이전 버전 반(KIOSK_LEGACY_CLASS)
  var isStateApi = pathname === '/api/state';
  var isPhotoApi = pathname.indexOf('/api/photo/') === 0 || pathname === '/api/photos/missing';
  if (isStateApi || isPhotoApi) {
    var targetClass = classId || String((parsed.query || {}).cls || '') || LEGACY_CLASS_ID;
    if (!CLASS_MAP[targetClass]) {
      sendJson(res, 404, { ok: false, error: '반을 선택한 주소(예: /1-4/)로 접속해 주세요.' });
      return;
    }
    whenBackupReady(function () {
      if (isStateApi) handleStateApi(req, res, parsed.query || {}, targetClass);
      else handlePhotoApi(req, res, pathname, targetClass);
    });
    return;
  }

  if (pathname === '/api/pass' && req.method === 'POST') {
    // 조퇴증 이미지 업로드도 동기화 키가 있는 기기만 (빈 서버 디스크를 남이 채우지 못하게)
    if (!isSyncAuthorized(req, classId)) {
      sendAuthError(req, res, '동기화 키가 올바르지 않습니다.');
      return;
    }
    handlePassPost(req, res);
    return;
  }

  if (pathname.indexOf('/api/pass/') === 0 && (req.method === 'GET' || req.method === 'HEAD')) {
    handlePassGet(pathname, res);
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  // 반 주소 없이 들어온 첫 화면·관리자 주소는 반 선택 화면으로 (반 주소 안에서는 기존 키오스크 그대로)
  if (!classId && (pathname === '/' || pathname === '/index.html' || pathname === '/admin.html')) {
    pathname = '/home.html';
  }
  if (classId && (pathname === '/home.html' || pathname === '/roster.html')) {
    res.writeHead(302, { Location: pathname });
    res.end();
    return;
  }

  serveStaticFile(pathname, res);
});

server.listen(PORT, '0.0.0.0', function () {
  console.log('[homeroom-kiosk] 서버 실행 중: http://0.0.0.0:' + PORT);
  console.log('[homeroom-kiosk] 컴시간 프록시 API: /api/comcigan | 조퇴증 이미지 API: /api/pass');
  console.log(
    '[homeroom-kiosk] 학급 ' + CLASS_LIST.length + '개 (' + CLASS_LIST.map(function (c) { return c.id; }).join(', ') + ') · 저장 위치 ' + DATA_DIR +
      (SYNC_KEY ? ' · 동기화 키 보호 켜짐' : ' · 동기화 키 미설정 (KIOSK_SYNC_KEY 권장)') +
      (BACKUP_ENABLED ? ' · 드라이브 영구 백업 켜짐' : ' · 영구 백업 꺼짐 (KIOSK_BACKUP_URL 권장)')
  );
});

process.on('SIGTERM', function () {
  persistAllClassStores();
  if (backupTimer) {
    clearTimeout(backupTimer);
    backupTimer = null;
  }
  server.close();
  // 드라이브 백업에 남은 변경분을 보낸 뒤 종료 (최대 10초)
  flushBackup().then(function () {
    process.exit(0);
  });
  setTimeout(function () {
    process.exit(0);
  }, 10000).unref();
});

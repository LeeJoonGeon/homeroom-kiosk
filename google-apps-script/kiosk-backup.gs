/**
 * 학급 키오스크 영구 백업 (구글 드라이브)
 * ---------------------------------------------------------------------------
 * Render 무료 서버는 재배포·절전 후 디스크가 비워지므로, 반별 데이터(명렬표·출결·공지·설정·PIN)를
 * 이 스크립트가 구글 드라이브 폴더에 JSON 으로 보관합니다. (출석 사진은 제외 — 아이패드가 복구)
 *
 * [설정 순서]
 *  1. https://script.google.com → 새 프로젝트 → 이 파일 내용을 붙여넣고 저장
 *  2. 프로젝트 설정(톱니) → 스크립트 속성 → 속성 추가
 *       BACKUP_SECRET = 32자 이상 무작위 문자열 (Render 의 KIOSK_BACKUP_SECRET 과 같은 값)
 *  3. 배포 → 새 배포 → 유형: 웹 앱
 *       실행 사용자: 나 / 액세스 권한: 모든 사용자  → 배포 → 권한 승인
 *  4. 웹 앱 URL(…/exec)을 복사해 Render 환경변수에 입력
 *       KIOSK_BACKUP_URL    = https://script.google.com/macros/s/……/exec
 *       KIOSK_BACKUP_SECRET = 2번에서 정한 값
 *  5. 확인: https://서버주소/api/health 의 backup.enabled 가 true, error 가 비어 있으면 정상
 *
 *  - 드라이브 '내 드라이브/homeroom-kiosk-backup' 폴더에 반별 파일(1-4.json 등)이 저장되고,
 *    history/날짜/ 폴더에 날마다 첫 저장본이 스냅숏으로 남습니다(실수로 지워도 날짜별 복구 가능).
 *  - 학생 개인정보가 들어 있으니 이 폴더는 공유하지 마세요.
 *
 * [선택] 등교 시간대 서버 깨워 두기 (아침 첫 접속 30~60초 지연 방지)
 *  - 스크립트 속성에 SERVER_URL = https://서버주소 추가
 *  - 트리거(시계 아이콘) → 트리거 추가 → 함수 keepAlive / 시간 기반 / 10분마다
 *  - 평일 07:00~17:59(한국 시간)에만 /api/health 를 호출합니다.
 */

var FOLDER_NAME = 'homeroom-kiosk-backup';
var CLASS_ID_RE = /^[1-9]-[1-9][0-9]?$/;

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function checkSecret(given) {
  var expected = PropertiesService.getScriptProperties().getProperty('BACKUP_SECRET') || '';
  return expected.length >= 16 && String(given || '') === expected;
}

function getFolder() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('BACKUP_FOLDER_ID');
  if (id) {
    try {
      return DriveApp.getFolderById(id);
    } catch (e) {}
  }
  var it = DriveApp.getFoldersByName(FOLDER_NAME);
  var folder = it.hasNext() ? it.next() : DriveApp.createFolder(FOLDER_NAME);
  props.setProperty('BACKUP_FOLDER_ID', folder.getId());
  return folder;
}

function getSubFolder(parent, name) {
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

function writeFile(folder, name, content) {
  var it = folder.getFilesByName(name);
  if (it.hasNext()) {
    it.next().setContent(content);
  } else {
    folder.createFile(name, content, MimeType.PLAIN_TEXT);
  }
}

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (!checkSecret(p.secret)) return jsonOut({ ok: false, error: 'unauthorized' });
  if (p.action !== 'load') return jsonOut({ ok: false, error: 'unknown action' });
  var folder = getFolder();
  var files = folder.getFiles();
  var classes = {};
  while (files.hasNext()) {
    var f = files.next();
    var m = /^([1-9]-[1-9][0-9]?)\.json$/.exec(f.getName());
    if (!m) continue;
    try {
      classes[m[1]] = JSON.parse(f.getBlob().getDataAsString('UTF-8'));
    } catch (err) {}
  }
  return jsonOut({ ok: true, classes: classes });
}

function doPost(e) {
  var body = {};
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return jsonOut({ ok: false, error: 'bad json' });
  }
  if (!checkSecret(body.secret)) return jsonOut({ ok: false, error: 'unauthorized' });
  if (body.action !== 'save') return jsonOut({ ok: false, error: 'unknown action' });

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var folder = getFolder();
    var today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
    var dayFolder = null;
    var saved = [];
    var classes = body.classes || {};
    for (var id in classes) {
      if (!classes.hasOwnProperty(id) || !CLASS_ID_RE.test(id)) continue;
      var content = JSON.stringify(classes[id]);
      writeFile(folder, id + '.json', content);
      if (!dayFolder) dayFolder = getSubFolder(getSubFolder(folder, 'history'), today);
      if (!dayFolder.getFilesByName(id + '.json').hasNext()) {
        dayFolder.createFile(id + '.json', content, MimeType.PLAIN_TEXT);
      }
      saved.push(id);
    }
    return jsonOut({ ok: true, saved: saved });
  } finally {
    lock.releaseLock();
  }
}

function keepAlive() {
  var url = PropertiesService.getScriptProperties().getProperty('SERVER_URL');
  if (!url) return;
  var now = new Date();
  var day = Number(Utilities.formatDate(now, 'Asia/Seoul', 'u')); // 1=월 … 7=일
  var hour = Number(Utilities.formatDate(now, 'Asia/Seoul', 'H'));
  if (day > 5 || hour < 7 || hour >= 18) return;
  try {
    UrlFetchApp.fetch(url.replace(/\/+$/, '') + '/api/health', { muteHttpExceptions: true });
  } catch (e) {}
}

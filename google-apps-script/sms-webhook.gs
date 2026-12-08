/**
 * ============================================================================
 * [학부모 조퇴·외출 문자 자동 발송용 Google Apps Script 웹훅]  (보안 강화판)
 * - 키오스크 화면을 벗어나지 않고 백그라운드에서 학부모에게 문자를 보내고
 *   구글 시트에 대장을 기록합니다.
 * - 보안: (1) 비밀코드가 맞아야만 동작  (2) 전화번호 형식 검사  (3) 하루 발송 횟수 제한
 *
 * [설정 순서]
 * 1. 새 구글 스프레드시트 생성 -> [확장 프로그램] -> [Apps Script]
 * 2. 이 코드를 붙여넣고 아래 발신번호/API 정보를 입력한 뒤 저장
 * 3. 왼쪽 톱니바퀴 [프로젝트 설정] -> 맨 아래 [스크립트 속성] -> [속성 추가]
 *      속성: WEBHOOK_SECRET   값: 직접 만든 긴 비밀코드 (영문+숫자 20자 이상)
 * 4. [배포] -> [새 배포] -> 유형 [웹 앱], 액세스 권한 [모든 사용자] 로 배포
 * 5. 발급된 주소 끝에 ?secret=비밀코드 를 붙여서 키오스크
 *    [설정 -> 자동 문자 웹훅 URL] 칸에 입력
 *    예) https://script.google.com/macros/s/XXXX/exec?secret=내비밀코드
 *    (코드를 수정해서 다시 배포할 때는 [배포 관리]에서 기존 배포를 새 버전으로 업데이트)
 * ============================================================================
 */

var ALIGO_API_KEY = '여기에_알리고_API_KEY_입력';
var ALIGO_USER_ID = '여기에_알리고_아이디_입력';
var SENDER_PHONE  = '01012345678'; // 사전 등록된 교사 또는 학교 발신번호
var DAILY_LIMIT   = 80;            // 하루 최대 발송 건수 (학급 규모에 맞게 조정)

function doPost(e) {
  try {
    var props = PropertiesService.getScriptProperties();
    var secret = props.getProperty('WEBHOOK_SECRET');
    var given = (e && e.parameter && e.parameter.secret) ? String(e.parameter.secret) : '';

    // 1) 비밀코드 확인 (미설정이거나 틀리면 아무 것도 하지 않음)
    if (!secret || given !== secret) {
      return jsonOut({ ok: false, error: 'unauthorized' });
    }

    var body = JSON.parse(e.postData.contents);

    // 2) 전화번호·문자 길이 검사
    var to = String(body.to || '').replace(/[^0-9]/g, '');
    var message = String(body.message || '');
    if (!/^01[0-9]{8,9}$/.test(to)) {
      return jsonOut({ ok: false, error: 'invalid phone' });
    }
    if (message.length === 0 || message.length > 300) {
      return jsonOut({ ok: false, error: 'invalid message' });
    }

    // 3) 하루 발송 횟수 제한 (동시 요청 충돌 방지용 잠금 포함)
    var lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      var today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyyMMdd');
      var countKey = 'COUNT_' + today;
      var count = parseInt(props.getProperty(countKey) || '0', 10);
      if (count >= DAILY_LIMIT) {
        return jsonOut({ ok: false, error: 'daily limit' });
      }
      props.setProperty(countKey, String(count + 1));
    } finally {
      lock.releaseLock();
    }

    // 4) 구글 스프레드시트에 기록
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
    if (sheet.getLastRow() === 0) {
      sheet.appendRow(['접수일시', '학번', '이름', '구분', '출발시각', '복귀시각', '사유', '학부모연락처', '문자내용']);
    }
    sheet.appendRow([
      new Date(),
      body.studentId || '',
      body.studentName || '',
      body.type || '',
      body.departTime || '',
      body.returnTime || '',
      body.reason || '',
      to,
      message
    ]);

    // 5) 알리고(Aligo) SMS 발송
    if (ALIGO_API_KEY && ALIGO_API_KEY.indexOf('여기에_') === -1) {
      UrlFetchApp.fetch('https://apis.aligo.in/send/', {
        method: 'post',
        payload: {
          key: ALIGO_API_KEY,
          user_id: ALIGO_USER_ID,
          sender: SENDER_PHONE,
          receiver: to,
          msg: message
        }
      });
    }

    return jsonOut({ ok: true });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err) });
  }
}

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

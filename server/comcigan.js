/**
 * 컴시간알리미(comci.net:4082) 시간표 스크래퍼 (Node.js 서버 전용)
 * ---------------------------------------------------------------------------
 * 2026년 현재 컴시간알리미는
 *   - 페이지마다 발급되는 window.__HourRequestToken (X-Hour-Token 헤더)
 *   - 2중 XOR 난독화된 스크립트(hour-obfuscated-v2)
 *   - AES-CBC + HMAC 로 암호화된 응답, XOR + EUC-KR 로 인코딩된 문자열
 * 을 사용합니다. 필드명/키/엔드포인트가 수시로 바뀔 수 있으므로, 이 모듈은
 * 값을 하드코딩하지 않고 "컴시간 페이지의 스크립트를 그대로 복호화해서
 * 샌드박스(vm)에서 실행"하는 방식으로 학교 검색과 시간표를 가져옵니다.
 *
 * 공개 함수
 *   searchSchools(name)                 -> [{ code, name, region }]
 *   getClassTimetable(code, grade, cls) -> { schoolName, weekStart, days, periods, updatedAt }
 */
'use strict';

var http = require('http');
var vm = require('vm');
var CryptoJS = null;
try {
  CryptoJS = require('crypto-js');
} catch (e) {}

var BASE_HOST = 'comci.net';
var BASE_PORT = 4082;
var UA =
  'Mozilla/5.0 (iPad; CPU OS 16_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1';

var SESSION_TTL_MS = 10 * 60 * 1000; // 토큰/스크립트 재사용 시간
var TIMETABLE_TTL_MS = 30 * 60 * 1000; // 같은 학교 시간표 캐시 (요청 과다 방지)

var session = null; // { ctx, cookie, token, createdAt }
var timetableCache = {}; // key -> { at, data }

/* ------------------------------------------------------------------------ */
/* HTTP helpers                                                              */
/* ------------------------------------------------------------------------ */
function request(method, path, body, headers) {
  return new Promise(function (resolve, reject) {
    var req = http.request(
      {
        host: BASE_HOST,
        port: BASE_PORT,
        method: method,
        path: path,
        headers: Object.assign(
          {
            'User-Agent': UA,
            Accept: '*/*',
            Referer: 'http://' + BASE_HOST + ':' + BASE_PORT + '/st'
          },
          headers || {}
        ),
        timeout: 15000
      },
      function (res) {
        var chunks = [];
        res.on('data', function (c) {
          chunks.push(c);
        });
        res.on('end', function () {
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
        });
      }
    );
    req.on('timeout', function () {
      req.destroy(new Error('컴시간 서버 응답 시간 초과'));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function decodeHtml(buf) {
  // 컴시간 페이지는 EUC-KR 입니다.
  try {
    return new TextDecoder('euc-kr').decode(buf);
  } catch (e) {
    return buf.toString('utf8');
  }
}

/* ------------------------------------------------------------------------ */
/* 난독화 해제: hour-obfuscated-* IIFE 를 찾아 실제 코드로 치환 (재귀)          */
/* ------------------------------------------------------------------------ */
function expandObfuscated(code) {
  var re = /\/\*\s*hour-[a-z0-9-]+\s*\*\/\s*\(function\(a,k\)\{[\s\S]*?\(0,eval\)\(s\);\}\)\(/g;
  var out = '';
  var last = 0;
  var m;
  while ((m = re.exec(code))) {
    var start = m.index;
    var p = m.index + m[0].length - 1;
    var depth = 0;
    var inStr = null;
    for (var i = p; i < code.length; i++) {
      var c = code[i];
      if (inStr) {
        if (c === '\\') {
          i++;
          continue;
        }
        if (c === inStr) inStr = null;
        continue;
      }
      if (c === '"' || c === "'") {
        inStr = c;
        continue;
      }
      if (c === '(') depth++;
      else if (c === ')') {
        depth--;
        if (depth === 0) {
          p = i;
          break;
        }
      }
    }
    var end = p + 1;
    if (code[end] === ';') end++;
    var block = code.slice(start, end);
    var captured = [];
    vm.runInNewContext(block.replace(/\(0,eval\)\(s\)/, '__out.push(s)'), { __out: captured }, { timeout: 3000 });
    out += code.slice(last, start) + '\n' + expandObfuscated(captured[0] || '') + '\n';
    last = end;
    re.lastIndex = end;
  }
  return out + code.slice(last);
}

/* ------------------------------------------------------------------------ */
/* 샌드박스 세션 생성                                                          */
/* ------------------------------------------------------------------------ */
function makeSandbox(state) {
  var noopJq = function () {
    var api = {
      empty: function () {
        return api;
      },
      append: function (html) {
        state.lastAppend = html;
        return api;
      },
      text: function () {
        return api;
      },
      hide: function () {
        return api;
      },
      show: function () {
        return api;
      },
      ajaxError: function () {
        return api;
      }
    };
    return api;
  };
  noopJq.ajax = function (opts) {
    state.pendingAjax.push(opts);
    return {};
  };

  var fakeEl = function () {
    return { value: '', selectedIndex: 0, length: 0 };
  };

  if (!CryptoJS) {
    throw new Error('컴시간 연동에 필요한 crypto-js 모듈이 없습니다. (npm install 실행 필요)');
  }
  var storage = { ba: '1-1', sc: '', scnm: '', r: '', r2: 0, hour: '{}' };
  var sandbox = {
    $: noopJq,
    jQuery: noopJq,
    CryptoJS: CryptoJS,
    TextDecoder: TextDecoder,
    atob: function (s) {
      return Buffer.from(String(s), 'base64').toString('latin1');
    },
    btoa: function (s) {
      return Buffer.from(String(s), 'latin1').toString('base64');
    },
    encodeURIComponent: encodeURIComponent,
    decodeURIComponent: decodeURIComponent,
    alert: function (msg) {
      state.lastAlert = String(msg);
    },
    confirm: function () {
      return false;
    },
    console: console,
    storage: storage,
    localStorage: storage,
    z6Ws: {},
    document: {
      getElementById: fakeEl,
      createElement: fakeEl
    },
    navigator: { userAgent: UA },
    location: { reload: function () {} },
    setTimeout: function () {},
    Date: Date,
    Math: Math,
    JSON: JSON
  };
  sandbox.window = sandbox;
  return sandbox;
}

function createSession() {
  return request('GET', '/st', null, {}).then(function (res) {
    if (res.status !== 200) throw new Error('컴시간 페이지 접속 실패 (HTTP ' + res.status + ')');
    var html = decodeHtml(res.body);
    var tokenMatch = html.match(/__HourRequestToken\s*=\s*'([^']+)'/);
    var cookies = (res.headers['set-cookie'] || [])
      .map(function (c) {
        return c.split(';')[0];
      })
      .join('; ');

    var scripts = [];
    var re = /<script[^>]*>([\s\S]*?)<\/script>/g;
    var m;
    while ((m = re.exec(html))) {
      if (m[1] && m[1].trim()) scripts.push(m[1]);
    }

    var state = { pendingAjax: [], lastAppend: '', lastAlert: '' };
    var sandbox = makeSandbox(state);
    sandbox.__HourRequestToken = tokenMatch ? tokenMatch[1] : '';
    var ctx = vm.createContext(sandbox);

    // 함수 정의가 들어있는 스크립트만 실행 (초기화 스크립트는 DOM 의존이므로 건너뜀)
    var loaded = 0;
    for (var i = 0; i < scripts.length; i++) {
      var src = scripts[i];
      if (src.indexOf('__HourRequestToken') !== -1 && src.length < 300) continue;
      var plain = expandObfuscated(src);
      if (!/function\s+P6eA|function\s+bJ1y|function\s+SSY621|\$\.ajax/.test(plain) && plain.indexOf('storage=window.localStorage') !== -1) {
        continue; // 페이지 초기화 코드
      }
      try {
        vm.runInContext(plain, ctx, { timeout: 5000 });
        loaded++;
      } catch (e) {
        // 일부 DOM 코드 오류는 무시 (함수 정의는 이미 끝난 상태)
      }
    }
    if (!loaded) throw new Error('컴시간 스크립트를 해석하지 못했습니다.');

    session = {
      ctx: ctx,
      sandbox: sandbox,
      state: state,
      cookie: cookies,
      token: sandbox.__HourRequestToken,
      createdAt: Date.now()
    };
    return session;
  });
}

function getSession(forceNew) {
  if (!forceNew && session && Date.now() - session.createdAt < SESSION_TTL_MS) {
    return Promise.resolve(session);
  }
  return createSession();
}

/** 샌드박스가 $.ajax 로 요청한 내용을 실제 HTTP 로 보내고 success 콜백 실행 */
function flushAjax(sess) {
  var jobs = sess.state.pendingAjax.splice(0);
  return Promise.all(
    jobs.map(function (opts) {
      var path = '/' + String(opts.url || '').replace(/^\.?\//, '');
      var headers = Object.assign({}, opts.headers || {});
      headers['Content-Type'] = opts.contentType || 'text/plain; charset=UTF-8';
      if (sess.cookie) headers.Cookie = sess.cookie;
      var body = opts.data == null ? '' : String(opts.data);
      headers['Content-Length'] = Buffer.byteLength(body);
      return request(opts.method || 'POST', path, body, headers).then(function (res) {
        var text = res.body.toString('utf8');
        if (res.status !== 200) {
          var err = new Error(
            text === 'HOUR_RATE_LIMIT'
              ? '컴시간 요청이 너무 많습니다. 1분 후 다시 시도해 주세요.'
              : text === 'HOUR_TOKEN_REQUIRED'
                ? 'HOUR_TOKEN_REQUIRED'
                : '컴시간 서버 오류 (HTTP ' + res.status + (text ? ', ' + text.slice(0, 60) : '') + ')'
          );
          err.code = text;
          throw err;
        }
        if (typeof opts.success === 'function') opts.success(text);
      });
    })
  );
}

function withSession(fn) {
  return getSession(false)
    .then(fn)
    .catch(function (err) {
      if (err && err.code === 'HOUR_TOKEN_REQUIRED') {
        return getSession(true).then(fn);
      }
      throw err;
    });
}

/* ------------------------------------------------------------------------ */
/* 학교 검색                                                                   */
/* ------------------------------------------------------------------------ */
function stripTags(s) {
  return String(s || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .trim();
}

function searchSchools(name) {
  name = String(name || '').trim();
  if (name.length < 2) return Promise.reject(new Error('학교 이름을 2글자 이상 입력해 주세요.'));

  return withSession(function (sess) {
    var c = sess.ctx;
    sess.state.lastAppend = '';
    sess.state.lastAlert = '';
    vm.runInContext('school_ra(' + JSON.stringify(name) + ');', c, { timeout: 3000 });
    return flushAjax(sess).then(function () {
      if (sess.state.lastAlert) throw new Error(sess.state.lastAlert);
      var html = sess.state.lastAppend || '';
      var list = [];
      var rowRe = /<tr class='검색'><td>([^<]*)<\/td><td><a href='#' onClick='sc_disp\((\d+)\)'>([^<]*)<\/a>/g;
      var m;
      while ((m = rowRe.exec(html))) {
        list.push({ region: m[1], code: Number(m[2]), name: m[3] });
      }
      return list;
    });
  });
}

/* ------------------------------------------------------------------------ */
/* 학급 시간표                                                                 */
/* ------------------------------------------------------------------------ */
function parseClassTableHtml(html) {
  // SSY621 이 만든 표: 교시 행마다 <td class='교시'>1(09:00)</td> + 월~금 5칸
  var rows = html.split(/<tr>/i).slice(1);
  var days = { 1: [], 2: [], 3: [], 4: [], 5: [] };
  var periods = [];
  rows.forEach(function (row) {
    var cells = [];
    var cellRe = /<td[^>]*>([\s\S]*?)<\/td>/gi;
    var m;
    while ((m = cellRe.exec(row))) cells.push(m[1]);
    if (cells.length < 6) return;
    var label = stripTags(cells[0]);
    var pm = label.match(/^(\d+)/);
    if (!pm) return; // 헤더 행
    var period = Number(pm[1]);
    var timeMatch = label.match(/\(([\d:]+)\)/);
    periods.push({ period: period, time: timeMatch ? timeMatch[1] : '' });
    for (var d = 1; d <= 5; d++) {
      var parts = stripTags(cells[d]).split('\n');
      var subject = (parts[0] || '').replace(/^[A-Z]_/, '').trim();
      var teacher = (parts[1] || '').trim();
      var room = (parts[2] || '').trim();
      if (subject) {
        days[d].push({ period: period, subject: subject, teacher: teacher, room: room });
      }
    }
  });
  return { days: days, periods: periods };
}

function getClassTimetable(code, grade, cls, week) {
  code = Number(code);
  grade = Number(grade);
  cls = Number(cls);
  week = Number(week) || 1;
  if (!code || !grade || !cls) return Promise.reject(new Error('학교 코드, 학년, 반을 모두 입력해 주세요.'));

  var cacheKey = [code, grade, cls, week].join('_');
  var hit = timetableCache[cacheKey];
  if (hit && Date.now() - hit.at < TIMETABLE_TTL_MS) return Promise.resolve(hit.data);

  return withSession(function (sess) {
    var c = sess.ctx;
    sess.state.lastAlert = '';
    sess.sandbox.storage.sc = String(code);
    sess.sandbox.storage.ba = grade + '-' + cls;
    sess.sandbox.z6Ws = {};
    // sc_disp 가 사용하는 것과 동일한 접두어로 시간표 요청 (접두어는 소스에서 추출)
    var src = String(vm.runInContext('typeof sc_disp==="function"?sc_disp.toString():""', c));
    var pm = src.match(/bJ1y\(\s*['"]([^'"]+)['"]/);
    var prefix = pm ? pm[1] : '21956_';
    vm.runInContext('bJ1y(' + JSON.stringify(prefix) + ',' + JSON.stringify(String(code)) + ',' + week + ',"1");', c, { timeout: 3000 });
    return flushAjax(sess).then(function () {
      if (sess.state.lastAlert) throw new Error(sess.state.lastAlert);
      var data = sess.sandbox.z6Ws;
      if (!data || !data.학급수) throw new Error('이 학교는 컴시간알리미 시간표를 공개하지 않습니다.');
      if (!data.학급수[grade] || cls > data.학급수[grade]) {
        throw new Error(grade + '학년 ' + cls + '반 시간표가 없습니다. (해당 학년 학급 수: ' + (data.학급수[grade] || 0) + ')');
      }
      var tableHtml = String(
        vm.runInContext('SSY621(z6Ws,' + grade + ',' + cls + ')', c, { timeout: 3000 })
      );
      var parsed = parseClassTableHtml(tableHtml);

      // 주 시작일(월요일) = SSY621 안에서 요일출력하기(Ut06(자료.XXX)) 로 쓰는 필드
      var ssySrc = String(vm.runInContext('SSY621.toString()', c));
      var fm = ssySrc.match(/요일출력하기\(\s*Ut06\(\s*자료\.([A-Za-z0-9_$]+)\s*\)\s*\)/);
      var weekStart = '';
      var updatedAt = '';
      try {
        if (fm) weekStart = String(c.Ut06(data[fm[1]]));
        if (data.RSR421) updatedAt = String(c.Ut06(data.RSR421));
      } catch (e) {}

      var result = {
        source: 'comcigan',
        schoolCode: code,
        grade: grade,
        classNum: cls,
        weekStart: weekStart,
        updatedAt: updatedAt,
        periods: parsed.periods,
        days: parsed.days,
        fetchedAt: new Date().toISOString()
      };
      timetableCache[cacheKey] = { at: Date.now(), data: result };
      return result;
    });
  });
}

module.exports = {
  searchSchools: searchSchools,
  getClassTimetable: getClassTimetable
};

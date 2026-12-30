import {spawn, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {getCurrentLocalDateTime, isBookingNotStarted} from '../src/date.js';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const realDbPath = join(projectRoot, 'server', 'data.db');

// Hợp đồng của cổng — cố ý khai báo độc lập với hằng số trong mã máy chủ.
const MAX_BODY_BYTES = 16 * 1024;
const MAX_TITLE_LENGTH = 200;
const MAX_OWNER_LENGTH = 100;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const tempDirs = [];

const getFreePort = () =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const {port} = probe.address();
      probe.close(() => resolve(port));
    });
  });

const fingerprint = (filePath) => {
  if (!existsSync(filePath)) return null;
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
};

async function startServer({tz = 'Asia/Ho_Chi_Minh', dbPath} = {}) {
  let tempDir = null;
  let effectiveDbPath = dbPath;
  if (!effectiveDbPath) {
    tempDir = mkdtempSync(join(tmpdir(), 'release-gate-'));
    tempDirs.push(tempDir);
    effectiveDbPath = join(tempDir, 'gate.db');
  }

  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: projectRoot,
    env: {...process.env, PORT: String(port), DB_PATH: effectiveDbPath, TZ: tz},
    stdio: ['ignore', 'ignore', 'pipe'],
  });

  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  let exitInfo = null;
  child.on('exit', (code, signal) => {
    exitInfo = {code, signal};
  });

  const request = async (path, {method = 'GET', body, raw} = {}) => {
    const options = {method, headers: {'content-type': 'application/json'}};
    if (raw !== undefined) options.body = raw;
    else if (body !== undefined) options.body = JSON.stringify(body);
    const response = await fetch(`${baseUrl}${path}`, options);
    const text = await response.text();
    let parsed = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // giữ nguyên text cho response không phải JSON
    }
    return {status: response.status, body: parsed, text};
  };

  const deadline = Date.now() + 5000;
  let ready = false;
  while (Date.now() < deadline && exitInfo === null) {
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      // chưa lắng nghe
    }
    await sleep(50);
  }
  if (!ready) {
    if (exitInfo === null) child.kill();
    if (tempDir) rmSync(tempDir, {recursive: true, force: true});
    throw new Error(`Server (TZ=${tz}) không khởi động được. stderr: ${stderr.slice(0, 300)}`);
  }

  const stop = async () => {
    if (exitInfo === null) {
      await new Promise((resolve) => {
        child.once('exit', resolve);
        child.kill();
      });
    }
    if (tempDir) rmSync(tempDir, {recursive: true, force: true});
  };

  return {
    baseUrl,
    request,
    stop,
    stderr: () => stderr,
    exitInfo: () => exitInfo,
  };
}

const validBooking = {
  roomId: 1,
  owner: 'Nam',
  title: 'Kiểm thử cổng',
  date: '2031-03-05',
  startTime: '09:00',
  endTime: '10:00',
};

// G1 — Máy chủ không tắt vì dữ liệu hỏng
const malformedCases = [
  {name: 'JSON hỏng', method: 'POST', path: '/api/bookings', raw: '{bad', expect: 400},
  {name: 'body rỗng', method: 'POST', path: '/api/bookings', raw: '', expect: 400},
  {name: 'JSON null', method: 'POST', path: '/api/bookings', raw: 'null', expect: 400},
  {name: 'body là mảng', method: 'POST', path: '/api/bookings', raw: '[]', expect: 400},
  {name: 'roomId là mảng [1]', method: 'POST', path: '/api/bookings', body: {...validBooking, roomId: [1]}, expect: 400},
  {name: 'roomId là boolean true', method: 'POST', path: '/api/bookings', body: {...validBooking, roomId: true}, expect: 400},
  {name: 'roomId là object', method: 'POST', path: '/api/bookings', body: {...validBooking, roomId: {}}, expect: 400},
  {name: 'roomId thập phân 1.5', method: 'POST', path: '/api/bookings', body: {...validBooking, roomId: 1.5}, expect: 400},
  {name: 'title là mảng', method: 'POST', path: '/api/bookings', body: {...validBooking, title: ['x']}, expect: 400},
  {name: 'date là mảng', method: 'POST', path: '/api/bookings', body: {...validBooking, date: [2031]}, expect: 400},
  {name: 'startTime là mảng', method: 'POST', path: '/api/bookings', body: {...validBooking, startTime: ['09:00']}, expect: 400},
  {name: 'weeks là mảng', method: 'POST', path: '/api/bookings', body: {...validBooking, date: '2031-03-06', repeatWeekly: true, weeks: [3]}, expect: 400},
  {name: 'cancel JSON hỏng', method: 'PATCH', path: '/api/bookings/1/cancel', raw: '{bad', expect: 400},
  {name: 'reschedule JSON hỏng', method: 'PATCH', path: '/api/bookings/1/reschedule', raw: '{bad', expect: 400},
  {name: 'reschedule giờ sai kiểu', method: 'PATCH', path: '/api/bookings/1/reschedule', body: {startTime: ['09:00'], endTime: '10:00'}, expect: 400},
];

async function checkMalformedInput() {
  const server = await startServer();
  const failures = [];
  let completed = 0;
  try {
    for (const testCase of malformedCases) {
      let response;
      try {
        response = await server.request(testCase.path, testCase);
      } catch (error) {
        failures.push(`${testCase.name}: không nhận được phản hồi (${error.message}) — server có thể đã tắt`);
        break;
      }
      completed += 1;
      if (response.status !== testCase.expect) {
        failures.push(`${testCase.name}: nhận HTTP ${response.status}, mong đợi ${testCase.expect}`);
      }
      const alive = await server.request('/api/health').catch(() => null);
      if (!alive || alive.status !== 200) {
        failures.push(`${testCase.name}: server không còn sống sau request`);
        break;
      }
    }
    if (server.exitInfo() !== null) {
      failures.push(`server đã thoát (${JSON.stringify(server.exitInfo())})`);
    }
  } finally {
    await server.stop();
  }
  if (failures.length > 0) {
    throw new Error(`${failures.join('; ')}${completed < malformedCases.length ? ` (đã chạy ${completed}/${malformedCases.length} trường hợp)` : ''}`);
  }
  return [`${malformedCases.length} trường hợp dữ liệu hỏng đều trả 4xx và GET /api/health vẫn 200 sau mỗi request`];
}

// G2 — Dữ liệu quá lớn bị từ chối
async function checkOversizedData() {
  const server = await startServer();
  const failures = [];
  const oversizedCases = [
    {
      name: 'body JSON ~20 KiB (vượt 16 KiB)',
      method: 'POST',
      path: '/api/bookings',
      body: {...validBooking, date: '2031-04-01', padding: 'x'.repeat(MAX_BODY_BYTES + 4096)},
      expect: 413,
    },
    {
      name: 'title 100.000 ký tự',
      method: 'POST',
      path: '/api/bookings',
      body: {...validBooking, date: '2031-04-02', title: 'A'.repeat(100000)},
      expect: 413,
    },
    {
      name: `title ${MAX_TITLE_LENGTH + 1} ký tự (vượt 1 ký tự)`,
      method: 'POST',
      path: '/api/bookings',
      body: {...validBooking, date: '2031-04-03', title: 'A'.repeat(MAX_TITLE_LENGTH + 1)},
      expect: 400,
    },
    {
      name: `owner ${MAX_OWNER_LENGTH + 1} ký tự (vượt 1 ký tự)`,
      method: 'POST',
      path: '/api/bookings',
      body: {...validBooking, date: '2031-04-04', owner: 'B'.repeat(MAX_OWNER_LENGTH + 1)},
      expect: 400,
    },
    {
      name: 'body vượt giới hạn gửi tới cancel',
      method: 'PATCH',
      path: '/api/bookings/1/cancel',
      body: {scope: 'single', padding: 'x'.repeat(MAX_BODY_BYTES + 1024)},
      expect: 413,
    },
    {
      name: 'body vượt giới hạn gửi tới reschedule',
      method: 'PATCH',
      path: '/api/bookings/1/reschedule',
      body: {startTime: '09:00', endTime: '10:00', padding: 'x'.repeat(MAX_BODY_BYTES + 1024)},
      expect: 413,
    },
  ];

  try {
    for (const testCase of oversizedCases) {
      let response;
      try {
        response = await server.request(testCase.path, testCase);
      } catch (error) {
        failures.push(`${testCase.name}: không nhận được phản hồi (${error.message}) — server có thể đã tắt`);
        break;
      }
      if (response.status !== testCase.expect) {
        failures.push(`${testCase.name}: nhận HTTP ${response.status}, mong đợi ${testCase.expect}`);
      }
      const alive = await server.request('/api/health').catch(() => null);
      if (!alive || alive.status !== 200) {
        failures.push(`${testCase.name}: server không còn sống sau request`);
        break;
      }
    }

    const boundary = await server.request('/api/bookings', {
      method: 'POST',
      body: {...validBooking, date: '2031-04-05', title: 'A'.repeat(MAX_TITLE_LENGTH)},
    }).catch(() => null);
    if (!boundary || boundary.status !== 201) {
      failures.push(`title đúng ${MAX_TITLE_LENGTH} ký tự phải được chấp nhận (201), nhận ${boundary ? boundary.status : 'lỗi mạng'}`);
    }
    const normal = await server.request('/api/bookings', {
      method: 'POST',
      body: {...validBooking, date: '2031-04-06'},
    }).catch(() => null);
    if (!normal || normal.status !== 201) {
      failures.push(`đặt phòng hợp lệ sau các request quá lớn phải trả 201, nhận ${normal ? normal.status : 'lỗi mạng'}`);
    }
    if (server.exitInfo() !== null) {
      failures.push(`server đã thoát (${JSON.stringify(server.exitInfo())})`);
    }
  } finally {
    await server.stop();
  }

  if (failures.length > 0) throw new Error(failures.join('; '));
  return [
    `body > ${MAX_BODY_BYTES} byte → 413; title > ${MAX_TITLE_LENGTH} hoặc owner > ${MAX_OWNER_LENGTH} ký tự → 400`,
    `biên đúng giới hạn (title ${MAX_TITLE_LENGTH}) vẫn đặt được 201; server sống sau mọi request`,
  ];
}

// G3 — Kết quả không phụ thuộc múi giờ máy chủ
const timezoneProbeSource = `
import {getCurrentLocalDateTime, generateWeeklyDates, isBookingNotStarted} from './src/date.js';
const result = {
  lateEvening: getCurrentLocalDateTime(new Date('2030-12-31T18:30:00Z')),
  nearMidnight: getCurrentLocalDateTime(new Date('2030-12-31T16:59:00Z')),
  weeklyAcrossDst: generateWeeklyDates('2030-03-09', 3),
  boundary: isBookingNotStarted({date: '2031-01-01', startTime: '01:30'}, {date: '2031-01-01', time: '01:30'}),
};
console.log(JSON.stringify(result));
`;

const runTimezoneProbe = (tz) => {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', timezoneProbeSource], {
    cwd: projectRoot,
    env: {...process.env, TZ: tz},
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, `probe TZ=${tz} lỗi: ${result.stderr}`);
  return JSON.parse(result.stdout.trim().split('\n').pop());
};

async function checkTimezoneIndependence() {
  const details = [];
  const expectedProbe = {
    lateEvening: {date: '2031-01-01', time: '01:30'},
    nearMidnight: {date: '2030-12-31', time: '23:59'},
    weeklyAcrossDst: ['2030-03-09', '2030-03-16', '2030-03-23'],
    boundary: false,
  };
  const zones = ['UTC', 'America/New_York', 'Asia/Ho_Chi_Minh', 'Pacific/Kiritimati'];
  for (const tz of zones) {
    assert.deepEqual(runTimezoneProbe(tz), expectedProbe, `hàm ngày giờ cho kết quả khác ở TZ=${tz}`);
  }
  details.push(`Hàm ngày giờ (${zones.join(', ')}) cùng cho kết quả giờ Việt Nam qua các mốc nửa đêm và tuần qua đổi giờ mùa`);

  const vnNow = getCurrentLocalDateTime();
  const today = vnNow.date;
  const expectedCancelLate = isBookingNotStarted({date: today, startTime: '23:58'}, vnNow) ? 200 : 409;
  const expectedRescheduleLate = isBookingNotStarted({date: today, startTime: '23:57'}, vnNow) ? 200 : 409;

  const serverZones = ['America/Los_Angeles', 'Pacific/Kiritimati'];
  const resultsByZone = {};
  for (const tz of serverZones) {
    const server = await startServer({tz});
    try {
      const late = await server.request('/api/bookings', {
        method: 'POST',
        body: {roomId: 1, owner: 'Nam', title: 'TZ late', date: today, startTime: '23:58', endTime: '23:59'},
      });
      const early = await server.request('/api/bookings', {
        method: 'POST',
        body: {roomId: 2, owner: 'Nam', title: 'TZ early', date: today, startTime: '00:00', endTime: '00:01'},
      });
      const movable = await server.request('/api/bookings', {
        method: 'POST',
        body: {roomId: 3, owner: 'Nam', title: 'TZ move', date: today, startTime: '23:57', endTime: '23:59'},
      });
      const list = await server.request('/api/bookings?owner=Nam');
      const find = (title) => list.body.find((booking) => booking.title === title && booking.date === today);

      const lateRecord = find('TZ late');
      const earlyRecord = find('TZ early');
      const movableRecord = find('TZ move');
      assert.ok(lateRecord && earlyRecord && movableRecord, `TZ=${tz}: không tìm thấy bản ghi vừa tạo`);

      const cancelLate = await server.request(`/api/bookings/${lateRecord.id}/cancel`, {
        method: 'PATCH',
        body: {scope: 'single'},
      });
      const cancelEarly = await server.request(`/api/bookings/${earlyRecord.id}/cancel`, {
        method: 'PATCH',
        body: {scope: 'single'},
      });
      const rescheduleMovable = await server.request(`/api/bookings/${movableRecord.id}/reschedule`, {
        method: 'PATCH',
        body: {startTime: '23:58', endTime: '23:59'},
      });

      resultsByZone[tz] = {
        created: [late.status, early.status, movable.status],
        cancelLate: cancelLate.status,
        cancelEarly: cancelEarly.status,
        rescheduleMovable: rescheduleMovable.status,
        cancelLateIds: cancelLate.body?.cancelledIds ?? null,
        rescheduleBody: rescheduleMovable.status === 200 ? rescheduleMovable.body : null,
      };
    } finally {
      await server.stop();
    }
  }

  assert.deepEqual(
    resultsByZone['America/Los_Angeles'],
    resultsByZone['Pacific/Kiritimati'],
    'hai máy chủ ở múi giờ khác nhau cho kết quả khác nhau',
  );
  for (const tz of serverZones) {
    const zoneResult = resultsByZone[tz];
    assert.deepEqual(zoneResult.created, [201, 201, 201], `TZ=${tz}: tạo lịch thất bại`);
    assert.equal(zoneResult.cancelLate, expectedCancelLate, `TZ=${tz}: hủy lịch 23:58 phải theo giờ Việt Nam`);
    assert.equal(zoneResult.cancelEarly, 409, `TZ=${tz}: lịch 00:00 hôm nay phải bị coi là đã bắt đầu`);
    assert.equal(zoneResult.rescheduleMovable, expectedRescheduleLate, `TZ=${tz}: đổi giờ lịch 23:57 phải theo giờ Việt Nam`);
  }
  details.push(
    `Server ở TZ America/Los_Angeles và Pacific/Kiritimati cho kết quả giống nhau và khớp giờ Việt Nam (hủy 23:58 → ${expectedCancelLate}; hủy 00:00 → 409; đổi 23:57 → ${expectedRescheduleLate})`,
  );
  return details;
}

// G4 — Dữ liệu người dùng không bị mất khi hủy hoặc sửa
async function checkNoDataLoss() {
  const dbDir = mkdtempSync(join(tmpdir(), 'release-gate-persist-'));
  tempDirs.push(dbDir);
  const dbPath = join(dbDir, 'persist.db');
  let server = await startServer({dbPath});
  const details = [];
  try {
    const listAll = async () => (await server.request('/api/bookings')).body;
    const initial = await listAll();
    const initialCount = initial.length;

    const createdRes = await server.request('/api/bookings', {
      method: 'POST',
      body: {roomId: 2, owner: 'Nam', title: 'Dữ liệu cần giữ', date: '2031-07-01', startTime: '09:00', endTime: '10:00'},
    });
    assert.equal(createdRes.status, 201);
    let all = await listAll();
    assert.equal(all.length, initialCount + 1);
    const created = all.find((booking) => booking.title === 'Dữ liệu cần giữ');
    assert.ok(created, 'không thấy bản ghi vừa tạo');
    const snapshot = {...created};

    const moved = await server.request(`/api/bookings/${created.id}/reschedule`, {
      method: 'PATCH',
      body: {startTime: '10:00', endTime: '11:00'},
    });
    assert.equal(moved.status, 200);
    all = await listAll();
    assert.equal(all.length, initialCount + 1, 'đổi giờ làm thay đổi số bản ghi');
    assert.deepEqual(
      all.find((booking) => booking.id === created.id),
      {...snapshot, startTime: '10:00', endTime: '11:00'},
      'đổi giờ làm mất/thay đổi dữ liệu ngoài giờ',
    );
    details.push('Đổi giờ: bản ghi giữ nguyên id, phòng, người, tiêu đề, ngày; chỉ startTime/endTime đổi');

    const blocker = await server.request('/api/bookings', {
      method: 'POST',
      body: {roomId: 2, owner: 'Hà', title: 'Lịch chặn', date: '2031-07-01', startTime: '11:00', endTime: '12:00'},
    });
    assert.equal(blocker.status, 201);
    const conflict = await server.request(`/api/bookings/${created.id}/reschedule`, {
      method: 'PATCH',
      body: {startTime: '11:30', endTime: '12:30'},
    });
    assert.equal(conflict.status, 409);
    all = await listAll();
    assert.deepEqual(
      all.find((booking) => booking.id === created.id),
      {...snapshot, startTime: '10:00', endTime: '11:00'},
      'đổi giờ thất bại làm thay đổi giờ cũ',
    );
    details.push('Đổi giờ thất bại do trùng lịch: giờ cũ 10:00–11:00 còn nguyên');

    const cancel = await server.request(`/api/bookings/${created.id}/cancel`, {
      method: 'PATCH',
      body: {scope: 'single'},
    });
    assert.equal(cancel.status, 200);
    all = await listAll();
    assert.equal(all.length, initialCount + 2, 'hủy làm thay đổi số bản ghi');
    const afterCancel = all.find((booking) => booking.id === created.id);
    assert.ok(afterCancel, 'hủy làm mất bản ghi khỏi danh sách');
    assert.deepEqual(
      afterCancel,
      {...snapshot, startTime: '10:00', endTime: '11:00', status: 'cancelled'},
      'hủy làm thay đổi dữ liệu ngoài trạng thái',
    );
    details.push('Hủy lịch: bản ghi vẫn còn đủ trường, chỉ status đổi sang cancelled');

    const series = await server.request('/api/bookings', {
      method: 'POST',
      body: {
        roomId: 3,
        owner: 'Nam',
        title: 'Chuỗi cần giữ',
        date: '2031-08-01',
        startTime: '14:00',
        endTime: '15:00',
        repeatWeekly: true,
        weeks: 3,
      },
    });
    assert.equal(series.status, 201);
    all = await listAll();
    const occurrences = all
      .filter((booking) => booking.seriesId === series.body.seriesId)
      .sort((a, b) => a.date.localeCompare(b.date));
    assert.equal(occurrences.length, 3);

    const cancelFollowing = await server.request(`/api/bookings/${occurrences[1].id}/cancel`, {
      method: 'PATCH',
      body: {scope: 'following'},
    });
    assert.equal(cancelFollowing.status, 200);
    all = await listAll();
    const afterSeriesCancel = all
      .filter((booking) => booking.seriesId === series.body.seriesId)
      .sort((a, b) => a.date.localeCompare(b.date));
    assert.equal(afterSeriesCancel.length, 3, 'hủy chuỗi làm mất bản ghi');
    assert.deepEqual(
      afterSeriesCancel.map((booking) => booking.status),
      ['booked', 'cancelled', 'cancelled'],
      'hủy chuỗi sai trạng thái',
    );
    for (let index = 0; index < occurrences.length; index += 1) {
      const {status: beforeStatus, ...fieldsBefore} = occurrences[index];
      const {status: afterStatus, ...fieldsAfter} = afterSeriesCancel[index];
      assert.deepEqual(fieldsAfter, fieldsBefore, `hủy chuỗi làm đổi dữ liệu buổi #${index + 1}`);
    }
    details.push('Hủy chuỗi: đủ 3 bản ghi, chỉ trạng thái các buổi chưa bắt đầu đổi sang cancelled');

    const beforeRestart = all;
    await server.stop();
    server = await startServer({dbPath});
    const afterRestart = (await server.request('/api/bookings')).body;
    assert.equal(afterRestart.length, beforeRestart.length, 'khởi động lại làm mất bản ghi');
    assert.deepEqual(afterRestart, beforeRestart, 'khởi động lại làm thay đổi dữ liệu');
    details.push('Khởi động lại server với cùng tệp CSDL: mọi bản ghi và trạng thái còn nguyên');
  } finally {
    await server.stop();
    rmSync(dbDir, {recursive: true, force: true});
  }
  return details;
}

// G5 — Cổng không đụng dữ liệu thật và dọn sạch tài nguyên
const realDbBefore = fingerprint(realDbPath);

async function checkIsolation() {
  const realDbAfter = fingerprint(realDbPath);
  assert.equal(realDbAfter, realDbBefore, 'server/data.db đã bị thay đổi trong lúc chạy cổng');

  const leftovers = tempDirs.filter((dir) => existsSync(dir));
  assert.deepEqual(leftovers, [], `thư mục tạm chưa dọn: ${leftovers.join(', ')}`);

  return [
    realDbAfter === null
      ? 'server/data.db không tồn tại trước và sau khi chạy cổng (không bị tạo mới)'
      : 'server/data.db giữ nguyên nội dung (sha256 không đổi)',
    `${tempDirs.length} thư mục CSDL tạm đã được dọn sạch`,
  ];
}

const checks = [
  ['G1', 'Máy chủ không tắt vì dữ liệu hỏng', checkMalformedInput],
  ['G2', 'Dữ liệu quá lớn bị từ chối', checkOversizedData],
  ['G3', 'Kết quả không phụ thuộc múi giờ máy chủ', checkTimezoneIndependence],
  ['G4', 'Dữ liệu người dùng không bị mất khi hủy hoặc sửa', checkNoDataLoss],
  ['G5', 'Cổng không đụng dữ liệu thật và dọn sạch tài nguyên', checkIsolation],
];

console.log('=== CỔNG KIỂM TRƯỚC KHI ĐƯA WEB LÊN MẠNG ===');
console.log(`Thời điểm chạy (UTC): ${new Date().toISOString()}`);
console.log(`Cấu hình: body tối đa ${MAX_BODY_BYTES} byte; title tối đa ${MAX_TITLE_LENGTH} ký tự; owner tối đa ${MAX_OWNER_LENGTH} ký tự`);
console.log('Mỗi kịch bản dùng server + CSDL tạm riêng, không chạm server/data.db\n');

const results = [];
for (const [id, title, run] of checks) {
  const started = Date.now();
  try {
    const details = await run();
    results.push({id, title, ok: true});
    console.log(`PASS  ${id} — ${title} (${Date.now() - started}ms)`);
    for (const detail of details) console.log(`      · ${detail}`);
  } catch (error) {
    results.push({id, title, ok: false});
    console.log(`FAIL  ${id} — ${title} (${Date.now() - started}ms)`);
    console.log(`      × ${error.message}`);
  }
}

const failed = results.filter((result) => !result.ok);
console.log('\n=== TỔNG KẾT CỔNG ===');
console.log(`Đạt ${results.length - failed.length}/${results.length} phép kiểm`);
if (failed.length > 0) {
  console.log(`CHƯA CHO LÊN MẠNG — còn trượt: ${failed.map((result) => result.id).join(', ')}`);
  process.exitCode = 1;
} else {
  console.log('ĐỦ ĐIỀU KIỆN CHO LÊN MẠNG');
}

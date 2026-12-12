import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import cookieParser from 'cookie-parser';
import express from 'express';

test('cleaning cards use actual work dates and current booking data', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 22, 14) });
  const dataDir = mkdtempSync(join(tmpdir(), 'poryadok-schedule-'));
  process.env.DATA_DIR = dataDir;
  const { mainDb, run, setSetting } = await import('../server/db.js');
  t.after(() => {
    mainDb.close();
    rmSync(dataDir, { recursive: true });
  });
  const { createCleaning } = await import('../server/cleanings.js');
  const { api } = await import('../server/api.js');
  const server = express().use(cookieParser(), express.json(), api).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const chiefId = run("INSERT INTO users(login, name, role, pass_hash) VALUES ('chief', 'Chief', 'chief', '-')").lastInsertRowid;
  run("INSERT INTO sessions(token, user_id) VALUES ('local-test', ?)", chiefId);
  const cleanerId = run("INSERT INTO users(login, name, role, pass_hash) VALUES ('cleaner', 'Cleaner', 'cleaner', '-')").lastInsertRowid;
  run("INSERT INTO sessions(token, user_id) VALUES ('local-cleaner', ?)", cleanerId);
  const past = createCleaning({ date: '2026-11-22', source: 'ical', next_checkin: '2026-12-30' });
  run("UPDATE cleanings SET status = 'done', started_at = ?, finished_at = ? WHERE id = ?",
    '2026-11-21 12:38:00', '2026-11-21 12:42:00', past.id);
  const upcoming = createCleaning({ date: '2026-11-23', source: 'ical', end_time: '14:00', next_checkin: '2026-11-27',
    note: 'В этот же день заезд новых гостей — уборка срочная' });
  run("UPDATE cleanings SET status = 'accepted' WHERE id = ?", upcoming.id);
  run("INSERT INTO ical_links(uid, cleaning_id) VALUES ('Test:current', ?)", upcoming.id);
  const manual = createCleaning({ date: '2026-11-25', end_time: '13:00' });

  const feed = 'https://calendar.example/reservations.ics';
  setSetting('ical', [{ name: 'Test', url: feed }]);
  const event = (uid, start, end) => `BEGIN:VEVENT\nUID:${uid}\nDTSTART:${start}\nDTEND:${end}\nEND:VEVENT`;
  const calendar = (...events) => ['BEGIN:VCALENDAR', ...events, 'END:VCALENDAR'].join('\r\n');
  let body = calendar(event('current', '20261122', '20261123'), event('next', '20261123', '20261127'));
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) => url === feed
    ? Promise.resolve(new Response(body)) : realFetch(url, options));
  const request = async (path, method = 'GET', { cookie = 'local-test', status = 200, json } = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/${path}`, {
      method, headers: { Cookie: `sid=${cookie}`, 'Content-Type': 'application/json' }, body: JSON.stringify(json),
    });
    assert.equal(response.status, status);
    return response.json();
  };
  assert.equal((await request('ical/sync', 'POST')).ok, true);

  const previous = await request(`cleanings/${past.id}`);
  assert.equal(previous.date, '2026-11-21');
  assert.equal(previous.scheduled_date, '2026-11-22');
  assert.equal(previous.next_checkin, '2026-11-22');
  assert.deepEqual((await request('cleanings?from=2026-11-21&to=2026-11-21')).map(({ id }) => id), [past.id]);
  assert.deepEqual(await request('cleanings?from=2026-11-22&to=2026-11-22'), []);
  const accepted = await request(`cleanings/${upcoming.id}`);
  assert.equal(accepted.status, 'accepted');
  assert.equal(accepted.next_checkin, '2026-11-23');
  assert.equal(accepted.end_time, accepted.next_checkin_time);

  // Перенос выезда и отмена заезда меняют ту же карточку принятой уборки.
  body = calendar(event('current', '20261122', '20261124'), event('replacement', '20261126', '20261128'));
  await request('ical/sync', 'POST');
  const moved = await request(`cleanings/${upcoming.id}`);
  assert.equal(moved.date, '2026-11-24');
  assert.equal(moved.status, 'accepted');
  assert.equal(moved.next_checkin, '2026-11-26');
  assert.equal(moved.end_time, null);
  assert.equal(moved.note, null);
  assert.equal((await request(`cleanings/${manual.id}`)).end_time, '13:00');

  body = '<html>Service unavailable</html>';
  assert.equal((await request('ical/sync', 'POST')).ok, false);
  assert.equal((await request(`cleanings/${upcoming.id}`)).next_checkin, '2026-11-26');
  assert.equal((await request('apartment-status')).bookingSyncUncertain, true);
  const failedSync = (await request('cleaning-audit?scope=settings')).events[0];
  assert.equal(failedSync.outcome, 'failed');
  assert.match(failedSync.detail, /Ответ не содержит календарь iCal/);

  body = calendar(event('current', '20261122', '20261124'));
  await request('ical/sync', 'POST');
  assert.equal((await request(`cleanings/${upcoming.id}`)).next_checkin, null);
  assert.equal((await request('apartment-status')).bookingSyncUncertain, false);

  await request(`cleanings/${upcoming.id}/cancel`, 'POST', { json: { reason: 'Гости попросили перенести' } });
  const cancelledHistory = await request('cleanings?from=2026-11-01&to=2026-11-30&status=done,cancelled');
  const cancelled = cancelledHistory.find((c) => c.id === upcoming.id);
  assert.equal(cancelled.cancelled_by, 'Chief');
  assert.match(cancelled.cancelled_at, /^2026-11-22 /);
  assert.equal(cancelled.cancelled_manually, 1);
  const cancelledAudit = await request(`cleaning-audit?cleaning_id=${upcoming.id}`);
  assert.equal(cancelledAudit.events[0].actor_name, 'Chief');
  assert.match(cancelledAudit.events[0].detail, /Гости попросили перенести/);
  await request('ical/sync', 'POST');
  assert.equal((await request(`cleanings/${upcoming.id}`)).status, 'cancelled');
  assert.deepEqual(await request('cleanings?from=2026-11-24&to=2026-11-24&status=unassigned'), []);

  // Синхронизация непосредственно перед нажатием «Начать» не забирает назначенную уборку.
  body = calendar(event('new-today', '20261121', '20261122'));
  await request('ical/sync', 'POST');
  const [today] = await request('cleanings?from=2026-11-22&to=2026-11-22&status=unassigned');
  await request(`cleanings/${today.id}`, 'PATCH', { json: { cleaner_id: Number(cleanerId) } });
  const asCleaner = { cookie: 'local-cleaner' };
  await request(`cleanings/${today.id}/accept`, 'POST', asCleaner);
  body = calendar();
  await request('ical/sync', 'POST');
  assert.equal((await request(`cleanings/${today.id}`)).booking_needs_review, 1);
  await request(`cleanings/${today.id}/start`, 'POST', asCleaner);
  await request('ical/sync', 'POST');
  await request(`cleanings/${today.id}/cancel`, 'POST', { status: 409 });
  await request(`cleanings/${today.id}`, 'PATCH', { json: { cleaner_id: null }, status: 409 });
  const active = await request(`cleanings/${today.id}`);
  assert.equal(active.status, 'in_progress');
  assert.equal(active.cancelled_at, null);
  await request(`cleanings/${today.id}/start`, 'POST', asCleaner);
  assert.equal((await request(`cleanings/${today.id}`)).started_at, active.started_at);

  // Восстановление старой ошибочно отменённой уборки возвращает её в работу.
  run("UPDATE cleanings SET status = 'cancelled' WHERE id = ?", today.id);
  await request(`cleanings/${today.id}`, 'PATCH', { json: {} });
  const restored = await request(`cleanings/${today.id}`);
  assert.equal(restored.status, 'in_progress');
  assert.equal(restored.started_at, active.started_at);

  await request(`cleanings/${today.id}/inspection`, 'POST', asCleaner);
  const item = restored.checklist.find((c) => !c.photo_required);
  await request(`checklist/${item.id}/toggle`, 'POST', asCleaner);
  await request(`cleanings/${today.id}/finish`, 'POST', { ...asCleaner, json: {} });
  const { events } = await request(`cleaning-audit?cleaning_id=${today.id}`);
  const blocked = events.find((e) => e.action === 'Отмена уборки');
  assert.equal(blocked.actor_name, 'Chief');
  assert.equal(blocked.outcome, 'blocked');
  assert.match(blocked.detail, /уже начала/);
  assert.equal(events.find((e) => e.action === 'Уборка начата').actor_name, 'Cleaner');
  assert.equal(events.find((e) => e.action === 'Отмечен пункт чек-листа').actor_role, 'cleaner');
  assert.equal(events[0].action, 'Уборка завершена');
  const review = events.find((e) => e.action === 'Назначение сохранено');
  assert.equal(review.actor_role, 'system');
  assert.match(review.detail, /выезд отсутствует/i);
  const sync = await request(`cleaning-audit?sync_id=${review.sync_id}`);
  assert.equal(sync.events.find((e) => e.id === review.sync_id).actor_name, 'Chief');
  await request('cleaning-audit', 'GET', { ...asCleaner, status: 403 });

  await request(`cleanings/${today.id}`, 'DELETE');
  const newCleaning = await request('cleanings', 'POST', { json: { date: '2026-11-30' } });
  assert.notEqual(newCleaning.id, today.id);
  const deleted = await request(`cleaning-audit?cleaning_id=${today.id}`);
  assert.equal(deleted.events[0].action, 'Уборка удалена');
  assert.equal(deleted.events[0].cleaning_exists, 0);
});

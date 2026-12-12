import { get, nowStr, run } from './db.js';

export const calendarActor = { name: 'Синхронизация iCal', role: 'system' };

export function recordCleaningEvent(c, actor, action, detail = null, outcome = 'applied', syncId = null) {
  const result = run(`INSERT INTO cleaning_audit
    (cleaning_id, cleaning_date, actor_id, actor_name, actor_role, action, detail, outcome, sync_id, happened_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`,
  c?.id ?? null, c?.date ?? null, actor.id ?? null, actor.name, actor.role, action, detail, outcome, syncId, nowStr());
  return Number(result.lastInsertRowid);
}

export const cleaningStatus = (status) => ({
  unassigned: 'не назначена', assigned: 'ждёт подтверждения', accepted: 'принята',
  declined: 'отказ', in_progress: 'в работе', done: 'завершена', cancelled: 'отменена',
}[status] ?? status);

export function describeCleaningEdit(before, after) {
  const changes = [];
  if (before.status !== after.status) changes.push(`${cleaningStatus(before.status)} → ${cleaningStatus(after.status)}`);
  if (before.date !== after.date) changes.push(`Дата: ${before.date} → ${after.date}`);
  if (before.cleaner_id !== after.cleaner_id) {
    const name = (id) => id ? (get('SELECT name FROM users WHERE id = ?', id)?.name || `№${id}`) : 'без назначения';
    changes.push(`Уборщица: ${name(before.cleaner_id)} → ${name(after.cleaner_id)}`);
  }
  for (const [key, label] of [['start_time','Начало'], ['end_time','Окончание'], ['type','Тип'], ['pay_amount','Оплата']]) {
    if (before[key] !== after[key]) changes.push(`${label}: ${before[key] ?? '—'} → ${after[key] ?? '—'}`);
  }
  if (before.note !== after.note) changes.push('Изменена заметка');
  return changes.join(' · ');
}

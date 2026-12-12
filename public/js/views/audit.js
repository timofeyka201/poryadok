import { act, api, clear, emptyState, h, row, segmented, shortDate } from '../core.js';

export async function auditView({ id, sync }) {
  const body = h('div.section');
  let scope = 'cleanings';
  let entries = [];
  let next = null;
  let request = 0;

  async function load(before = null) {
    const generation = ++request;
    const params = new URLSearchParams();
    if (id) params.set('cleaning_id', id);
    else if (sync) params.set('sync_id', sync);
    else params.set('scope', scope);
    if (before) params.set('before', before);
    const result = await api(`/cleaning-audit?${params}`);
    if (generation !== request) return;
    entries = before ? [...entries, ...result.events] : result.events;
    next = result.next;
    clear(body,
      entries.length ? h('div.group', entries.map(eventRow))
        : h('div.card', emptyState('clock', 'Записей пока нет')),
      next && h('button.btn.tinted.block', { style: { marginTop: '12px' },
        onclick: (event) => act(event.currentTarget, () => load(next)) }, 'Показать ещё'));
  }

  function eventRow(e) {
    const label = e.outcome === 'blocked' ? 'Заблокировано' : e.outcome === 'failed' ? 'Ошибка' : null;
    const source = e.cleaning_id && !id && `Уборка №${e.cleaning_id} · ${shortDate(e.cleaning_date)}${e.cleaning_exists ? '' : ' · удалена'}`;
    const role = { chief: 'Шеф', cleaner: 'Уборщица' }[e.actor_role];
    const actor = role ? `${role}: ${e.actor_name} (№${e.actor_id})` : e.actor_name;
    const at = e.happened_at;
    const runId = e.sync_id || (e.has_sync_details ? e.id : null);
    const link = runId && !sync ? `#/audit/sync/${runId}`
      : e.cleaning_exists && !id ? `#/cleaning/${e.cleaning_id}` : null;
    return row({
      icon: label ? 'alert' : 'clock', iconBg: label ? 'var(--orange)' : 'var(--blue)',
      title: label ? `${e.action} · ${label}` : e.action,
      sub: [source, `${actor} · ${shortDate(at)} ${at.slice(0, 4)}, ${at.slice(11, 19)}`, e.detail,
        runId && !sync && `Синхронизация №${runId}`].filter(Boolean).join('\n'),
      chevron: !!link,
      onclick: link ? () => { location.hash = link; } : null,
    });
  }

  await load();
  return {
    title: 'Журнал действий',
    back: id ? `#/cleaning/${id}` : '#/history',
    subtitle: id ? `Уборка №${id}` : sync ? `Синхронизация №${sync}` : 'Действия по уборкам и синхронизации',
    content: [!id && !sync && segmented([['cleanings', 'Уборки'], ['settings', 'Календари и настройки']], scope,
      (value) => { scope = value; act(null, () => load()); }), body],
  };
}

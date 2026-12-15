import { localeTag, t } from '../i18n';

export function shortTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const locale = localeTag();
  const days = Math.floor((startOfDay(new Date()) - startOfDay(d)) / 86_400_000);
  if (days <= 0) return d.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  if (days === 1) return t('time.yesterday');
  if (days < 7) return d.toLocaleDateString(locale, { weekday: 'long' });
  return d.toLocaleDateString(locale, { month: 'numeric', day: 'numeric' });
}

export function stamp(iso: string): string {
  const d = new Date(iso);
  const locale = localeTag();
  const time = d.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  const days = Math.floor((startOfDay(new Date()) - startOfDay(d)) / 86_400_000);
  if (days <= 0) return t('time.today', { time });
  if (days === 1) return t('time.yesterdayAt', { time });
  return `${d.toLocaleDateString(locale, { month: 'short', day: 'numeric' })} ${time}`;
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

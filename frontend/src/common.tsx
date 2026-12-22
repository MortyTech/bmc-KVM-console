import type { ReactNode } from 'react';
import { Badge, Text, makeStyles, tokens, type BadgeProps } from '@fluentui/react-components';
import type { Problem } from './api';

const COLORS: Record<string, BadgeProps['color']> = {
  On: 'success',
  OK: 'success',
  Up: 'success',
  LinkUp: 'success',
  Enabled: 'success',
  Inserted: 'brand',
  Warning: 'warning',
  Critical: 'danger',
};

export function StateBadge({ value }: { value?: string | null }) {
  if (!value) return <Muted>-</Muted>;
  return (
    <Badge appearance="tint" color={COLORS[value] ?? 'informative'}>
      {value}
    </Badge>
  );
}

const useStyles = makeStyles({
  muted: { color: tokens.colorNeutralForeground3 },
  error: { color: tokens.colorStatusDangerForeground1, overflowWrap: 'anywhere' },
});

export function Muted({ children, block }: { children: ReactNode; block?: boolean }) {
  return (
    <Text size={200} block={block} className={useStyles().muted}>
      {children}
    </Text>
  );
}

export function ErrorText({ children }: { children: ReactNode }) {
  return <Text className={useStyles().error}>{children}</Text>;
}

export const orDash = (v: ReactNode) => (v === null || v === undefined || v === '' ? <Muted>-</Muted> : v);

export const joined = (parts: (string | number | false | null | undefined)[]) => parts.filter(Boolean).join(' · ');

/** One line for the server list: part, what happened, when. */
export const problemText = (p: Problem) =>
  `${[p.component, p.message].filter(Boolean).join(': ') || p.severity}${p.time ? ` (${p.time.slice(0, 10)})` : ''}`;

export const size = (gb?: number | null) =>
  gb == null ? '-' : gb >= 1000 ? `${(gb / 1024).toFixed(2)} TiB` : `${gb} GiB`;

export const speed = (mbps?: number | null) =>
  !mbps ? null : mbps >= 1000 ? `${mbps / 1000} Gb/s` : `${mbps} Mb/s`;

/** The panel is plain http, where navigator.clipboard does not exist: fall back to a hidden textarea. */
export async function copyText(text: string) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
  const area = document.createElement('textarea');
  area.value = text;
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand('copy');
  area.remove();
  if (!ok) throw new Error('copy failed');
}

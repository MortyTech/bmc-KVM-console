import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  Button,
  Link,
  Spinner,
  Subtitle1,
  Tooltip,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import {
  AddRegular,
  ArrowClockwiseRegular,
  ServerRegular,
  WeatherMoonRegular,
  WeatherSunnyRegular,
} from '@fluentui/react-icons';
import { api, errorText, type Server } from './api';
import { Muted } from './common';
import { useFeedback } from './feedback';
import { ServerDialog } from './ServerDialog';
import { ServerList } from './ServerList';
import { ServerPage } from './ServerPage';
import type { ServerHandlers } from './ServerActions';
import { MediaDialog } from './VirtualMedia';

const useStyles = makeStyles({
  header: {
    position: 'sticky',
    top: 0,
    zIndex: 10,
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spacingHorizontalS,
    padding: `${tokens.spacingVerticalM} ${tokens.spacingHorizontalXXL}`,
    backgroundColor: tokens.colorNeutralBackground1,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  brand: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spacingHorizontalS,
    marginRight: 'auto',
    color: tokens.colorNeutralForeground1,
    whiteSpace: 'nowrap',
  },
  logo: { fontSize: '24px', color: tokens.colorBrandForeground1 },
  main: { padding: tokens.spacingHorizontalXXL, maxWidth: '1680px', margin: '0 auto' },
});

function useHash() {
  return useSyncExternalStore(
    (cb) => {
      addEventListener('hashchange', cb);
      return () => removeEventListener('hashchange', cb);
    },
    () => location.hash,
  );
}

export function App({ dark, onToggleTheme }: { dark: boolean; onToggleTheme: () => void }) {
  const styles = useStyles();
  const { ask, notify } = useFeedback();
  const [servers, setServers] = useState<Server[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [mediaVersion, setMediaVersion] = useState(0);
  const [editing, setEditing] = useState<{ server: Server | null } | null>(null);
  const [mediaFor, setMediaFor] = useState<Server | null>(null);
  const run = useRef(0);

  const load = useCallback(async () => {
    const me = ++run.current; // a newer load makes the answers of an older one stale
    const patch = (id: number, p: Partial<Server>) => {
      if (me === run.current) setServers((l) => l && l.map((s) => (s.id === id ? { ...s, ...p, loading: false } : s)));
    };
    setRefreshing(true);
    try {
      const list = await api.servers();
      if (me !== run.current) return;
      // keep what is already known about each server so rows do not blank out while refreshing
      setServers((old) => list.map((s) => ({ ...old?.find((o) => o.id === s.id), ...s, loading: true })));
      await Promise.all(
        list.map((s) =>
          api.status(s.id).then(
            async (r) => {
              const unhealthy = !r.error && !!r.health && r.health !== 'OK';
              patch(s.id, unhealthy ? r : { ...r, problems: undefined });
              if (!unhealthy) return;
              // the reason is an extra: without it the badge alone is still right, and the Health tab shows the error
              const h = await api.health(s.id).catch(() => null);
              if (h) patch(s.id, { problems: h.problems });
            },
            (e) => patch(s.id, { error: errorText(e) }),
          ),
        ),
      );
    } catch (e) {
      notify(errorText(e), true);
    } finally {
      if (me === run.current) setRefreshing(false);
    }
  }, [notify]);

  useEffect(() => {
    load();
  }, [load]);

  const match = useHash().match(/^#server\/(\d+)(?:\/(\w+))?$/);
  const id = match ? Number(match[1]) : null;
  const current = servers?.find((s) => s.id === id);

  useEffect(() => {
    document.title = current ? `${current.name} · BMC Console` : 'BMC Console';
  }, [current?.name]);
  useEffect(() => scrollTo(0, 0), [id]);

  const refresh = () => {
    load();
    setGeneration((g) => g + 1);
  };

  const handlers: ServerHandlers = {
    onChanged: load,
    onEdit: (server) => setEditing({ server }),
    onMedia: setMediaFor,
    onDelete: async (s) => {
      const ok = await ask({
        title: `Delete ${s.name}?`,
        message: 'The server is removed from the panel only. The server itself is not touched.',
        action: 'Delete',
        danger: true,
      });
      if (!ok) return;
      try {
        await api.remove(s.id);
        notify(`${s.name} deleted`);
        location.hash = '';
        load();
      } catch (e) {
        notify(errorText(e), true);
      }
    },
  };

  return (
    <>
      <header className={styles.header}>
        <Link href="#" appearance="subtle" className={styles.brand}>
          <ServerRegular className={styles.logo} />
          <Subtitle1>BMC Console</Subtitle1>
        </Link>
        <Tooltip content={dark ? 'Light theme' : 'Dark theme'} relationship="label">
          <Button
            appearance="subtle"
            icon={dark ? <WeatherSunnyRegular /> : <WeatherMoonRegular />}
            onClick={onToggleTheme}
          />
        </Tooltip>
        <Button
          icon={refreshing ? <Spinner size="tiny" /> : <ArrowClockwiseRegular />}
          disabled={refreshing}
          onClick={refresh}
        >
          Refresh
        </Button>
        <Button appearance="primary" icon={<AddRegular />} onClick={() => setEditing({ server: null })}>
          Add server
        </Button>
      </header>
      <main className={styles.main}>
        {id === null ? (
          <ServerList servers={servers} {...handlers} />
        ) : current ? (
          <ServerPage key={`${id}-${generation}`} server={current} tab={match?.[2] ?? 'overview'} mediaVersion={mediaVersion} {...handlers} />
        ) : servers ? (
          <Muted>
            This server is not in the panel. <Link href="#">All servers</Link>
          </Muted>
        ) : (
          <Spinner />
        )}
      </main>
      {editing && <ServerDialog server={editing.server} onClose={() => setEditing(null)} onSaved={load} />}
      {mediaFor && (
        <MediaDialog
          server={mediaFor}
          onClose={() => setMediaFor(null)}
          onChanged={() => setMediaVersion((v) => v + 1)}
        />
      )}
    </>
  );
}

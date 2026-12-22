import { useEffect, useState, type ReactNode } from 'react';
import {
  Breadcrumb,
  BreadcrumbButton,
  BreadcrumbDivider,
  BreadcrumbItem,
  Card,
  CounterBadge,
  ProgressBar,
  Spinner,
  Switch,
  Tab,
  TabList,
  Text,
  Title2,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import { api, errorText, type Inventory, type Ipmi, type Load, type Server } from './api';
import { ErrorText, Muted, StateBadge, joined, orDash } from './common';
import { useFeedback } from './feedback';
import { HealthTab } from './Health';
import { Network, Pcie, Storage } from './Inventory';
import { ServerActions, type ServerHandlers } from './ServerActions';
import { VirtualMedia } from './VirtualMedia';

const useStyles = makeStyles({
  head: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: tokens.spacingHorizontalL,
    marginTop: tokens.spacingVerticalS,
  },
  title: { display: 'flex', alignItems: 'center', gap: tokens.spacingHorizontalM, flexWrap: 'wrap' },
  tabs: { marginTop: tokens.spacingVerticalM, marginBottom: tokens.spacingVerticalL, marginLeft: '-10px' },
  tabLabel: { display: 'inline-flex', alignItems: 'center', gap: tokens.spacingHorizontalXS },
  overview: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 560px), 1fr))',
    gap: tokens.spacingHorizontalL,
    alignItems: 'start',
  },
  wide: { gridColumn: '1 / -1' },
  column: { display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalL },
  meters: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
    gap: tokens.spacingHorizontalXXL,
  },
  meter: { display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalXS },
  props: {
    display: 'grid',
    gridTemplateColumns: 'max-content minmax(0, 1fr)',
    columnGap: tokens.spacingHorizontalXXL,
    rowGap: tokens.spacingVerticalS,
    margin: 0,
    '& dt': { color: tokens.colorNeutralForeground3 },
    '& dd': { margin: 0, overflowWrap: 'anywhere' },
  },
});

function Section({ title, info, className, children }: { title: string; info?: string; className?: string; children: ReactNode }) {
  return (
    <Card className={className}>
      <div>
        <Text as="h2" size={400} weight="semibold" block style={{ margin: 0 }}>
          {title}
        </Text>
        {info && <Muted>{info}</Muted>}
      </div>
      {children}
    </Card>
  );
}

function Meter({ label, value, hint }: { label: string; value: number | null; hint?: string }) {
  const styles = useStyles();
  const v = value == null ? null : Math.max(0, Math.min(100, value));
  return (
    <div className={styles.meter}>
      <Muted>{label}</Muted>
      <Text size={600} weight="semibold">
        {v == null ? '-' : `${v}%`}
      </Text>
      <ProgressBar
        aria-label={label}
        thickness="large"
        value={(v ?? 0) / 100}
        color={v == null || v < 60 ? 'brand' : v < 85 ? 'warning' : 'error'}
      />
      {hint && <Muted>{hint}</Muted>}
    </div>
  );
}

function LoadSection({ id, className }: { id: number; className: string }) {
  const styles = useStyles();
  const [load, setLoad] = useState<Load | null>(null);
  const [error, setError] = useState('');
  const [at, setAt] = useState('');

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const l = await api.load(id);
        if (!live) return;
        setLoad(l);
        setAt(new Date().toLocaleTimeString());
        setError('');
      } catch (e) {
        if (!live) return;
        setError(errorText(e));
      }
      timer = setTimeout(poll, 15000);
    };
    poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [id]);

  const p = load?.power ?? {};
  return (
    <Section
      className={className}
      title="Load"
      info={joined([
        'measured by the BMC, refreshed every 15 s',
        at && `updated ${at}`,
        load?.cpu === 0 && load.memory === 0 && 'the BMC reports the server as idle',
      ])}
    >
      {!load ? (
        error ? <ErrorText>{error}</ErrorText> : <Spinner size="tiny" label="Reading…" style={{ justifyContent: 'start' }} />
      ) : (
        <div className={styles.meters}>
          <Meter
            label="CPU"
            value={load.cpu}
            hint={load.cpu_power_w?.length ? `package power ${load.cpu_power_w.join(' / ')} W` : undefined}
          />
          <Meter label="Memory bus" value={load.memory} hint="bandwidth, not RAM allocated" />
          <Meter label="I/O" value={load.io} />
          {load.system != null && <Meter label="System" value={load.system} hint="overall" />}
          <div className={styles.meter}>
            <Muted>Power draw</Muted>
            <Text size={600} weight="semibold">
              {p.now == null ? '-' : `${p.now} W`}
            </Text>
            {p.avg != null && (
              <Muted>
                {`avg ${p.avg} · min ${p.min} · max ${p.max} W`}
                {p.interval_min ? ` (last ${p.interval_min} min)` : ''}
              </Muted>
            )}
          </div>
        </div>
      )}
    </Section>
  );
}

function IpmiSection({ server }: { server: Server }) {
  const { ask, notify } = useFeedback();
  const [ipmi, setIpmi] = useState<Ipmi | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api.ipmi(server.id).then(
      (r) => live && setIpmi(r),
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [server.id]);

  const change = async (on: boolean) => {
    const target = `the BMC of ${server.name} (${server.address})`;
    const ok = await ask({
      title: `${on ? 'Enable' : 'Disable'} IPMI over LAN`,
      message: on
        ? `IPMI over LAN will be enabled on ${target}.`
        : `IPMI over LAN will be disabled on ${target}. Tools that use IPMI (ipmitool, fencing agents, monitoring) will stop working for this server.`,
      action: on ? 'Enable' : 'Disable',
      danger: !on,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await api.setIpmi(server.id, on);
      setIpmi(r);
      notify(`${server.name}: IPMI over LAN ${r.enabled ? 'enabled' : 'disabled'}`);
    } catch (e) {
      notify(`${server.name}: ${errorText(e)}`, true);
    }
    setBusy(false);
  };

  return (
    <Section title="IPMI over LAN">
      {error ? (
        <ErrorText>{error}</ErrorText>
      ) : !ipmi ? (
        <Spinner size="tiny" label="Reading…" style={{ justifyContent: 'start' }} />
      ) : (
        <Switch
          checked={!!ipmi.enabled}
          disabled={busy}
          onChange={(_, d) => change(d.checked)}
          label={joined([ipmi.enabled ? 'Enabled' : 'Disabled', ipmi.port && `UDP port ${ipmi.port}`])}
        />
      )}
    </Section>
  );
}

/** Remounted (by key) for every server and on Refresh, so everything is read again from the BMC. */
export function ServerPage({
  server,
  tab,
  mediaVersion,
  ...handlers
}: { server: Server; tab: string; mediaVersion: number } & ServerHandlers) {
  const styles = useStyles();
  const [healthSeen, setHealthSeen] = useState(false); // the log is read when its tab is first opened
  if (tab === 'health' && !healthSeen) setHealthSeen(true);
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    api.inventory(server.id).then(
      (r) => live && setInventory(r),
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [server.id]);

  const facts: [string, ReactNode][] = [
    ['BMC address', `${server.address}:${server.port}`],
    ['Model', server.model && `${server.brand} ${server.model}`],
    ['Serial number', server.serial],
    ['CPU', server.cpu],
    ['Memory', server.memory_gib != null && `${server.memory_gib} GiB`],
    ['BIOS', server.bios],
    ['Notes', server.notes],
  ];
  const tabs: [string, string, number | undefined][] = [
    ['overview', 'Overview', undefined],
    ['health', 'Health', server.problems?.length],
    ['storage', 'Storage', inventory?.storage.reduce((n, c) => n + c.drives.length, 0)],
    ['network', 'Network', inventory?.network.length],
    ['pcie', 'PCIe devices', inventory?.pcie.length],
  ];

  return (
    <>
      <Breadcrumb aria-label="Breadcrumb">
        <BreadcrumbItem>
          <BreadcrumbButton href="#">Servers</BreadcrumbButton>
        </BreadcrumbItem>
        <BreadcrumbDivider />
        <BreadcrumbItem>
          <BreadcrumbButton current>{server.name}</BreadcrumbButton>
        </BreadcrumbItem>
      </Breadcrumb>
      <div className={styles.head}>
        <div className={styles.title}>
          <Title2 as="h1" style={{ margin: 0 }}>
            {server.name}
          </Title2>
          {server.power && <StateBadge value={server.power} />}
          {server.health && <StateBadge value={server.health} />}
        </div>
        <ServerActions server={server} {...handlers} />
      </div>
      {server.error && <ErrorText>{server.error}</ErrorText>}
      <TabList
        className={styles.tabs}
        selectedValue={tab}
        onTabSelect={(_, d) => location.replace(`#server/${server.id}/${d.value}`)}
      >
        {tabs.map(([value, label, n]) => (
          <Tab key={value} value={value}>
            <span className={styles.tabLabel}>
              {label}
              {n !== undefined && <CounterBadge count={n} showZero appearance="filled" color={value === 'health' ? 'danger' : 'informative'} size="small" />}
            </span>
          </Tab>
        ))}
      </TabList>
      {/* Hidden, not unmounted: switching tabs must not read the BMC again or lose a typed address */}
      <div className={styles.overview} style={tab === 'overview' ? undefined : { display: 'none' }}>
        <LoadSection id={server.id} className={styles.wide} />
        <div className={styles.column}>
          <Section title="Hardware">
            <dl className={styles.props}>
              {facts.map(([k, v]) => (
                <div key={k} style={{ display: 'contents' }}>
                  <dt>{k}</dt>
                  <dd>{orDash(v || null)}</dd>
                </div>
              ))}
            </dl>
          </Section>
          <IpmiSection server={server} />
        </div>
        <Section title="Virtual media (CD/DVD from a URL)">
          <VirtualMedia key={mediaVersion} server={server} />
        </Section>
      </div>
      {healthSeen && (
        <div style={tab === 'health' ? undefined : { display: 'none' }}>
          <HealthTab server={server} onChanged={handlers.onChanged} />
        </div>
      )}
      {['storage', 'network', 'pcie'].includes(tab) &&
        (error ? (
          <ErrorText>{error}</ErrorText>
        ) : !inventory ? (
          <Spinner label="Reading from the BMC… (10–20 s)" style={{ padding: 48 }} />
        ) : (
          <>
            {inventory.errors.map((e) => (
              <div key={e}>
                <ErrorText>{e}</ErrorText>
              </div>
            ))}
            {tab === 'storage' && <Storage items={inventory.storage} />}
            {tab === 'network' && <Network items={inventory.network} />}
            {tab === 'pcie' && <Pcie items={inventory.pcie} />}
          </>
        ))}
    </>
  );
}

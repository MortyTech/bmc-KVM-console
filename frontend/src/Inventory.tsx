import { Fragment, type ReactNode } from 'react';
import {
  Button,
  Card,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
  Tooltip,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import { CopyRegular } from '@fluentui/react-icons';
import { errorText, type Adapter, type Controller, type PcieDevice } from './api';
import { Muted, StateBadge, copyText, joined, orDash, size, speed } from './common';
import { useFeedback } from './feedback';

const useStyles = makeStyles({
  stack: { display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalL },
  head: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: tokens.spacingHorizontalS },
  scroll: { overflowX: 'auto' },
  table: { minWidth: '760px' },
  cell: { overflowWrap: 'anywhere', paddingTop: tokens.spacingVerticalXS, paddingBottom: tokens.spacingVerticalXS },
});

function Grid({ label, columns, rows }: { label: string; columns: string[]; rows: ReactNode[][] }) {
  const styles = useStyles();
  if (!rows.length) return <Muted>None</Muted>;
  return (
    <div className={styles.scroll}>
      <Table size="small" className={styles.table} aria-label={label}>
        <TableHeader>
          <TableRow>
            {columns.map((c) => (
              <TableHeaderCell key={c}>
                <Text size={200} weight="semibold">
                  {c}
                </Text>
              </TableHeaderCell>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r, i) => (
            <TableRow key={i}>
              {r.map((c, j) => (
                <TableCell key={j} className={styles.cell}>
                  <div>{orDash(c)}</div>
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function Heading({ name, health, info }: { name: string; health?: string | null; info: string }) {
  return (
    <div className={useStyles().head}>
      <Text size={400} weight="semibold">
        {name}
      </Text>
      <StateBadge value={health} />
      <Muted>{info}</Muted>
    </div>
  );
}

export function Storage({ items }: { items: Controller[] }) {
  const styles = useStyles();
  if (!items.length) return <Muted>No storage controller with disks found.</Muted>;
  return (
    <div className={styles.stack}>
      {items.map((c, i) => (
        <Card key={i}>
          <Heading
            name={c.name}
            health={c.health}
            info={joined([
              c.location,
              c.mode && `mode ${c.mode}`,
              c.firmware && `firmware ${c.firmware}`,
              c.cache_mb && `cache ${c.cache_mb} MB`,
            ])}
          />
          <Text weight="semibold">Arrays / virtual disks ({c.volumes.length})</Text>
          <Grid
            label={`Virtual disks of ${c.name}`}
            columns={['Name', 'RAID', 'Size', 'Health', 'Disks']}
            rows={c.volumes.map((v) => [
              v.name,
              v.raid,
              size(v.capacity_gb),
              <StateBadge value={v.health} />,
              v.drives.join(', '),
            ])}
          />
          <Text weight="semibold">Physical disks ({c.drives.length})</Text>
          <Grid
            label={`Physical disks of ${c.name}`}
            columns={['Disk', 'Model', 'Serial', 'Type', 'Size', 'Role', 'Life left', 'Health']}
            rows={c.drives.map((d) => [
              d.name,
              [d.manufacturer, d.model].filter(Boolean).join(' '),
              d.serial && <Text font="monospace">{d.serial}</Text>,
              joined([d.media, d.protocol, d.speed_gbs && `${d.speed_gbs} Gb/s`]),
              size(d.capacity_gb),
              d.role,
              <>
                {d.life_left == null ? '-' : `${d.life_left}%`}
                {!!d.power_on_hours && <Muted block>{d.power_on_hours} h on</Muted>}
              </>,
              <>
                <StateBadge value={d.failure_predicted ? 'Warning' : d.health} />
                {!!d.temp_c && <Muted> {d.temp_c}°C</Muted>}
              </>,
            ])}
          />
        </Card>
      ))}
    </div>
  );
}

export function Network({ items }: { items: Adapter[] }) {
  const styles = useStyles();
  const { notify } = useFeedback();
  if (!items.length) return <Muted>No network adapter found.</Muted>;
  const copy = (mac: string) =>
    copyText(mac).then(
      () => notify(`Copied ${mac}`),
      (e) => notify(errorText(e), true),
    );
  return (
    <div className={styles.stack}>
      {items.map((a, i) => (
        <Card key={i}>
          <Heading
            name={a.name}
            health={a.health}
            info={joined([
              a.location,
              a.manufacturer,
              a.firmware && `firmware ${a.firmware}`,
              a.part_number && `P/N ${a.part_number}`,
              a.serial && a.serial !== 'N/A' && `S/N ${a.serial}`,
            ])}
          />
          <Grid
            label={`Ports of ${a.name}`}
            columns={['Port', 'Type', 'MAC / WWPN', 'Link', 'Speed']}
            rows={a.ports.map((p) => [
              p.port,
              p.type,
              p.mac && (
                <>
                  <Text font="monospace">{p.mac}</Text>
                  <Tooltip content={`Copy ${p.mac}`} relationship="label">
                    <Button size="small" appearance="subtle" icon={<CopyRegular />} onClick={() => copy(p.mac!)} />
                  </Tooltip>
                </>
              ),
              <StateBadge value={p.link} />,
              speed(p.speed_mbps),
            ])}
          />
        </Card>
      ))}
    </div>
  );
}

export function Pcie({ items }: { items: PcieDevice[] }) {
  if (!items.length) return <Muted>No PCIe device reported.</Muted>;
  return (
    <Card>
      <Grid
        label="PCIe devices"
        columns={['Slot', 'Device', 'Type', 'Link', 'Firmware', 'Health']}
        rows={items.map((d) => [
          d.slot,
          <Fragment>
            {d.name}
            {d.model && d.model !== d.name && <Muted block>{d.model}</Muted>}
            {d.manufacturer && <Muted block>{d.manufacturer}</Muted>}
          </Fragment>,
          d.type,
          d.link,
          d.firmware,
          <StateBadge value={d.health} />,
        ])}
      />
    </Card>
  );
}

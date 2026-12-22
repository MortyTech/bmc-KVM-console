import { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Card,
  Dropdown,
  Option,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import { ArrowDownloadRegular, DeleteRegular } from '@fluentui/react-icons';
import { api, errorText, type Health, type LogEntry, type Server } from './api';
import { ErrorText, Muted, StateBadge, joined } from './common';
import { useFeedback } from './feedback';

const useStyles = makeStyles({
  stack: { display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalL },
  problem: {
    display: 'grid',
    gridTemplateColumns: 'max-content minmax(0, 1fr)',
    columnGap: tokens.spacingHorizontalM,
    alignItems: 'start',
    overflowWrap: 'anywhere',
  },
  pre: { whiteSpace: 'pre-line' },
  parts: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))',
    gap: `${tokens.spacingVerticalM} ${tokens.spacingHorizontalXXL}`,
  },
  part: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: tokens.spacingHorizontalS },
  bar: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: tokens.spacingHorizontalS },
  grow: { marginRight: 'auto' },
  filter: { minWidth: '190px' },
  scroll: { overflowX: 'auto' },
  table: { minWidth: '700px' },
  time: { width: '170px' },
  severity: { width: '110px' },
  state: { width: '130px' },
  cell: { overflowWrap: 'anywhere', paddingTop: tokens.spacingVerticalXS, paddingBottom: tokens.spacingVerticalXS },
});

const PAGE = 100;

function csv(entries: LogEntry[]) {
  // a leading = + - @ would be run as a formula by spreadsheet programs
  const field = (v: unknown) => `"${String(v ?? '').replace(/^([=+\-@])/, "'$1").replaceAll('"', '""')}"`;
  const rows = entries.map((e) => [e.time, e.severity, e.category, e.message, e.action, e.repaired]);
  return [['Time (BMC clock)', 'Severity', 'Category', 'Message', 'Recommended action', 'Repaired'], ...rows]
    .map((r) => r.map(field).join(','))
    .join('\r\n');
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob(['\ufeff', text], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Title({ children }: { children: string }) {
  return (
    <Text as="h2" size={400} weight="semibold" style={{ margin: 0 }}>
      {children}
    </Text>
  );
}

/** Why the server is not OK: active problems, state of every part, hardware event log. */
export function HealthTab({ server, onChanged }: { server: Server; onChanged: () => void }) {
  const styles = useStyles();
  const { ask, notify } = useFeedback();
  const [data, setData] = useState<Health | null>(null);
  const [error, setError] = useState('');
  const [all, setAll] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const [clearing, setClearing] = useState(false);

  const read = useCallback(
    () =>
      api.health(server.id).then(
        (h) => {
          setData(h);
          setError('');
        },
        (e) => setError(errorText(e)),
      ),
    [server.id],
  );
  useEffect(() => {
    read();
  }, [read]);

  if (error) return <ErrorText>{error}</ErrorText>;
  if (!data) return <Spinner label="Reading from the BMC…" style={{ padding: 48 }} />;

  const events = all ? data.events : data.events.filter((e) => e.severity !== 'OK');
  const hasState = data.events.some((e) => e.repaired !== null);
  const logFailed = data.errors.some((e) => e.startsWith('event log'));

  const clear = async () => {
    const ok = await ask({
      title: 'Clear the event log',
      message: `All ${data.events.length} entries will be deleted from the BMC of ${server.name}. This cannot be undone: download the CSV first if you need them. It removes the record, not the cause of a problem.`,
      action: 'Clear log',
      danger: true,
    });
    if (!ok) return;
    setClearing(true);
    try {
      await api.clearLog(server.id);
      notify(`${server.name}: event log cleared`);
      await read();
      setTimeout(() => {
        read(); // the BMC needs a few seconds to update its health
        onChanged();
      }, 5000);
    } catch (e) {
      notify(`${server.name}: ${errorText(e)}`, true);
    }
    setClearing(false);
  };

  return (
    <div className={styles.stack}>
      {data.errors.map((e) => (
        <ErrorText key={e}>{e}</ErrorText>
      ))}
      <Card>
        <Title>Active problems</Title>
        {!data.problems.length && (
          <Muted>{data.health === 'OK' ? 'None' : `The BMC reports ${data.health} without giving a reason.`}</Muted>
        )}
        {data.problems.map((p, i) => (
          <div key={i} className={styles.problem}>
            <StateBadge value={p.severity} />
            <div>
              <Text block weight="semibold">
                {p.component ?? 'Unknown part'}
              </Text>
              <Text block>{p.message ?? 'No matching entry in the event log.'}</Text>
              <Muted block>
                {joined([p.time, p.count > 1 && `logged ${p.count} times since ${p.first?.slice(0, 10)}`])}
              </Muted>
              {p.action && (
                <Text block size={200} className={styles.pre}>
                  {`Recommended: ${p.action}`}
                </Text>
              )}
            </div>
          </div>
        ))}
        {data.log_only && (
          <Muted>
            {`All parts report OK now. The server stays ${data.health} because of this recorded event, until the event log is cleared.`}
          </Muted>
        )}
      </Card>
      <Card>
        <Title>Parts</Title>
        <div className={styles.parts}>
          {data.parts.map((p) => (
            <div key={p.name} className={styles.part}>
              <div>
                <Text block>{p.name}</Text>
                {p.detail && <Muted block>{p.detail}</Muted>}
              </div>
              <StateBadge value={p.health} />
            </div>
          ))}
        </div>
      </Card>
      <Card>
        <div className={styles.bar}>
          <div className={styles.grow}>
            <Title>Event log</Title>
            <Muted block>{`${events.length} of ${data.events.length} entries, times are the BMC's clock`}</Muted>
          </div>
          <Dropdown
            className={styles.filter}
            aria-label="Severity"
            value={all ? 'All entries' : 'Critical and Warning'}
            selectedOptions={[all ? 'all' : 'bad']}
            onOptionSelect={(_, d) => {
              setAll(d.optionValue === 'all');
              setShown(PAGE);
            }}
          >
            <Option value="bad">Critical and Warning</Option>
            <Option value="all">All entries</Option>
          </Dropdown>
          <Button
            icon={<ArrowDownloadRegular />}
            disabled={!data.events.length}
            onClick={() => download(`${server.name.replace(/[^\w-]+/g, '_')}-event-log.csv`, csv(data.events))}
          >
            Download CSV
          </Button>
          <Button icon={<DeleteRegular />} disabledFocusable={clearing || !data.events.length} onClick={clear}>
            {clearing ? 'Clearing…' : 'Clear log'}
          </Button>
        </div>
        {!events.length ? (
          !logFailed && <Muted>No entries</Muted>
        ) : (
          <div className={styles.scroll}>
            <Table size="small" className={styles.table} aria-label="Event log">
              <TableHeader>
                <TableRow>
                  <TableHeaderCell className={styles.time}>Time</TableHeaderCell>
                  <TableHeaderCell className={styles.severity}>Severity</TableHeaderCell>
                  <TableHeaderCell>Message</TableHeaderCell>
                  {hasState && <TableHeaderCell className={styles.state}>Repaired</TableHeaderCell>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {events.slice(0, shown).map((e) => (
                  <TableRow key={e.id}>
                    <TableCell className={styles.time}>{e.time ?? '-'}</TableCell>
                    <TableCell className={styles.severity}>
                      <StateBadge value={e.severity} />
                    </TableCell>
                    <TableCell className={styles.cell}>{e.message}</TableCell>
                    {hasState && (
                      <TableCell className={styles.state}>
                        {e.repaired === null ? '-' : e.repaired ? 'Yes' : 'Not marked'}
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {events.length > shown && (
          <div>
            <Button onClick={() => setShown((n) => n + PAGE)}>{`Show more (${events.length - shown} left)`}</Button>
          </div>
        )}
      </Card>
    </div>
  );
}

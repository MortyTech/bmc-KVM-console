import { useState } from 'react';
import {
  Badge,
  Input,
  Link,
  Skeleton,
  SkeletonItem,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
  Tooltip,
  makeStyles,
  mergeClasses,
  tokens,
} from '@fluentui/react-components';
import { ChevronRightRegular, SearchRegular, WarningFilled } from '@fluentui/react-icons';
import type { Server } from './api';
import { ErrorText, Muted, StateBadge, joined, problemText } from './common';
import { ServerActions, type ServerHandlers } from './ServerActions';

const useStyles = makeStyles({
  bar: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: tokens.spacingHorizontalL,
    marginBottom: tokens.spacingVerticalL,
  },
  search: { width: '320px', maxWidth: '100%' },
  frame: {
    overflowX: 'auto',
    backgroundColor: tokens.colorNeutralBackground1,
    borderRadius: tokens.borderRadiusLarge,
    boxShadow: tokens.shadow4,
  },
  table: { minWidth: '1180px', tableLayout: 'auto' },
  row: { cursor: 'pointer' },
  cell: { paddingTop: tokens.spacingVerticalM, paddingBottom: tokens.spacingVerticalM },
  actions: { width: '1%', cursor: 'default' },
  // a badge that opens something: icon, arrow, and a solid fill on hover, unlike the plain state badges
  badgeLink: { borderRadius: tokens.borderRadiusCircular, ':hover': { textDecorationLine: 'none' } },
  badge: { cursor: 'pointer', whiteSpace: 'nowrap', transitionProperty: 'background-color, color', transitionDuration: '100ms' },
  chevron: { marginLeft: '2px', fontSize: '12px' },
  critical: {
    ':hover': { backgroundColor: tokens.colorStatusDangerBackground3, color: tokens.colorNeutralForegroundOnBrand },
  },
  warning: {
    ':hover': { backgroundColor: tokens.colorStatusWarningBackground3, color: tokens.colorNeutralForeground1Static },
  },
  empty: { padding: '48px', textAlign: 'center' },
});

export function ServerList({ servers, ...handlers }: { servers: Server[] | null } & ServerHandlers) {
  const styles = useStyles();
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const shown = (servers ?? []).filter((s) =>
    [s.name, s.address, s.brand, s.model, s.serial, s.notes].some((v) => v?.toLowerCase().includes(q)),
  );
  const count = (test: (s: Server) => boolean) => (servers ?? []).filter(test).length;
  const failed = count((s) => !!s.error);

  return (
    <>
      <div className={styles.bar}>
        <Input
          className={styles.search}
          type="search"
          contentBefore={<SearchRegular />}
          placeholder="Search name, address, model, serial"
          aria-label="Search servers"
          value={query}
          onChange={(_, d) => setQuery(d.value)}
        />
        {servers && (
          <Muted>
            {joined([
              `${servers.length} servers`,
              `${count((s) => s.power === 'On')} on`,
              `${count((s) => s.power === 'Off')} off`,
              failed > 0 && `${failed} unreachable`,
            ])}
          </Muted>
        )}
      </div>
      <div className={styles.frame}>
        <Table className={styles.table} aria-label="Servers">
          <TableHeader>
            <TableRow>
              {['Name', 'Address', 'Hardware', 'Power', 'Health', 'Actions'].map((h) => (
                <TableHeaderCell key={h}>
                  <Text weight="semibold">{h}</Text>
                </TableHeaderCell>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((s) => (
              <TableRow key={s.id} className={styles.row} onClick={() => (location.hash = `server/${s.id}`)}>
                <TableCell className={styles.cell}>
                  <Link href={`#server/${s.id}`} onClick={(e) => e.stopPropagation()}>
                    <Text weight="semibold">{s.name}</Text>
                  </Link>
                  {s.notes && <Muted block>{s.notes}</Muted>}
                </TableCell>
                <TableCell className={styles.cell}>
                  {s.address}:{s.port}
                </TableCell>
                <TableCell className={styles.cell}>
                  {s.error ? (
                    <ErrorText>{s.error}</ErrorText>
                  ) : s.model ? (
                    <>
                      <Text block>{`${s.brand} ${s.model}`}</Text>
                      <Muted block>{joined([s.serial, s.cpu, `${s.memory_gib} GiB`, s.bios && `BIOS ${s.bios}`])}</Muted>
                    </>
                  ) : (
                    <Skeleton aria-label="Loading">
                      <SkeletonItem />
                    </Skeleton>
                  )}
                </TableCell>
                <TableCell>
                  <StateBadge value={s.power} />
                </TableCell>
                <TableCell>
                  {s.health && s.health !== 'OK' ? (
                    <Tooltip
                      content={
                        <span style={{ whiteSpace: 'pre-line' }}>
                          {s.problems?.map(problemText).join('\n') || 'Show the reason'}
                        </span>
                      }
                      relationship="description"
                    >
                      <Link
                        className={styles.badgeLink}
                        href={`#server/${s.id}/health`}
                        aria-label={`${s.health}: health of ${s.name}`}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Badge
                          className={mergeClasses(styles.badge, s.health === 'Critical' ? styles.critical : styles.warning)}
                          appearance="tint"
                          color={s.health === 'Critical' ? 'danger' : 'warning'}
                          icon={<WarningFilled />}
                        >
                          {s.health}
                          <ChevronRightRegular className={styles.chevron} />
                        </Badge>
                      </Link>
                    </Tooltip>
                  ) : (
                    <StateBadge value={s.health} />
                  )}
                </TableCell>
                {/* Menus render in a portal, but React events still bubble here: keep them from opening the row */}
                <TableCell className={styles.actions} onClick={(e) => e.stopPropagation()}>
                  <ServerActions server={s} {...handlers} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {servers && !shown.length && (
          <div className={styles.empty}>
            <Muted>{servers.length ? 'No server matches the search.' : 'No servers yet. Click "Add server".'}</Muted>
          </div>
        )}
      </div>
    </>
  );
}

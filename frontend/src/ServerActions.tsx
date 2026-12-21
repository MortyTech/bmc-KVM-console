import { useState } from 'react';
import {
  Button,
  Menu,
  MenuButton,
  MenuDivider,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Tooltip,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import {
  DeleteRegular,
  DesktopRegular,
  EditRegular,
  MoreHorizontalRegular,
  GlobeRegular,
  PowerRegular,
  ArrowEnterRegular,
} from '@fluentui/react-icons';
import { api, errorText, type Server } from './api';
import { useFeedback } from './feedback';

const POWER: [string, string][] = [
  ['on', 'Power on'],
  ['shutdown', 'Graceful shutdown'],
  ['restart', 'Graceful restart'],
];
const FORCED: [string, string][] = [
  ['off', 'Force off'],
  ['reset', 'Force restart'],
  ['cycle', 'Power cycle'],
];
const BOOT: [string, string][] = [
  ['pxe', 'PXE'],
  ['bios', 'BIOS setup'],
  ['hdd', 'Hard disk'],
  ['cd', 'CD/DVD'],
];

const useStyles = makeStyles({
  row: { display: 'flex', gap: tokens.spacingHorizontalS, alignItems: 'center' },
  danger: { color: tokens.colorStatusDangerForeground1 },
  button: { whiteSpace: 'nowrap', minWidth: 'auto' },
});

export interface ServerHandlers {
  onChanged: () => void;
  onEdit: (s: Server) => void;
  onDelete: (s: Server) => void;
  onMedia: (s: Server) => void;
}

/** Console, Web UI, Power, Boot once and the edit/delete menu: the same on the list and the server page. */
export function ServerActions({ server, onChanged, onEdit, onDelete, onMedia }: { server: Server } & ServerHandlers) {
  const styles = useStyles();
  const { ask, notify } = useFeedback();
  const [opening, setOpening] = useState<'console' | 'web' | null>(null);
  const off = !!server.error;

  const send = async (kind: 'power' | 'boot', value: string, label: string) => {
    const what = kind === 'power' ? `Power action "${label}"` : `Boot once: "${label}"`;
    const ok = await ask({
      title: server.name,
      message: `${what} will be sent to ${server.address}. Continue?`,
      action: label,
      danger: kind === 'power' && value !== 'on',
    });
    if (!ok) return;
    try {
      await api[kind](server.id, value);
      notify(`${server.name}: ${label} sent`);
      setTimeout(onChanged, 3000);
    } catch (e) {
      notify(`${server.name}: ${errorText(e)}`, true);
    }
  };

  const openConsole = async (web: boolean) => {
    const tab = window.open('', '_blank'); // opened before the request, or the browser blocks it as a popup
    setOpening(web ? 'web' : 'console');
    try {
      const { url } = await api.console(server.id, web);
      if (tab) tab.location.href = url;
      else notify(`${server.name}: the browser blocked the new tab`, true);
    } catch (e) {
      tab?.close();
      notify(`${server.name}: ${errorText(e)}`, true);
    }
    setOpening(null);
  };

  return (
    <div className={styles.row}>
      <Button
        className={styles.button}
        appearance="primary"
        icon={<DesktopRegular />}
        disabled={off || opening !== null}
        onClick={() => openConsole(false)}
      >
        Console
      </Button>
      <Tooltip content="Open the iDRAC / iLO web page, logged in" relationship="description">
        <Button
          className={styles.button}
          icon={<GlobeRegular />}
          disabled={off || opening !== null}
          onClick={() => openConsole(true)}
        >
          Web UI
        </Button>
      </Tooltip>
      <Menu>
        <MenuTrigger disableButtonEnhancement>
          <MenuButton className={styles.button} icon={<PowerRegular />} disabled={off}>
            Power
          </MenuButton>
        </MenuTrigger>
        <MenuPopover>
          <MenuList>
            {POWER.map(([v, label]) => (
              <MenuItem key={v} onClick={() => send('power', v, label)}>
                {label}
              </MenuItem>
            ))}
            <MenuDivider />
            {FORCED.map(([v, label]) => (
              <MenuItem key={v} className={styles.danger} onClick={() => send('power', v, label)}>
                {label}
              </MenuItem>
            ))}
          </MenuList>
        </MenuPopover>
      </Menu>
      <Menu>
        <MenuTrigger disableButtonEnhancement>
          <MenuButton className={styles.button} icon={<ArrowEnterRegular />} disabled={off}>
            Boot once
          </MenuButton>
        </MenuTrigger>
        <MenuPopover>
          <MenuList>
            {BOOT.map(([v, label]) => (
              <MenuItem key={v} onClick={() => send('boot', v, label)}>
                {label}
              </MenuItem>
            ))}
            <MenuItem onClick={() => onMedia(server)}>Virtual CD/DVD from a URL…</MenuItem>
            <MenuDivider />
            <MenuItem onClick={() => send('boot', 'none', 'Clear override')}>Clear override</MenuItem>
          </MenuList>
        </MenuPopover>
      </Menu>
      <Menu>
        <MenuTrigger disableButtonEnhancement>
          <Button appearance="subtle" icon={<MoreHorizontalRegular />} aria-label={`More actions for ${server.name}`} />
        </MenuTrigger>
        <MenuPopover>
          <MenuList>
            <MenuItem icon={<EditRegular />} onClick={() => onEdit(server)}>
              Edit
            </MenuItem>
            <MenuItem icon={<DeleteRegular />} className={styles.danger} onClick={() => onDelete(server)}>
              Delete
            </MenuItem>
          </MenuList>
        </MenuPopover>
      </Menu>
    </div>
  );
}

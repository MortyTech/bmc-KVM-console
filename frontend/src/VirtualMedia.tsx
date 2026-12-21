import { useEffect, useState } from 'react';
import {
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  Spinner,
  Text,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import { api, errorText, type Media, type Server } from './api';
import { useFeedback } from './feedback';
import { ErrorText, Muted, StateBadge } from './common';

const useStyles = makeStyles({
  form: { display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalM },
  state: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: tokens.spacingHorizontalS, minHeight: '32px' },
  image: { overflowWrap: 'anywhere' },
  buttons: { display: 'flex', gap: tokens.spacingHorizontalS },
});

const VALID = /^(https?|nfs|cifs):\/\/\S+$/i;

/**
 * Current state of the virtual CD/DVD, and insert / replace / eject.
 * On the server page it asks first; in its own dialog that would only stack a second dialog on top.
 */
export function VirtualMedia({
  server,
  inDialog = false,
  onChanged,
}: {
  server: Server;
  inDialog?: boolean;
  onChanged?: () => void;
}) {
  const styles = useStyles();
  const { ask, notify } = useFeedback();
  const [media, setMedia] = useState<Media | null>(null);
  const [error, setError] = useState('');
  const [url, setUrl] = useState('');
  const [bootOnce, setBootOnce] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [busy, setBusy] = useState('');

  useEffect(() => {
    let live = true;
    api.media(server.id).then(
      (m) => live && setMedia(m),
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [server.id]);

  const run = async (insert: boolean) => {
    const image = url.trim();
    if (busy) return;
    if (insert && !VALID.test(image)) return setInvalid(true);
    const ok = inDialog || (await ask({
      title: insert ? 'Insert virtual media' : 'Eject virtual media',
      message: insert
        ? `${image} will be inserted as the virtual CD/DVD of ${server.name}${
            bootOnce ? ', and the server will boot from it once on its next restart (it is not restarted now)' : ''
          }.`
        : `The virtual CD/DVD of ${server.name} will be ejected.`,
      action: insert ? 'Insert' : 'Eject',
      danger: !insert,
    }));
    if (!ok) return;
    setBusy(insert ? 'Inserting…' : 'Ejecting…');
    try {
      setMedia(insert ? await api.insertMedia(server.id, image, bootOnce) : await api.ejectMedia(server.id));
      setError('');
      notify(`${server.name}: ${insert ? 'image inserted' : 'media ejected'}`);
      onChanged?.();
    } catch (e) {
      notify(`${server.name}: ${errorText(e)}`, true);
    }
    setBusy('');
  };

  return (
    <div className={styles.form}>
      <div className={styles.state}>
        {error ? (
          <ErrorText>{error}</ErrorText>
        ) : !media ? (
          <Spinner size="tiny" label="Reading the current state…" />
        ) : media.inserted ? (
          <>
            <StateBadge value="Inserted" />
            <Text font="monospace" className={styles.image}>
              {media.image || media.image_name}
            </Text>
            {media.boot_on_next_reset && <Muted>boots from it on the next restart</Muted>}
          </>
        ) : (
          <>
            <StateBadge value="Empty" />
            <Muted>no image inserted</Muted>
          </>
        )}
      </div>
      <Field
        label="Image address"
        hint="http, https, nfs or cifs. The BMC downloads the image itself, so the address must be reachable from the BMC network."
        validationMessage={invalid ? 'Enter an http(s), nfs or cifs address of the image' : undefined}
      >
        <Input
          type="url"
          value={url}
          disabled={!!busy}
          spellCheck={false}
          placeholder="http://server/path/image.iso"
          onChange={(_, d) => {
            setUrl(d.value);
            setInvalid(false);
          }}
          onKeyDown={(e) => e.key === 'Enter' && run(true)}
        />
      </Field>
      <Checkbox
        label="Boot from it once, on the next restart"
        checked={bootOnce}
        disabled={!!busy}
        onChange={(_, d) => setBootOnce(d.checked === true)}
      />
      <div className={styles.buttons}>
        <Button appearance="primary" disabledFocusable={!!busy} onClick={() => run(true)}>
          {busy || (media?.inserted ? 'Replace' : 'Insert')}
        </Button>
        {media?.inserted && (
          <Button disabledFocusable={!!busy} onClick={() => run(false)}>
            Eject
          </Button>
        )}
      </div>
    </div>
  );
}

export function MediaDialog({
  server,
  onClose,
  onChanged,
}: {
  server: Server;
  onClose: () => void;
  onChanged: () => void;
}) {
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>Virtual CD/DVD · {server.name}</DialogTitle>
          <DialogContent>
            <VirtualMedia inDialog server={server} onChanged={onChanged} />
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>Close</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

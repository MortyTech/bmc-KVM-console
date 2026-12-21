import { useState, type FormEvent } from 'react';
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import { api, errorText, type Server } from './api';
import { useFeedback } from './feedback';
import { ErrorText } from './common';

const useStyles = makeStyles({
  fields: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) 110px',
    gap: tokens.spacingVerticalM,
    paddingBottom: tokens.spacingVerticalS,
  },
  wide: { gridColumn: '1 / -1' },
});

/** Add (server = null) or edit a server. Mounted only while open, so it always starts from fresh values. */
export function ServerDialog({
  server,
  onClose,
  onSaved,
}: {
  server: Server | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const styles = useStyles();
  const { notify } = useFeedback();
  const [form, setForm] = useState({
    name: server?.name ?? '',
    address: server?.address ?? '',
    port: String(server?.port ?? 443),
    username: server?.username ?? '',
    password: '',
    notes: server?.notes ?? '',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const bind = (key: keyof typeof form) => ({
    value: form[key],
    onChange: (_: unknown, d: { value: string }) => setForm((f) => ({ ...f, [key]: d.value })),
  });

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    const body = {
      name: form.name.trim(),
      address: form.address.trim(),
      port: Number(form.port),
      username: form.username.trim(),
      password: form.password || null,
      notes: form.notes,
    };
    try {
      await (server ? api.update(server.id, body) : api.add(body));
      notify(`${body.name} saved`);
      onSaved();
      onClose();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };

  return (
    <Dialog open modalType="modal" onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 520 }}>
        <form onSubmit={save}>
          <DialogBody>
            <DialogTitle>{server ? 'Edit server' : 'Add server'}</DialogTitle>
            <DialogContent>
              <div className={styles.fields}>
                <Field label="Name" required className={styles.wide}>
                  <Input {...bind('name')} maxLength={64} />
                </Field>
                <Field label="BMC address (IP or hostname)" required>
                  <Input {...bind('address')} />
                </Field>
                <Field label="Port" required>
                  <Input {...bind('port')} type="number" min={1} max={65535} input={{ style: { width: '100%' } }} />
                </Field>
                <Field label="Username" required className={styles.wide}>
                  <Input {...bind('username')} autoComplete="off" />
                </Field>
                <Field label="Password" required={!server} className={styles.wide}>
                  <Input
                    {...bind('password')}
                    type="password"
                    autoComplete="new-password"
                    placeholder={server ? 'Leave empty to keep the current one' : undefined}
                  />
                </Field>
                <Field label="Notes" className={styles.wide}>
                  <Input {...bind('notes')} />
                </Field>
              </div>
              {error && <ErrorText>{error}</ErrorText>}
            </DialogContent>
            <DialogActions>
              <Button onClick={onClose}>Cancel</Button>
              <Button type="submit" appearance="primary" disabled={saving}>
                {saving ? 'Saving…' : 'Save'}
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  );
}

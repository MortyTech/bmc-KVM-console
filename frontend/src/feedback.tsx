import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Toast,
  Toaster,
  ToastTitle,
  makeStyles,
  tokens,
  useId,
  useToastController,
} from '@fluentui/react-components';

interface Question {
  title: string;
  message: string;
  action: string;
  danger?: boolean;
}

interface Feedback {
  notify: (message: string, failed?: boolean) => void;
  ask: (q: Question) => Promise<boolean>;
}

const Context = createContext<Feedback | null>(null);

export function useFeedback() {
  const value = useContext(Context);
  if (!value) throw new Error('FeedbackProvider is missing');
  return value;
}

export const useDangerStyles = makeStyles({
  button: {
    backgroundColor: tokens.colorStatusDangerBackground3,
    color: tokens.colorNeutralForegroundOnBrand,
    ':hover': {
      backgroundColor: tokens.colorStatusDangerBackground3Hover,
      color: tokens.colorNeutralForegroundOnBrand,
    },
    ':hover:active': {
      backgroundColor: tokens.colorStatusDangerBackground3Pressed,
      color: tokens.colorNeutralForegroundOnBrand,
    },
  },
});

/** Toasts and the in-page confirmation dialog. */
export function FeedbackProvider({ children }: { children: ReactNode }) {
  const toasterId = useId('toaster');
  const { dispatchToast } = useToastController(toasterId);
  const [question, setQuestion] = useState<Question | null>(null);
  const [open, setOpen] = useState(false);
  const answer = useRef<((v: boolean) => void) | null>(null);
  const danger = useDangerStyles();

  const notify = useCallback(
    (message: string, failed = false) =>
      dispatchToast(
        <Toast>
          <ToastTitle>{message}</ToastTitle>
        </Toast>,
        { intent: failed ? 'error' : 'success', timeout: failed ? 8000 : 4000 },
      ),
    [dispatchToast],
  );

  const ask = useCallback((q: Question) => {
    answer.current?.(false);
    setQuestion(q);
    setOpen(true);
    return new Promise<boolean>((resolve) => {
      answer.current = resolve;
    });
  }, []);

  const finish = (v: boolean) => {
    setOpen(false);
    answer.current?.(v);
    answer.current = null;
  };

  const value = useMemo(() => ({ notify, ask }), [notify, ask]);

  return (
    <Context.Provider value={value}>
      {children}
      <Toaster toasterId={toasterId} position="bottom-end" />
      <Dialog modalType="alert" open={open} onOpenChange={(_, d) => !d.open && finish(false)}>
        <DialogSurface style={{ maxWidth: 460 }}>
          <DialogBody>
            <DialogTitle>{question?.title}</DialogTitle>
            <DialogContent style={{ overflowWrap: 'anywhere' }}>{question?.message}</DialogContent>
            <DialogActions>
              <Button onClick={() => finish(false)}>Cancel</Button>
              <Button
                appearance="primary"
                className={question?.danger ? danger.button : undefined}
                onClick={() => finish(true)}
              >
                {question?.action}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </Context.Provider>
  );
}

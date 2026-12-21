import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FluentProvider, webDarkTheme, webLightTheme } from '@fluentui/react-components';
import { App } from './App';
import { FeedbackProvider } from './feedback';

const systemDark = matchMedia('(prefers-color-scheme: dark)');

/** Follows the system theme until the user picks one. */
function Root() {
  const [system, setSystem] = useState(systemDark.matches);
  const [choice, setChoice] = useState(() => localStorage.getItem('theme'));
  const dark = choice ? choice === 'dark' : system;

  useEffect(() => {
    const update = () => setSystem(systemDark.matches);
    systemDark.addEventListener('change', update);
    return () => systemDark.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  }, [dark]);

  const toggle = () => {
    const next = dark ? 'light' : 'dark';
    localStorage.setItem('theme', next);
    setChoice(next);
  };

  const theme = dark ? webDarkTheme : webLightTheme;
  return (
    <FluentProvider theme={theme} style={{ minHeight: '100vh', backgroundColor: theme.colorNeutralBackground2 }}>
      <FeedbackProvider>
        <App dark={dark} onToggleTheme={toggle} />
      </FeedbackProvider>
    </FluentProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);

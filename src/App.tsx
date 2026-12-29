import React, { useCallback, useState } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { PdfToolsPage } from './components/PdfToolsPage';
import { ToastContainer } from './components/ToastContainer';
import type { ToastMessage } from './types/site';

const AppShell: React.FC = () => {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const pushToast = useCallback(
    (title: string, message: string, severity: ToastMessage['severity'] = 'info') => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setToasts((prev) => [...prev, { id, title, message, severity }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, 4500);
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleNotify = useCallback(
    (title: string, message: string, severity: 'info' | 'success' | 'error' = 'info') => {
      pushToast(title, message, severity === 'error' ? 'critical' : severity);
    },
    [pushToast]
  );

  return (
    <>
      <PdfToolsPage onNotify={handleNotify} />
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <AppShell />
    </ErrorBoundary>
  );
}

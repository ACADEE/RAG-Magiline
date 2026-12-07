import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import { fetchGeminiStatus, type GeminiStatusResponse } from '../services/api';

export function GeminiStatusFooter() {
  const [status, setStatus] = useState<GeminiStatusResponse | null>(null);
  const [checking, setChecking] = useState<boolean>(true);

  const checkStatus = useCallback(async (forceRefresh = false) => {
    setChecking(true);
    try {
      const result = await fetchGeminiStatus(forceRefresh);
      setStatus(result);
    } catch (err) {
      setStatus({
        connected: false,
        message:
          err instanceof Error
            ? err.message
            : 'Impossible de joindre le serveur pour vérifier l’API Gemini.',
        checkedAtIso: new Date().toISOString(),
      });
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void checkStatus(false);
    const timer = window.setInterval(() => {
      void checkStatus(false);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [checkStatus]);

  return (
    <footer
      className="sticky bottom-0 z-30 h-9 bg-white border-t border-slate-200 px-3 sm:px-6 flex items-center justify-between gap-3 text-xs shrink-0"
      aria-live="polite"
    >
      <div className="flex items-center gap-2 min-w-0">
        {checking && !status ? (
          <>
            <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-400 shrink-0" />
            <span className="text-slate-500 truncate">
              Vérification de la connexion API Gemini...
            </span>
          </>
        ) : status?.connected ? (
          <>
            <span
              className="w-2.5 h-2.5 rounded-full bg-emerald-600 shrink-0"
              aria-hidden="true"
            />
            <span
              className="font-medium text-emerald-700 truncate"
              title={status.message}
            >
              API Gemini : OK · Connexion active
            </span>
          </>
        ) : (
          <>
            <span
              className="w-2.5 h-2.5 rounded-full bg-red-600 shrink-0"
              aria-hidden="true"
            />
            <span
              className="font-medium text-red-700 truncate"
              title={status?.message || 'Erreur de connexion à l’API Gemini'}
            >
              API Gemini : Erreur — {status?.message || 'Connexion indisponible'}
            </span>
          </>
        )}
      </div>

      <button
        type="button"
        onClick={() => void checkStatus(true)}
        disabled={checking}
        className="inline-flex items-center gap-1.5 px-2 py-1 text-[11px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
        title="Tester la connexion à l’API Gemini"
      >
        <RefreshCw className={`w-3 h-3 ${checking ? 'animate-spin' : ''}`} />
        <span>Tester</span>
      </button>
    </footer>
  );
}

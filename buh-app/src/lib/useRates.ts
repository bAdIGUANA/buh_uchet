import { useCallback, useEffect, useRef, useState } from 'react';
import { isRatesStale, loadRatesSnapshot, readCachedRates, type RatesResponse } from './rates';

export interface RatesState {
  data: RatesResponse | null;
  /** Текст последней ошибки обновления (курсы при этом могут быть из кэша). */
  error: string | null;
  loading: boolean;
  /** Данные взяты из кэша/предыдущего ответа (свежесть не подтверждена). */
  fromCache: boolean;
  savedAt: string | null;
}

export interface UseRatesResult extends RatesState {
  refresh: () => Promise<void>;
}

function initialFromCache(): RatesState {
  const cached = readCachedRates();
  return {
    data: cached?.data ?? null,
    error: null,
    loading: false,
    fromCache: Boolean(cached),
    savedAt: cached?.savedAt ?? null,
  };
}

/**
 * Курсы myfin.by: при старте берём кэш из localStorage, затем обновляем через Edge Function;
 * при ошибке оставляем последний хороший кэш и сохраняем текст ошибки (UI показывает дату/устаревание).
 * При возврате на вкладку обновляем, если курсам больше 15 минут или они из кэша.
 */
export function useRates(enabled: boolean): UseRatesResult {
  const [state, setState] = useState<RatesState>(initialFromCache);
  const stateRef = useRef(state);
  stateRef.current = state;
  const aliveRef = useRef(true);
  const busyRef = useRef(false);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setState((prev) => ({ ...prev, loading: true }));
    try {
      const snapshot = await loadRatesSnapshot({
        data: stateRef.current.data,
        error: stateRef.current.error,
        fromCache: stateRef.current.fromCache,
        savedAt: stateRef.current.savedAt,
      });
      if (!aliveRef.current) return;
      setState({ ...snapshot, loading: false });
    } finally {
      busyRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
  }, [enabled, refresh]);

  useEffect(() => {
    if (!enabled || typeof document === 'undefined') return;
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      const data = stateRef.current.data;
      if (!data || stateRef.current.fromCache || isRatesStale(data)) void refresh();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [enabled, refresh]);

  return { ...state, refresh };
}

import { useCallback, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { apiClient } from '../api/apiClient';

/** What the address answers, up to date while the screen is open. Null as path waits; another path starts empty. */
export function useLive<T>(path: string | null, seconds = 15) {
  const [got, setGot] = useState<{ path: string; data: T | null; error: any } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const newest = useRef(0);

  const reload = useCallback(async () => {
    if (!path) return;
    const mine = ++newest.current;
    try {
      const { data } = await apiClient.get<T>(path);
      if (mine === newest.current) setGot({ path, data, error: null });
    } catch (error) {
      if (mine === newest.current) setGot((old) => (old?.path === path && old.data ? old : { path, data: null, error }));
    }
  }, [path]);

  useFocusEffect(
    useCallback(() => {
      void reload();
      const timer = setInterval(() => { if (AppState.currentState === 'active') void reload(); }, seconds * 1000);
      return () => clearInterval(timer);
    }, [reload, seconds])
  );

  const refresh = async () => {
    setRefreshing(true);
    await reload();
    setRefreshing(false);
  };
  const now = got && got.path === path ? got : null;
  return { data: now?.data ?? null, error: now?.error ?? null, loading: !now, refreshing, refresh, reload };
}

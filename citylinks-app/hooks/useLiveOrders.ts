import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { apiClient } from '../api/apiClient';
import { AppOrder, errorOf } from '../services/orders';
import { useToast } from '../context/ToastContext';

const PAGE = 20;

/**
 * The orders at `path`, up to date while the screen is open: all open ones and the newest closed ones; `older` adds more.
 * `all` loads every order, for reports. Null as path waits.
 */
export function useLiveOrders(path: string | null, seconds = 15, all = false) {
  const { showError } = useToast();
  const [orders, setOrders] = useState<AppOrder[]>([]);
  const [more, setMore] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const newest = useRef(0);

  const load = useCallback(async (quiet = true) => {
    if (!path) return;
    const mine = ++newest.current;
    try {
      const { data } = await apiClient.get(path, { params: all ? {} : { limit } });
      if (mine !== newest.current) return; // an answer from before a change
      setOrders(data.orders ?? []);
      setMore(!!data.more);
      setLoading(false);
    } catch (err) {
      if (mine !== newest.current) return;
      setLoading(false);
      if (!quiet) showError(errorOf(err, 'Could not load the orders. Pull down to try again.'));
    }
  }, [path, limit, all, showError]);

  useFocusEffect(
    useCallback(() => {
      void load(false);
      const timer = setInterval(() => { if (AppState.currentState === 'active') void load(); }, seconds * 1000);
      return () => clearInterval(timer);
    }, [load, seconds])
  );

  const refresh = async () => {
    setRefreshing(true);
    await load(false);
    setRefreshing(false);
  };

  return { orders, more: more && !all, older: () => setLimit((now) => now + PAGE), loading, refreshing, refresh, reload: load };
}

/** Sends one step of an order at a time, says how it went and loads the list again. */
export function useOrderStep(reload: () => Promise<void>) {
  const { showSuccess, showError } = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const running = useRef(false);
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);

  /** True when it worked */
  const send = async (order: AppOrder, method: 'patch' | 'post', step: string, message: string, body: object = {}) => {
    if (running.current) return false;
    running.current = true;
    setBusy(order.id);
    let worked = false;
    try {
      await apiClient[method](`/orders/${order.id}/${step}`, body);
      worked = true;
      showSuccess(message, `Order #${order.id}`);
    } catch (err) {
      showError(errorOf(err));
    }
    await reload(); // also after an error: the order may have moved on
    running.current = false;
    if (open.current) setBusy(null);
    return worked;
  };
  return { busy, send };
}

import React, { useState } from 'react';
import { Switch, Text, View } from 'react-native';
import { apiClient } from '../../api/apiClient';
import { useToast } from '../../context/ToastContext';
import { errorOf } from '../../services/orders';
import { Hours, sameEveryDay, WeekHours } from '../WeekHours';
import { ActionButton, Sheet } from './OrderParts';

export interface OpeningState { openingHours?: Hours | null; isPaused?: boolean; isOpen?: boolean; closedNote?: string | null }

const USUAL = { open: '09:00', close: '21:00' };

function HoursSheet({ shopId, hours: saved, onClose, onSaved }: { shopId: string; hours: Hours | null; onClose: () => void; onSaved: (state: OpeningState) => void }) {
  const { showSuccess, showError } = useToast();
  const [hours, setHours] = useState<Hours | null>(saved);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (hours && !hours.some(Boolean)) return showError('Choose at least one day. To stop orders for a while, pause them');
    setBusy(true);
    try {
      const { data } = await apiClient.put('/shops/my-shop', { id: shopId, openingHours: hours });
      onSaved(data.shop);
      showSuccess('Your opening hours are saved');
      onClose();
    } catch (err) {
      showError(errorOf(err));
      setBusy(false);
    }
  };
  return (
    <Sheet title="Opening Hours" onClose={onClose}>
      <Text className="text-xs text-slate-600 leading-4">Outside these hours nobody can order. Your shop and products stay visible.</Text>
      <View className="flex-row items-center justify-between min-h-[48px]">
        <Text className="text-sm font-bold text-slate-900">Take orders at any time</Text>
        <Switch accessibilityLabel="Take orders at any time" value={!hours} onValueChange={(on) => setHours(on ? null : sameEveryDay(USUAL))} />
      </View>
      {hours && <WeekHours hours={hours} usual={USUAL} onChange={setHours} />}
      <View className="flex-row justify-end gap-2 my-3">
        <ActionButton kind="plain" label="Back" onPress={onClose} />
        <ActionButton label="Save Hours" busy={busy} onPress={() => { void save(); }} />
      </View>
    </Sheet>
  );
}

/** Whether the shop takes orders: a pause that works at once, and the opening hours */
export function ShopOpening({ shopId, state, onChange }: { shopId: string; state: OpeningState; onChange: (state: OpeningState) => void }) {
  const { showSuccess, showError } = useToast();
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const closed = state.isOpen === false;
  const keep = ({ openingHours, isPaused, isOpen, closedNote }: OpeningState) => onChange({ openingHours, isPaused, isOpen, closedNote });
  const pause = async () => {
    setBusy(true);
    try {
      const { data } = await apiClient.put('/shops/my-shop', { id: shopId, isPaused: !state.isPaused });
      keep(data.shop);
      showSuccess(data.shop.isPaused ? 'New orders are paused' : 'Your shop takes orders again');
    } catch (err) {
      showError(errorOf(err));
    }
    setBusy(false);
  };
  return (
    <View className={`rounded-2xl border p-4 mb-4 ${closed ? 'bg-amber-50 border-amber-200' : 'bg-emerald-50 border-emerald-200'}`}>
      <Text className="text-sm font-extrabold text-slate-900">{state.isPaused ? 'Orders are paused' : closed ? 'Your shop is closed' : 'Your shop takes orders'}</Text>
      <Text className="text-xs text-slate-700 mt-0.5 mb-3 leading-4">
        {state.isPaused ? 'Customers see your products, but cannot order until you take orders again.' : closed ? state.closedNote : 'Pause it when you have too much to do or close early.'}
      </Text>
      <View className="flex-row flex-wrap gap-2">
        <ActionButton kind={state.isPaused ? 'main' : 'plain'} label={state.isPaused ? 'Take Orders Again' : 'Pause Orders'} busy={busy} onPress={() => { void pause(); }} />
        <ActionButton kind="plain" label="Opening Hours" onPress={() => setEditing(true)} />
      </View>
      {editing && <HoursSheet shopId={shopId} hours={state.openingHours ?? null} onClose={() => setEditing(false)} onSaved={keep} />}
    </View>
  );
}

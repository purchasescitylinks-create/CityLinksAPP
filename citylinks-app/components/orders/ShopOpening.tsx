import React, { useState } from 'react';
import { Switch, Text, TouchableOpacity, View } from 'react-native';
import { Minus, Plus } from 'lucide-react-native';
import { apiClient } from '../../api/apiClient';
import { useToast } from '../../context/ToastContext';
import { errorOf } from '../../services/orders';
import { ActionButton, Sheet } from './OrderParts';

type Day = { open: string; close: string } | null;
/** Seven days, Sunday first. Null: always open. */
type Hours = Day[] | null;
export interface OpeningState { openingHours?: Hours; isPaused?: boolean; isOpen?: boolean; closedNote?: string | null }

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((name, i) => ({ name, day: (i + 1) % 7 }));
const USUAL = { open: '09:00', close: '21:00' };
const STEP = 30;

const spoken = (time: string) => `${Number(time.slice(0, 2)) % 12 || 12}:${time.slice(3)} ${Number(time.slice(0, 2)) < 12 ? 'AM' : 'PM'}`;
const moved = (time: string, by: number) => {
  const minutes = (Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) + by + 1440) % 1440;
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
};

function TimeStepper({ label, time, onChange }: { label: string; time: string; onChange: (time: string) => void }) {
  return (
    <View className="flex-row items-center">
      <TouchableOpacity accessibilityLabel={`${label} earlier`} onPress={() => onChange(moved(time, -STEP))} className="w-10 h-11 rounded-xl border border-slate-300 items-center justify-center"><Minus size={14} color="#1e293b" /></TouchableOpacity>
      <Text accessibilityLabel={`${label} ${spoken(time)}`} className="w-[68px] text-center text-xs font-bold text-slate-900">{spoken(time)}</Text>
      <TouchableOpacity accessibilityLabel={`${label} later`} onPress={() => onChange(moved(time, STEP))} className="w-10 h-11 rounded-xl border border-slate-300 items-center justify-center"><Plus size={14} color="#1e293b" /></TouchableOpacity>
    </View>
  );
}

function HoursSheet({ shopId, hours: saved, onClose, onSaved }: { shopId: string; hours: Hours; onClose: () => void; onSaved: (state: OpeningState) => void }) {
  const { showSuccess, showError } = useToast();
  const [hours, setHours] = useState<Hours>(saved);
  const [busy, setBusy] = useState(false);
  const set = (day: number, time: Day) => setHours((week) => week && week.map((old, i) => (i === day ? time : old)));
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
        <Switch accessibilityLabel="Take orders at any time" value={!hours} onValueChange={(on) => setHours(on ? null : DAYS.map(() => ({ ...USUAL })))} />
      </View>
      {hours && DAYS.map(({ name, day }) => {
        const time = hours[day];
        return (
          <View key={day} className="border-t border-slate-100 py-2">
            <View className="flex-row items-center justify-between min-h-[44px]">
              <Text className="text-sm font-semibold text-slate-800">{name}{time ? '' : ': closed'}</Text>
              <Switch accessibilityLabel={name} value={!!time} onValueChange={(on) => set(day, on ? { ...USUAL } : null)} />
            </View>
            {time && (
              <View className="flex-row flex-wrap items-center justify-between gap-1">
                <TimeStepper label={`${name} opens`} time={time.open} onChange={(open) => set(day, { ...time, open })} />
                <Text className="text-xs text-slate-600">to</Text>
                <TimeStepper label={`${name} closes`} time={time.close} onChange={(close) => set(day, { ...time, close })} />
              </View>
            )}
            {time && day === 1 && (
              <TouchableOpacity onPress={() => setHours(DAYS.map(() => ({ ...time })))} className="py-2.5"><Text className="text-xs font-bold text-emerald-700">Same for all days</Text></TouchableOpacity>
            )}
          </View>
        );
      })}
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

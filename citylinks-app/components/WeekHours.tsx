import React from 'react';
import { Switch, Text, TouchableOpacity, View } from 'react-native';
import { Minus, Plus } from 'lucide-react-native';

interface Times { open: string; close: string }
/** Seven days, Sunday first. Null: closed, or a day off. */
export type Hours = (Times | null)[];

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((name, i) => ({ name, day: (i + 1) % 7 }));
export const sameEveryDay = (time: Times): Hours => DAYS.map(() => ({ ...time }));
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

/** A time from and to for each day of the week, for the hours of a shop or a worker */
export function WeekHours({ hours, usual, onChange, words = { from: 'opens', to: 'closes', off: 'closed' } }: {
  hours: Hours; usual: Times; onChange: (hours: Hours) => void; words?: { from: string; to: string; off: string };
}) {
  const set = (day: number, time: Times | null) => onChange(hours.map((old, i) => (i === day ? time : old)));
  return (
    <>
      {DAYS.map(({ name, day }) => {
        const time = hours[day];
        return (
          <View key={day} className="border-t border-slate-100 py-2">
            <View className="flex-row items-center justify-between min-h-[44px]">
              <Text className="text-sm font-semibold text-slate-800">{name}{time ? '' : `: ${words.off}`}</Text>
              <Switch accessibilityLabel={name} value={!!time} onValueChange={(on) => set(day, on ? { ...usual } : null)} />
            </View>
            {time && (
              <View className="flex-row flex-wrap items-center justify-between gap-1">
                <TimeStepper label={`${name} ${words.from}`} time={time.open} onChange={(open) => set(day, { ...time, open })} />
                <Text className="text-xs text-slate-600">to</Text>
                <TimeStepper label={`${name} ${words.to}`} time={time.close} onChange={(close) => set(day, { ...time, close })} />
              </View>
            )}
            {time && day === 1 && (
              <TouchableOpacity onPress={() => onChange(sameEveryDay(time))} className="py-2.5"><Text className="text-xs font-bold text-emerald-700">Same for all days</Text></TouchableOpacity>
            )}
          </View>
        );
      })}
    </>
  );
}

import React from 'react';
import { Text, TouchableOpacity } from 'react-native';

/** One of several choices */
export function Chip({ label, hint, chosen, onPress }: { label: string; hint?: string; chosen: boolean; onPress: () => void }) {
  return (
    <TouchableOpacity
      accessibilityRole="button" accessibilityState={{ selected: chosen }} activeOpacity={0.8} onPress={onPress}
      className={`min-h-[44px] px-3.5 items-center justify-center rounded-xl border ${chosen ? 'bg-blue-600 border-blue-600' : 'bg-white border-slate-300'}`}
    >
      <Text className={`text-xs font-bold ${chosen ? 'text-white' : 'text-slate-800'}`}>{label}</Text>
      {!!hint && <Text className={`text-[11px] ${chosen ? 'text-white' : 'text-slate-600'}`}>{hint}</Text>}
    </TouchableOpacity>
  );
}

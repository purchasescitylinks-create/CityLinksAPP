import React from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { router } from 'expo-router';
import { ArrowRight, IndianRupee, Store } from 'lucide-react-native';

const LINKS = [
  { to: '/service-prices', icon: IndianRupee, name: 'Service Prices', hint: 'Change what home services cost, add one or hide it' },
  { to: '/add-shop', icon: Store, name: 'Add Shop', hint: 'Open a shop for an owner who did not apply' },
];

/** The ways to the newer screens of staff. `onLeave` closes the menu they are in. */
export function StaffLinks({ onLeave }: { onLeave?: () => void }) {
  return (
    <>
      {LINKS.map(({ to, icon: Icon, name, hint }) => (
        <TouchableOpacity
          key={to} accessibilityRole="button" activeOpacity={0.8} onPress={() => { onLeave?.(); router.push(to as any); }}
          className="bg-white rounded-[20px] border border-emerald-200 p-3.5 flex-row items-center"
        >
          <View className="w-11 h-11 rounded-xl bg-emerald-50 border border-emerald-200 items-center justify-center mr-3"><Icon size={21} color="#047857" /></View>
          <View className="flex-1 mr-2">
            <Text className="text-sm font-bold text-slate-900">{name}</Text>
            <Text className="text-[11px] text-slate-600 mt-0.5">{hint}</Text>
          </View>
          <ArrowRight size={18} color="#047857" />
        </TouchableOpacity>
      ))}
    </>
  );
}

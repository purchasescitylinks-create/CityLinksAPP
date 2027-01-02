import React from 'react';
import { ActivityIndicator, Text, TouchableOpacity, View } from 'react-native';
import { router } from 'expo-router';
import { ArrowLeft, type LucideIcon } from 'lucide-react-native';

/** One round button at the right end of the header. */
export function HeaderButton({ label, icon: Icon, onPress, count = 0, busy = false }: { label: string; icon: LucideIcon; onPress: () => void; count?: number; busy?: boolean }) {
  return (
    <TouchableOpacity accessibilityRole="button" accessibilityLabel={label} activeOpacity={0.7} disabled={busy} onPress={onPress} className="w-11 h-11 rounded-full bg-slate-100 items-center justify-center">
      {busy ? <ActivityIndicator size="small" color="#475569" /> : <Icon size={20} color="#475569" />}
      {count > 0 && (
        <View className="absolute -top-1 -right-1 min-w-[20px] h-5 px-1 rounded-full bg-primary items-center justify-center">
          <Text className="text-xs font-bold text-white">{count > 9 ? '9+' : count}</Text>
        </View>
      )}
    </TouchableOpacity>
  );
}

/**
 * The header of every screen: back arrow, title, one line below it, and buttons at the right.
 * `home` is where back leads when the screen was opened from outside, for example by a notification; `onBack` replaces going back.
 */
export function ScreenHeader({ title, hint, tag, home = '/', onBack, right }: { title: string; hint?: string; tag?: string | number; home?: string; onBack?: () => void; right?: React.ReactNode }) {
  return (
    <View className="flex-row items-center min-h-[64px] px-4 py-2 border-b border-slate-100 bg-white">
      <TouchableOpacity accessibilityRole="button" accessibilityLabel="Back" onPress={onBack ?? (() => (router.canGoBack() ? router.back() : router.replace(home as any)))} className="w-11 h-11 -ml-3 items-center justify-center">
        <ArrowLeft size={20} color="#1e293b" />
      </TouchableOpacity>
      <View className="flex-1 ml-1">
        <View className="flex-row items-center">
          <Text accessibilityRole="header" numberOfLines={1} className="text-base font-extrabold text-slate-900 shrink">{title}</Text>
          {!!tag && <View className="ml-2 px-2 rounded-full bg-blue-50"><Text className="text-xs font-bold text-blue-700">{tag}</Text></View>}
        </View>
        {!!hint && <Text className="text-xs text-slate-600">{hint}</Text>}
      </View>
      {right ? <View className="flex-row items-center gap-2 ml-2">{right}</View> : null}
    </View>
  );
}

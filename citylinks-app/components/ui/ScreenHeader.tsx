import React from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { router } from 'expo-router';
import { ArrowLeft } from 'lucide-react-native';

/** Back arrow, title and one line below it. `home` is where back leads when the screen was opened from outside, for example by a notification. */
export function ScreenHeader({ title, hint, home = '/' }: { title: string; hint?: string; home?: string }) {
  return (
    <View className="flex-row items-center px-4 py-3 border-b border-slate-100 bg-white">
      <TouchableOpacity accessibilityLabel="Back" onPress={() => (router.canGoBack() ? router.back() : router.replace(home as any))} className="w-11 h-11 -ml-2 items-center justify-center">
        <ArrowLeft size={20} color="#1e293b" />
      </TouchableOpacity>
      <View className="flex-1 ml-1">
        <Text className="text-lg font-extrabold text-slate-900">{title}</Text>
        {!!hint && <Text className="text-[11px] text-slate-600 leading-4">{hint}</Text>}
      </View>
    </View>
  );
}

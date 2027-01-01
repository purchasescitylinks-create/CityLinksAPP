import React, { useEffect, useState } from 'react';
import { Animated, View } from 'react-native';

/** Grey shapes in place of a list that is still loading */
export function ListSkeleton({ count = 4 }: { count?: number }) {
  const pulse = useState(() => new Animated.Value(1))[0];
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 0.45, duration: 700, useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 1, duration: 700, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [pulse]);
  return (
    <Animated.View style={{ opacity: pulse }} accessible accessibilityLabel="Loading" accessibilityRole="progressbar">
      {Array.from({ length: count }, (_, i) => (
        <View key={i} className="bg-white rounded-2xl border border-slate-200 p-4 mb-3.5 flex-row">
          <View className="w-16 h-16 rounded-xl bg-slate-200 mr-3" />
          <View className="flex-1 gap-y-2 justify-center">
            <View className="h-3.5 rounded bg-slate-200 w-3/4" />
            <View className="h-3 rounded bg-slate-200 w-1/2" />
            <View className="h-3 rounded bg-slate-200 w-1/3" />
          </View>
        </View>
      ))}
    </Animated.View>
  );
}

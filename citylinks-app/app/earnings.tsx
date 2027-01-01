import React from 'react';
import { ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Notice } from '../components/orders/OrderParts';
import { ListSkeleton } from '../components/ui/Skeleton';
import { AppRefreshControl } from '../components/ui/RefreshableScrollView';
import { ScreenHeader } from '../components/ui/ScreenHeader';
import { useLive } from '../hooks/useLive';
import { errorOf } from '../services/orders';

interface Trip { id: string; status: string; pickupAddress: string; destinationAddress: string; distanceKm: number; totalFare: number; createdAt: string }

const DAY = 86_400_000;
const INDIA = 330 * 60_000;
/** Days since 1970 in India, where all rides are */
const dayOf = (time: number) => Math.floor((time + INDIA) / DAY);

/** What the driver earned with rides */
export default function EarningsScreen() {
  const { data, error, loading, refreshing, refresh } = useLive<{ trips: Trip[] }>('/transport/driver/trips', 30);
  const rides = (data?.trips ?? []).filter((trip) => trip.status === 'COMPLETED');
  const sumOf = (days: number) => Math.round(rides.filter((ride) => dayOf(Date.now()) - dayOf(Date.parse(ride.createdAt)) < days).reduce((sum, ride) => sum + (ride.totalFare || 0), 0));

  return (
    <SafeAreaView edges={['top', 'bottom']} className="flex-1 bg-white">
      <ScreenHeader title="Earnings" hint="Fares of your completed rides. Passengers pay you directly in cash." home="/transport-dashboard" />
      <ScrollView className="bg-slate-50" contentContainerStyle={{ padding: 16, paddingBottom: 48 }} refreshControl={<AppRefreshControl refreshing={refreshing} onRefresh={refresh} />}>
        {!!error && <Notice tone="red">{errorOf(error)}</Notice>}
        {loading && !data && <ListSkeleton />}
        {data && (
          <>
            <View className="flex-row gap-2 mb-5">
              {([['Today', 1], ['Last 7 Days', 7], ['All Time', Infinity]] as const).map(([label, days]) => (
                <View key={label} className="flex-1 bg-white rounded-2xl border border-slate-200 p-3">
                  <Text className="text-xs text-slate-600">{label}</Text>
                  <Text className="text-lg font-black text-slate-900 mt-0.5" adjustsFontSizeToFit numberOfLines={1}>₹{sumOf(days)}</Text>
                </View>
              ))}
            </View>
            {!rides.length && (
              <View className="bg-white rounded-2xl border border-slate-200 p-6 items-center">
                <Text className="text-sm font-extrabold text-slate-900">No completed rides yet</Text>
                <Text className="text-xs text-slate-600 mt-1">Your fares appear here after each ride.</Text>
              </View>
            )}
            {rides.map((ride) => (
              <View key={ride.id} className="flex-row items-center bg-white rounded-2xl border border-slate-200 p-4 mb-3">
                <View className="flex-1 mr-3">
                  <Text className="text-sm font-bold text-slate-900">{ride.pickupAddress} to {ride.destinationAddress}</Text>
                  <Text className="text-xs text-slate-600 mt-1">{ride.distanceKm} km • {new Date(ride.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</Text>
                </View>
                <Text className="text-base font-black text-slate-900">₹{Math.round(ride.totalFare || 0)}</Text>
              </View>
            ))}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

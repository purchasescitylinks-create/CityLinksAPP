import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, Switch, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { apiClient } from '../api/apiClient';
import { PlaceMap } from '../components/ui/PlaceMap';
import { ListSkeleton } from '../components/ui/Skeleton';
import { ScreenHeader } from '../components/ui/ScreenHeader';
import { ActionButton, Notice } from '../components/orders/OrderParts';
import { Availability } from '../components/services/HoursNotice';
import { Hours, sameEveryDay, WeekHours } from '../components/WeekHours';
import { useToast } from '../context/ToastContext';
import { Place } from '../services/location';
import { errorOf } from '../services/orders';

const USUAL = { open: '09:00', close: '18:00' };

/** When and from where a worker works. Customers can book only hours in here. */
export default function WorkingHoursScreen() {
  const { showSuccess, showError } = useToast();
  const [state, setState] = useState<'loading' | 'ready' | 'saving'>('loading');
  const [problem, setProblem] = useState('');
  const [takes, setTakes] = useState(true);
  const [week, setWeek] = useState<Hours>(() => sameEveryDay(USUAL).map((time, day) => (day === 0 ? null : time))); // Sunday off, until they choose
  const [place, setPlace] = useState<Place | null>(null);

  const load = useCallback(async () => {
    try {
      const { hours, latitude, longitude } = (await apiClient.get<Availability>('/service-bookings/availability')).data;
      if (hours) setWeek(hours);
      if (latitude !== null && longitude !== null) {
        setPlace({ latitude, longitude });
        setTakes(!!hours); // a place without hours: switched off before
      }
      setProblem('');
      setState('ready');
    } catch (err) {
      setProblem(errorOf(err));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const save = async () => {
    if (takes && !week.some(Boolean)) return showError('Choose at least one day, or switch the bookings off');
    if (takes && !place) return showError('Set the place you start from on the map');
    setState('saving');
    try {
      await apiClient.put('/service-bookings/availability', takes ? { hours: week, ...place } : { hours: null });
      showSuccess(takes ? 'Customers can book you in these hours' : 'Customers cannot book you now');
    } catch (err) {
      showError(errorOf(err));
    }
    setState('ready');
  };

  return (
    <SafeAreaView edges={['top', 'bottom']} className="flex-1 bg-white">
      <ScreenHeader title="Working Hours" hint="Customers book one full hour at a time, and only in these hours" home="/manual-service-dashboard" />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 32 }} className="flex-1 bg-[#f8fafc]">
        {problem ? (
          <>
            <Notice tone="red">{problem}</Notice>
            <ActionButton kind="plain" label="Try Again" onPress={() => { void load(); }} />
          </>
        ) : state === 'loading' ? <ListSkeleton /> : (
          <>
            <View className="bg-white rounded-2xl border border-slate-200 p-4 mb-3.5">
              <View className="flex-row items-center justify-between min-h-[44px]">
                <Text className="text-sm font-extrabold text-slate-900">Customers can book me</Text>
                <Switch accessibilityLabel="Customers can book me" value={takes} onValueChange={setTakes} />
              </View>
              {takes
                ? <WeekHours hours={week} usual={USUAL} onChange={setWeek} words={{ from: 'from', to: 'until', off: 'day off' }} />
                : <Text className="text-xs text-slate-600 leading-4">Customers still see your services, but cannot reach you through them. Work you already accepted stays booked.</Text>}
            </View>
            {takes && (
              <View className="bg-white rounded-2xl border border-slate-200 p-4 mb-3.5">
                <Text className="text-sm font-extrabold text-slate-900">Where you start from</Text>
                <Text className="text-xs text-slate-600 mt-0.5 leading-4">Customers up to 25 km away find you. They see only about how far you are, never this point.</Text>
                <PlaceMap place={place} onPick={setPlace} />
                <Text className="text-xs text-slate-600 mt-1.5">{place ? 'Press another point on the map to move it.' : 'Press the map to set the point.'}</Text>
              </View>
            )}
          </>
        )}
      </ScrollView>
      {state !== 'loading' && <View className="px-4 py-3 border-t border-slate-200 bg-white"><ActionButton label="Save Working Hours" busy={state === 'saving'} onPress={() => { void save(); }} /></View>}
    </SafeAreaView>
  );
}

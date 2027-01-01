import React, { useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { Clock, MapPin, Star } from 'lucide-react-native';
import { apiClient } from '../api/apiClient';
import { PlaceMap } from '../components/ui/PlaceMap';
import { ListSkeleton } from '../components/ui/Skeleton';
import { ScreenHeader } from '../components/ui/ScreenHeader';
import { PausedNotice } from '../components/PausedNotice';
import { ActionButton } from '../components/orders/OrderParts';
import { useApp } from '../context/AppContext';
import { useToast } from '../context/ToastContext';
import { useLive } from '../hooks/useLive';
import { useServices } from '../queries/marketplaceQueries';
import { dayTimeOf, nextDays, timeOf, Worker } from '../services/bookings';
import { useFeature } from '../services/features';
import { Place } from '../services/location';
import { errorOf } from '../services/orders';

const Label = ({ children }: { children: React.ReactNode }) => <Text className="text-xs font-bold text-slate-700 mb-1.5 mt-4">{children}</Text>;

function Chip({ label, hint, chosen, onPress }: { label: string; hint?: string; chosen: boolean; onPress: () => void }) {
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

/** What needs doing, when and where: then the workers who can come, the best rated first and then the nearest. */
export default function BookServiceScreen() {
  const params = useLocalSearchParams<{ category?: string; service?: string }>();
  const { userToken, userData } = useApp();
  const { showSuccess, showError, showToast } = useToast();
  const open = useFeature('service_booking');
  const { services, loading } = useServices();

  const days = useMemo(() => nextDays(), []);
  const [wanted, setWanted] = useState(params.category ?? '');
  const [date, setDate] = useState(days[0].date);
  const [typed, setTyped] = useState<string | null>(null);
  const address = typed ?? userData?.address ?? ''; // the saved one, until something else is typed
  const [place, setPlace] = useState<Place | null>(null);
  const [note, setNote] = useState('');
  const [serviceId, setServiceId] = useState<string | null>(params.service ?? null);
  const [time, setTime] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const skills = useMemo(() => {
    const all = new Map(services.filter((service) => service.takesBookings).map(({ category }) => [category.toLowerCase(), category]));
    return [...all.values()].sort();
  }, [services]);
  const skill = skills.find((name) => name.toLowerCase() === wanted.toLowerCase()) ?? '';

  const at = place ? `&latitude=${place.latitude.toFixed(5)}&longitude=${place.longitude.toFixed(5)}` : '';
  // Again twice a minute: other customers take hours too.
  const live = useLive<{ workers: Worker[] }>(skill ? `/service-bookings/workers?category=${encodeURIComponent(skill)}&date=${date}${at}` : null, 30);
  const workers = live.data?.workers ?? [];
  const chosen = workers.find((worker) => worker.service.id === serviceId);
  const times = chosen?.slots ?? [...new Set(workers.flatMap((worker) => worker.slots))].sort();
  const slot = time && times.includes(time) ? time : null;
  const shown = workers.filter((worker) => !slot || worker.slots.includes(slot));

  const book = async () => {
    if (!chosen || !slot || busy) return;
    if (!userToken) {
      showError('Sign in first, so that the worker knows who asks');
      router.push('/auth' as any);
      return;
    }
    if (!address.trim()) return showError('Enter the address where the work is');
    if (!place) return showError('Set the address on the map, so that the worker finds it');
    if (!userData?.phone) {
      showToast({ message: 'Add your mobile number first, so that the worker can call you', type: 'info' });
      router.push('/profile' as any);
      return;
    }
    setBusy(true);
    try {
      await apiClient.post('/service-bookings', { serviceId: chosen.service.id, startsAt: slot, address: address.trim(), ...place, note: note.trim() });
      showSuccess(`Asked ${chosen.service.providerName}. You see the answer here`);
      router.replace({ pathname: '/orders', params: { tab: 'services' } } as any);
    } catch (err) {
      showError(errorOf(err));
      void live.reload(); // somebody else may have taken the hour
    }
    setBusy(false);
  };

  return (
    <SafeAreaView edges={['top', 'bottom']} className="flex-1 bg-white">
      <ScreenHeader title="Book a Home Service" hint="The best rated workers come first, then the nearest" home="/services" />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingTop: 0, paddingBottom: 32 }} className="flex-1 bg-[#f8fafc]">
          <View className="mt-4"><PausedNotice feature="service_booking" /></View>

          <Label>What do you need?</Label>
          {skills.length ? (
            <View className="flex-row flex-wrap gap-2">
              {skills.map((name) => <Chip key={name} label={name} chosen={name === skill} onPress={() => { setWanted(name); setTime(null); if (name !== skill) setServiceId(null); }} />)}
            </View>
          ) : <Text className="text-xs text-slate-600">{loading ? 'Loading…' : 'No worker takes bookings yet. Please look again later.'}</Text>}

          <Label>Day</Label>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            {days.map((day) => <Chip key={day.date} label={day.label} hint={day.number} chosen={day.date === date} onPress={() => { setDate(day.date); setTime(null); }} />)}
          </ScrollView>

          {!!skill && (
            <>
              <Label>{chosen ? `Time (when ${chosen.service.providerName} is free)` : 'Time'}</Label>
              {times.length ? (
                <View className="flex-row flex-wrap gap-2">
                  {times.map((start) => <Chip key={start} label={timeOf(start)} chosen={start === slot} onPress={() => setTime(start === slot ? null : start)} />)}
                </View>
              ) : (
                <Text className="text-xs text-slate-600">
                  {live.loading ? 'Looking for free times…' : live.error ? errorOf(live.error) : 'Nobody is free on this day any more. Try another day.'}
                </Text>
              )}

              <Label>{slot ? `Free on ${dayTimeOf(slot)}` : 'Workers'}</Label>
              {live.loading ? <ListSkeleton count={2} /> : shown.map((worker) => {
                const { id, providerName, title, rating, reviewCount, priceLabel, location } = worker.service;
                const selected = worker === chosen;
                return (
                  <TouchableOpacity
                    key={id} accessibilityRole="button" accessibilityState={{ selected }} activeOpacity={0.85} onPress={() => setServiceId(selected ? null : id)}
                    className={`rounded-2xl border p-3.5 mb-2.5 ${selected ? 'border-blue-600 bg-blue-50' : 'border-slate-200 bg-white'}`}
                  >
                    <View className="flex-row justify-between">
                      <Text className="flex-1 mr-3 text-sm font-extrabold text-slate-900">{providerName}</Text>
                      <Text className="max-w-[45%] text-right text-sm font-bold text-blue-700">{priceLabel}</Text>
                    </View>
                    <Text className="text-xs text-slate-600 mt-0.5">{title}</Text>
                    <View className="flex-row flex-wrap items-center gap-x-3 gap-y-1 mt-1.5">
                      {rating ? (
                        <View className="flex-row items-center"><Star size={12} color="#d97706" fill="#fbbf24" /><Text className="ml-1 text-xs font-bold text-amber-800">{rating}{reviewCount ? ` (${reviewCount})` : ''}</Text></View>
                      ) : <Text className="text-xs text-slate-600">Not rated yet</Text>}
                      <View className="flex-row items-center"><MapPin size={12} color="#475569" /><Text className="ml-1 text-xs text-slate-600">{worker.distanceKm === null ? location : `about ${worker.distanceKm} km away`}</Text></View>
                      <View className="flex-row items-center"><Clock size={12} color="#475569" /><Text className="ml-1 text-xs text-slate-600">{worker.slots.length} free {worker.slots.length === 1 ? 'time' : 'times'}</Text></View>
                    </View>
                  </TouchableOpacity>
                );
              })}
            </>
          )}

          <Label>Address of the work</Label>
          <TextInput
            accessibilityLabel="Address of the work" value={address} onChangeText={setTyped} maxLength={300} placeholder="House, street and area" placeholderTextColor="#64748b"
            className="bg-white border border-slate-300 rounded-xl px-3 min-h-[44px] text-sm text-slate-900"
          />
          <PlaceMap place={place} onPick={setPlace} />
          <Text className="text-xs text-slate-600 mt-1.5">{place ? 'On the map. Press another point to move it.' : 'Press the point on the map where the work is.'}</Text>

          <Label>What should the worker know? (optional)</Label>
          <TextInput
            accessibilityLabel="What should the worker know?" value={note} onChangeText={setNote} maxLength={500} multiline placeholder="The kitchen tap leaks" placeholderTextColor="#64748b"
            className="bg-white border border-slate-300 rounded-xl px-3 py-2.5 min-h-[64px] text-sm text-slate-900" style={{ textAlignVertical: 'top' }}
          />
          <Text className="text-xs text-slate-600 mt-4 leading-4">The worker has to accept first. The price is a guide: agree on the final one before the work starts, and pay in cash when it is done.</Text>
        </ScrollView>
      </KeyboardAvoidingView>
      <View className="px-4 py-3 border-t border-slate-200 bg-white">
        <ActionButton
          busy={busy} disabled={!chosen || !slot || !open} onPress={() => { void book(); }}
          label={busy ? 'Sending…' : !skill ? 'Choose What You Need' : !chosen ? 'Choose a Worker' : !slot ? 'Choose a Time' : `Ask ${chosen.service.providerName} for ${dayTimeOf(slot)}`}
        />
      </View>
    </SafeAreaView>
  );
}

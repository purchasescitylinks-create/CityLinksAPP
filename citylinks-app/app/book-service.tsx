import React, { useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { apiClient } from '../api/apiClient';
import { Chip } from '../components/ui/Chip';
import { AddressChoice } from '../components/addresses/AddressChoice';
import { PlaceMap } from '../components/ui/PlaceMap';
import { ListSkeleton } from '../components/ui/Skeleton';
import { ScreenHeader } from '../components/ui/ScreenHeader';
import { PausedNotice } from '../components/PausedNotice';
import { ActionButton, Notice } from '../components/orders/OrderParts';
import { ServiceIcon } from '../components/services/FeaturedHomeServices';
import { useApp } from '../context/AppContext';
import { useToast } from '../context/ToastContext';
import { useLive } from '../hooks/useLive';
import { useHomeServices } from '../queries/marketplaceQueries';
import { useAddresses } from '../services/addresses';
import { dayTimeOf, nextDays, timeOf } from '../services/bookings';
import { useFeature } from '../services/features';
import { Place } from '../services/location';
import { errorOf } from '../services/orders';

const Label = ({ children }: { children: React.ReactNode }) => <Text className="text-xs font-bold text-slate-700 mb-2 mt-4">{children}</Text>;

/** The chosen service with its price, when and where. We choose the worker: the best rated one nearby who is free. */
export default function BookServiceScreen() {
  const params = useLocalSearchParams<{ service?: string }>();
  const { userToken, userData } = useApp();
  const { showSuccess, showError, showToast } = useToast();
  const open = useFeature('service_booking');
  const { services, loading, error, refetch } = useHomeServices();
  const service = services.find(({ id, canBook }) => id === params.service && canBook);

  const days = useMemo(() => nextDays(), []);
  const [date, setDate] = useState(days[0].date);
  const { chosen } = useAddresses();
  const [typed, setTyped] = useState<string | null>(null);
  const [point, setPoint] = useState<Place | null>(null);
  const address = chosen?.address ?? typed ?? userData?.address ?? ''; // the one in the profile, until something else is typed
  const place: Place | null = chosen ?? point;
  const [note, setNote] = useState('');
  const [time, setTime] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const at = place ? `&latitude=${place.latitude.toFixed(5)}&longitude=${place.longitude.toFixed(5)}` : '';
  // Again twice a minute: other customers take times too.
  const live = useLive<{ times: string[] }>(service ? `/service-bookings/times?homeServiceId=${encodeURIComponent(service.id)}&date=${date}${at}` : null, 30);
  const times = live.data?.times ?? [];
  const slot = time && times.includes(time) ? time : null;

  const book = async () => {
    if (!service || !slot || busy) return;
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
      await apiClient.post('/service-bookings', { homeServiceId: service.id, price: service.price, startsAt: slot, address: address.trim(), latitude: place.latitude, longitude: place.longitude, note: note.trim() });
      showSuccess('We are finding a worker, and you see here who comes', 'Booked');
      router.replace({ pathname: '/orders', params: { tab: 'services' } } as any);
    } catch (err) {
      showError(errorOf(err));
      await Promise.all([live.reload(), refetch({ force: true })]); // the time may be taken, or the price a new one
    }
    setBusy(false);
  };

  return (
    <SafeAreaView edges={['top', 'bottom']} className="flex-1 bg-white">
      <ScreenHeader title="Book a Home Service" hint="We send the best rated worker near you who is free" home="/services" />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 32 }} className="flex-1 bg-[#f8fafc]">
          <PausedNotice feature="service_booking" />
          {service ? (
            <View className="bg-white rounded-2xl border border-slate-200 p-4">
              <View className="flex-row items-start">
                <ServiceIcon service={service} />
                <View className="flex-1">
                  <Text className="text-base font-extrabold text-slate-900">{service.name}</Text>
                  <Text className="text-base font-bold text-blue-700 mt-1">{service.priceLabel}</Text>
                  <Text className="text-xs text-slate-600 mt-1">{service.hours === 1 ? 'Takes up to 1 hour' : `Takes about ${service.hours} hours`}</Text>
                </View>
              </View>
              {!!service.description && <Text className="text-xs text-slate-600 leading-4 mt-2">{service.description}</Text>}
              <View className="self-start mt-3"><ActionButton kind="plain" label="Choose Another Service" onPress={() => router.dismissTo('/services' as any)} /></View>
            </View>
          ) : loading ? <ListSkeleton count={1} /> : (
            <Notice>
              <Text className="text-xs text-slate-700 leading-4 mb-2">{!services.length && error ? errorOf(error) : params.service ? 'This service cannot be booked at the moment.' : 'Choose what you need, and you see the price and the free times.'}</Text>
              <View className="self-start"><ActionButton label="Choose a Service" onPress={() => router.dismissTo('/services' as any)} /></View>
            </Notice>
          )}

          <Label>Day</Label>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            {days.map((day) => <Chip key={day.date} label={day.label} hint={day.number} chosen={day.date === date} onPress={() => { setDate(day.date); setTime(null); }} />)}
          </ScrollView>

          {service && (
            <>
              <Label>Time</Label>
              {times.length ? (
                <View className="flex-row flex-wrap gap-2">{times.map((start) => <Chip key={start} label={timeOf(start)} chosen={start === slot} onPress={() => setTime(start === slot ? null : start)} />)}</View>
              ) : (
                <Text className="text-xs text-slate-600">{live.loading ? 'Looking for free times…' : live.error ? errorOf(live.error) : 'No worker near you is free on this day. Try another day.'}</Text>
              )}
            </>
          )}

          <Label>Address of the work</Label>
          <AddressChoice draft={{ address, place }}>
            <TextInput
              accessibilityLabel="Address of the work" value={address} onChangeText={setTyped} maxLength={300} placeholder="House, street and area" placeholderTextColor="#64748b"
              className="bg-white border border-slate-300 rounded-xl px-3 min-h-[44px] text-base text-slate-900"
            />
            <PlaceMap place={point} onPick={setPoint} />
            <Text className="text-xs text-slate-600 mt-1">{point ? 'On the map. Press to move it.' : 'Press the point on the map where the work is.'}</Text>
          </AddressChoice>

          <Label>What should the worker know? (optional)</Label>
          <TextInput
            accessibilityLabel="What should the worker know?" value={note} onChangeText={setNote} maxLength={500} multiline placeholder="The kitchen tap leaks" placeholderTextColor="#64748b"
            className="bg-white border border-slate-300 rounded-xl px-3 py-3 min-h-[64px] text-sm text-slate-900" style={{ textAlignVertical: 'top' }}
          />
          {service && (
            <Text className="text-xs text-slate-600 mt-4 leading-4">
              {service.priceFrom ? 'The price starts there: agree with the worker on the final one before the work starts.' : 'This is the price of the work.'} You pay in cash when it is done. Cancelling is free until the work starts.
            </Text>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
      <View className="px-4 py-3 border-t border-slate-200 bg-white">
        <ActionButton
          busy={busy} disabled={!service || !slot || !open} onPress={() => { void book(); }}
          label={busy ? 'Booking…' : !service ? 'Choose a Service' : !slot ? 'Choose a Time' : `Book for ${dayTimeOf(slot)}, ${service.priceLabel}`}
        />
      </View>
    </SafeAreaView>
  );
}

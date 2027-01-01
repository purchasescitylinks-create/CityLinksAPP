import React, { useMemo, useState } from 'react';
import { Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Search, Wrench, X } from 'lucide-react-native';
import RefreshableScrollView from '../components/ui/RefreshableScrollView';
import { ListSkeleton } from '../components/ui/Skeleton';
import { ScreenHeader } from '../components/ui/ScreenHeader';
import { PausedNotice } from '../components/PausedNotice';
import { ActionButton } from '../components/orders/OrderParts';
import { useHomeServices } from '../queries/marketplaceQueries';
import { HomeService } from '../services/bookings';
import { useFeature } from '../services/features';
import { groupOf, SERVICE_GROUPS, ServiceGroup, tileOf } from '../services/serviceGroups';

function ServiceCard({ service, canBook }: { service: HomeService; canBook: boolean }) {
  const { icon: Icon, color, tint } = tileOf(service);
  return (
    <View className="bg-white rounded-2xl border border-slate-200 p-4 mb-3 flex-row">
      <View className="flex-1 mr-3">
        <Text className="text-sm font-extrabold text-slate-900">{service.name}</Text>
        <Text className="mt-1 text-sm font-bold text-blue-700">{service.priceLabel}</Text>
        <Text className="mt-1 text-xs text-slate-600">{service.hours === 1 ? 'Up to 1 hour' : `About ${service.hours} hours`}</Text>
        {!!service.description && <Text className="mt-1 text-xs text-slate-600 leading-4">{service.description}</Text>}
      </View>
      <View className="w-24">
        <View className="w-24 h-16 rounded-xl items-center justify-center mb-2" style={{ backgroundColor: tint }}><Icon size={26} color={color} /></View>
        {canBook && (service.canBook
          ? <ActionButton label="Book" onPress={() => router.push({ pathname: '/book-service', params: { service: service.id } } as any)} />
          : <Text className="text-[11px] text-slate-600 text-center leading-4">No worker for this yet</Text>)}
      </View>
    </View>
  );
}

/** Home services by group: choose a group, then a service in it, then a time. */
export default function HomeServicesScreen() {
  const params = useLocalSearchParams<{ category?: string; filter?: string; service?: string }>();
  // Links from the home page carry only a part of a name, for example "plumb".
  const wanted = params.category || params.filter;
  const [group, setGroup] = useState<ServiceGroup | null>(() =>
    wanted && wanted !== 'All' ? SERVICE_GROUPS.find(({ id }) => id === wanted) ?? groupOf({ title: wanted, category: '' }) : null);
  const [words, setWords] = useState((params.service ?? '').trim());
  const canBook = useFeature('service_booking');
  const { services, loading, refreshing, refetch } = useHomeServices();

  useFocusEffect(React.useCallback(() => { void refetch(); }, [])); // eslint-disable-line react-hooks/exhaustive-deps

  const sections = useMemo(() => {
    const terms = words.toLowerCase().split(/\s+/).filter(Boolean);
    const found = services.filter((service) => {
      const text = `${tileOf(service).name} ${service.name} ${service.skillName} ${service.description}`.toLowerCase();
      return terms.every((term) => text.includes(term));
    });
    return SERVICE_GROUPS.filter((one) => !group || one === group).map((one) => ({
      group: one,
      services: found.filter((service) => tileOf(service) === one).sort((a, b) => Number(!!b.canBook) - Number(!!a.canBook)),
    })).filter((section) => section.services.length);
  }, [services, group, words]);

  return (
    <SafeAreaView edges={['top', 'bottom']} className="flex-1 bg-white">
      <ScreenHeader title="Home Services" hint="Fixed prices. Choose what you need and when, and we send a worker" />
      <RefreshableScrollView
        refreshing={refreshing} onRefresh={() => { void refetch({ force: true }); }} keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 16, paddingBottom: 40 }} className="flex-1 bg-[#f8fafc]"
      >
        <PausedNotice feature="service_booking" />
        <View className="flex-row flex-wrap -mx-1 mb-2">
          {SERVICE_GROUPS.map((tile) => {
            const Icon = tile.icon;
            const chosen = tile === group;
            return (
              <View key={tile.id} className="w-1/4 p-1">
                <TouchableOpacity
                  accessibilityRole="button" accessibilityState={{ selected: chosen }} activeOpacity={0.8} onPress={() => setGroup(chosen ? null : tile)}
                  className={`flex-1 items-center rounded-2xl border px-1 py-2.5 ${chosen ? 'border-blue-600 bg-blue-50' : 'border-slate-200 bg-white'}`}
                >
                  <View className="w-11 h-11 rounded-xl items-center justify-center" style={{ backgroundColor: tile.tint }}><Icon size={22} color={tile.color} /></View>
                  <Text className="mt-1.5 text-[10px] font-bold text-slate-800 text-center leading-3">{tile.name}</Text>
                </TouchableOpacity>
              </View>
            );
          })}
        </View>

        <View className="flex-row items-center bg-white rounded-xl px-3 border border-slate-300 mb-3">
          <Search size={17} color="#64748b" />
          <TextInput
            accessibilityLabel="Search services" placeholder={group ? `Search in ${group.name}` : 'Search services'} placeholderTextColor="#64748b" maxLength={60}
            value={words} onChangeText={setWords} returnKeyType="search" className="flex-1 ml-2 min-h-[44px] text-sm text-slate-900"
          />
          {!!words && <TouchableOpacity accessibilityLabel="Clear the search" onPress={() => setWords('')} className="p-2 -mr-2"><X size={16} color="#64748b" /></TouchableOpacity>}
        </View>

        {loading && !services.length ? <ListSkeleton /> : sections.length === 0 ? (
          <View className="items-center py-14 px-6">
            <Wrench size={40} color="#94a3b8" />
            <Text className="text-base font-bold text-slate-800 mt-3">{words ? 'No services found' : 'Nothing here yet'}</Text>
            <Text className="text-xs text-slate-600 mt-1">{words ? 'Try another word.' : 'Look at the other services.'}</Text>
          </View>
        ) : sections.map((section) => (
          <View key={section.group.id} className="mb-3">
            <Text accessibilityRole="header" className="text-base font-extrabold text-slate-900 mb-2">{section.group.name}</Text>
            {section.services.map((service) => <ServiceCard key={service.id} service={service} canBook={canBook} />)}
          </View>
        ))}
      </RefreshableScrollView>
    </SafeAreaView>
  );
}

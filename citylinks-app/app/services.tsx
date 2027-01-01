import React, { useMemo, useState } from 'react';
import { Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Clock, Search, Star, Wrench, X } from 'lucide-react-native';
import RefreshableScrollView from '../components/ui/RefreshableScrollView';
import { ImageEnlargeModal } from '../components/ui/ImageEnlargeModal';
import { LazyImage } from '../components/ui/LazyImage';
import { ListSkeleton } from '../components/ui/Skeleton';
import { ScreenHeader } from '../components/ui/ScreenHeader';
import { PausedNotice } from '../components/PausedNotice';
import { ActionButton } from '../components/orders/OrderParts';
import { ServiceItem, useServices } from '../queries/marketplaceQueries';
import { useFeature } from '../services/features';
import { groupOf, SERVICE_GROUPS, ServiceGroup } from '../services/serviceGroups';

function ServiceCard({ service, group, canBook, onEnlarge }: { service: ServiceItem; group: ServiceGroup; canBook: boolean; onEnlarge: (service: ServiceItem) => void }) {
  const Icon = group.icon;
  return (
    <View className="bg-white rounded-2xl border border-slate-200 p-4 mb-3 flex-row">
      <View className="flex-1 mr-3">
        <Text className="text-sm font-extrabold text-slate-900">{service.title}</Text>
        {service.rating ? (
          <View className="flex-row items-center mt-1">
            <Star size={12} color="#d97706" fill="#fbbf24" />
            <Text className="ml-1 text-xs font-bold text-amber-800">{service.rating}{service.reviewCount ? ` (${service.reviewCount})` : ''}</Text>
          </View>
        ) : <Text className="mt-1 text-xs text-slate-600">Not rated yet</Text>}
        <Text className="mt-1 text-xs text-slate-600">{service.providerName}{service.location ? `, ${service.location}` : ''}</Text>
        <Text className="mt-1 text-sm font-bold text-slate-900">{service.priceLabel}</Text>
        {!!service.description && <Text numberOfLines={2} className="mt-1 text-xs text-slate-600 leading-4">{service.description}</Text>}
      </View>
      <View className="w-24">
        <TouchableOpacity
          activeOpacity={0.85} disabled={!service.imageUrl} accessibilityLabel={`Large photo of ${service.title}`} onPress={() => onEnlarge(service)}
          className="w-24 h-20 rounded-xl overflow-hidden items-center justify-center mb-2" style={{ backgroundColor: group.tint }}
        >
          {service.imageUrl
            ? <LazyImage source={{ uri: service.imageUrl }} style={{ width: '100%', height: '100%' }} contentFit="cover" loaderColor="#2563eb" />
            : <Icon size={28} color={group.color} />}
        </TouchableOpacity>
        {canBook && (service.takesBookings
          ? <ActionButton label="Book" onPress={() => router.push({ pathname: '/book-service', params: { category: service.category, service: service.id } } as any)} />
          : <Text className="text-[11px] text-slate-600 text-center leading-4">Takes no bookings yet</Text>)}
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
  const [large, setLarge] = useState<ServiceItem | null>(null);
  const canBook = useFeature('service_booking');
  const { services, loading, refreshing, refetch } = useServices();

  useFocusEffect(React.useCallback(() => { void refetch(); }, [])); // eslint-disable-line react-hooks/exhaustive-deps

  const sections = useMemo(() => {
    const terms = words.toLowerCase().split(/\s+/).filter(Boolean);
    const found = services.map((service) => ({ service, in: groupOf(service) })).filter((entry) => {
      const { title, category, providerName, description } = entry.service;
      const text = `${entry.in.name} ${title} ${category} ${providerName} ${description ?? ''}`.toLowerCase();
      return terms.every((term) => text.includes(term));
    });
    return SERVICE_GROUPS.filter((one) => !group || one === group).map((one) => ({
      group: one,
      services: found.filter((entry) => entry.in === one).map(({ service }) => service).sort((a, b) => Number(!!b.takesBookings) - Number(!!a.takesBookings)),
    })).filter((section) => section.services.length);
  }, [services, group, words]);

  return (
    <SafeAreaView edges={['top', 'bottom']} className="flex-1 bg-white">
      <ScreenHeader title="Home Services" hint="Choose what you need, and book a worker for a time that suits you" />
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

        {canBook && services.some((service) => service.takesBookings) && (
          <View className="mb-4"><ActionButton icon={Clock} label="Find a Free Worker" onPress={() => router.push('/book-service' as any)} /></View>
        )}

        {loading && !services.length ? <ListSkeleton /> : sections.length === 0 ? (
          <View className="items-center py-14 px-6">
            <Wrench size={40} color="#94a3b8" />
            <Text className="text-base font-bold text-slate-800 mt-3">{words ? 'No services found' : 'Nobody offers this yet'}</Text>
            <Text className="text-xs text-slate-600 mt-1">{words ? 'Try another word.' : 'Look at the other services.'}</Text>
          </View>
        ) : sections.map((section) => (
          <View key={section.group.id} className="mb-3">
            <Text accessibilityRole="header" className="text-base font-extrabold text-slate-900 mb-2">{section.group.name}</Text>
            {section.services.map((service) => <ServiceCard key={service.id} service={service} group={section.group} canBook={canBook} onEnlarge={setLarge} />)}
          </View>
        ))}
      </RefreshableScrollView>
      <ImageEnlargeModal
        visible={!!large} imageUrl={large?.imageUrl ?? undefined} title={large?.title} subtitle={large ? `By ${large.providerName}` : undefined}
        badge={large?.category} price={large?.priceLabel} onClose={() => setLarge(null)}
      />
    </SafeAreaView>
  );
}

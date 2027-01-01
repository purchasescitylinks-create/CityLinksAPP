import React from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { router } from 'expo-router';
import { ArrowRight } from 'lucide-react-native';
import { HomeService } from '../../services/bookings';
import { tileOf } from '../../services/serviceGroups';

export function ServiceIcon({ service }: { service: HomeService }) {
  const { icon: Icon, color, tint } = tileOf(service);
  return <View className="w-11 h-11 rounded-xl items-center justify-center mr-3" style={{ backgroundColor: tint }}><Icon size={21} color={color} /></View>;
}

/** Name, kind of work and price. It opens the booking. */
export function HomeServiceRow({ service }: { service: HomeService }) {
  return (
    <TouchableOpacity
      accessibilityRole="button" activeOpacity={0.85} onPress={() => router.push({ pathname: '/book-service', params: { service: service.id } } as any)}
      className="bg-white rounded-2xl border border-slate-200 p-3.5 flex-row items-center"
    >
      <ServiceIcon service={service} />
      <View className="flex-1 mr-2">
        <Text className="text-sm font-extrabold text-slate-900">{service.name}</Text>
        <Text className="text-xs text-slate-600 mt-0.5">{service.skillName}</Text>
      </View>
      <Text className="text-sm font-bold text-blue-700">{service.priceLabel}</Text>
    </TouchableOpacity>
  );
}

/** The first service of each kind of work, on the home page */
export function FeaturedHomeServices({ services }: { services: HomeService[] }) {
  const shown = services.filter(({ canBook }, i) => canBook && services.findIndex((other) => other.canBook && other.skill === services[i].skill) === i).slice(0, 6);
  if (!shown.length) return null;
  return (
    <View className="mb-10">
      <View className="flex-row items-center justify-between mb-4">
        <View className="flex-1 mr-2">
          <Text className="text-lg font-bold text-slate-900">Home services at fixed prices</Text>
          <Text className="text-xs text-slate-600 mt-0.5">We send the best rated worker near you who is free</Text>
        </View>
        <TouchableOpacity activeOpacity={0.7} onPress={() => router.push('/services' as any)} className="flex-row items-center min-h-[40px] px-3 rounded-full bg-blue-50 border border-blue-200">
          <Text className="text-xs font-bold text-blue-700 mr-1">See all</Text>
          <ArrowRight size={13} color="#2563eb" />
        </TouchableOpacity>
      </View>
      <View className="gap-y-2.5">{shown.map((service) => <HomeServiceRow key={service.id} service={service} />)}</View>
    </View>
  );
}

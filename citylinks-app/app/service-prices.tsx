import React, { useMemo, useState } from 'react';
import { ScrollView, Switch, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Pencil, Plus } from 'lucide-react-native';
import { apiClient } from '../api/apiClient';
import { ActionButton, Notice, Sheet } from '../components/orders/OrderParts';
import { Chip } from '../components/ui/Chip';
import { AppRefreshControl } from '../components/ui/RefreshableScrollView';
import { ScreenHeader } from '../components/ui/ScreenHeader';
import { ListSkeleton } from '../components/ui/Skeleton';
import { useToast } from '../context/ToastContext';
import { useLive } from '../hooks/useLive';
import { HomeService } from '../services/bookings';
import { errorOf } from '../services/orders';
import { SERVICE_GROUPS, tileOf } from '../services/serviceGroups';
import { queryCache } from '../utils/queryCache';

interface Skill { id: string; name: string }
interface Draft { id: string; name: string; skill: string; price: string; priceFrom: boolean; hours: string; description: string }

const INPUT = 'bg-white border border-slate-300 rounded-xl px-3 min-h-[44px] text-sm text-slate-900';
const digits = (text: string) => text.replace(/\D/g, '').slice(0, 6);

const Label = ({ children }: { children: string }) => <Text className="text-xs font-bold text-slate-700 mb-1.5 mt-3">{children}</Text>;

function PriceRow({ service, busy, onSave, onEdit }: { service: HomeService; busy: boolean; onSave: (change: object, done: string) => void; onEdit: () => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const price = Number(typed ?? service.price);
  const changed = price > 0 && price !== service.price;
  return (
    <View className="bg-white rounded-2xl border border-slate-200 p-4 mb-3">
      <View className="flex-row items-start">
        <View className="flex-1 mr-2">
          <Text className="text-sm font-extrabold text-slate-900">{service.name}</Text>
          <Text className="text-xs text-slate-600 mt-0.5">{service.skillName}, {service.hours} {service.hours === 1 ? 'hour' : 'hours'}</Text>
        </View>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Edit ${service.name}`} onPress={onEdit} className="w-11 h-11 -mt-2 -mr-2 items-center justify-center"><Pencil size={17} color="#1d4ed8" /></TouchableOpacity>
      </View>
      {!service.workers && <Text className="text-xs font-bold text-amber-800 mt-1">No worker does this yet, so nobody can book it</Text>}
      <View className="flex-row items-center mt-2.5">
        <Text className="text-xs font-bold text-slate-700 mr-2">{service.priceFrom ? 'From ₹' : '₹'}</Text>
        <TextInput
          accessibilityLabel={`Price of ${service.name} in rupees`} value={typed ?? String(service.price)} onChangeText={(text) => setTyped(digits(text))}
          keyboardType="number-pad" className={`${INPUT} w-24 mr-2 font-bold`}
        />
        <ActionButton
          label="Save" disabled={!changed || busy}
          onPress={() => { onSave({ price }, `${service.name} costs ₹${price.toLocaleString('en-IN')} now`); setTyped(null); }}
        />
        <View className="flex-1" />
        <Text className="text-xs font-bold text-slate-700 mr-1">{service.isActive ? 'Shown' : 'Hidden'}</Text>
        <Switch
          accessibilityLabel={`Show ${service.name} to customers`} value={service.isActive} disabled={busy} trackColor={{ true: '#047857', false: '#cbd5e1' }} thumbColor="#ffffff"
          onValueChange={(isActive) => onSave({ isActive }, isActive ? `Customers can book ${service.name}` : `${service.name} is hidden from customers`)}
        />
      </View>
    </View>
  );
}

function ServiceForm({ start, skills, busy, onSave, onClose }: { start: Draft; skills: Skill[]; busy: boolean; onSave: (draft: Draft) => void; onClose: () => void }) {
  const [draft, setDraft] = useState(start);
  const set = (change: Partial<Draft>) => setDraft({ ...draft, ...change });
  return (
    <Sheet title={start.id ? 'Edit Service' : 'Add Service'} onClose={onClose}>
      <Text className="text-xs font-bold text-slate-700 mb-1.5">Name</Text>
      <TextInput accessibilityLabel="Name" value={draft.name} onChangeText={(name) => set({ name })} maxLength={100} placeholder="For example Tap repair" placeholderTextColor="#64748b" className={INPUT} />
      <Label>Who does it?</Label>
      <View className="flex-row flex-wrap gap-2">{skills.map(({ id, name }) => <Chip key={id} label={name} chosen={draft.skill === id} onPress={() => set({ skill: id })} />)}</View>
      <View className="flex-row gap-3">
        <View className="flex-1">
          <Label>Price in rupees</Label>
          <TextInput accessibilityLabel="Price in rupees" value={draft.price} onChangeText={(text) => set({ price: digits(text) })} keyboardType="number-pad" className={INPUT} />
        </View>
        <View className="flex-1">
          <Label>Hours it takes</Label>
          <TextInput accessibilityLabel="Hours it takes" value={draft.hours} onChangeText={(text) => set({ hours: digits(text).slice(0, 2) })} keyboardType="number-pad" className={INPUT} />
        </View>
      </View>
      <View className="flex-row items-center mt-3">
        <Text className="flex-1 text-xs font-bold text-slate-700">This is where the price starts (&quot;From ₹…&quot;)</Text>
        <Switch accessibilityLabel="The price starts there" value={draft.priceFrom} onValueChange={(priceFrom) => set({ priceFrom })} trackColor={{ true: '#047857', false: '#cbd5e1' }} thumbColor="#ffffff" />
      </View>
      <Label>What is done?</Label>
      <TextInput
        accessibilityLabel="What is done?" value={draft.description} onChangeText={(description) => set({ description })} maxLength={300} multiline
        className={`${INPUT} py-2.5 min-h-[64px]`} style={{ textAlignVertical: 'top' }}
      />
      <View className="flex-row justify-end gap-2 mt-4 mb-3">
        <ActionButton kind="plain" label="Cancel" onPress={onClose} />
        <ActionButton label="Save Service" busy={busy} disabled={!draft.name.trim() || !draft.skill || !Number(draft.price) || !Number(draft.hours)} onPress={() => onSave(draft)} />
      </View>
    </Sheet>
  );
}

/** The home services that can be booked and their prices. A new price counts for the next booking. */
export default function ServicePricesScreen() {
  const { showSuccess, showError } = useToast();
  const { data, error, loading, refreshing, refresh, reload } = useLive<{ services: HomeService[]; skills: Skill[] }>('/service-bookings/services/all', 60);
  const [words, setWords] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);

  const sections = useMemo(() => {
    const terms = words.toLowerCase().split(/\s+/).filter(Boolean);
    const found = (data?.services ?? []).filter((service) => terms.every((term) => `${service.name} ${service.skillName}`.toLowerCase().includes(term)));
    return SERVICE_GROUPS.map((group) => ({ group, services: found.filter((service) => tileOf(service) === group) })).filter(({ services }) => services.length);
  }, [data, words]);

  const send = async (id: string, body: object, done: string) => {
    setBusy(id || 'new');
    try {
      await (id ? apiClient.patch(`/service-bookings/services/${id}`, body) : apiClient.post('/service-bookings/services', body));
      queryCache.clear();
      showSuccess(done, 'Saved');
      setDraft(null);
    } catch (err) {
      showError(errorOf(err), 'Not Saved');
    }
    await reload();
    setBusy(null);
  };

  const save = ({ id, name, skill, price, priceFrom, hours, description }: Draft) => {
    void send(id, { name: name.trim(), skill, price: Number(price), priceFrom, hours: Number(hours), description: description.trim() }, id ? `${name.trim()} is changed` : 'Customers can book it now');
  };

  return (
    <SafeAreaView edges={['top', 'bottom']} className="flex-1 bg-white">
      <ScreenHeader title="Service Prices" hint="A new price counts for the next booking, in the app and on the website" home="/dashboard" />
      <ScrollView
        className="bg-slate-50" keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 48 }}
        refreshControl={<AppRefreshControl refreshing={refreshing} onRefresh={refresh} />}
      >
        {!!error && <Notice tone="red">{errorOf(error)}</Notice>}
        {data && (
          <>
            <View className="flex-row gap-2 mb-4">
              <TextInput accessibilityLabel="Search services" placeholder="Search services" placeholderTextColor="#64748b" value={words} onChangeText={setWords} maxLength={60} className={`${INPUT} flex-1 min-w-0`} />
              <ActionButton icon={Plus} label="Add Service" onPress={() => setDraft({ id: '', name: '', skill: '', price: '', priceFrom: false, hours: '1', description: '' })} />
            </View>
            {!sections.length && <Text className="text-xs text-slate-600">No services found</Text>}
            {sections.map(({ group, services }) => (
              <View key={group.id} className="mb-3">
                <Text accessibilityRole="header" className="text-base font-extrabold text-slate-900 mb-2">{group.name}</Text>
                {services.map((service) => (
                  <PriceRow
                    key={service.id} service={service} busy={busy === service.id} onSave={(change, done) => { void send(service.id, change, done); }}
                    onEdit={() => setDraft({ id: service.id, name: service.name, skill: service.skill, price: String(service.price), priceFrom: service.priceFrom, hours: String(service.hours), description: service.description })}
                  />
                ))}
              </View>
            ))}
          </>
        )}
        {loading && <ListSkeleton />}
      </ScrollView>
      {draft && <ServiceForm key={draft.id} start={draft} skills={data?.skills ?? []} busy={!!busy} onSave={save} onClose={() => setDraft(null)} />}
    </SafeAreaView>
  );
}

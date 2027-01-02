import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Switch, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { apiClient } from '../api/apiClient';
import { ActionButton } from '../components/orders/OrderParts';
import { LicenceFields } from '../components/shop/LicenceFields';
import { Chip } from '../components/ui/Chip';
import { PhotoPicker } from '../components/ui/PhotoPicker';
import { PlaceMap } from '../components/ui/PlaceMap';
import { ScreenHeader } from '../components/ui/ScreenHeader';
import { useToast } from '../context/ToastContext';
import { useApiQuery } from '../hooks/useApiQuery';
import { uploadImageToCloudflare } from '../services/imageUpload';
import { checkLicence, Licence, NO_LICENCE } from '../services/licence';
import { Place } from '../services/location';
import { errorOf } from '../services/orders';
import { queryCache } from '../utils/queryCache';

const FIELDS = [
  { key: 'name', label: 'Name of the shop', hint: 'For example Green Mart', max: 100, keyboard: 'default' },
  { key: 'category', label: 'Category', hint: 'For example Grocery', max: 60, keyboard: 'default' },
  { key: 'phone', label: 'Mobile number', hint: '10 digits', max: 20, keyboard: 'phone-pad' },
  { key: 'ownerEmail', label: "Owner's e-mail address", hint: 'name@example.com', max: 200, keyboard: 'email-address' },
  { key: 'address', label: 'Address', hint: 'Street, area and city', max: 300, keyboard: 'default' },
] as const;
const EMPTY = { name: '', category: '', phone: '', ownerEmail: '', address: '' };

/** Staff add a shop whose owner did not apply. The owner gets it with their e-mail address. */
export default function AddShopScreen() {
  const { showSuccess, showError } = useToast();
  const { data } = useApiQuery<string[]>('/shops/categories');
  const [form, setForm] = useState(EMPTY);
  const [place, setPlace] = useState<Place | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [food, setFood] = useState(false);
  const [licence, setLicence] = useState<Licence>(NO_LICENCE);
  const [busy, setBusy] = useState(false);

  const typed = form.category.trim().toLowerCase();
  const categories = (Array.isArray(data) ? data : []).filter((name) => name !== 'All' && name.toLowerCase().includes(typed) && name.toLowerCase() !== typed).slice(0, 6);

  const save = async () => {
    if (!Object.values(form).every((value) => value.trim())) return showError('Fill in the name, category, number, e-mail address and address');
    const checked = food ? checkLicence(licence) : null;
    if (checked && 'error' in checked) return showError(checked.error, 'Food Licence');
    setBusy(true);
    try {
      const [imageUrl, foodLicencePhoto] = await Promise.all([photo, food ? licence.photo : null].map((uri: string | null) => (uri ? uploadImageToCloudflare(uri) : undefined)));
      const { data: made } = await apiClient.post('/shops', { ...form, ...place, imageUrl, ...checked, foodLicencePhoto });
      queryCache.clear();
      showSuccess(made.hasOwner ? 'The shop is open, and its owner got a message' : 'It takes orders once its owner has signed in', 'Shop Added');
      if (router.canGoBack()) router.back();
      else router.replace('/dashboard' as any);
    } catch (err) {
      showError(errorOf(err), 'Not Added');
    }
    setBusy(false);
  };

  return (
    <SafeAreaView edges={['top', 'bottom']} className="flex-1 bg-white">
      <ScreenHeader title="Add Shop" hint="The owner gets it when they sign in with the e-mail address you enter. Until then it takes no orders" home="/dashboard" />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView className="flex-1 bg-slate-50" keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 32 }}>
          {FIELDS.map(({ key, label, hint, max, keyboard }) => (
            <View key={key} className="mb-3">
              <Text className="text-xs font-bold text-slate-700 mb-1.5">{label}</Text>
              <TextInput
                accessibilityLabel={label} value={form[key]} onChangeText={(text) => setForm({ ...form, [key]: text })} maxLength={max} placeholder={hint} placeholderTextColor="#64748b"
                keyboardType={keyboard} autoCapitalize={key === 'ownerEmail' ? 'none' : 'sentences'} className="bg-white border border-slate-300 rounded-xl px-3 min-h-[44px] text-sm text-slate-900"
              />
              {key === 'category' && categories.length > 0 && (
                <View className="flex-row flex-wrap gap-2 mt-2">{categories.map((name) => <Chip key={name} label={name} chosen={false} onPress={() => setForm({ ...form, category: name })} />)}</View>
              )}
            </View>
          ))}
          <PlaceMap place={place} onPick={setPlace} />
          <Text className="text-xs text-slate-600 mt-1.5 mb-4">{place ? 'On the map. Press another point to move it.' : 'Press the shop on the map.'}</Text>
          <PhotoPicker label="Photo of the shop (optional)" photo={photo} onChange={setPhoto} />
          <View className="flex-row items-center min-h-[44px] mb-2">
            <Text className="flex-1 text-sm font-bold text-slate-900">Sells food</Text>
            <Switch accessibilityLabel="Sells food" value={food} onValueChange={setFood} trackColor={{ true: '#047857', false: '#cbd5e1' }} thumbColor="#ffffff" />
          </View>
          {food && <LicenceFields licence={licence} onChange={setLicence} />}
        </ScrollView>
      </KeyboardAvoidingView>
      <View className="px-4 py-3 border-t border-slate-200 bg-white"><ActionButton label={busy ? 'Adding…' : 'Add Shop'} busy={busy} onPress={() => { void save(); }} /></View>
    </SafeAreaView>
  );
}

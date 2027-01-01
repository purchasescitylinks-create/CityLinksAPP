import React, { useState } from 'react';
import { ActivityIndicator, Image, Text, TextInput, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { Camera, Image as ImageIcon } from 'lucide-react-native';
import { useToast } from '../../context/ToastContext';
import { Licence } from '../../services/licence';
import { compressDocument } from '../../utils/imageCompressor';
import { ActionButton } from '../orders/OrderParts';

const INPUT = 'bg-white border border-slate-300 rounded-xl px-3 min-h-[44px] text-sm text-slate-900 mb-3';
const LABEL = 'text-xs font-bold text-slate-700 mb-1.5';

/** The FSSAI licence of a shop that sells food */
export function LicenceFields({ licence, onChange }: { licence: Licence; onChange: (licence: Licence) => void }) {
  const { showError } = useToast();
  const [picking, setPicking] = useState(false);

  const pick = async (from: 'camera' | 'gallery') => {
    setPicking(true);
    try {
      const { granted } = await (from === 'camera' ? ImagePicker.requestCameraPermissionsAsync() : ImagePicker.requestMediaLibraryPermissionsAsync());
      if (!granted) throw new Error(`Allow the ${from} for CityLinks to add the photo`);
      const result = await (from === 'camera' ? ImagePicker.launchCameraAsync({ quality: 0.8 }) : ImagePicker.launchImageLibraryAsync({ quality: 0.8 }));
      if (!result.canceled && result.assets[0]) onChange({ ...licence, photo: await compressDocument(result.assets[0].uri) });
    } catch (err: any) {
      showError(err.message || 'The photo could not be added');
    }
    setPicking(false);
  };

  // The slashes come by themselves while typing.
  const setUntil = (text: string) => {
    const digits = text.replace(/\D/g, '').slice(0, 8);
    onChange({ ...licence, until: [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)].filter(Boolean).join('/') });
  };

  return (
    <View>
      <Text className={LABEL}>FSSAI Licence Number</Text>
      <TextInput
        accessibilityLabel="FSSAI licence number" value={licence.number} onChangeText={(number) => onChange({ ...licence, number: number.replace(/\D/g, '').slice(0, 14) })}
        keyboardType="number-pad" placeholder="14 digits" placeholderTextColor="#64748b" className={INPUT}
      />
      <Text className={LABEL}>Valid Until</Text>
      <TextInput
        accessibilityLabel="Licence valid until" value={licence.until} onChangeText={setUntil}
        keyboardType="number-pad" placeholder="DD/MM/YYYY" placeholderTextColor="#64748b" className={INPUT}
      />
      <Text className={LABEL}>Photo of the FSSAI Licence</Text>
      {licence.photo && <Image source={{ uri: licence.photo }} style={{ width: '100%', height: 150, borderRadius: 12, marginBottom: 8 }} resizeMode="cover" />}
      <View className="flex-row flex-wrap gap-2 mb-3">
        <ActionButton kind="plain" label="Camera" icon={Camera} disabled={picking} onPress={() => { void pick('camera'); }} />
        <ActionButton kind="plain" label="Gallery" icon={ImageIcon} disabled={picking} onPress={() => { void pick('gallery'); }} />
        {picking && <ActivityIndicator color="#2563eb" />}
      </View>
    </View>
  );
}

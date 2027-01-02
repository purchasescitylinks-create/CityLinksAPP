import React, { useState } from 'react';
import { ActivityIndicator, Image, Text, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { Camera, Image as ImageIcon } from 'lucide-react-native';
import { useToast } from '../../context/ToastContext';
import { compressDocument } from '../../utils/imageCompressor';
import { ActionButton } from '../orders/OrderParts';

/** One photo from the camera or the gallery, made small enough to send. */
export function PhotoPicker({ label, photo, onChange }: { label: string; photo: string | null; onChange: (photo: string) => void }) {
  const { showError } = useToast();
  const [picking, setPicking] = useState(false);

  const pick = async (from: 'camera' | 'gallery') => {
    setPicking(true);
    try {
      const { granted } = await (from === 'camera' ? ImagePicker.requestCameraPermissionsAsync() : ImagePicker.requestMediaLibraryPermissionsAsync());
      if (!granted) throw new Error(`Allow the ${from} for CityLinks to add the photo`);
      const result = await (from === 'camera' ? ImagePicker.launchCameraAsync({ quality: 0.8 }) : ImagePicker.launchImageLibraryAsync({ quality: 0.8 }));
      if (!result.canceled && result.assets[0]) onChange(await compressDocument(result.assets[0].uri));
    } catch (err: any) {
      showError(err.message || 'The photo could not be added');
    }
    setPicking(false);
  };

  return (
    <View>
      <Text className="text-xs font-bold text-slate-700 mb-1.5">{label}</Text>
      {photo && <Image source={{ uri: photo }} style={{ width: '100%', height: 150, borderRadius: 12, marginBottom: 8 }} resizeMode="cover" />}
      <View className="flex-row flex-wrap gap-2 mb-3">
        <ActionButton kind="plain" label="Camera" icon={Camera} disabled={picking} onPress={() => { void pick('camera'); }} />
        <ActionButton kind="plain" label="Gallery" icon={ImageIcon} disabled={picking} onPress={() => { void pick('gallery'); }} />
        {picking && <ActivityIndicator color="#2563eb" />}
      </View>
    </View>
  );
}

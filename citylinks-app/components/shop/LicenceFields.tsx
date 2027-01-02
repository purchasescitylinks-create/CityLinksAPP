import React from 'react';
import { Text, TextInput, View } from 'react-native';
import { Licence } from '../../services/licence';
import { PhotoPicker } from '../ui/PhotoPicker';

const INPUT = 'bg-white border border-slate-300 rounded-xl px-3 min-h-[44px] text-sm text-slate-900 mb-3';
const LABEL = 'text-xs font-bold text-slate-700 mb-1.5';

/** The FSSAI licence of a shop that sells food */
export function LicenceFields({ licence, onChange }: { licence: Licence; onChange: (licence: Licence) => void }) {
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
      <PhotoPicker label="Photo of the FSSAI Licence" photo={licence.photo} onChange={(photo) => onChange({ ...licence, photo })} />
    </View>
  );
}

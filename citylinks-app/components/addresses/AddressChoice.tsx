import React, { useState } from 'react';
import { ActivityIndicator, Text, TouchableOpacity, View } from 'react-native';
import { MapPin } from 'lucide-react-native';
import { useAddresses } from '../../services/addresses';
import { ActionButton } from '../orders/OrderParts';
import { AddressDraft, AddressSheet } from './AddressSheet';

/** The saved address that is used now. Without one it shows `children`, the field of the screen, and offers to choose or save one. */
export function AddressChoice({ draft, children }: { draft: AddressDraft; children: React.ReactNode }) {
  const { chosen, loading, signedIn, list, full } = useAddresses();
  const [sheet, setSheet] = useState<'choose' | 'add' | null>(null);
  const link = (label: string, open: 'choose' | 'add') => (
    <TouchableOpacity accessibilityRole="button" onPress={() => setSheet(open)} className="min-h-[44px] justify-center mr-4"><Text className="text-xs font-bold text-blue-700">{label}</Text></TouchableOpacity>
  );
  return (
    <View>
      {loading ? (
        <View className="min-h-[64px] rounded-xl border border-slate-200 items-center justify-center"><ActivityIndicator size="small" color="#2563eb" /></View>
      ) : chosen ? (
        <View className="flex-row items-center bg-white rounded-xl border border-slate-200 p-3">
          <MapPin size={18} color="#2563eb" />
          <View className="flex-1 mx-3">
            <Text className="text-sm font-bold text-slate-900">{chosen.name}</Text>
            <Text className="text-xs text-slate-600 leading-4">{chosen.address}</Text>
          </View>
          <ActionButton kind="plain" label="Change" onPress={() => setSheet('choose')} />
        </View>
      ) : (
        <>
          {children}
          {signedIn && <View className="flex-row flex-wrap">{list.length > 0 && link('Choose a saved address', 'choose')}{!full && link('Save this address', 'add')}</View>}
        </>
      )}
      {sheet && <AddressSheet mode={sheet} draft={draft} onClose={() => setSheet(null)} />}
    </View>
  );
}

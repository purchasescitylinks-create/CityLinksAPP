import React, { useState } from 'react';
import { ScrollView, Text, TouchableOpacity } from 'react-native';
import { Bookmark, Plus } from 'lucide-react-native';
import { SavedAddress, useAddresses } from '../../services/addresses';
import { AddressSheet } from '../addresses/AddressSheet';

/** The saved addresses as chips: press one to ride there. */
export function SavedPlaces({ onPick }: { onPick: (place: SavedAddress) => void }) {
  const { list, signedIn } = useAddresses();
  const [open, setOpen] = useState(false);
  if (!signedIn) return null;
  return (
    <>
      <ScrollView horizontal contentContainerStyle={{ paddingHorizontal: 16 }} showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        {list.map((place) => (
          <TouchableOpacity
            key={place.id} accessibilityRole="button" activeOpacity={0.8} onPress={() => onPick(place)}
            className="flex-row items-center bg-white border border-slate-200 rounded-full px-4 min-h-[44px] mr-2"
          >
            <Bookmark size={14} color="#2563eb" />
            <Text className="ml-2 text-xs font-bold text-slate-800">{place.name}</Text>
          </TouchableOpacity>
        ))}
        <TouchableOpacity accessibilityRole="button" activeOpacity={0.8} onPress={() => setOpen(true)} className="flex-row items-center bg-blue-50 border border-blue-200 rounded-full px-4 min-h-[44px]">
          <Plus size={14} color="#1d4ed8" />
          <Text className="ml-2 text-xs font-bold text-blue-700">{list.length ? 'Edit addresses' : 'Save an address'}</Text>
        </TouchableOpacity>
      </ScrollView>
      {open && <AddressSheet mode="manage" onClose={() => setOpen(false)} />}
    </>
  );
}

import React, { useState } from 'react';
import { ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native';
import * as Location from 'expo-location';
import { Bookmark, Plus, Trash2 } from 'lucide-react-native';
import { Place } from '../../services/location';
import { SavedPlace, useSavedPlaces } from '../../services/places';
import { ActionButton, Sheet } from '../orders/OrderParts';
import { PlaceMap } from '../ui/PlaceMap';

const INPUT = 'bg-white border border-slate-300 rounded-xl px-3 min-h-[44px] text-sm text-slate-900 mb-3';

/** Press a place to ride there. New ones are pressed on the map. */
export function SavedPlaces({ userId, onPick }: { userId?: string | null; onPick: (place: SavedPlace) => void }) {
  const { places, add, remove } = useSavedPlaces(userId);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [point, setPoint] = useState<Place | null>(null);

  const pickPoint = async (place: Place) => {
    setPoint(place);
    const [found] = await Location.reverseGeocodeAsync(place).catch(() => []);
    if (found) setAddress([found.name, found.street, found.district || found.city].filter((part, i, all) => part && all.indexOf(part) === i).join(', '));
  };
  const save = async () => {
    if (!point) return;
    await add({ ...point, name: name.trim(), address: address.trim() });
    setOpen(false);
    setName('');
    setAddress('');
    setPoint(null);
  };

  return (
    <>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        {places.map((place) => (
          <TouchableOpacity
            key={place.name} accessibilityRole="button" activeOpacity={0.8} onPress={() => onPick(place)}
            className="flex-row items-center bg-white border border-slate-200 rounded-full px-3.5 min-h-[44px] mr-2"
          >
            <Bookmark size={14} color="#2563eb" />
            <Text className="ml-1.5 text-xs font-bold text-slate-800">{place.name}</Text>
          </TouchableOpacity>
        ))}
        <TouchableOpacity accessibilityRole="button" activeOpacity={0.8} onPress={() => setOpen(true)} className="flex-row items-center bg-blue-50 border border-blue-200 rounded-full px-3.5 min-h-[44px]">
          <Plus size={14} color="#1d4ed8" />
          <Text className="ml-1.5 text-xs font-bold text-blue-700">{places.length ? 'Places' : 'Save a place'}</Text>
        </TouchableOpacity>
      </ScrollView>

      {open && (
        <Sheet title="Saved Places" onClose={() => setOpen(false)}>
          {places.map((place) => (
            <View key={place.name} className="flex-row items-center border-b border-slate-100 min-h-[52px]">
              <View className="flex-1 mr-2">
                <Text className="text-sm font-bold text-slate-900">{place.name}</Text>
                <Text className="text-xs text-slate-600">{place.address}</Text>
              </View>
              <TouchableOpacity accessibilityLabel={`Remove ${place.name}`} onPress={() => { void remove(place.name); }} className="p-3 -mr-3">
                <Trash2 size={17} color="#be123c" />
              </TouchableOpacity>
            </View>
          ))}
          <Text className="text-sm font-extrabold text-slate-900 mt-3 mb-2">Add a place</Text>
          <TextInput accessibilityLabel="Name of the place" value={name} onChangeText={setName} maxLength={30} placeholder="Name, for example Home" placeholderTextColor="#64748b" className={INPUT} />
          <Text className="text-xs text-slate-600">Press the place on the map.</Text>
          <PlaceMap place={point} onPick={(place) => { void pickPoint(place); }} height={220} />
          <TextInput accessibilityLabel="Address" value={address} onChangeText={setAddress} maxLength={120} placeholder="Address" placeholderTextColor="#64748b" className={`${INPUT} mt-3`} />
          <View className="mb-4">
            <ActionButton label="Save Place" disabled={!point || !name.trim() || !address.trim()} onPress={() => { void save(); }} />
          </View>
        </Sheet>
      )}
    </>
  );
}

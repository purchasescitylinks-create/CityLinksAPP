import React, { useState } from 'react';
import { Text, TextInput, TouchableOpacity, View } from 'react-native';
import * as Location from 'expo-location';
import { CheckSquare, Square } from 'lucide-react-native';
import { MOST_ADDRESSES, SavedAddress, useAddresses } from '../../services/addresses';
import { Place } from '../../services/location';
import { errorOf } from '../../services/orders';
import { useToast } from '../../context/ToastContext';
import { ActionButton, AskSheet, Badge, Sheet } from '../orders/OrderParts';
import { Chip } from '../ui/Chip';
import { PlaceMap } from '../ui/PlaceMap';

const NAMES = ['Home', 'Work', 'Other'] as const;
const INPUT = 'bg-white border border-slate-300 rounded-xl px-3 min-h-[44px] text-base text-slate-900';
const Label = ({ children }: { children: React.ReactNode }) => <Text className="text-xs font-bold text-slate-700 mb-1 mt-4">{children}</Text>;

/** What is already typed, and the point, when an address is saved from a form */
export interface AddressDraft { address: string; place: Place | null }

/**
 * The saved addresses. `choose` picks one for the order or booking on the screen, `manage` only looks after them, and
 * `add` starts with the form.
 */
export function AddressSheet({ mode, draft, onClose }: { mode: 'choose' | 'manage' | 'add'; draft?: AddressDraft; onClose: () => void }) {
  const addresses = useAddresses();
  const { showSuccess, showError } = useToast();
  const [form, setForm] = useState<{ edit?: SavedAddress } | null>(mode === 'add' ? {} : null);
  const [removing, setRemoving] = useState<SavedAddress | null>(null);

  const pick = (id: string | 'other') => {
    addresses.choose(id);
    onClose();
  };
  const remove = async ({ id, name }: SavedAddress) => {
    try {
      await addresses.remove(id);
      showSuccess(`${name} is removed`);
    } catch (err) {
      showError(errorOf(err));
    }
  };

  if (removing) {
    return (
      <AskSheet onClose={() => setRemoving(null)} question={{
        title: `Remove ${removing.name}?`, message: `${removing.address} is then no longer in your saved addresses, here and on the website.`,
        yes: 'Remove Address', no: 'Keep It', onYes: () => { void remove(removing); },
      }} />
    );
  }
  if (form) {
    return (
      <AddressForm
        edit={form.edit} draft={draft} onClose={onClose} onBack={mode === 'add' ? undefined : () => setForm(null)}
        onSaved={(saved) => {
          showSuccess(`${saved.name} is saved`);
          // For an order or a booking the new one is what the customer wants now.
          if (!form.edit && mode !== 'manage') return pick(saved.id);
          setForm(null);
          if (mode === 'add') onClose();
        }}
      />
    );
  }
  return (
    <Sheet title={mode === 'choose' ? 'Choose an Address' : 'Saved Addresses'} onClose={onClose}>
      <Text className="text-xs text-slate-600">{addresses.list.length} of {MOST_ADDRESSES} saved</Text>
      {addresses.list.map((one) => {
        const chosen = mode === 'choose' && addresses.chosen?.id === one.id;
        return (
          <View key={one.id} className="flex-row items-center border-b border-slate-100 py-2">
            <TouchableOpacity
              disabled={mode !== 'choose'} accessibilityRole={mode === 'choose' ? 'radio' : 'text'} accessibilityState={{ checked: chosen }} activeOpacity={0.8}
              onPress={() => pick(one.id)} className="flex-1 flex-row items-center min-h-[44px] mr-2"
            >
              {mode === 'choose' && <View className={`w-4 h-4 rounded-full border-2 mr-3 ${chosen ? 'border-blue-600 bg-blue-600' : 'border-slate-400'}`} />}
              <View className="flex-1">
                <View className="flex-row items-center flex-wrap gap-2">
                  <Text className="text-sm font-bold text-slate-900">{one.name}</Text>
                  {one.isDefault && <Badge label="Default" tone="blue" />}
                </View>
                <Text className="text-xs text-slate-600 leading-4">{one.address}</Text>
              </View>
            </TouchableOpacity>
            <TouchableOpacity accessibilityLabel={`Change ${one.name}`} onPress={() => setForm({ edit: one })} className="min-h-[44px] px-2 justify-center"><Text className="text-xs font-bold text-blue-700">Edit</Text></TouchableOpacity>
            <TouchableOpacity accessibilityLabel={`Remove ${one.name}`} onPress={() => setRemoving(one)} className="min-h-[44px] pl-2 justify-center"><Text className="text-xs font-bold text-rose-700">Remove</Text></TouchableOpacity>
          </View>
        );
      })}
      {!addresses.list.length && <Text className="text-sm text-slate-600 leading-5 my-4">No saved address yet. Save home or work once, and choose it with each order or booking.</Text>}
      {addresses.full && <Text className="text-xs text-slate-600 mt-3">You have {MOST_ADDRESSES} saved addresses. Remove one to add another.</Text>}
      <View className="gap-2 mt-4 mb-4">
        <ActionButton label="Add Address" disabled={addresses.full} onPress={() => setForm({})} />
        {mode === 'choose' && <ActionButton kind="plain" label="Type Another Address" onPress={() => pick('other')} />}
      </View>
    </Sheet>
  );
}

function AddressForm({ edit, draft, onClose, onBack, onSaved }: {
  edit?: SavedAddress; draft?: AddressDraft; onClose: () => void; onBack?: () => void; onSaved: (saved: SavedAddress) => void;
}) {
  const { list, save } = useAddresses();
  const taken = (name: string) => list.some((one) => one.name === name);
  const [kind, setKind] = useState<(typeof NAMES)[number]>(() => (edit ? NAMES.find((name) => name === edit.name) ?? 'Other' : !taken('Home') ? 'Home' : !taken('Work') ? 'Work' : 'Other'));
  const [name, setName] = useState(edit && kind === 'Other' ? edit.name : '');
  const [address, setAddress] = useState(edit?.address ?? draft?.address ?? '');
  const [place, setPlace] = useState<Place | null>(edit ? { latitude: edit.latitude, longitude: edit.longitude } : draft?.place ?? null);
  const [first, setFirst] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  /** The phone knows the name of most places, so an empty address fills itself. */
  const pickPoint = async (point: Place) => {
    setPlace(point);
    setError('');
    if (address.trim()) return;
    const [found] = await Location.reverseGeocodeAsync(point).catch(() => []);
    const text = found ? [found.name, found.street, found.district || found.city].filter((part, i, all) => part && all.indexOf(part) === i).join(', ') : '';
    setAddress((now) => now || text);
  };

  const send = async () => {
    const title = kind === 'Other' ? name.trim() : kind;
    if (!title) return setError('Give this address a name');
    if (!address.trim()) return setError('Enter the address');
    if (!place) return setError('Press the point on the map, so that it can be found');
    setError('');
    setBusy(true);
    try {
      onSaved(await save({ name: title, address: address.trim(), latitude: place.latitude, longitude: place.longitude, isDefault: first }, edit?.id));
    } catch (err) {
      setError(errorOf(err));
      setBusy(false);
    }
  };

  return (
    <Sheet title={edit ? 'Change Address' : 'New Address'} onClose={onClose}>
      <Text className="text-xs font-bold text-slate-700 mb-1">Name</Text>
      <View className="flex-row gap-2">{NAMES.map((option) => <Chip key={option} label={option} chosen={kind === option} onPress={() => setKind(option)} />)}</View>
      {kind === 'Other' && (
        <>
          <Label>Name of this address</Label>
          <TextInput accessibilityLabel="Name of this address" value={name} onChangeText={setName} maxLength={40} placeholder="Parents, shop, farm" placeholderTextColor="#64748b" className={INPUT} />
        </>
      )}
      <Label>Address</Label>
      <TextInput accessibilityLabel="Address" value={address} onChangeText={setAddress} maxLength={300} placeholder="Flat, street, area and city" placeholderTextColor="#64748b" className={INPUT} />
      <View className="mt-2"><PlaceMap place={place} onPick={(point) => { void pickPoint(point); }} height={220} /></View>
      <Text className="text-xs text-slate-600 mt-1">{place ? 'On the map. Press to move it.' : 'Press the point on the map.'}</Text>
      {edit?.isDefault ? (
        <Text className="text-xs text-slate-600 mt-3 leading-4">This is your default address. To change that, make another one the default.</Text>
      ) : list.length > 0 && (
        <TouchableOpacity accessibilityRole="checkbox" accessibilityState={{ checked: first }} activeOpacity={0.8} onPress={() => setFirst(!first)} className="flex-row items-center min-h-[44px] mt-1">
          {first ? <CheckSquare size={18} color="#2563eb" /> : <Square size={18} color="#64748b" />}
          <Text className="ml-2 text-sm text-slate-800">Make this my default address</Text>
        </TouchableOpacity>
      )}
      {!!error && <Text accessibilityRole="alert" className="text-xs font-bold text-rose-700 mt-2">{error}</Text>}
      <View className="gap-2 mt-4 mb-4">
        <ActionButton label="Save Address" busy={busy} onPress={() => { void send(); }} />
        {onBack && <ActionButton kind="plain" label="Back" disabled={busy} onPress={onBack} />}
      </View>
    </Sheet>
  );
}

import React, { useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { Minus, Plus } from 'lucide-react-native';
import { AppOrder } from '../../services/orders';
import { ActionButton, Sheet } from './OrderParts';

/** The shop says how much of each item it really has. The customer gets that much and pays for no more. */
export function MissingItemsSheet({ order, busy, onClose, onSave }: {
  order: AppOrder; busy: boolean; onClose: () => void; onSave: (items: { productId: string; quantity: number }[]) => void;
}) {
  const [changes, setChanges] = useState<Record<string, number>>({});
  const items = order.items.map((item) => ({ ...item, have: changes[item.productId] ?? item.quantity }));
  const nothing = items.every((item) => !item.have);
  const changed = items.some((item) => item.have !== item.quantity);
  const total = Math.round(items.reduce((sum, item) => sum + item.price * item.have, order.deliveryFee) * 100) / 100;
  const set = (id: string, have: number) => setChanges((all) => ({ ...all, [id]: have }));

  return (
    <Sheet title="What do you have?" onClose={onClose}>
      <Text className="text-xs text-slate-600 leading-4 mb-2">
        {order.userName || 'The customer'} gets this many and is told what is missing. They can still cancel. What is missing goes out of sale until you correct its stock.
      </Text>
      {items.map((item) => (
        <View key={item.productId} className="flex-row items-center justify-between py-2.5 border-b border-slate-100">
          <View className="flex-1 mr-3">
            <Text className="text-sm font-bold text-slate-900">{item.productName}</Text>
            <Text className="text-xs text-slate-600">{item.quantity} ordered</Text>
          </View>
          <View className="flex-row items-center">
            <TouchableOpacity accessibilityLabel={`One ${item.productName} less`} disabled={item.have === 0} onPress={() => set(item.productId, item.have - 1)}
              className={`w-11 h-11 rounded-xl border border-slate-300 items-center justify-center ${item.have === 0 ? 'opacity-40' : ''}`}>
              <Minus size={16} color="#1e293b" />
            </TouchableOpacity>
            <Text className="w-11 text-center text-base font-black text-slate-900">{item.have}</Text>
            <TouchableOpacity accessibilityLabel={`One ${item.productName} more`} disabled={item.have === item.quantity} onPress={() => set(item.productId, item.have + 1)}
              className={`w-11 h-11 rounded-xl border border-slate-300 items-center justify-center ${item.have === item.quantity ? 'opacity-40' : ''}`}>
              <Plus size={16} color="#1e293b" />
            </TouchableOpacity>
          </View>
        </View>
      ))}
      <Text className="text-sm text-slate-800 my-3">
        {nothing ? 'You have none of it. Reject or cancel the order instead.' : `New total: ₹${total}`}
      </Text>
      <View className="flex-row justify-end gap-2 mb-3">
        <ActionButton kind="plain" label="Back" onPress={onClose} />
        <ActionButton label={order.orderStatus === 'PLACED' ? 'Accept the Rest' : 'Save Order'} busy={busy} disabled={nothing || !changed}
          onPress={() => onSave(items.map(({ productId, have }) => ({ productId, quantity: have })))} />
      </View>
    </Sheet>
  );
}

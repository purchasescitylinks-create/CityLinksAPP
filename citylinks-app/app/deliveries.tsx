import React, { useState } from 'react';
import { ActivityIndicator, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { ArrowLeft, MapPin, Phone, Truck } from 'lucide-react-native';
import RefreshableScrollView from '../components/ui/RefreshableScrollView';
import { ActionButton, AskSheet, Cancelled, CodeEntry, Notice, OlderButton, OrderItems, OrderProgress, Question, StatusBadge } from '../components/orders/OrderParts';
import { useLiveOrders, useOrderStep } from '../hooks/useLiveOrders';
import { AppOrder, call, comesBack, dateOf, directions, NOT_DELIVERED } from '../services/orders';

function DeliveryCard({ order, step }: { order: AppOrder; step: ReturnType<typeof useOrderStep> }) {
  const [question, setQuestion] = useState<Question | null>(null);
  const busy = step.busy === order.id;
  const status = order.orderStatus;
  const shop = order.shopName || 'the shop';
  const shopAddress = order.shop?.address || order.shop?.location || '';
  const toShop = () => { void directions(shopAddress, order.shop?.latitude, order.shop?.longitude); };

  const release = () => setQuestion({
    title: 'Give this delivery back?', message: `Another delivery partner gets the order from ${shop}. You will not get it again.`, yes: 'Give It Back', no: 'Keep It',
    onYes: () => { void step.send(order, 'patch', 'release', 'You gave the delivery back'); },
  });
  const bringBack = () => setQuestion({
    title: 'Could not deliver?', message: `Call ${order.userName || 'the customer'} first. If it does not work, bring the parcel back to ${shop}.`,
    yes: 'Bring It Back', no: 'Keep Trying', reasons: NOT_DELIVERED,
    onYes: (reason) => { void step.send(order, 'patch', 'return', `Bring the parcel back to ${shop}`, { reason }); },
  });

  return (
    <View className="bg-white rounded-2xl p-4 border border-slate-200 mb-3.5">
      <View className="flex-row items-start justify-between">
        <View className="flex-1 mr-2">
          <Text className="font-extrabold text-base text-slate-900">{order.shopName}</Text>
          <Text className="text-[11px] text-slate-600 mt-0.5">#{order.id} • {dateOf(order)}</Text>
        </View>
        <StatusBadge order={order} />
      </View>
      <OrderProgress order={order} />
      <Cancelled order={order} />

      <View className="bg-slate-50 border border-slate-200 rounded-xl p-3 mb-1 gap-y-1.5">
        <Text className="text-xs text-slate-600">Pick up at <Text className="font-bold text-slate-900">{shopAddress || shop}</Text></Text>
        {status === 'READY' && <Text className="text-xs text-slate-600">Deliver to: shown after you enter the pickup OTP</Text>}
        {status === 'DISPATCHED' && <Text className="text-xs text-slate-600">Deliver to <Text className="font-bold text-slate-900">{order.userName}, {order.userAddress}</Text></Text>}
      </View>
      <OrderItems order={order} />

      {comesBack(order) && <Notice tone="red">{`Bring the parcel back to ${shop}. ${order.returnReason}. The shop confirms when it has it.`}</Notice>}
      {!!order.driverRating && <Notice tone="green">{`★ ${order.driverRating} of 5${order.driverFeedback ? `: ${order.driverFeedback}` : ''}`}</Notice>}
      {status === 'READY' && (
        <CodeEntry key="pickup" label="Pickup OTP from the shop" button="Verify Pickup" busy={busy}
          onSubmit={(otp) => { void step.send(order, 'post', 'verify-pickup', 'The OTP is right. Here is the delivery address', { otp }); }} />
      )}
      {status === 'DISPATCHED' && !comesBack(order) && (
        <>
          {order.paymentStatus !== 'PAID' && <Notice>{`Collect ₹${order.totalAmount} in cash from the customer.`}</Notice>}
          <CodeEntry key="delivery" label="Customer's 4-digit code" button="Confirm Delivery" busy={busy}
            onSubmit={(otp) => { void step.send(order, 'post', 'verify-otp', 'The order is delivered', { otp }); }} />
        </>
      )}

      <View className="flex-row flex-wrap justify-end gap-2">
        {status === 'READY' && (
          <>
            <ActionButton kind="danger" label="I Can't Take It" disabled={busy} onPress={release} />
            {!!order.shop?.phone && <ActionButton kind="plain" icon={Phone} label="Call Shop" onPress={() => { void call(order.shop?.phone); }} />}
          </>
        )}
        {(status === 'READY' || comesBack(order)) && <ActionButton kind="plain" icon={MapPin} label="Directions to Shop" onPress={toShop} />}
        {status === 'DISPATCHED' && !comesBack(order) && (
          <>
            <ActionButton kind="danger" label="Could Not Deliver" disabled={busy} onPress={bringBack} />
            {!!order.userPhone && <ActionButton kind="plain" icon={Phone} label="Call Customer" onPress={() => { void call(order.userPhone); }} />}
            <ActionButton kind="plain" icon={MapPin} label="Directions" onPress={() => { void directions(order.userAddress, order.userLatitude, order.userLongitude); }} />
          </>
        )}
      </View>
      {question && <AskSheet question={question} onClose={() => setQuestion(null)} />}
    </View>
  );
}

export default function DeliveriesScreen() {
  const { orders, more, older, loading, refreshing, refresh, reload } = useLiveOrders('/orders/deliveries', 10);
  const step = useOrderStep(reload);
  return (
    <SafeAreaView edges={['top', 'bottom']} className="flex-1 bg-white">
      <View className="flex-row items-center px-4 py-3 border-b border-slate-100">
        <TouchableOpacity accessibilityLabel="Back" onPress={() => (router.canGoBack() ? router.back() : router.replace('/transport-dashboard' as any))} className="p-2 -ml-2">
          <ArrowLeft size={20} color="#1e293b" />
        </TouchableOpacity>
        <View className="flex-1 ml-1.5">
          <Text className="text-lg font-extrabold text-slate-900">Deliveries</Text>
          <Text className="text-[11px] text-slate-600">Pick up at the shop, then bring the order to the customer</Text>
        </View>
      </View>
      <RefreshableScrollView keyboardShouldPersistTaps="handled" refreshing={refreshing} onRefresh={refresh} contentContainerStyle={{ flexGrow: 1, paddingBottom: 40 }} className="flex-1 bg-[#f8fafc] px-4 pt-3.5">
        {loading ? <ActivityIndicator size="large" color="#2563eb" style={{ marginTop: 60 }} /> : orders.length === 0 ? (
          <View className="items-center py-16 px-6">
            <Truck size={40} color="#94a3b8" />
            <Text className="text-base font-bold text-slate-800 mt-3">No deliveries yet</Text>
            <Text className="text-xs text-slate-600 text-center mt-1 leading-4">While you are online, packed orders of shops near you appear here.</Text>
          </View>
        ) : orders.map((order) => <DeliveryCard key={order.id} order={order} step={step} />)}
        <OlderButton more={more} onPress={older} />
      </RefreshableScrollView>
    </SafeAreaView>
  );
}

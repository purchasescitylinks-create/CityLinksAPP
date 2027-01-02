import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { MapPin, Phone } from 'lucide-react-native';
import { AppOrder, acceptBy, call, comesBack, dateOf, directions, isPickup, NOT_DELIVERED, paymentLabel } from '../../services/orders';
import { useOrderStep } from '../../hooks/useLiveOrders';
import { ActionButton, AskSheet, Cancelled, CodeEntry, CodeToShow, Notice, OrderItems, OrderProgress, Question, StatusBadge } from './OrderParts';
import { MissingItemsSheet } from './MissingItemsSheet';

const REJECT = ['An item is not available', 'The shop is closed', 'We cannot deliver there', 'The customer asked for it'];

/** One order as the shop sees it, with the steps that are possible now */
export function ShopOrderCard({ order, step, onEnlarge }: {
  order: AppOrder; step: ReturnType<typeof useOrderStep>; onEnlarge: (image: { url: string; title: string }) => void;
}) {
  const [question, setQuestion] = useState<Question | null>(null);
  const [missing, setMissing] = useState(false);
  const busy = step.busy === order.id;
  const { orderStatus: status, driverName } = order;
  const isNew = status === 'PLACED';
  const inShop = isNew || status === 'CONFIRMED' || status === 'READY';
  const move = (name: string, message: string, body?: object) => step.send(order, 'patch', name, message, body);
  const handOver = (otp: string) => step.send(order, 'post', 'verify-otp', 'Handed over and paid', { otp });

  const reject = () => setQuestion({
    title: isNew ? 'Reject this order?' : 'Cancel this order?',
    message: `${order.userName || 'The customer'} is told the reason. The items are for sale again.`,
    yes: isNew ? 'Reject Order' : 'Cancel Order', no: 'Keep Order', reasons: REJECT,
    onYes: (reason) => { void move('reject', 'The order is cancelled', { reason }); },
  });
  const notDelivered = () => setQuestion({
    title: 'Could not deliver?', message: 'This ends the order, and its items go back into your stock.', yes: 'End Order', no: 'Back', reasons: NOT_DELIVERED,
    onYes: (reason) => { void move('returned', 'The items are in your stock again', { reason }); },
  });

  return (
    <View className="bg-white rounded-2xl p-4 border border-slate-200 mb-3.5">
      <View className="flex-row items-start justify-between">
        <View className="flex-1 mr-2">
          <Text className="font-extrabold text-sm text-slate-900">#{order.id}</Text>
          <Text className="text-[11px] text-slate-600 mt-0.5">{dateOf(order)} • {paymentLabel(order)}</Text>
        </View>
        <StatusBadge order={order} />
      </View>
      <OrderProgress order={order} />

      {isNew && <Text className="text-xs text-slate-700 mb-2.5">Accept by <Text className="font-bold">{acceptBy(order)}</Text>, or the order is cancelled.</Text>}
      {!!order.stockWarnings?.length && (
        <Notice>
          <Text className="text-xs font-extrabold text-slate-900">Check your shelf before you accept</Text>
          {order.stockWarnings.map((warning) => <Text key={warning} className="text-xs text-slate-700 mt-0.5 leading-4">{warning}</Text>)}
        </Notice>
      )}
      <Cancelled order={order} />
      {comesBack(order) && <Notice tone="red">{`${driverName} brings this order back: ${order.returnReason}. Confirm it when you have the parcel.`}</Notice>}

      <View className="bg-slate-50 border border-slate-200 rounded-xl p-3 mb-1">
        <Text className="text-xs font-bold text-slate-900">{order.userName || 'Customer'}</Text>
        <Text className="text-xs text-slate-700 mt-0.5 leading-4">{isPickup(order) ? 'Collects the order at your shop' : order.userAddress}</Text>
      </View>
      <OrderItems order={order} onEnlarge={onEnlarge} />

      {status === 'READY' && !isPickup(order) && (driverName
        ? <CodeToShow code={order.pickupOtp || ''} title="Pickup OTP" hint={`${driverName} comes to pick it up. Show this code when you hand over the parcel.`} />
        : <Notice>Looking for a delivery partner near you. The first one who is free gets this order. You can also deliver it yourself.</Notice>)}
      {status === 'DISPATCHED' && !!driverName && !comesBack(order) && <Notice tone="blue">{`${driverName} is on the way to the customer.`}</Notice>}
      {!!order.shopRating && <Notice tone="green">{`★ ${order.shopRating} of 5${order.shopFeedback ? `: ${order.shopFeedback}` : ''}`}</Notice>}
      {((status === 'READY' && isPickup(order)) || (status === 'DISPATCHED' && !driverName)) && (
        <CodeEntry label="Customer's 4-digit code" button={isPickup(order) ? 'Confirm Pickup' : 'Confirm Delivery'} busy={busy} onSubmit={(otp) => { void handOver(otp); }} />
      )}

      <View className="flex-row flex-wrap justify-end gap-2">
        {inShop && <ActionButton kind="danger" label={isNew ? 'Reject' : 'Cancel Order'} disabled={busy} onPress={reject} />}
        {(inShop || status === 'DISPATCHED') && !!order.userPhone && <ActionButton kind="plain" icon={Phone} label="Customer" onPress={() => { void call(order.userPhone); }} />}
        {(status === 'READY' || status === 'DISPATCHED') && !!driverName && <ActionButton kind="plain" icon={Phone} label="Partner" onPress={() => { void call(order.driverPhone); }} />}
        {(isNew || status === 'CONFIRMED') && <ActionButton kind="plain" label="Item Missing" disabled={busy} onPress={() => setMissing(true)} />}
        {isNew && <ActionButton label="Accept Order" busy={busy} onPress={() => { void move('accept', 'Accepted. Pack it now'); }} />}
        {status === 'CONFIRMED' && (
          <ActionButton label="Ready for Pickup" busy={busy} onPress={() => { void move('ready', isPickup(order) ? 'The customer is told to collect it' : 'Looking for a delivery partner'); }} />
        )}
        {status === 'READY' && !isPickup(order) && (driverName
          ? <ActionButton kind="plain" label="Find Another Partner" busy={busy} onPress={() => { void move('release', 'Looking for another delivery partner'); }} />
          : <ActionButton label="Deliver It Myself" busy={busy} onPress={() => { void move('dispatch', 'It is on its way'); }} />)}
        {comesBack(order) && <ActionButton label="I Have It Back" busy={busy} onPress={() => { void move('returned', 'The items are in your stock again'); }} />}
        {status === 'DISPATCHED' && !driverName && (
          <>
            <ActionButton kind="danger" label="Could Not Deliver" disabled={busy} onPress={notDelivered} />
            <ActionButton kind="plain" icon={MapPin} label="Directions" onPress={() => { void directions(order.userAddress, order.userLatitude, order.userLongitude); }} />
          </>
        )}
      </View>

      {question && <AskSheet question={question} onClose={() => setQuestion(null)} />}
      {missing && (
        <MissingItemsSheet order={order} busy={busy} onClose={() => setMissing(false)}
          onSave={async (items) => { if (await move('items', 'The order is changed. The customer is told', { items })) setMissing(false); }} />
      )}
    </View>
  );
}

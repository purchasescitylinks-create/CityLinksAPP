import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { MapPin, Phone } from 'lucide-react-native';
import { AppOrder, acceptBy, call, canCancel, comesBack, dateOf, directions, isPickup, paymentLabel } from '../../services/orders';
import { useOrderStep } from '../../hooks/useLiveOrders';
import { ActionButton, AskSheet, Cancelled, CodeToShow, Notice, OrderItems, OrderProgress, Question, RateOrder, StatusBadge } from './OrderParts';

/** One order as the customer sees it */
export function CustomerOrderCard({ order, step, onReceived, onEnlarge }: {
  order: AppOrder; step: ReturnType<typeof useOrderStep>; onReceived: (order: AppOrder) => void; onEnlarge: (image: { url: string; title: string }) => void;
}) {
  const [question, setQuestion] = useState<Question | null>(null);
  const busy = step.busy === order.id;
  const { orderStatus: status, driverName } = order;
  const shop = order.shopName || 'The shop';
  const onItsWay = status === 'DISPATCHED' && !comesBack(order);
  const rate = (target: 'SHOP' | 'DRIVER') => (rating: number, feedback: string) => { void step.send(order, 'post', 'rate', 'Thank you for your rating', { target, rating, feedback }); };

  const cancel = () => setQuestion({
    title: 'Cancel this order?', message: `Order #${order.id} from ${shop}. You pay nothing. This cannot be undone.`, yes: 'Cancel Order', no: 'Keep Order',
    reasons: ['I changed my mind', 'I ordered the wrong items', 'It takes too long', 'Another reason'],
    onYes: (reason) => { void step.send(order, 'patch', 'cancel', 'Your order is cancelled', { reason }); },
  });

  return (
    <View className="bg-white rounded-2xl p-4 border border-slate-200">
      <View className="flex-row items-start justify-between">
        <View className="flex-1 mr-2">
          <Text className="font-extrabold text-base text-slate-900">{shop}</Text>
          <Text className="text-[11px] text-slate-600 mt-0.5">#{order.id} • {dateOf(order)}</Text>
          <Text className="text-[11px] text-slate-600">{paymentLabel(order)}</Text>
        </View>
        <StatusBadge order={order} />
      </View>
      <OrderProgress order={order} />

      {status === 'PLACED' && (
        <Text className="text-xs text-slate-700 mb-2.5 leading-4">Waiting for {shop} to accept. If they do not by <Text className="font-bold">{acceptBy(order)}</Text>, the order is cancelled and you pay nothing.</Text>
      )}
      <Cancelled order={order} pays />
      {!!order.missing?.length && canCancel(order) && (
        <Notice>{`${shop} does not have everything. You get the rest and pay only for that. If you do not want it, cancel the order.`}</Notice>
      )}
      {comesBack(order) && <Notice tone="red">{`This order could not be delivered: ${order.returnReason}. It goes back to ${shop}, and you pay nothing.`}</Notice>}
      {onItsWay && !!driverName && <Notice tone="green">{`${driverName} picked up your order and is on the way.`}</Notice>}
      {!!order.otp && status !== 'DELIVERED' && status !== 'CANCELLED' && !comesBack(order) && (
        <CodeToShow code={order.otp} title={isPickup(order) ? 'Your pickup code' : 'Your delivery code'}
          hint={isPickup(order) ? 'Tell the shop this code when you collect your order.' : 'Give it to the delivery person after you have checked your items.'} />
      )}

      <OrderItems order={order} onEnlarge={onEnlarge} />
      <Text className="text-xs text-slate-600 leading-4 mb-2.5">
        {isPickup(order) ? 'Collect at ' : 'Deliver to '}
        <Text className="font-semibold text-slate-800">{isPickup(order) ? order.shop?.address || order.shop?.location || shop : order.userAddress}</Text>
      </Text>

      <View className="flex-row flex-wrap justify-end gap-2">
        {canCancel(order) && <ActionButton kind="danger" label="Cancel Order" busy={busy} onPress={cancel} />}
        {isPickup(order) && status === 'READY' && (
          <ActionButton kind="plain" icon={MapPin} label="Directions to Shop" onPress={() => { void directions(order.shop?.address || order.shop?.location, order.shop?.latitude, order.shop?.longitude); }} />
        )}
        {onItsWay && !!order.driverPhone && <ActionButton kind="plain" icon={Phone} label="Call Partner" onPress={() => { void call(order.driverPhone); }} />}
        {onItsWay && <ActionButton label="I Received This Order" busy={busy} onPress={() => onReceived(order)} />}
      </View>

      {status === 'DELIVERED' && (
        <>
          <RateOrder name={shop} rating={order.shopRating} feedback={order.shopFeedback} busy={busy} onRate={rate('SHOP')} />
          {!!driverName && <RateOrder name={driverName} rating={order.driverRating} feedback={order.driverFeedback} busy={busy} onRate={rate('DRIVER')} />}
        </>
      )}
      {question && <AskSheet question={question} onClose={() => setQuestion(null)} />}
    </View>
  );
}

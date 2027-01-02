import React, { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { Check, Package, Star, X } from 'lucide-react-native';
import { LazyImage } from '../ui/LazyImage';
import { AppOrder, isClosed, orderSteps, statusLabel } from '../../services/orders';
import { BOTTOM } from '../../utils/insets';

const KINDS = {
  main: ['bg-emerald-700 border-emerald-700', 'text-white', '#ffffff'],
  plain: ['bg-white border-slate-300', 'text-slate-800', '#1e293b'],
  danger: ['bg-white border-rose-200', 'text-rose-700', '#be123c'],
} as const;

export function ActionButton({ label, onPress, kind = 'main', busy, disabled, icon: Icon }: {
  label: string; onPress: () => void; kind?: keyof typeof KINDS; busy?: boolean; disabled?: boolean; icon?: React.ComponentType<{ size: number; color: string }>;
}) {
  const [box, text, color] = KINDS[kind];
  return (
    <TouchableOpacity
      accessibilityRole="button" activeOpacity={0.8} onPress={onPress} disabled={busy || disabled}
      className={`flex-row items-center justify-center rounded-xl border px-4 min-h-[44px] ${box} ${busy || disabled ? 'opacity-50' : ''}`}
    >
      {busy ? <ActivityIndicator size="small" color={color} /> : Icon ? <Icon size={15} color={color} /> : null}
      {/* One line: Android rounds the width down and would drop the last word to a hidden second line */}
      <Text numberOfLines={1} ellipsizeMode="clip" className={`text-xs font-extrabold ${text} ${busy || Icon ? 'ml-1.5' : ''}`}>{label}</Text>
    </TouchableOpacity>
  );
}

const TONES = {
  red: ['bg-rose-50 border-rose-200', 'text-rose-700'],
  green: ['bg-emerald-50 border-emerald-200', 'text-emerald-800'],
  amber: ['bg-amber-50 border-amber-200', 'text-amber-800'],
  blue: ['bg-blue-50 border-blue-200', 'text-blue-800'],
} as const;

export function Badge({ label, tone }: { label: string; tone: keyof typeof TONES }) {
  const [box, text] = TONES[tone];
  return (
    <View className={`px-2.5 py-1 rounded-full border self-start ${box}`}>
      <Text className={`text-[11px] font-extrabold ${text}`}>{label}</Text>
    </View>
  );
}

/** `first` is the status that waits for an answer, `last` the one where all is done. */
export const toneOf = (status: string, first: string, last: string) => (status === 'CANCELLED' ? 'red' : status === last ? 'green' : status === first ? 'amber' : 'blue');

export const StatusBadge = ({ order }: { order: AppOrder }) => <Badge label={statusLabel(order)} tone={order.returnReason ? 'red' : toneOf(order.orderStatus, 'PLACED', 'DELIVERED')} />;

/** Fills green step by step, and red when the order is cancelled. */
export function ProgressLine({ steps: all, status: current }: { steps: string[][]; status: string }) {
  const cancelled = current === 'CANCELLED';
  const steps = cancelled ? [all[0], ['CANCELLED', 'Cancelled']] : all;
  const now = steps.findIndex(([status]) => status === current);
  const color = cancelled ? 'bg-rose-600' : 'bg-emerald-600';
  return (
    <View className="flex-row my-3" accessible accessibilityLabel={`Status: ${steps[now]?.[1] ?? current}`}>
      {steps.map(([status, label], i) => (
        <View key={status} className="flex-1 items-center">
          <View className="flex-row items-center w-full">
            <View className={`flex-1 h-1 ${i === 0 ? 'bg-transparent' : i <= now ? color : 'bg-slate-200'}`} />
            <View className={`w-4 h-4 rounded-full items-center justify-center ${i <= now ? color : 'bg-slate-200'}`}>
              {i <= now ? cancelled ? <X size={10} color="#ffffff" /> : <Check size={10} color="#ffffff" /> : null}
            </View>
            <View className={`flex-1 h-1 ${i === steps.length - 1 ? 'bg-transparent' : i < now ? color : 'bg-slate-200'}`} />
          </View>
          <Text className={`text-[10px] mt-1 ${i === now ? 'font-extrabold text-slate-900' : 'font-medium text-slate-500'}`}>{label}</Text>
        </View>
      ))}
    </View>
  );
}

export const OrderProgress = ({ order }: { order: AppOrder }) => <ProgressLine steps={orderSteps(order)} status={order.orderStatus} />;

export function Notice({ children, tone = 'amber' }: { children: React.ReactNode; tone?: 'amber' | 'blue' | 'green' | 'red' }) {
  const box = { amber: 'bg-amber-50 border-amber-200', blue: 'bg-blue-50 border-blue-200', green: 'bg-emerald-50 border-emerald-200', red: 'bg-rose-50 border-rose-200' }[tone];
  return <View className={`rounded-xl border p-3 mb-2.5 ${box}`}>{typeof children === 'string' ? <Text className="text-xs text-slate-700 leading-4">{children}</Text> : children}</View>;
}

/** The items with what is missing, and the sums */
export function OrderItems({ order, onEnlarge }: { order: AppOrder; onEnlarge?: (image: { url: string; title: string }) => void }) {
  const items = Array.isArray(order.items) ? order.items : [];
  return (
    <View className="mb-2.5">
      {items.map((item) => (
        <View key={item.productId} className="flex-row items-center py-2 border-b border-slate-100">
          <TouchableOpacity
            activeOpacity={0.7} disabled={!item.imageUrl || !onEnlarge} accessibilityLabel={`Photo of ${item.productName}`}
            onPress={() => item.imageUrl && onEnlarge?.({ url: item.imageUrl, title: item.productName })}
            className="w-11 h-11 rounded-lg bg-slate-100 overflow-hidden mr-2.5 border border-slate-200 items-center justify-center"
          >
            {item.imageUrl
              ? <LazyImage source={{ uri: item.imageUrl }} style={{ width: '100%', height: '100%' }} contentFit="cover" loaderColor="#2563eb" />
              : <Package size={16} color="#94a3b8" />}
          </TouchableOpacity>
          <View className="flex-1 mr-2">
            <Text className="text-xs text-slate-900 font-bold">{item.productName}</Text>
            <Text className="text-[11px] text-slate-600 mt-0.5">{item.quantity} × ₹{item.price}</Text>
          </View>
          <Text className="text-xs font-bold text-slate-900">₹{item.itemTotal}</Text>
        </View>
      ))}
      {(order.missing ?? []).map((item) => (
        <View key={item.productId} className="flex-row items-center justify-between py-2 border-b border-slate-100">
          <Text className="flex-1 mr-2 text-xs text-rose-700">{item.quantity} × {item.productName}</Text>
          <Text className="text-xs font-bold text-rose-700">Not available</Text>
        </View>
      ))}
      <View className="flex-row justify-between pt-2">
        <Text className="text-xs text-slate-600">Delivery</Text>
        <Text className="text-xs font-bold text-slate-800">{order.deliveryMode === 'PICKUP' ? 'Pickup at the shop' : order.deliveryFee ? `₹${order.deliveryFee}` : 'Free'}</Text>
      </View>
      <View className="flex-row justify-between pt-1.5">
        <Text className="text-sm font-bold text-slate-900">Total</Text>
        <Text className="text-sm font-black text-slate-900">₹{order.totalAmount}</Text>
      </View>
    </View>
  );
}

export function CodeEntry({ label, button, busy, onSubmit }: { label: string; button: string; busy: boolean; onSubmit: (code: string) => void }) {
  const [code, setCode] = useState('');
  return (
    <View className="bg-slate-50 border border-slate-200 rounded-xl p-3 mb-2.5">
      <Text className="text-xs font-bold text-slate-700 mb-2">{label}</Text>
      <View className="flex-row items-center gap-2">
        <TextInput
          value={code} onChangeText={(text) => setCode(text.replace(/\D/g, '').slice(0, 4))} accessibilityLabel={label}
          placeholder="4 digits" placeholderTextColor="#64748b" keyboardType="number-pad" maxLength={4}
          className="flex-1 min-w-0 bg-white border border-slate-300 rounded-xl px-3 min-h-[44px] text-base font-black text-slate-900 tracking-widest"
        />
        <ActionButton label={button} busy={busy} disabled={code.length !== 4} onPress={() => onSubmit(code)} />
      </View>
    </View>
  );
}

/** A code to read out, large enough to show across a counter */
export function CodeToShow({ code, title, hint }: { code: string; title: string; hint: string }) {
  return (
    <Notice tone="blue">
      <View className="flex-row items-center justify-between">
        <View className="flex-1 mr-3">
          <Text className="text-xs font-extrabold text-blue-900">{title}</Text>
          <Text className="text-[11px] text-slate-700 mt-0.5 leading-4">{hint}</Text>
        </View>
        <Text selectable className="text-2xl font-black text-blue-800 tracking-widest">{code}</Text>
      </View>
    </Notice>
  );
}

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.65)', justifyContent: 'flex-end' }}>
        <View style={{ paddingBottom: 20 + BOTTOM }} className="bg-white rounded-t-3xl p-5 max-h-[85%]">
          <View className="flex-row items-center justify-between pb-3 border-b border-slate-100">
            <Text className="flex-1 text-base font-extrabold text-slate-900">{title}</Text>
            <TouchableOpacity accessibilityLabel="Close" onPress={onClose} className="p-2 -mr-2"><X size={20} color="#64748b" /></TouchableOpacity>
          </View>
          <ScrollView className="mt-3" keyboardShouldPersistTaps="handled">{children}</ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export interface Question {
  title: string;
  message: string;
  /** Names the action, for example "Cancel Order" */
  yes: string;
  no: string;
  reasons?: string[];
  /** Asks for a typed reason and says who reads it. The step needs one. */
  reasonHint?: string;
  onYes: (reason: string) => void;
}

/** Asks before a step that cannot be undone, with a reason to choose when the other side should hear one. */
export function AskSheet({ question, onClose }: { question: Question; onClose: () => void }) {
  const [reason, setReason] = useState(question.reasons?.[0] ?? '');
  return (
    <Sheet title={question.title} onClose={onClose}>
      <Text className="text-sm text-slate-700 leading-5 mb-3">{question.message}</Text>
      {question.reasons?.map((text) => (
        <TouchableOpacity
          key={text} accessibilityRole="radio" accessibilityState={{ checked: reason === text }} activeOpacity={0.8} onPress={() => setReason(text)}
          className={`flex-row items-center min-h-[44px] px-3 mb-2 rounded-xl border ${reason === text ? 'border-blue-600 bg-blue-50' : 'border-slate-200'}`}
        >
          <View className={`w-4 h-4 rounded-full border-2 mr-2.5 ${reason === text ? 'border-blue-600 bg-blue-600' : 'border-slate-400'}`} />
          <Text className="flex-1 text-sm font-semibold text-slate-800">{text}</Text>
        </TouchableOpacity>
      ))}
      {!!question.reasonHint && (
        <TextInput
          accessibilityLabel={question.reasonHint} placeholder={question.reasonHint} placeholderTextColor="#64748b" value={reason} onChangeText={setReason}
          multiline maxLength={300} autoFocus textAlignVertical="top" style={{ minHeight: 88 }} className="bg-white border border-slate-300 rounded-xl p-3 text-sm text-slate-900"
        />
      )}
      <View className="flex-row justify-end gap-2 mt-2 mb-3">
        <ActionButton kind="plain" label={question.no} onPress={onClose} />
        <ActionButton kind="danger" label={question.yes} disabled={!!question.reasonHint && !reason.trim()} onPress={() => { onClose(); question.onYes(reason.trim()); }} />
      </View>
    </Sheet>
  );
}

/** Stars and words for a shop or a delivery partner, or what the customer already gave */
export function RateOrder({ name, rating, feedback, busy, onRate }: {
  name: string; rating?: number | null; feedback?: string | null; busy: boolean; onRate: (rating: number, feedback: string) => void;
}) {
  const [stars, setStars] = useState(0);
  const [words, setWords] = useState('');
  if (rating) {
    return <Text className="text-xs text-slate-700 mt-2.5">You gave <Text className="font-bold">{name}</Text> {rating} of 5 stars{feedback ? `: ${feedback}` : ''}</Text>;
  }
  return (
    <View className="mt-3 pt-3 border-t border-slate-100">
      <Text className="text-xs font-bold text-slate-900">Rate {name}</Text>
      <View className="flex-row my-1">
        {[1, 2, 3, 4, 5].map((star) => (
          <TouchableOpacity key={star} accessibilityLabel={`${star} ${star === 1 ? 'star' : 'stars'} for ${name}`} onPress={() => setStars(star)} className="p-2 pl-0">
            <Star size={26} color="#d97706" fill={star <= stars ? '#fbbf24' : 'transparent'} />
          </TouchableOpacity>
        ))}
      </View>
      {stars > 0 && (
        <View className="flex-row items-center gap-2">
          <TextInput
            value={words} onChangeText={setWords} maxLength={300} placeholder="How was it? (optional)" placeholderTextColor="#64748b" accessibilityLabel={`Feedback for ${name}`}
            className="flex-1 min-w-0 bg-white border border-slate-300 rounded-xl px-3 min-h-[44px] text-xs text-slate-900"
          />
          <ActionButton label="Send" busy={busy} onPress={() => onRate(stars, words.trim())} />
        </View>
      )}
    </View>
  );
}

export function OlderButton({ more, onPress }: { more: boolean; onPress: () => void }) {
  return more ? <View className="items-center my-3"><ActionButton kind="plain" label="Show Older Orders" onPress={onPress} /></View> : null;
}

export const Cancelled = ({ order, pays }: { order: AppOrder; pays?: boolean }) =>
  isClosed(order) && order.orderStatus === 'CANCELLED'
    ? <Notice tone="red">{`Cancelled: ${order.cancelReason || 'it was not accepted in time'}.${pays ? ' You pay nothing.' : ''}`}</Notice>
    : null;

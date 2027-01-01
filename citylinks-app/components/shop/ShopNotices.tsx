import React, { useState } from 'react';
import { Linking, Text, View } from 'react-native';
import { useToast } from '../../context/ToastContext';
import { apiClient } from '../../api/apiClient';
import { ShopItem } from '../../queries/marketplaceQueries';
import { checkLicence, dayOf, daysLeft, Licence, NO_LICENCE } from '../../services/licence';
import { errorOf } from '../../services/orders';
import { webPage } from '../../services/webPages';
import { uploadImageToCloudflare } from '../../services/imageUpload';
import { ActionButton, Notice } from '../orders/OrderParts';
import { LicenceFields } from './LicenceFields';

function Message({ title, text, tone, children }: { title: string; text: string; tone: 'red' | 'amber' | 'blue'; children?: React.ReactNode }) {
  return (
    <Notice tone={tone}>
      <Text className="text-sm font-extrabold text-slate-900">{title}</Text>
      <Text className="text-xs text-slate-700 leading-4 mt-0.5">{text}</Text>
      {children}
    </Notice>
  );
}

/** What the owner has to know or do: a suspension, the food licence, and changes that wait for our team. */
export function ShopNotices({ shop, onSent }: { shop: ShopItem; onSent: () => void }) {
  const change = shop.pendingChange;
  const left = shop.foodLicenceExpiry ? daysLeft(shop.foodLicenceExpiry) : null;
  const wanted = change && [change.name && `name "${change.name}"`, change.category && `category "${change.category}"`, change.foodLicence && `food licence ${change.foodLicence}`].filter(Boolean).join(', ');

  return (
    <View className="mb-1">
      {shop.status === 'Suspended' && (
        <Message tone="red" title="Your shop is suspended" text={`Customers cannot see it or order. Reason: ${shop.suspendReason || 'not given'}. Please finish the orders that are open.`}>
          <View className="mt-2 self-start"><ActionButton kind="plain" label="Contact Us" onPress={() => { void Linking.openURL(webPage('contact')); }} /></View>
        </Message>
      )}
      {!change?.foodLicence && (left !== null && left < 0 ? (
        <Message tone="red" title="Your food licence has expired" text="The shop takes no orders until you send the new licence and our team approves it." />
      ) : left !== null && left <= 30 ? (
        <Message tone="amber" title={`Your food licence ends on ${dayOf(shop.foodLicenceExpiry!)}`} text="Send the new one before that day. After it, the shop takes no orders." />
      ) : shop.needsFoodLicence && !shop.foodLicence ? (
        <Message tone="amber" title="Add your FSSAI licence" text="Every shop that sells food needs one." />
      ) : null)}
      {change && <Message tone="blue" title="Your change is being checked" text={`New ${wanted}. Nothing changes for customers until our team approves it. You get a notification.`} />}
      <ShopLicence key={shop.id} shop={shop} due={!change?.foodLicence && (left !== null ? left <= 30 : !!shop.needsFoodLicence && !shop.foodLicence)} onSent={onSent} />
    </View>
  );
}

/** Shows the food licence, and sends a new one to staff. */
function ShopLicence({ shop, due, onSent }: { shop: ShopItem; due: boolean; onSent: () => void }) {
  const { showSuccess, showError } = useToast();
  const [chosen, setChosen] = useState<boolean | null>(null);
  const [licence, setLicence] = useState<Licence>(NO_LICENCE);
  const [sending, setSending] = useState(false);
  const open = chosen ?? due;
  const { foodLicence, foodLicenceExpiry } = shop;

  const send = async () => {
    const checked = checkLicence(licence);
    if ('error' in checked) return showError(checked.error, 'Food Licence');
    setSending(true);
    try {
      const foodLicencePhoto = await uploadImageToCloudflare(licence.photo!);
      const { data } = await apiClient.put('/shops/my-shop', { id: shop.id, ...checked, foodLicencePhoto });
      showSuccess(data.waitsForStaff ? 'Licence sent. Our team will check it' : 'This licence is already saved', 'Food Licence');
      setLicence(NO_LICENCE);
      setChosen(false);
      onSent();
    } catch (err) {
      showError(errorOf(err), 'Not Sent');
    }
    setSending(false);
  };

  return (
    <View className="bg-white rounded-2xl border border-slate-200 p-4 mb-4">
      <Text className="text-sm font-extrabold text-slate-900">Food Licence (FSSAI)</Text>
      <Text className="text-xs text-slate-600 mt-0.5 mb-3 leading-4">
        {foodLicence
          ? `${foodLicence}${foodLicenceExpiry ? `, ${daysLeft(foodLicenceExpiry) < 0 ? 'ended on' : 'valid until'} ${dayOf(foodLicenceExpiry)}` : ''}`
          : 'Needed if you sell food, groceries or drinks. Our team checks it.'}
      </Text>
      {open ? (
        <>
          <LicenceFields licence={licence} onChange={setLicence} />
          <View className="flex-row justify-end gap-2">
            <ActionButton kind="plain" label="Cancel" onPress={() => setChosen(false)} />
            <ActionButton label="Send Licence" busy={sending} onPress={() => { void send(); }} />
          </View>
        </>
      ) : (
        <View className="self-start"><ActionButton kind="plain" label={foodLicence ? 'Send New Licence' : 'Add Licence'} onPress={() => setChosen(true)} /></View>
      )}
    </View>
  );
}

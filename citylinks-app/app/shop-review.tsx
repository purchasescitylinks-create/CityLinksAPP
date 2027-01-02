import React, { useState } from 'react';
import { Image, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ScreenHeader } from '../components/ui/ScreenHeader';
import { AppRefreshControl } from '../components/ui/RefreshableScrollView';
import { ListSkeleton } from '../components/ui/Skeleton';
import { ActionButton, AskSheet, Notice, Question } from '../components/orders/OrderParts';
import { useToast } from '../context/ToastContext';
import { apiClient } from '../api/apiClient';
import { useLive } from '../hooks/useLive';
import { ProductItem, ShopItem } from '../queries/marketplaceQueries';
import { dayOf, daysLeft } from '../services/licence';
import { errorOf } from '../services/orders';
import { queryCache } from '../utils/queryCache';

interface Review {
  changes: ShopItem[];
  products: (ProductItem & { shop: { id: string; name: string } })[];
  suspended: ShopItem[];
  withoutLicence: ShopItem[];
  waiting: (ShopItem & { ownerEmail: string })[];
}

const REASON = 'Reason (the shop sees this)';

const Section = ({ title, hint, children }: { title: string; hint: string; children: React.ReactNode[] }) => (
  <View className="mb-6">
    <Text className="text-base font-extrabold text-slate-900">{title} ({children.length})</Text>
    <Text className="text-xs text-slate-600 mb-2.5">{hint}</Text>
    {children.length ? children : <Text className="text-xs text-slate-600 bg-white rounded-2xl border border-slate-200 p-4">Nothing is open</Text>}
  </View>
);

const Card = ({ children }: { children: React.ReactNode }) => <View className="bg-white rounded-2xl border border-slate-200 p-4 mb-3">{children}</View>;

const Value = ({ name, next, now }: { name: string; next?: string; now?: string | null }) => next ? (
  <View className="mt-2">
    <Text className="text-xs text-slate-600">{name}</Text>
    <Text className="text-sm font-bold text-slate-900">New: {next}</Text>
    <Text className="text-xs text-slate-600">Now: {now || 'none'}</Text>
  </View>
) : null;

/** What staff decide about shops that are already open */
export default function ShopReviewScreen() {
  const { showSuccess, showError } = useToast();
  const { data, error, loading, refreshing, refresh, reload } = useLive<Review>('/shops/review', 30);
  const [busy, setBusy] = useState<string | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);

  const decide = async (id: string, path: string, body: object, done: string) => {
    setBusy(id);
    try {
      await apiClient.patch(path, body);
      queryCache.clear();
      showSuccess(done, 'Saved');
    } catch (err) {
      showError(errorOf(err), 'Not Saved');
    }
    await reload();
    setBusy(null);
  };

  const buttons = (id: string, approve: () => void, reject: Question) => (
    <View className="flex-row justify-end gap-2 mt-3">
      <ActionButton kind="plain" label="Reject" disabled={busy === id} onPress={() => setQuestion(reject)} />
      <ActionButton label="Approve" busy={busy === id} onPress={approve} />
    </View>
  );

  return (
    <SafeAreaView edges={['top', 'bottom']} className="flex-1 bg-white">
      <ScreenHeader title="Shop Review" home="/admin-approvals" />
      <ScrollView className="bg-slate-50" contentContainerStyle={{ padding: 16, paddingBottom: 48 }} refreshControl={<AppRefreshControl refreshing={refreshing} onRefresh={refresh} />}>
        {!!error && <Notice tone="red">{errorOf(error)}</Notice>}
        {loading && !data && <ListSkeleton />}
        {data && (
          <>
            <Section title="Changes" hint="Shops that want a new name, category or food licence. Customers see the old one until you approve.">
              {data.changes.map((shop) => {
                const change = shop.pendingChange!;
                const path = `/shops/${shop.id}/change`;
                return (
                  <Card key={shop.id}>
                    <Text className="text-sm font-extrabold text-slate-900">{shop.name}</Text>
                    <Value name="Name" next={change.name} now={shop.name} />
                    <Value name="Category" next={change.category} now={shop.category} />
                    <Value name="Food licence" next={change.foodLicence && `${change.foodLicence}, valid until ${dayOf(change.foodLicenceExpiry!)}`} now={shop.foodLicence && `${shop.foodLicence}, valid until ${dayOf(shop.foodLicenceExpiry!)}`} />
                    {!!change.foodLicencePhoto && <Image source={{ uri: change.foodLicencePhoto }} style={{ width: '100%', height: 220, borderRadius: 12, marginTop: 8 }} resizeMode="contain" />}
                    {buttons(shop.id, () => { void decide(shop.id, path, { approve: true, sentAt: change.sentAt }, 'The change is approved'); }, {
                      title: `Reject the change of ${shop.name}?`, message: 'The shop stays as it is now.', yes: 'Reject', no: 'Go Back', reasonHint: REASON,
                      onYes: (reason) => { void decide(shop.id, path, { approve: false, sentAt: change.sentAt, reason }, 'The change is rejected'); },
                    })}
                  </Card>
                );
              })}
            </Section>
            <Section title="Doubtful Products" hint="Customers see them only after you approve.">
              {data.products.map((product) => {
                const path = `/shops/${product.shop.id}/products/${product.id}/review`;
                return (
                  <Card key={product.id}>
                    <Text className="text-sm font-extrabold text-slate-900">{product.name}, ₹{product.price}</Text>
                    <Text className="text-xs text-slate-600 mt-0.5">{product.shop.name}</Text>
                    {!!product.description && <Text className="text-xs text-slate-700 mt-1.5 leading-4">{product.description}</Text>}
                    <Text className="text-xs font-bold text-amber-800 mt-1.5">Word to check: {product.reviewReason}</Text>
                    {!!product.imageUrl && <Image source={{ uri: product.imageUrl }} style={{ width: '100%', height: 160, borderRadius: 12, marginTop: 8 }} resizeMode="contain" />}
                    {buttons(product.id, () => { void decide(product.id, path, { approve: true }, 'Customers can order it now'); }, {
                      title: `Reject ${product.name}?`, message: 'The product is removed from the shop.', yes: 'Reject', no: 'Go Back', reasonHint: REASON,
                      onYes: (reason) => { void decide(product.id, path, { approve: false, reason }, 'The product is removed'); },
                    })}
                  </Card>
                );
              })}
            </Section>
            <Section title="Food Shops Without a Valid Licence" hint="A shop with an expired licence takes no orders.">
              {data.withoutLicence.map((shop) => (
                <Card key={shop.id}>
                  <Text className="text-sm font-extrabold text-slate-900">{shop.name}</Text>
                  <Text className="text-xs text-slate-600 mt-0.5">{shop.category}{shop.phone ? `, ${shop.phone}` : ''}</Text>
                  <Text className="text-xs font-bold text-amber-800 mt-1.5">
                    {shop.foodLicenceExpiry && daysLeft(shop.foodLicenceExpiry) < 0 ? `Expired on ${dayOf(shop.foodLicenceExpiry)}` : 'No licence sent yet'}
                  </Text>
                </Card>
              ))}
            </Section>
            <Section title="Waiting for Their Owner" hint="Shops that staff added. They take orders once the owner has signed in with this e-mail address.">
              {data.waiting.map((shop) => (
                <Card key={shop.id}>
                  <Text className="text-sm font-extrabold text-slate-900">{shop.name}</Text>
                  <Text className="text-xs text-slate-600 mt-0.5">{shop.ownerEmail}{shop.phone ? `, ${shop.phone}` : ''}</Text>
                </Card>
              ))}
            </Section>
            <Section title="Suspended Shops" hint="Customers do not see them. You suspend a shop in the shop list.">
              {data.suspended.map((shop) => (
                <Card key={shop.id}>
                  <Text className="text-sm font-extrabold text-slate-900">{shop.name}</Text>
                  <Text className="text-xs text-slate-600 mt-0.5 mb-2.5">Reason: {shop.suspendReason || 'not given'}</Text>
                  <View className="self-end"><ActionButton label="Bring Back" busy={busy === shop.id} onPress={() => { void decide(shop.id, `/shops/${shop.id}/suspend`, { suspended: false }, `${shop.name} is open again`); }} /></View>
                </Card>
              ))}
            </Section>
          </>
        )}
      </ScrollView>
      {question && <AskSheet question={question} onClose={() => setQuestion(null)} />}
    </SafeAreaView>
  );
}

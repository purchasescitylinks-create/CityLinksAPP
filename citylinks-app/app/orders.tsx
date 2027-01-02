import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  Modal,
  Pressable,
  Image,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import {
  ArrowLeft,
  Package,
  User,
  ChevronDown,
  ShoppingCart,
  Store,
  Sparkles,
} from 'lucide-react-native';
import { useToast } from '../context/ToastContext';
import { useApp } from '../context/AppContext';
import RefreshableScrollView from '../components/ui/RefreshableScrollView';
import { UserAvatar } from '../components/ui/UserAvatar';
import { ImageEnlargerModal } from '../components/ImageEnlargerModal';
import { CustomerOrderCard } from '../components/orders/CustomerOrderCard';
import { Notice, OlderButton } from '../components/orders/OrderParts';
import { useLiveOrders, useOrderStep } from '../hooks/useLiveOrders';
import { useLive } from '../hooks/useLive';
import { CustomerBookings } from '../components/services/CustomerBookings';
import { ListSkeleton } from '../components/ui/Skeleton';
import { ServiceBooking } from '../services/bookings';
import { AppOrder, errorOf } from '../services/orders';

export default function OrdersScreen() {
  const { showError } = useToast();
  const { userToken, isAppReady, cartCount, unreadNotificationsCount, userData } = useApp();
  const params = useLocalSearchParams<{ shopId?: string; shopName?: string; tab?: string }>();

  const [showUserMenu, setShowUserMenu] = useState(false);
  const [enlargedImage, setEnlargedImage] = useState<{ url: string; title: string } | null>(null);

  // Celebration Modal state for Order Received
  const [celebrationVisible, setCelebrationVisible] = useState(false);
  const [receivedOrderDetails, setReceivedOrderDetails] = useState<any | null>(null);

  // Filter mode if navigated from a specific shop
  const activeShopId = params.shopId;
  const activeShopName = params.shopName;

  const { orders, more, older, loading, refreshing, refresh: handleRefresh, reload } =
    useLiveOrders(!userToken ? null : activeShopId ? `/orders/shop/${activeShopId}` : '/orders/my-orders');
  const step = useOrderStep(reload);

  // Booked home services beside the orders. A notification may ask for that tab while the page is open.
  const [tab, setTab] = useState(params.tab === 'services' ? 'services' : 'orders');
  useEffect(() => { if (params.tab) setTab(params.tab === 'services' ? 'services' : 'orders'); }, [params.tab]);
  const booked = useLive<{ bookings: ServiceBooking[] }>(userToken && !activeShopId ? '/service-bookings' : null, 15);
  const bookings = booked.data?.bookings ?? [];
  const services = tab === 'services' && !activeShopId;

  const handleReceiveOrder = async (order: AppOrder) => {
    if (!(await step.send(order, 'patch', 'receive', 'Order received'))) return;
    setReceivedOrderDetails(order);
    setCelebrationVisible(true);
  };

  useEffect(() => {
    // The saved login is read a moment after a cold start, for example from a notification.
    if (isAppReady && !userToken) {
      showError('Please sign in to view your orders', 'Sign In Required');
      router.replace('/auth' as any);
    }
  }, [isAppReady, userToken, showError]);

  return (
    <View className="flex-1 bg-white">
      <SafeAreaView edges={['top']} className="bg-white">
        {/* Top Navigation Bar with Logo + My Orders and User Avatar */}
        <View className="flex-row items-center justify-between px-4 py-3 bg-white border-b border-slate-100">
          <View className="flex-row items-center">
            <TouchableOpacity activeOpacity={0.8} onPress={() => router.push('/')}>
              <Image
                source={require('../assets/images/logo.png')}
                style={{ width: 36, height: 36 }}
                resizeMode="contain"
              />
            </TouchableOpacity>
            <View className="ml-2.5">
              <Text className="text-lg font-extrabold text-slate-900 tracking-tight">
                {activeShopName ? `${activeShopName} Orders` : 'My Orders'}
              </Text>
              {activeShopName && (
                <Text className="text-[10px] text-slate-500 font-medium">
                  Store orders dashboard
                </Text>
              )}
            </View>
          </View>

          {/* User Avatar with Dropdown */}
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={() => setShowUserMenu(!showUserMenu)}
            className="flex-row items-center"
          >
            <UserAvatar
              avatarUrl={userData?.avatarUrl}
              name={userData?.fullName}
              email={userData?.email}
              size={34}
            />
            <ChevronDown size={16} color="#64748b" className="ml-1" />
          </TouchableOpacity>
        </View>
      </SafeAreaView>

      {/* Main Content Area */}
      <SafeAreaView edges={['bottom']} className="flex-1 bg-[#f1f3fa]">
        <RefreshableScrollView
          refreshing={refreshing || booked.refreshing}
          onRefresh={services ? booked.refresh : handleRefresh}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ flexGrow: 1, paddingBottom: 40 }}
          className="flex-1 px-4 pt-3"
        >
          {/* Back Link with Arrow & Subtitle */}
          <View className="flex-row items-center justify-between mb-3">
            <TouchableOpacity
              activeOpacity={0.7}
              onPress={() => router.back()}
              className="flex-row items-center self-start py-1"
            >
              <ArrowLeft size={17} color="#1e293b" />
              <Text className="ml-2 text-sm font-semibold text-slate-800">
                Back
              </Text>
            </TouchableOpacity>

            <Text className="text-slate-600 text-xs">
              {services ? `${bookings.length} booking${bookings.length === 1 ? '' : 's'}` : `${orders.length}${more ? '+' : ''} order${orders.length === 1 ? '' : 's'}`}
            </Text>
          </View>

          {!activeShopId && (
            <View className="flex-row bg-slate-200 rounded-xl p-1 mb-3.5">
              {[['orders', 'Orders'], ['services', 'Services']].map(([id, name]) => (
                <TouchableOpacity
                  key={id} accessibilityRole="tab" accessibilityState={{ selected: tab === id }} activeOpacity={0.8} onPress={() => setTab(id)}
                  className={`flex-1 min-h-[44px] items-center justify-center rounded-lg ${tab === id ? 'bg-white' : ''}`}
                >
                  <Text className={`text-xs font-extrabold ${tab === id ? 'text-blue-700' : 'text-slate-700'}`}>{name}</Text>
                </TouchableOpacity>
              ))}
            </View>
          )}

          {services ? (
            booked.loading ? <ListSkeleton /> : booked.error ? <Notice tone="red">{errorOf(booked.error)}</Notice> : <CustomerBookings bookings={bookings} reload={booked.reload} />
          ) : loading ? (
            <ListSkeleton />
          ) : orders.length === 0 ? (
            <View className="flex-1 items-center justify-center py-16">
              <View className="w-20 h-20 items-center justify-center mb-4 bg-slate-100 rounded-full">
                <Package size={44} color="#64748b" strokeWidth={1.5} />
              </View>
              <Text className="text-lg font-bold text-slate-800 mb-1.5 text-center">
                No orders yet
              </Text>
              <Text className="text-xs text-slate-500 text-center mb-6 px-6">
                {activeShopName
                  ? 'No customer orders have been placed for this store yet.'
                  : 'Start shopping in nearby stores to see your orders here'}
              </Text>
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={() => router.push('/shops' as any)}
                className="bg-[#2563eb] px-6 py-3 rounded-xl shadow-sm items-center justify-center"
              >
                <Text className="text-white font-bold text-xs">
                  Browse Stores & Products
                </Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View className="gap-y-3.5">
              {orders.map((order) => (
                <CustomerOrderCard key={order.id} order={order} step={step} onReceived={handleReceiveOrder} onEnlarge={setEnlargedImage} />
              ))}
              <OlderButton more={more} onPress={older} />
            </View>
          )}
        </RefreshableScrollView>

        {/* CELEBRATION MODAL (Shows 🎉 emoji on clicking "Order Received") */}
        <Modal
          visible={celebrationVisible}
          transparent={true}
          animationType="fade"
          onRequestClose={() => setCelebrationVisible(false)}
        >
          <View style={{ flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.7)', justifyContent: 'center', alignItems: 'center', padding: 24 }}>
            <View
              style={{
                backgroundColor: '#ffffff',
                borderRadius: 28,
                padding: 24,
                width: '100%',
                maxWidth: 360,
                alignItems: 'center',
                shadowColor: '#000',
                shadowOffset: { width: 0, height: 10 },
                shadowOpacity: 0.25,
                shadowRadius: 20,
                elevation: 25,
                borderWidth: 1.5,
                borderColor: '#e2e8f0',
              }}
            >
              {/* Huge 🎉 Emoji Avatar with festive circle */}
              <View
                style={{
                  width: 80,
                  height: 80,
                  borderRadius: 40,
                  backgroundColor: '#fef3c7',
                  borderWidth: 3,
                  borderColor: '#f59e0b',
                  alignItems: 'center',
                  justifyContent: 'center',
                  marginBottom: 16,
                  shadowColor: '#f59e0b',
                  shadowOffset: { width: 0, height: 4 },
                  shadowOpacity: 0.3,
                  shadowRadius: 8,
                }}
              >
                <Text style={{ fontSize: 44 }}>🎉</Text>
              </View>

              <Text style={{ fontSize: 20, fontWeight: '900', color: '#0f172a', textAlign: 'center', marginBottom: 6 }}>
                Order Received! 🎉
              </Text>

              <Text style={{ fontSize: 13, color: '#475569', textAlign: 'center', lineHeight: 19, marginBottom: 18, paddingHorizontal: 4 }}>
                Thank you for shopping with <Text style={{ fontWeight: 'bold', color: '#16a34a' }}>CityLinks</Text>! We hope you loved your order from{' '}
                <Text style={{ fontWeight: 'bold', color: '#0f172a' }}>
                  {receivedOrderDetails?.shopName || 'the store'}
                </Text>
                .
              </Text>

              {/* Call-to-action suggestions: More shopping & other services */}
              <View style={{ width: '100%', backgroundColor: '#f8fafc', borderRadius: 16, padding: 12, marginBottom: 18, borderWidth: 1, borderColor: '#e2e8f0' }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 4 }}>
                  <Sparkles size={14} color="#f59e0b" />
                  <Text style={{ fontSize: 11, fontWeight: '800', color: '#0f172a', marginLeft: 4 }}>
                    DISCOVER MORE ON CITYLINKS
                  </Text>
                </View>
                <Text style={{ fontSize: 11, color: '#64748b', lineHeight: 16 }}>
                  Continue shopping local deals or explore our digital amenities, transports, and professional services across Haveri.
                </Text>
              </View>

              {/* Action Buttons */}
              <View style={{ width: '100%', gap: 10 }}>
                {/* Shop More Button */}
                <TouchableOpacity
                  activeOpacity={0.85}
                  onPress={() => {
                    setCelebrationVisible(false);
                    router.push('/shops' as any);
                  }}
                  style={{
                    backgroundColor: '#2563eb',
                    borderRadius: 14,
                    paddingVertical: 13,
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexDirection: 'row',
                    shadowColor: '#2563eb',
                    shadowOffset: { width: 0, height: 2 },
                    shadowOpacity: 0.2,
                    shadowRadius: 4,
                  }}
                >
                  <ShoppingCart size={16} color="#ffffff" />
                  <Text style={{ color: '#ffffff', fontWeight: '800', fontSize: 13, marginLeft: 8 }}>
                    Shop More Local Products
                  </Text>
                </TouchableOpacity>

                {/* Explore Other Services Button */}
                <TouchableOpacity
                  activeOpacity={0.85}
                  onPress={() => {
                    setCelebrationVisible(false);
                    router.push('/dashboard' as any);
                  }}
                  style={{
                    backgroundColor: '#f1f5f9',
                    borderRadius: 14,
                    paddingVertical: 12,
                    alignItems: 'center',
                    justifyContent: 'center',
                    borderWidth: 1,
                    borderColor: '#cbd5e1',
                  }}
                >
                  <Text style={{ color: '#334155', fontWeight: '800', fontSize: 13 }}>
                    Explore Other Services 🚀
                  </Text>
                </TouchableOpacity>

                {/* Close Button */}
                <TouchableOpacity
                  activeOpacity={0.7}
                  onPress={() => setCelebrationVisible(false)}
                  style={{
                    paddingVertical: 8,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Text style={{ color: '#94a3b8', fontWeight: '700', fontSize: 12 }}>
                    Close
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>

        {/* User Dropdown Menu Modal */}
        <Modal
          visible={showUserMenu}
          transparent={true}
          animationType="fade"
          onRequestClose={() => setShowUserMenu(false)}
        >
          <Pressable
            className="flex-1 bg-black/10"
            onPress={() => setShowUserMenu(false)}
          >
            <View
              style={{
                position: 'absolute',
                top: 55,
                right: 16,
                minWidth: 190,
                backgroundColor: '#ffffff',
                borderRadius: 16,
                paddingVertical: 8,
                shadowColor: '#000',
                shadowOffset: { width: 0, height: 8 },
                shadowOpacity: 0.12,
                shadowRadius: 16,
                elevation: 10,
                borderWidth: 1,
                borderColor: '#f1f5f9',
              }}
            >
              <TouchableOpacity
                activeOpacity={0.7}
                onPress={() => {
                  setShowUserMenu(false);
                  router.push('/profile' as any);
                }}
                className="flex-row items-center px-4 py-3"
              >
                <User size={18} color="#1e293b" />
                <Text className="ml-3 text-sm font-semibold text-slate-800">
                  My Profile
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.7}
                onPress={() => {
                  setShowUserMenu(false);
                  router.push('/cart' as any);
                }}
                className="flex-row items-center justify-between px-4 py-3"
              >
                <View className="flex-row items-center">
                  <ShoppingCart size={18} color="#1e293b" />
                  <Text className="ml-3 text-sm font-semibold text-slate-800">
                    My Cart
                  </Text>
                </View>
                {cartCount > 0 && (
                  <View style={{ backgroundColor: '#2563eb', borderRadius: 10, paddingHorizontal: 7, paddingVertical: 1.5 }}>
                    <Text style={{ color: '#ffffff', fontSize: 11, fontWeight: '700' }}>
                      {cartCount}
                    </Text>
                  </View>
                )}
              </TouchableOpacity>
            </View>
          </Pressable>
        </Modal>

        {/* Product Image Enlarger Modal */}
        <ImageEnlargerModal
          visible={!!enlargedImage}
          imageUrl={enlargedImage?.url || null}
          title={enlargedImage?.title}
          onClose={() => setEnlargedImage(null)}
        />
      </SafeAreaView>
    </View>
  );
}

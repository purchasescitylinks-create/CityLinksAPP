import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  Modal,
  Image,
  TextInput,
} from 'react-native';
import { WebView } from 'react-native-webview';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  ArrowLeft,
  ShoppingCart,
  Trash2,
  Plus,
  Minus,
  Store,
  ArrowRight,
  ShieldCheck,
  Tag,
  CheckCircle2,
  CheckSquare,
  Square,
  CreditCard,
  CheckCircle,
  X,
  MapPin,
  ExternalLink,
  Clock,
  Navigation,
  Edit3,
  History,
  AlertTriangle,
  RotateCcw,
  Check,
  HelpCircle,
  XCircle,
} from 'lucide-react-native';
import { apiClient } from '../api/apiClient';
import { useApp } from '../context/AppContext';
import { useToast } from '../context/ToastContext';
import { useUserLocation } from '../hooks/useUserLocation';
import { AppRefreshControl } from '../components/ui/RefreshableScrollView';
import { ImageEnlargerModal } from '../components/ImageEnlargerModal';

const ADDRESS_HISTORY_KEY = '@citylinks_saved_delivery_addresses';

export interface CartItemProduct {
  id: string;
  name: string;
  description?: string | null;
  price: number;
  unit: string;
  stock: number;
  imageUrl?: string | null;
  shop?: {
    id: string;
    name: string;
    location: string;
    category: string;
    phone?: string | null;
  };
}

export interface CartItemRecord {
  id: string;
  productId: string;
  quantity: number;
  product: CartItemProduct;
  itemTotal: number;
}

export default function CartScreen() {
  const { userToken, userData, refreshCartCount } = useApp();
  const { showSuccess, showError } = useToast();
  const { coords: mobileCoords, locality, refreshLocation } = useUserLocation();

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [items, setItems] = useState<CartItemRecord[]>([]);
  const [selectedItemIds, setSelectedItemIds] = useState<{ [id: string]: boolean }>({});
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);
  const [enlargedImage, setEnlargedImage] = useState<{ url: string; title: string } | null>(null);

  // Address Selection & History States
  const [addressModalVisible, setAddressModalVisible] = useState(false);
  const [selectedAddress, setSelectedAddress] = useState<string>('');
  const [savedAddresses, setSavedAddresses] = useState<string[]>([]);
  const [customAddressInput, setCustomAddressInput] = useState<string>('');
  const [isFetchingAutoLoc, setIsFetchingAutoLoc] = useState<boolean>(false);

  // Checkout & Payment Gateway States
  const [checkoutModalVisible, setCheckoutModalVisible] = useState(false);
  const [cashfreeModalVisible, setCashfreeModalVisible] = useState(false);
  const [paymentSessionId, setPaymentSessionId] = useState<string | null>(null);
  const [cashfreeOrderId, setCashfreeOrderId] = useState<string | null>(null);
  const [isProcessingPayment, setIsProcessingPayment] = useState(false);

  // Order Success Modal State
  const [successModalVisible, setSuccessModalVisible] = useState(false);
  const [placedOrderDetails, setPlacedOrderDetails] = useState<any>(null);

  const fetchCart = async (isRefresh = false) => {
    try {
      if (!isRefresh) setLoading(true);
      const res = await apiClient.get('/cart');
      if (res.data) {
        const fetchedItems: CartItemRecord[] = res.data.items || [];
        setItems(fetchedItems);

        // By default, select all items in cart if not already set
        setSelectedItemIds((prev) => {
          const next = { ...prev };
          fetchedItems.forEach((i) => {
            if (next[i.id] === undefined) {
              next[i.id] = true;
            }
          });
          return next;
        });
      }
    } catch (err) {
      console.error('Error fetching cart:', err);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    if (!userToken) {
      showError('Please sign in to view your cart', 'Sign In Required');
      router.replace('/auth' as any);
      return;
    }
    fetchCart();
  }, [userToken]);

  const onRefresh = () => {
    setRefreshing(true);
    fetchCart(true);
    refreshCartCount();
  };

  // Toggle selection for a single item
  const toggleSelectItem = (id: string) => {
    setSelectedItemIds((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  };

  // Toggle select all items
  const isAllSelected = useMemo(() => {
    if (items.length === 0) return false;
    return items.every((i) => selectedItemIds[i.id]);
  }, [items, selectedItemIds]);

  const toggleSelectAll = () => {
    if (isAllSelected) {
      const next: { [id: string]: boolean } = {};
      items.forEach((i) => (next[i.id] = false));
      setSelectedItemIds(next);
    } else {
      const next: { [id: string]: boolean } = {};
      items.forEach((i) => (next[i.id] = true));
      setSelectedItemIds(next);
    }
  };

  // Selected items calculation for Bill & Checkout
  const selectedItems = useMemo(() => {
    return items.filter((i) => selectedItemIds[i.id]);
  }, [items, selectedItemIds]);

  const selectedCount = useMemo(() => {
    return selectedItems.reduce((sum, item) => sum + item.quantity, 0);
  }, [selectedItems]);

  const selectedSubtotal = useMemo(() => {
    return selectedItems.reduce(
      (sum, item) => sum + (item.product.price || 0) * item.quantity,
      0
    );
  }, [selectedItems]);

  const deliveryFee = selectedSubtotal > 200 || selectedSubtotal === 0 ? 0 : 25;
  const grandTotal = selectedSubtotal + deliveryFee;

  const handleUpdateQuantity = async (itemId: string, newQty: number) => {
    try {
      setActionLoadingId(itemId);
      const res = await apiClient.patch(`/cart/items/${itemId}`, { quantity: newQty });
      if (res.data?.removed) {
        setItems((prev) => prev.filter((i) => i.id !== itemId));
        showSuccess('Item removed from cart', 'Cart Updated');
      } else {
        setItems((prev) =>
          prev.map((i) =>
            i.id === itemId
              ? {
                  ...i,
                  quantity: newQty,
                  itemTotal: (i.product.price || 0) * newQty,
                }
              : i
          )
        );
      }
      await refreshCartCount();
      await fetchCart(true);
    } catch (err: any) {
      showError(err.response?.data?.error || 'Failed to update quantity', 'Error');
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleRemoveItem = async (itemId: string, productName: string) => {
    try {
      setActionLoadingId(itemId);
      await apiClient.delete(`/cart/items/${itemId}`);
      setItems((prev) => prev.filter((i) => i.id !== itemId));
      showSuccess(`Removed ${productName} from cart`, 'Item Removed');
      await refreshCartCount();
      await fetchCart(true);
    } catch (err: any) {
      showError(err.response?.data?.error || 'Failed to remove item', 'Error');
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleClearCart = async () => {
    Alert.alert('Clear Cart', 'Are you sure you want to remove all items from your cart?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Clear All',
        style: 'destructive',
        onPress: async () => {
          try {
            await apiClient.delete('/cart/clear');
            setItems([]);
            showSuccess('Cart cleared', 'Empty Cart');
            await refreshCartCount();
          } catch (err: any) {
            showError('Failed to clear cart', 'Error');
          }
        },
      },
    ]);
  };

  // Load saved delivery addresses from persistent history
  useEffect(() => {
    const loadAddressHistory = async () => {
      try {
        const stored = await AsyncStorage.getItem(ADDRESS_HISTORY_KEY);
        if (stored) {
          const list: string[] = JSON.parse(stored);
          if (Array.isArray(list) && list.length > 0) {
            setSavedAddresses(list);
            if (!selectedAddress) {
              setSelectedAddress(list[0]);
            }
          }
        }
      } catch (e) {
        console.warn('Could not load address history:', e);
      }
    };
    loadAddressHistory();
  }, []);

  // Set default address from user profile or current auto locality if not yet set
  useEffect(() => {
    if (!selectedAddress) {
      if (userData?.address && userData.address.trim()) {
        setSelectedAddress(userData.address.trim());
      } else if (locality) {
        setSelectedAddress(`${locality}, Haveri, Karnataka`);
      }
    }
  }, [userData?.address, locality]);

  // Save new address into persistent history
  const handleSaveAndUseAddress = async (newAddr: string) => {
    const trimmed = newAddr.trim();
    if (!trimmed) {
      showError('Please enter a valid delivery address or place name', 'Address Missing');
      return;
    }
    setSelectedAddress(trimmed);
    try {
      const updated = [trimmed, ...savedAddresses.filter((a) => a !== trimmed)].slice(0, 8);
      setSavedAddresses(updated);
      await AsyncStorage.setItem(ADDRESS_HISTORY_KEY, JSON.stringify(updated));
      showSuccess('Delivery address updated', 'Address Saved');
    } catch (e) {
      console.warn('Could not save address to history:', e);
    }
    setCustomAddressInput('');
    setAddressModalVisible(false);
  };

  // Auto-fetch fresh live GPS location for address
  const handleAutoFetchLocation = async () => {
    try {
      setIsFetchingAutoLoc(true);
      await refreshLocation();
      const detected = locality ? `${locality}, Haveri, Karnataka` : 'Haveri, Karnataka';
      await handleSaveAndUseAddress(detected);
    } catch (err: any) {
      showError('Could not auto-detect location. Please enter manually.', 'GPS Error');
    } finally {
      setIsFetchingAutoLoc(false);
    }
  };

  // Open Checkout Address & Review Sheet
  const handleProceedToCheckout = () => {
    if (!userToken) {
      showError('Please sign in to proceed with checkout', 'Sign In Required');
      router.push('/auth');
      return;
    }
    if (selectedItems.length === 0) {
      showError('Please select at least one item from your cart to proceed with checkout', 'No Items Selected');
      return;
    }
    setCheckoutModalVisible(true);
  };

  // Initiate Cashfree Payment Gateway Session
  const handleStartCashfreePayment = async () => {
    try {
      setIsProcessingPayment(true);
      const primaryShop = selectedItems[0]?.product.shop;
      const shopId = primaryShop?.id || 'shop-general';
      const shopName = primaryShop?.name || 'Local Store';

      const finalAddress =
        selectedAddress ||
        userData?.address ||
        (locality ? `${locality}, Haveri, Karnataka` : 'Haveri, Karnataka');

      const userLoc = {
        address: finalAddress,
        latitude: mobileCoords?.latitude || null,
        longitude: mobileCoords?.longitude || null,
      };

      const payload = {
        shopId,
        shopName,
        items: selectedItems.map((i) => ({
          productId: i.productId,
          productName: i.product.name,
          quantity: i.quantity,
          price: i.product.price,
          unit: i.product.unit,
          imageUrl: i.product.imageUrl || null,
          itemTotal: (i.product.price || 0) * i.quantity,
        })),
        subtotal: selectedSubtotal,
        deliveryFee,
        totalAmount: grandTotal,
        userLocation: userLoc,
      };

      const res = await apiClient.post('/orders/create-cashfree-session', payload);

      if (res.data?.success && res.data?.paymentSessionId) {
        setCashfreeOrderId(res.data.orderId);
        setPaymentSessionId(res.data.paymentSessionId);
        setCheckoutModalVisible(false);
        setCashfreeModalVisible(true);
      } else {
        showError(res.data?.error || 'Failed to initialize payment gateway', 'Gateway Error');
      }
    } catch (err: any) {
      console.error('Cashfree init error:', err);
      showError(err.response?.data?.error || 'Could not connect to payment gateway', 'Payment Error');
    } finally {
      setIsProcessingPayment(false);
    }
  };

  // Verify Cashfree Payment completion
  const handleVerifyCashfreePayment = async () => {
    if (!cashfreeOrderId) return;
    try {
      setIsProcessingPayment(true);
      const res = await apiClient.post('/orders/cashfree-verify', { orderId: cashfreeOrderId });

      if (res.data?.success && res.data.paymentStatus === 'PAID') {
        setCashfreeModalVisible(false);
        setPlacedOrderDetails({
          id: cashfreeOrderId,
          shopName: selectedItems[0]?.product?.shop?.name || 'Local Store',
          totalAmount: grandTotal,
          itemsCount: selectedCount,
          deliveryAddress: selectedAddress || userData?.address || 'Haveri, Karnataka',
          paymentMethod: 'Cashfree Gateway',
        });
        setSuccessModalVisible(true);
        await refreshCartCount();
        await fetchCart(true);
      } else {
        Alert.alert(
          'Payment Incomplete',
          'We have not yet received payment confirmation from the gateway. Please complete the transaction or retry.',
          [{ text: 'OK' }]
        );
      }
    } catch (err: any) {
      showError(err.response?.data?.error || 'Failed to verify payment', 'Verification Failed');
    } finally {
      setIsProcessingPayment(false);
    }
  };

  return (
    <View className="flex-1 bg-[#f8fafc]">
      {/* Header */}
      <SafeAreaView edges={['top']} className="bg-white border-b border-slate-200 shadow-2xs">
        <View className="px-4 py-3 flex-row items-center justify-between">
          <TouchableOpacity
            activeOpacity={0.7}
            onPress={() => router.back()}
            className="flex-row items-center p-1"
          >
            <ArrowLeft size={20} color="#1e293b" />
          </TouchableOpacity>

          <View className="flex-row items-center">
            <ShoppingCart size={20} color="#2563eb" />
            <Text className="text-lg font-bold text-slate-900 ml-2">My Cart</Text>
            {items.length > 0 && (
              <View className="bg-blue-100 rounded-full px-2 py-0.5 ml-2">
                <Text className="text-xs font-bold text-blue-700">{items.length}</Text>
              </View>
            )}
          </View>

          {items.length > 0 ? (
            <TouchableOpacity
              activeOpacity={0.7}
              onPress={handleClearCart}
              className="p-1"
            >
              <Text className="text-xs font-semibold text-red-500">Clear</Text>
            </TouchableOpacity>
          ) : (
            <View className="w-8" />
          )}
        </View>
      </SafeAreaView>

      {/* Content */}
      <SafeAreaView edges={['bottom']} className="flex-1">
        {loading ? (
          <View className="flex-1 items-center justify-center">
            <ActivityIndicator size="large" color="#2563eb" />
            <Text className="text-xs text-slate-500 mt-3 font-medium">Loading your cart...</Text>
          </View>
        ) : items.length === 0 ? (
          <View className="flex-1 items-center justify-center px-6">
            <View className="w-20 h-20 rounded-full bg-blue-50 items-center justify-center mb-4 border border-blue-100">
              <ShoppingCart size={36} color="#3b82f6" />
            </View>
            <Text className="text-xl font-bold text-slate-900 text-center mb-1.5">
              Your cart is empty
            </Text>
            <Text className="text-sm text-slate-500 text-center mb-6 leading-5 max-w-[280px]">
              Looks like you haven't added any products to your cart yet. Discover items from your trusted neighbourhood stores!
            </Text>
            <TouchableOpacity
              activeOpacity={0.85}
              onPress={() => router.push('/shops' as any)}
              className="bg-primary px-6 py-3.5 rounded-2xl flex-row items-center shadow-sm"
            >
              <Store size={18} color="#ffffff" className="mr-2" />
              <Text className="text-white font-bold text-sm">Explore Near by Shops</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <ScrollView
            className="flex-1 px-4 pt-3"
            contentContainerStyle={{ paddingBottom: 120 }}
            refreshControl={
              <AppRefreshControl refreshing={refreshing} onRefresh={onRefresh} />
            }
          >
            {/* Select All Toggle Strip */}
            <View className="bg-white border border-slate-200/90 rounded-2xl p-3 mb-3 flex-row items-center justify-between shadow-2xs">
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={toggleSelectAll}
                className="flex-row items-center"
              >
                {isAllSelected ? (
                  <CheckSquare size={20} color="#2563eb" />
                ) : (
                  <Square size={20} color="#94a3b8" />
                )}
                <Text className="text-sm font-bold text-slate-800 ml-2.5">
                  Select All Items ({items.length})
                </Text>
              </TouchableOpacity>

              <View className="bg-slate-100 px-2 py-0.5 rounded-md">
                <Text className="text-xs font-semibold text-slate-600">
                  {selectedItems.length} selected
                </Text>
              </View>
            </View>

            {/* Delivery address / promo strip */}
            <View className="bg-blue-50 border border-blue-200/60 rounded-2xl p-3 mb-3.5 flex-row items-center justify-between">
              <View className="flex-row items-center flex-1 mr-2">
                <Tag size={15} color="#2563eb" />
                <Text className="text-xs font-semibold text-blue-800 ml-2">
                  {deliveryFee === 0 && selectedSubtotal > 0
                    ? '🎉 Free delivery applied on selected items!'
                    : `Add ₹${Math.max(0, 201 - selectedSubtotal)} more for FREE delivery`}
                </Text>
              </View>
              <CheckCircle2 size={16} color="#2563eb" />
            </View>

            {/* Cart Items List with Selection Checkbox */}
            <View className="gap-y-3 mb-4">
              {items.map((item) => {
                const isSelected = Boolean(selectedItemIds[item.id]);
                const isItemBusy = actionLoadingId === item.id;
                const shopName = item.product.shop?.name || 'Local Store';
                const shopLoc = item.product.shop?.location || 'Haveri Region';

                return (
                  <View
                    key={item.id}
                    className={`bg-white rounded-2xl p-3.5 border transition-all ${
                      isSelected ? 'border-blue-400 bg-blue-50/20 shadow-xs' : 'border-slate-200 shadow-2xs'
                    }`}
                  >
                    <View className="flex-row items-start">
                      {/* Selection Checkbox */}
                      <TouchableOpacity
                        activeOpacity={0.8}
                        onPress={() => toggleSelectItem(item.id)}
                        className="mr-3 pt-0.5"
                      >
                        {isSelected ? (
                          <CheckSquare size={20} color="#2563eb" />
                        ) : (
                          <Square size={20} color="#94a3b8" />
                        )}
                      </TouchableOpacity>

                      {/* Item Image Thumbnail with Enlarger */}
                      <TouchableOpacity
                        activeOpacity={item.product.imageUrl ? 0.7 : 1}
                        onPress={() => {
                          if (item.product.imageUrl) {
                            setEnlargedImage({
                              url: item.product.imageUrl,
                              title: item.product.name,
                            });
                          }
                        }}
                        className="w-14 h-14 rounded-xl bg-slate-100 overflow-hidden mr-3 border border-slate-200 items-center justify-center relative"
                      >
                        {item.product.imageUrl ? (
                          <>
                            <Image
                              source={{ uri: item.product.imageUrl }}
                              className="w-full h-full"
                              resizeMode="cover"
                            />
                            <View className="absolute bottom-0.5 right-0.5 bg-black/60 rounded px-1">
                              <Text className="text-[8px] text-white">🔍</Text>
                            </View>
                          </>
                        ) : (
                          <Store size={20} color="#94a3b8" />
                        )}
                      </TouchableOpacity>

                      {/* Item Details */}
                      <View className="flex-1 mr-2">
                        <Text className="font-bold text-sm text-slate-900 leading-tight">
                          {item.product.name}
                        </Text>
                        <View className="flex-row items-center mt-1">
                          <Store size={11} color="#64748b" />
                          <Text className="text-[11px] text-slate-500 ml-1" numberOfLines={1}>
                            {shopName} · {shopLoc}
                          </Text>
                        </View>
                        <Text className="text-xs font-bold text-slate-800 mt-1.5">
                          ₹{item.product.price}{' '}
                          <Text className="text-slate-400 font-normal">/ {item.product.unit}</Text>
                        </Text>
                      </View>

                      {/* Remove Button */}
                      <TouchableOpacity
                        activeOpacity={0.7}
                        onPress={() => handleRemoveItem(item.id, item.product.name)}
                        disabled={isItemBusy}
                        className="p-1.5 rounded-lg bg-slate-50 border border-slate-100 self-start"
                      >
                        <Trash2 size={15} color="#ef4444" />
                      </TouchableOpacity>
                    </View>

                    {/* Quantity + Item Total Row */}
                    <View className="flex-row items-center justify-between pt-2.5 mt-2.5 border-t border-slate-100">
                      {/* Quantity Controller */}
                      <View className="flex-row items-center bg-slate-50 rounded-xl border border-slate-200 px-1 py-0.5">
                        <TouchableOpacity
                          activeOpacity={0.7}
                          disabled={isItemBusy}
                          onPress={() => handleUpdateQuantity(item.id, item.quantity - 1)}
                          className="w-6 h-6 rounded-lg items-center justify-center bg-white border border-slate-200"
                        >
                          <Minus size={12} color="#1e293b" />
                        </TouchableOpacity>

                        <Text className="px-3 text-xs font-bold text-slate-900">
                          {item.quantity}
                        </Text>

                        <TouchableOpacity
                          activeOpacity={0.7}
                          disabled={isItemBusy}
                          onPress={() => handleUpdateQuantity(item.id, item.quantity + 1)}
                          className="w-6 h-6 rounded-lg items-center justify-center bg-white border border-slate-200"
                        >
                          <Plus size={12} color="#1e293b" />
                        </TouchableOpacity>
                      </View>

                      {/* Total */}
                      <View className="flex-row items-baseline">
                        <Text className="text-xs text-slate-400 mr-1">Total:</Text>
                        <Text className="font-extrabold text-sm text-slate-900">
                          ₹{item.itemTotal}
                        </Text>
                      </View>
                    </View>
                  </View>
                );
              })}
            </View>

            {/* Delivery Address & Location Selection Card */}
            <View className="bg-white rounded-2xl p-4 border border-slate-200/90 shadow-2xs mb-3">
              <View className="flex-row items-center justify-between mb-2">
                <View className="flex-row items-center">
                  <MapPin size={16} color="#ea580c" />
                  <Text className="font-extrabold text-sm text-slate-900 ml-1.5">
                    Delivery Address
                  </Text>
                </View>
                <TouchableOpacity
                  activeOpacity={0.7}
                  onPress={() => setAddressModalVisible(true)}
                  className="bg-orange-50 border border-orange-200 px-2.5 py-1 rounded-lg flex-row items-center"
                >
                  <Edit3 size={11} color="#ea580c" />
                  <Text className="text-[11px] font-bold text-orange-700 ml-1">
                    Change / Add
                  </Text>
                </TouchableOpacity>
              </View>

              <Text className="text-xs text-slate-700 font-medium leading-4" numberOfLines={2}>
                {selectedAddress || 'Haveri, Karnataka'}
              </Text>

              <View className="flex-row items-center mt-2 pt-2 border-t border-slate-100">
                <Navigation size={12} color="#059669" />
                <Text className="text-[10px] text-emerald-700 font-bold ml-1">
                  Active location for UPI store billing & delivery
                </Text>
              </View>
            </View>

            {/* Bill Details Breakdown (Only for selected items) */}
            <View className="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs mb-3">
              <View className="flex-row items-center justify-between mb-3">
                <Text className="font-extrabold text-sm text-slate-900">Bill Summary</Text>
                <Text className="text-xs font-bold text-blue-700">
                  {selectedCount} item{selectedCount === 1 ? '' : 's'} selected
                </Text>
              </View>

              <View className="flex-row justify-between items-center mb-2">
                <Text className="text-xs text-slate-500">Selected Items Total</Text>
                <Text className="text-xs font-bold text-slate-800">₹{selectedSubtotal}</Text>
              </View>

              <View className="flex-row justify-between items-center mb-2">
                <Text className="text-xs text-slate-500">Delivery Fee</Text>
                <Text className={`text-xs font-bold ${deliveryFee === 0 ? 'text-emerald-600' : 'text-slate-800'}`}>
                  {deliveryFee === 0 ? 'FREE' : `₹${deliveryFee}`}
                </Text>
              </View>

              <View className="flex-row justify-between items-center mb-2.5">
                <Text className="text-xs text-slate-500">Platform Handling</Text>
                <Text className="text-xs font-bold text-emerald-600">FREE</Text>
              </View>

              <View className="h-[1px] bg-slate-100 my-1" />

              <View className="flex-row justify-between items-center pt-2">
                <Text className="text-sm font-extrabold text-slate-900">To Pay (Selected)</Text>
                <Text className="text-base font-extrabold text-primary">₹{grandTotal}</Text>
              </View>
            </View>

            {/* Safety Assurance */}
            <View className="flex-row items-center justify-center py-2 mb-2">
              <ShieldCheck size={15} color="#10b981" />
              <Text className="text-xs text-slate-500 font-medium ml-1.5">
                100% Genuine neighbourhood store products
              </Text>
            </View>
          </ScrollView>
        )}
      </SafeAreaView>

      {/* Floating Bottom Checkout Bar */}
      {items.length > 0 && (
        <View className="absolute bottom-0 left-0 right-0 bg-white border-t border-slate-200 px-4 py-3 flex-row items-center justify-between shadow-lg">
          <View>
            <Text className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">
              Total to Pay
            </Text>
            <Text className="text-xl font-black text-slate-900 leading-tight">
              ₹{grandTotal}
            </Text>
            <Text className="text-[11px] text-blue-600 font-semibold">
              {selectedItems.length} of {items.length} items chosen
            </Text>
          </View>

          <TouchableOpacity
            activeOpacity={0.85}
            disabled={selectedItems.length === 0}
            onPress={handleProceedToCheckout}
            className={`px-5 py-3 rounded-2xl flex-row items-center shadow-md ${
              selectedItems.length > 0 ? 'bg-primary' : 'bg-slate-300 opacity-60'
            }`}
          >
            <Text className="text-white font-bold text-sm mr-2">Proceed to Checkout</Text>
            <ArrowRight size={16} color="#ffffff" />
          </TouchableOpacity>
        </View>
      )}

      {/* MODAL 1: SELECT / ADD DELIVERY ADDRESS MODAL */}
      <Modal
        visible={addressModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setAddressModalVisible(false)}
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.65)', justifyContent: 'flex-end' }}>
          <View className="bg-white rounded-t-3xl p-5 shadow-2xl max-h-[85%]">
            {/* Header */}
            <View className="flex-row items-center justify-between pb-3 border-b border-slate-100">
              <View className="flex-row items-center">
                <MapPin size={20} color="#ea580c" />
                <Text className="text-base font-extrabold text-slate-900 ml-2">
                  Delivery Location
                </Text>
              </View>
              <TouchableOpacity onPress={() => setAddressModalVisible(false)} className="p-1">
                <X size={20} color="#64748b" />
              </TouchableOpacity>
            </View>

            <ScrollView showsVerticalScrollIndicator={false} className="mt-3">
              {/* Option 1: Live GPS Auto Fetch Button */}
              <TouchableOpacity
                activeOpacity={0.8}
                disabled={isFetchingAutoLoc}
                onPress={handleAutoFetchLocation}
                className="bg-emerald-50 border border-emerald-200 rounded-2xl p-3.5 mb-3.5 flex-row items-center justify-between"
              >
                <View className="flex-row items-center flex-1 mr-2">
                  <View className="w-9 h-9 rounded-xl bg-emerald-100 items-center justify-center mr-3 border border-emerald-300">
                    {isFetchingAutoLoc ? (
                      <ActivityIndicator size="small" color="#059669" />
                    ) : (
                      <Navigation size={18} color="#059669" />
                    )}
                  </View>
                  <View className="flex-1">
                    <Text className="text-xs font-black text-emerald-900">
                      Auto-Detect Current GPS Location
                    </Text>
                    <Text className="text-[11px] text-emerald-700 mt-0.5" numberOfLines={1}>
                      {locality ? `Near ${locality}, Haveri` : 'Fetch device GPS coordinates'}
                    </Text>
                  </View>
                </View>
                <ArrowRight size={16} color="#059669" />
              </TouchableOpacity>

              {/* Option 2: Manually Type Place / Address */}
              <View className="bg-slate-50 border border-slate-200 rounded-2xl p-3.5 mb-3.5">
                <Text className="text-xs font-extrabold text-slate-800 mb-1.5">
                  Type Place Name / Area Manually
                </Text>
                <View className="flex-row items-center bg-white border border-slate-300 rounded-xl px-3 py-2 mb-2.5">
                  <Edit3 size={15} color="#94a3b8" />
                  <TextInput
                    value={customAddressInput}
                    onChangeText={setCustomAddressInput}
                    maxLength={120}
                    placeholder="e.g. Shivaji Nagar, Near Bus Stand, Haveri"
                    placeholderTextColor="#94a3b8"
                    className="flex-1 text-xs text-slate-800 ml-2"
                  />
                </View>
                <TouchableOpacity
                  activeOpacity={0.8}
                  disabled={!customAddressInput.trim()}
                  onPress={() => handleSaveAndUseAddress(customAddressInput)}
                  className={`py-2.5 rounded-xl items-center justify-center ${
                    customAddressInput.trim() ? 'bg-primary' : 'bg-slate-200 opacity-60'
                  }`}
                >
                  <Text className="text-white text-xs font-bold">Save & Select This Address</Text>
                </TouchableOpacity>
              </View>

              {/* Option 3: Choose from Saved Address History */}
              {savedAddresses.length > 0 && (
                <View className="mb-4">
                  <View className="flex-row items-center mb-2">
                    <History size={14} color="#64748b" />
                    <Text className="text-xs font-bold text-slate-700 ml-1.5 uppercase tracking-wider">
                      Saved Address History
                    </Text>
                  </View>

                  <View className="gap-y-2">
                    {savedAddresses.map((addr, idx) => {
                      const isSelected = selectedAddress === addr;
                      return (
                        <TouchableOpacity
                          key={idx}
                          activeOpacity={0.75}
                          onPress={() => {
                            setSelectedAddress(addr);
                            setAddressModalVisible(false);
                            showSuccess('Selected address updated', 'Address Set');
                          }}
                          className={`p-3 rounded-xl border flex-row items-center justify-between ${
                            isSelected
                              ? 'bg-blue-50/80 border-blue-400'
                              : 'bg-white border-slate-200'
                          }`}
                        >
                          <View className="flex-row items-center flex-1 mr-2">
                            <View
                              className={`w-7 h-7 rounded-lg items-center justify-center mr-2.5 ${
                                isSelected ? 'bg-blue-600' : 'bg-slate-100'
                              }`}
                            >
                              <MapPin size={13} color={isSelected ? '#ffffff' : '#64748b'} />
                            </View>
                            <Text
                              className={`text-xs flex-1 ${
                                isSelected ? 'font-black text-blue-900' : 'font-medium text-slate-800'
                              }`}
                              numberOfLines={2}
                            >
                              {addr}
                            </Text>
                          </View>
                          {isSelected && <Check size={16} color="#2563eb" />}
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* MODAL 2: CASHFREE SECURE CHECKOUT SHEET */}
      <Modal
        visible={checkoutModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setCheckoutModalVisible(false)}
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.65)', justifyContent: 'flex-end' }}>
          <View className="bg-white rounded-t-3xl p-5 shadow-2xl">
            {/* Header */}
            <View className="flex-row items-center justify-between pb-3 border-b border-slate-100">
              <View className="flex-row items-center">
                <ShieldCheck size={22} color="#16a34a" />
                <Text className="text-base font-extrabold text-slate-900 ml-2">
                  Order Review & Payment
                </Text>
              </View>
              <TouchableOpacity onPress={() => setCheckoutModalVisible(false)} className="p-1">
                <X size={20} color="#64748b" />
              </TouchableOpacity>
            </View>

            {/* Bill Summary in Sheet */}
            <View className="bg-slate-50 border border-slate-200/90 rounded-2xl p-3.5 my-3">
              <View className="flex-row items-center justify-between mb-1.5">
                <Text className="text-xs text-slate-600 font-medium">Paying To Store:</Text>
                <Text className="text-xs font-bold text-slate-900">
                  {selectedItems[0]?.product.shop?.name || 'Local Storefront'}
                </Text>
              </View>

              <View className="flex-row items-center justify-between mb-1.5">
                <Text className="text-xs text-slate-600 font-medium">Selected Items:</Text>
                <Text className="text-xs font-bold text-slate-900">
                  {selectedCount} products
                </Text>
              </View>

              <View className="flex-row items-center justify-between pt-2 border-t border-slate-200">
                <Text className="text-sm font-extrabold text-slate-900">Total Amount:</Text>
                <Text className="text-xl font-black text-emerald-600">₹{grandTotal}</Text>
              </View>
            </View>

            {/* Delivery Destination in Sheet */}
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={() => {
                setCheckoutModalVisible(false);
                setAddressModalVisible(true);
              }}
              className="flex-row items-center justify-between bg-orange-50/60 border border-orange-200 px-3 py-2.5 rounded-xl mb-4"
            >
              <View className="flex-row items-center flex-1 mr-2">
                <MapPin size={16} color="#ea580c" />
                <View className="ml-2 flex-1">
                  <Text className="text-[10px] font-bold text-slate-500 uppercase">Deliver To:</Text>
                  <Text className="text-xs text-slate-800 font-bold" numberOfLines={1}>
                    {selectedAddress || 'Haveri, Karnataka'}
                  </Text>
                </View>
              </View>
              <Text className="text-[10px] font-bold text-orange-600">Change</Text>
            </TouchableOpacity>

            {/* Cashfree Payment Gateway Button */}
            <TouchableOpacity
              activeOpacity={0.85}
              disabled={isProcessingPayment}
              onPress={handleStartCashfreePayment}
              className="w-full bg-[#059669] py-3.5 rounded-2xl flex-row items-center justify-center shadow-lg shadow-emerald-600/30 mb-2"
            >
              {isProcessingPayment ? (
                <ActivityIndicator size="small" color="#ffffff" />
              ) : (
                <>
                  <CreditCard size={18} color="#ffffff" />
                  <Text className="text-white font-black text-sm ml-2">
                    Pay ₹{grandTotal} via Cashfree Gateway
                  </Text>
                </>
              )}
            </TouchableOpacity>

            <View className="flex-row items-center justify-center pt-2">
              <ShieldCheck size={14} color="#64748b" />
              <Text className="text-[11px] text-slate-500 font-medium ml-1">
                Secured by Cashfree Payments (Cards, Netbanking & Verified UPI)
              </Text>
            </View>
          </View>
        </View>
      </Modal>

      {/* MODAL 3: IN-APP CASHFREE CHECKOUT WEBVIEW */}
      <Modal
        visible={cashfreeModalVisible}
        transparent={false}
        animationType="slide"
        onRequestClose={() => {
          Alert.alert(
            'Cancel Payment?',
            'Are you sure you want to exit? Your transaction will not be completed.',
            [
              { text: 'Stay', style: 'cancel' },
              {
                text: 'Cancel',
                style: 'destructive',
                onPress: () => setCashfreeModalVisible(false),
              },
            ]
          );
        }}
      >
        <SafeAreaView className="flex-1 bg-white">
          <View className="flex-row items-center justify-between px-4 py-3 border-b border-slate-200">
            <View className="flex-row items-center">
              <ShieldCheck size={20} color="#059669" />
              <Text className="text-sm font-black text-slate-900 ml-2">
                Cashfree Secure Checkout
              </Text>
            </View>
            <TouchableOpacity
              onPress={() => {
                Alert.alert(
                  'Exit Payment?',
                  'If you close this now, please verify whether money was debited.',
                  [
                    { text: 'Wait', style: 'cancel' },
                    { text: 'Verify Payment', onPress: handleVerifyCashfreePayment },
                    {
                      text: 'Close',
                      style: 'destructive',
                      onPress: () => setCashfreeModalVisible(false),
                    },
                  ]
                );
              }}
              className="p-1.5 rounded-full bg-slate-100"
            >
              <X size={18} color="#64748b" />
            </TouchableOpacity>
          </View>

          {paymentSessionId ? (
            <WebView
              source={{
                html: `
                  <!DOCTYPE html>
                  <html>
                  <head>
                    <meta name="viewport" content="width=device-width, initial-scale=1.0">
                    <script src="https://sdk.cashfree.com/js/v3/cashfree.js"></script>
                    <style>
                      body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100vh; margin: 0; background-color: #f8fafc; }
                      .spinner { border: 4px solid #f3f3f3; border-top: 4px solid #059669; border-radius: 50%; width: 40px; height: 40px; animation: spin 1s linear infinite; margin-bottom: 16px; }
                      @keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }
                    </style>
                  </head>
                  <body>
                    <div id="loader" style="text-align: center;">
                      <div class="spinner"></div>
                      <p style="color: #475569; font-weight: 600; font-size: 14px;">Loading Cashfree Gateway...</p>
                    </div>
                    <script>
                      const cashfree = Cashfree({ mode: "sandbox" });
                      cashfree.checkout({
                        paymentSessionId: "${paymentSessionId}",
                        redirectTarget: "_self"
                      }).then(() => {
                        document.getElementById('loader').style.display = 'none';
                      }).catch((e) => {
                        console.error(e);
                      });
                    </script>
                  </body>
                  </html>
                `,
              }}
              onNavigationStateChange={(navState) => {
                if (
                  navState.url.includes('citylinksapp://cart') ||
                  navState.url.includes('payment_status=SUCCESS') ||
                  navState.url.includes('cashfree-return')
                ) {
                  handleVerifyCashfreePayment();
                }
              }}
              startInLoadingState
              renderLoading={() => (
                <View className="flex-1 items-center justify-center">
                  <ActivityIndicator size="large" color="#059669" />
                  <Text className="text-xs text-slate-500 font-bold mt-2">Opening Cashfree...</Text>
                </View>
              )}
            />
          ) : (
            <View className="flex-1 items-center justify-center p-6">
              <ActivityIndicator size="large" color="#059669" />
            </View>
          )}

          {/* Bottom Verification Trigger */}
          <View className="p-4 border-t border-slate-200 bg-slate-50 flex-row justify-between items-center">
            <Text className="text-xs text-slate-500 font-medium">Completed payment in gateway?</Text>
            <TouchableOpacity
              onPress={handleVerifyCashfreePayment}
              className="bg-emerald-600 px-4 py-2 rounded-xl"
            >
              <Text className="text-white text-xs font-bold">Check Status</Text>
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      </Modal>

      {/* MODAL 4: ORDER SUCCESSFUL POPUP */}
      <Modal
        visible={successModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setSuccessModalVisible(false)}
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.75)', justifyContent: 'center', alignItems: 'center', padding: 20 }}>
          <View className="bg-white rounded-3xl p-6 w-full max-w-sm items-center shadow-2xl">
            <View className="w-16 h-16 rounded-full bg-emerald-100 items-center justify-center mb-3.5 border-2 border-emerald-300">
              <CheckCircle size={36} color="#059669" />
            </View>

            <Text className="text-xl font-black text-slate-900 text-center mb-1">
              Order Placed Successfully!
            </Text>

            <Text className="text-xs text-slate-500 text-center mb-4 leading-relaxed">
              Your payment has been received and verified. The store has received your order and location details.
            </Text>

            {placedOrderDetails && (
              <View className="w-full bg-slate-50 border border-slate-200/90 rounded-2xl p-3.5 mb-4">
                <View className="flex-row justify-between items-center mb-1.5">
                  <Text className="text-[11px] text-slate-500">Order ID:</Text>
                  <Text className="text-[11px] font-bold text-slate-800">{placedOrderDetails.id}</Text>
                </View>
                <View className="flex-row justify-between items-center mb-1.5">
                  <Text className="text-[11px] text-slate-500">Store Name:</Text>
                  <Text className="text-[11px] font-bold text-slate-800">{placedOrderDetails.shopName}</Text>
                </View>
                <View className="flex-row justify-between items-center mb-1.5">
                  <Text className="text-[11px] text-slate-500">Amount Paid:</Text>
                  <Text className="text-[11px] font-extrabold text-emerald-700">₹{placedOrderDetails.totalAmount}</Text>
                </View>
                <View className="flex-row justify-between items-center mb-1.5">
                  <Text className="text-[11px] text-slate-500">Delivery Address:</Text>
                  <Text className="text-[11px] font-bold text-slate-800" numberOfLines={1}>
                    {placedOrderDetails.deliveryAddress}
                  </Text>
                </View>
                <View className="flex-row justify-between items-center">
                  <Text className="text-[11px] text-slate-500">Payment Mode:</Text>
                  <Text className="text-[11px] font-bold text-emerald-700">
                    {placedOrderDetails.paymentMethod || 'Cashfree Gateway'} (Verified)
                  </Text>
                </View>
              </View>
            )}

            <View className="w-full gap-2">
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={() => {
                  setSuccessModalVisible(false);
                  router.push('/orders' as any);
                }}
                className="w-full bg-primary py-3 rounded-xl items-center justify-center shadow-sm"
              >
                <Text className="text-white text-xs font-bold">View in My Orders</Text>
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() => {
                  setSuccessModalVisible(false);
                  router.push('/shops' as any);
                }}
                className="w-full bg-slate-100 py-2.5 rounded-xl items-center justify-center"
              >
                <Text className="text-slate-700 text-xs font-bold">Continue Shopping</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Image Enlarger Lightbox */}
      <ImageEnlargerModal
        visible={!!enlargedImage}
        imageUrl={enlargedImage?.url || null}
        title={enlargedImage?.title}
        onClose={() => setEnlargedImage(null)}
      />
    </View>
  );
}

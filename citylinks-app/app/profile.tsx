import React, { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Linking, Modal, Platform, ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import { Crosshair, KeyRound, ShieldCheck, Trash2 } from 'lucide-react-native';
import { apiClient } from '../api/apiClient';
import { AddressSheet } from '../components/addresses/AddressSheet';
import { ActionButton, Badge } from '../components/orders/OrderParts';
import { PhotoPicker } from '../components/ui/PhotoPicker';
import { AppRefreshControl } from '../components/ui/RefreshableScrollView';
import { ScreenHeader } from '../components/ui/ScreenHeader';
import { UserAvatar } from '../components/ui/UserAvatar';
import { useApp } from '../context/AppContext';
import { useToast } from '../context/ToastContext';
import { useProfile } from '../queries/marketplaceQueries';
import { MOST_ADDRESSES, useAddresses } from '../services/addresses';
import { uploadImageToCloudflare } from '../services/imageUpload';
import { currentPosition } from '../services/location';
import { errorOf } from '../services/orders';
import { Details, detailsOf, readDetails } from '../services/profile';
import { WEB_PAGES, webPage } from '../services/webPages';

const INPUT = 'bg-white border border-slate-300 rounded-xl px-3 min-h-[44px] text-sm text-slate-900';
const CARD = 'bg-white rounded-2xl p-4 mb-4 border border-slate-200';

export default function ProfileScreen() {
  const { showSuccess, showError } = useToast();
  const { refreshAuth } = useApp();
  const { profile, loading, refreshing, refetch, updateProfile, deleteAccount } = useProfile();
  const saved = useAddresses();
  const [addresses, setAddresses] = useState<'manage' | 'add' | null>(null);
  // Only what was changed here, so that fresh data from the server does not wipe it.
  const [edits, setEdits] = useState<Partial<Details>>({});
  const form = { ...detailsOf(profile), ...edits };
  const [locating, setLocating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleteModalVisible, setDeleteModalVisible] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const [forgotPasswordModalVisible, setForgotPasswordModalVisible] = useState(false);
  const [resetPasswordLoading, setResetPasswordLoading] = useState(false);

  const change = (part: Partial<Details>) => setEdits((now) => ({ ...now, ...part }));

  const confirmForgotPassword = async () => {
    const userEmail = profile?.email;
    if (!userEmail) {
      showError('No email associated with this profile', 'Error');
      return;
    }

    setResetPasswordLoading(true);
    try {
      const res = await apiClient.post('/auth/forgot-password', { email: userEmail });
      showSuccess(res.data.message || 'Password reset OTP sent to your email!', 'Code Sent');
      setForgotPasswordModalVisible(false);

      setTimeout(() => {
        router.push({
          pathname: '/verify-otp',
          params: { email: userEmail, mode: 'reset-password' },
        });
      }, 700);
    } catch (err: any) {
      showError(err.response?.data?.error || 'Failed to send password reset code', 'Error');
    } finally {
      setResetPasswordLoading(false);
    }
  };

  const handleDeleteAccount = async () => {
    try {
      setDeleting(true);
      await deleteAccount();
      
      // Wipe storage completely
      await AsyncStorage.removeItem('user_token');
      await AsyncStorage.removeItem('user_data');
      
      showSuccess('Your account and details have been permanently deleted', 'Account Deleted');
      setDeleteModalVisible(false);

      // Redirect immediately to Home
      setTimeout(() => {
        router.replace('/');
      }, 700);
    } catch (err: any) {
      showError(err.response?.data?.error || 'Failed to delete account', 'Error');
    } finally {
      setDeleting(false);
    }
  };

  const onRefresh = () => {
    refetch({ force: true });
  };

  const fillAddress = async () => {
    setLocating(true);
    try {
      const [found] = await Location.reverseGeocodeAsync(await currentPosition());
      const text = found ? [found.name, found.street, found.district || found.subregion, found.city, found.region, found.postalCode].filter((part, i, all) => part && all.indexOf(part) === i).join(', ') : '';
      if (!text) throw new Error('No address was found here. Type it');
      change({ address: text });
    } catch (err: any) {
      showError(err.message);
    }
    setLocating(false);
  };

  const save = async () => {
    const details = readDetails(form);
    if (details.error !== undefined) return showError(details.error);
    setSaving(true);
    try {
      await updateProfile({ ...details.ready, avatarUrl: form.photo ? await uploadImageToCloudflare(form.photo) : '' });
      setEdits({});
      showSuccess('Your details are saved');
      await refreshAuth(); // name and photo in the header
    } catch (err) {
      showError(errorOf(err), 'Not Saved');
    }
    setSaving(false);
  };

  const isStaff = ['SUPER_ADMIN', 'DEVELOPER'].includes(profile?.role ?? '');
  const name = form.fullName.trim() || 'Your Name';
  const field = (label: string, key: 'fullName' | 'phone' | 'address' | 'aadhaar' | 'pan', more: React.ComponentProps<typeof TextInput>) => (
    <View className="mb-4">
      <Text className="text-xs font-bold text-slate-700 mb-1">{label}</Text>
      <TextInput accessibilityLabel={label} value={form[key]} onChangeText={(text) => change({ [key]: text })} placeholderTextColor="#64748b" className={INPUT} {...more} />
    </View>
  );

  return (
    <View className="flex-1 bg-white">
      <SafeAreaView edges={['top']} className="bg-white">
        {/* Top Header */}
        <ScreenHeader title="Your Profile" hint="The same here and on the website" />
      </SafeAreaView>

      <SafeAreaView edges={['bottom']} className="flex-1 bg-[#f4f6fc]">

      {loading ? (
        <View className="flex-1 justify-center items-center">
          <ActivityIndicator size="large" color="#9333ea" />
          <Text className="text-slate-500 mt-3 text-sm">Loading profile...</Text>
        </View>
      ) : (
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <ScrollView
            keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 32 }} showsVerticalScrollIndicator={false}
            refreshControl={<AppRefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
          >
            <View className={CARD}>
              <View className="flex-row items-center pb-4 mb-4 border-b border-slate-100">
                <UserAvatar avatarUrl={form.photo} name={name} email={profile?.email} size={64} textSize={24} style={{ marginRight: 16 }} />
                <View className="flex-1">
                  <Text className="text-base font-bold text-slate-900">{name}</Text>
                  <Text className="text-xs text-slate-600 mt-1">{profile?.email}</Text>
                </View>
              </View>
              {!profile?.phone && (
                <Text accessibilityRole="alert" className="p-3 mb-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-slate-700">Add your mobile number. Shops and drivers need it to reach you.</Text>
              )}
              <PhotoPicker label="Profile Photo" photo={form.photo || null} onChange={(photo) => change({ photo })} onRemove={() => change({ photo: '' })} />
              {field('Full Name', 'fullName', { maxLength: 100, autoComplete: 'name' })}
              {field('Mobile Number', 'phone', { maxLength: 20, keyboardType: 'phone-pad', autoComplete: 'tel' })}
              {field('Address', 'address', { maxLength: 300, placeholder: 'Flat, street, area and city' })}
              <View className="items-start -mt-2 mb-4">
                <ActionButton kind="plain" label={locating ? 'Finding your location…' : 'Use my location'} icon={Crosshair} busy={locating} onPress={() => { void fillAddress(); }} />
              </View>
              {field('Aadhaar Number (optional)', 'aadhaar', { maxLength: 14, keyboardType: 'number-pad', placeholder: profile?.aadhaarNumber ? `Saved: ends in ${profile.aadhaarNumber.slice(-4)}` : '12 digits' })}
              {field('PAN (optional)', 'pan', { maxLength: 10, autoCapitalize: 'characters', autoCorrect: false, placeholder: profile?.panNumber ? `Saved: ends in ${profile.panNumber.slice(-4)}` : 'ABCDE1234F' })}
              <ActionButton label={saving ? 'Saving…' : 'Save Details'} busy={saving} onPress={() => { void save(); }} />
            </View>

            <View className={CARD}>
              <Text accessibilityRole="header" className="text-base font-bold text-slate-900">Saved Addresses</Text>
              <Text className="text-xs text-slate-600 mt-1 mb-2">Choose one of them when you order or book a service. Up to {MOST_ADDRESSES}, here and on the website.</Text>
              {saved.list.map((one) => (
                <View key={one.id} className="py-2 border-t border-slate-100">
                  <View className="flex-row items-center flex-wrap gap-2">
                    <Text className="text-sm font-bold text-slate-900">{one.name}</Text>
                    {one.isDefault && <Badge label="Default" tone="blue" />}
                  </View>
                  <Text className="text-xs text-slate-600 mt-1">{one.address}</Text>
                </View>
              ))}
              <View className="items-start mt-2">
                <ActionButton kind="plain" label={saved.list.length ? 'Edit Addresses' : 'Add Address'} busy={saved.loading} onPress={() => setAddresses(saved.list.length ? 'manage' : 'add')} />
              </View>
            </View>

            <View className={CARD}>
              <Text accessibilityRole="header" className="text-base font-bold text-slate-900">Password and Account</Text>
              <Text className="text-xs text-slate-600 mt-1 mb-3">To change your password, we send a code to your email address.</Text>
              <View className="flex-row flex-wrap gap-2">
                <ActionButton kind="plain" label="Change Password" onPress={() => setForgotPasswordModalVisible(true)} />
                {!isStaff && <ActionButton kind="danger" label="Delete Account" onPress={() => setDeleteModalVisible(true)} />}
              </View>
            </View>

            <View className={`${CARD} flex-row items-start`}>
              <ShieldCheck size={20} color="#2563eb" style={{ marginRight: 12 }} />
              <Text className="flex-1 text-xs text-slate-600 leading-4">Only the last four characters of your Aadhaar and PAN are shown.</Text>
            </View>

            <View className="bg-white rounded-2xl px-4 border border-slate-200">
              {WEB_PAGES.map(([page, title], i) => (
                <TouchableOpacity
                  key={page} accessibilityRole="link" onPress={() => { Linking.openURL(webPage(page)).catch(() => showError('The page could not be opened', title)); }}
                  className={`min-h-[48px] justify-center ${i ? 'border-t border-slate-100' : ''}`}
                >
                  <Text className="text-sm font-semibold text-slate-800">{title}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      )}

      {/* Forgot Password Confirmation Modal */}
      <Modal
        visible={forgotPasswordModalVisible}
        transparent={true}
        animationType="fade"
        onRequestClose={() => setForgotPasswordModalVisible(false)}
      >
        <View className="flex-1 bg-black/50 justify-center items-center px-6">
          <View className="bg-white rounded-2xl p-6 w-full max-w-sm items-center shadow-2xl border border-blue-100">
            {/* Key Icon Circle */}
            <View className="w-16 h-16 rounded-full bg-blue-100 justify-center items-center mb-4">
              <KeyRound size={28} color="#2563eb" />
            </View>

            <Text className="text-base font-bold text-slate-900 mb-2 text-center">
              Change Password?
            </Text>

            <Text className="text-sm text-slate-500 text-center mb-6 leading-5">
              We will send a 5-digit verification code to <Text className="font-semibold text-slate-800">{profile?.email || 'your registered email'}</Text> to change your password.
            </Text>

            {/* Actions */}
            <View className="flex-row items-center w-full gap-3">
              <TouchableOpacity
                activeOpacity={0.7}
                disabled={resetPasswordLoading}
                onPress={() => setForgotPasswordModalVisible(false)}
                className="flex-1 py-4 rounded-xl bg-slate-100 items-center justify-center"
              >
                <Text className="text-slate-700 font-semibold text-base">
                  Cancel
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.8}
                disabled={resetPasswordLoading}
                onPress={confirmForgotPassword}
                className="flex-1 py-4 rounded-xl bg-primary items-center justify-center shadow-sm shadow-blue-300 flex-row"
              >
                {resetPasswordLoading ? (
                  <ActivityIndicator size="small" color="#ffffff" />
                ) : (
                  <Text className="text-white font-semibold text-base">
                    Send Code
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Delete Account Confirmation Modal */}
      <Modal
        visible={deleteModalVisible}
        transparent={true}
        animationType="fade"
        onRequestClose={() => setDeleteModalVisible(false)}
      >
        <View className="flex-1 bg-black/50 justify-center items-center px-6">
          <View className="bg-white rounded-2xl p-6 w-full max-w-sm items-center shadow-2xl border border-red-100">
            {/* Warning Icon Circle */}
            <View className="w-16 h-16 rounded-full bg-red-100 justify-center items-center mb-4">
              <Trash2 size={28} color="#ef4444" />
            </View>

            <Text className="text-base font-bold text-slate-900 mb-2 text-center">
              Delete Account?
            </Text>

            <Text className="text-sm text-slate-500 text-center mb-6 leading-5">
              This action is <Text className="font-bold text-red-600">permanent</Text>. All your account information, personal details, and documents will be deleted from our servers immediately.
            </Text>

            {/* Actions */}
            <View className="flex-row items-center w-full gap-3">
              <TouchableOpacity
                activeOpacity={0.7}
                disabled={deleting}
                onPress={() => setDeleteModalVisible(false)}
                className="flex-1 py-4 rounded-xl bg-slate-100 items-center justify-center"
              >
                <Text className="text-slate-700 font-semibold text-base">
                  Cancel
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.8}
                disabled={deleting}
                onPress={handleDeleteAccount}
                className="flex-1 py-4 rounded-xl bg-red-600 items-center justify-center shadow-sm shadow-red-300 flex-row"
              >
                {deleting ? (
                  <ActivityIndicator size="small" color="#ffffff" />
                ) : (
                  <Text className="text-white font-semibold text-base">
                    Delete Forever
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {addresses && <AddressSheet mode={addresses} draft={{ address: form.address, place: null }} onClose={() => setAddresses(null)} />}
    </SafeAreaView>
    </View>
  );
}

import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Send, X } from 'lucide-react-native';
import { followRide, isLive } from '../../services/live';
import { apiClient } from '../../api/apiClient';
import { useToast } from '../../context/ToastContext';
import { errorOf } from '../../services/orders';

interface Message { id: string; senderRole: 'PASSENGER' | 'DRIVER'; text: string; createdAt: string }

/** Messages between the passenger and the driver of one ride */
export function RideChat({ rideId, me, other, onClose }: { rideId: string; me: Message['senderRole']; other: string; onClose: () => void }) {
  const { showError } = useToast();
  const list = useRef<ScrollView>(null);
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const path = `/transport/bookings/${rideId}/messages`;
  const add = (message: Message) => setMessages((all) => (all?.some(({ id }) => id === message.id) ? all : [...(all ?? []), message]));

  useEffect(() => {
    let here = true;
    const load = () => apiClient.get(path)
      .then(({ data }) => { if (here) setMessages(data.messages); })
      .catch(() => {});
    void load();
    const stop = followRide(rideId, (event) => {
      if (event.type === 'message') add(event.message);
      else if (event.type === 'again') void load();
    });
    const timer = setInterval(() => { if (!isLive(rideId)) void load(); }, 4000);
    return () => { here = false; stop(); clearInterval(timer); };
  }, [path, rideId]);

  const send = async () => {
    const words = text.trim();
    if (!words || sending) return;
    setSending(true);
    try {
      const { data } = await apiClient.post(path, { text: words, senderRole: me });
      setText('');
      add(data.message);
    } catch (err) {
      showError(errorOf(err));
    }
    setSending(false);
  };

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <SafeAreaView className="flex-1 bg-white">
        <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
          <View className="flex-row items-center px-4 py-2 border-b border-slate-100">
            <Text className="flex-1 text-base font-extrabold text-slate-900">{other}</Text>
            <TouchableOpacity accessibilityLabel="Close chat" onPress={onClose} className="p-3 -mr-3"><X size={20} color="#64748b" /></TouchableOpacity>
          </View>
          <ScrollView ref={list} className="flex-1" contentContainerStyle={{ padding: 16 }} keyboardShouldPersistTaps="handled" onContentSizeChange={() => list.current?.scrollToEnd({ animated: false })}>
            {!messages && <ActivityIndicator color="#2563eb" />}
            {messages?.length === 0 && <Text className="text-center text-xs text-slate-600 pt-10">No messages yet. Say where you are waiting.</Text>}
            {messages?.map((message) => {
              const mine = message.senderRole === me;
              return (
                <View key={message.id} className={`max-w-[80%] rounded-2xl px-4 py-2 mb-2 ${mine ? 'self-end bg-blue-600' : 'self-start bg-slate-100'}`}>
                  <Text className={`text-sm ${mine ? 'text-white' : 'text-slate-900'}`}>{message.text}</Text>
                  <Text className={`text-xs mt-1 ${mine ? 'text-blue-100' : 'text-slate-600'}`}>
                    {new Date(message.createdAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}
                  </Text>
                </View>
              );
            })}
          </ScrollView>
          <View className="flex-row items-center gap-2 p-3 border-t border-slate-100">
            <TextInput
              accessibilityLabel="Message" value={text} onChangeText={setText} maxLength={500} placeholder="Write a message" placeholderTextColor="#64748b"
              returnKeyType="send" onSubmitEditing={() => { void send(); }} blurOnSubmit={false}
              className="flex-1 min-w-0 bg-white border border-slate-300 rounded-xl px-3 min-h-[44px] text-sm text-slate-900"
            />
            <TouchableOpacity
              accessibilityRole="button" accessibilityLabel="Send" disabled={sending || !text.trim()} onPress={() => { void send(); }}
              className={`w-12 h-11 rounded-xl bg-blue-600 items-center justify-center ${sending || !text.trim() ? 'opacity-50' : ''}`}
            >
              {sending ? <ActivityIndicator size="small" color="#ffffff" /> : <Send size={18} color="#ffffff" />}
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

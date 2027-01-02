import React, { useCallback, useEffect, useState, useRef } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  Animated,
  StyleSheet,
  Platform,
  AppState,
} from 'react-native';
import { usePathname, useRouter } from 'expo-router';
import { Bell, X } from 'lucide-react-native';
import * as Haptics from 'expo-haptics';
import { apiClient } from '../api/apiClient';
import { useApp } from '../context/AppContext';
import { isStatusNews, screenOf } from '../services/notificationRoute';

interface LiveNotification {
  id: string;
  title: string;
  message: string;
  type?: string;
  route?: string;
  userId?: string | null;
  createdAt: string;
}

/** Shows news about the user's own orders, rides and bookings, while the app is open. A push does it when the app is closed. */
export const LiveNotificationBanner: React.FC = () => {
  const router = useRouter();
  const { userData, userToken, refreshNotificationCount } = useApp();
  const [activeNotif, setActiveNotif] = useState<LiveNotification | null>(null);
  const [slideAnim] = useState(() => new Animated.Value(-140));
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const path = usePathname();
  const here = useRef(path);
  useEffect(() => { here.current = path; }, [path]);
  const userId = userToken ? userData?.id : null;

  const dismissBanner = useCallback(() => {
    clearTimeout(hideTimer.current);
    Animated.timing(slideAnim, { toValue: -140, duration: 250, useNativeDriver: true }).start(() => setActiveNotif(null));
  }, [slideAnim]);

  useEffect(() => {
    if (!userId) return;
    let open = true;
    let since: number | null = null; // the newest one seen; only later ones are news

    const check = async () => {
      if (AppState.currentState !== 'active') return;
      try {
        const { data } = await apiClient.get('/notifications');
        const all: LiveNotification[] = data?.notifications ?? [];
        if (!open) return;
        const before = since;
        since = Math.max(before ?? 0, ...all.map((n) => Date.parse(n.createdAt)));
        if (before === null) return;
        const news = all.filter((n) => Date.parse(n.createdAt) > before);
        if (news.length) void refreshNotificationCount();
        const newest = news.find(isStatusNews);
        // The ride screens say it themselves.
        if (!newest || (newest.type === 'transport' && screenOf(newest) === here.current)) return;
        setActiveNotif(newest);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        Animated.spring(slideAnim, { toValue: 0, useNativeDriver: true, tension: 80, friction: 10 }).start();
        clearTimeout(hideTimer.current);
        hideTimer.current = setTimeout(dismissBanner, 6000);
      } catch { /* the next look comes soon */ }
    };

    void check();
    const interval = setInterval(check, 8000);
    return () => {
      open = false;
      clearInterval(interval);
      dismissBanner();
    };
  }, [userId, slideAnim, dismissBanner, refreshNotificationCount]);

  const handlePress = () => {
    if (!activeNotif) return;
    dismissBanner();
    router.push(screenOf(activeNotif) as any);
  };

  if (!activeNotif) return null;

  return (
    <Animated.View
      style={[
        styles.bannerContainer,
        {
          transform: [{ translateY: slideAnim }],
        },
      ]}
    >
      <TouchableOpacity
        activeOpacity={0.9}
        onPress={handlePress}
        style={styles.bannerCard}
      >
        <View style={styles.iconCircle}>
          <Bell size={18} color="#ffffff" />
        </View>

        <View style={{ flex: 1, marginLeft: 12 }}>
          <View style={styles.metaRow}>
            <Text style={styles.appTitle}>CityLinks • Just now</Text>
          </View>
          <Text style={styles.bannerTitle} numberOfLines={1}>
            {activeNotif.title}
          </Text>
          <Text style={styles.bannerMessage} numberOfLines={2}>
            {activeNotif.message}
          </Text>
        </View>

        <TouchableOpacity
          activeOpacity={0.7}
          onPress={dismissBanner}
          style={styles.closeBtn}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
        >
          <X size={16} color="#64748b" />
        </TouchableOpacity>
      </TouchableOpacity>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  bannerContainer: {
    position: 'absolute',
    top: Platform.OS === 'ios' ? 48 : 28,
    left: 12,
    right: 12,
    zIndex: 99999,
    elevation: 999,
  },
  bannerCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.15,
    shadowRadius: 16,
    elevation: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  iconCircle: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#2563eb',
    alignItems: 'center',
    justifyContent: 'center',
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 2,
  },
  appTitle: {
    fontSize: 10.5,
    fontWeight: '800',
    color: '#2563eb',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  bannerTitle: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#0f172a',
  },
  bannerMessage: {
    fontSize: 12,
    fontWeight: '500',
    color: '#475569',
    marginTop: 2,
    lineHeight: 16,
  },
  closeBtn: {
    padding: 6,
    marginLeft: 6,
  },
});
export default LiveNotificationBanner;

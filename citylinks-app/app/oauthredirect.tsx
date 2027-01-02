import React, { useEffect, useRef } from 'react';
import { View, Text, StyleSheet, Image, Animated, Easing } from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as WebBrowser from 'expo-web-browser';
import { registerForPushNotificationsAsync } from '../services/pushNotifications';
import { tryAutoDetectAndSaveAddress } from '../services/googleAuth';
import { getParticularLoggedPage } from '../utils/authRedirect';
import { useApp } from '../context/AppContext';

export default function OAuthRedirectScreen() {
  const router = useRouter();
  const { refreshAuth } = useApp();
  const params = useLocalSearchParams();
  const hasHandled = useRef(false);
  const scaleAnim = useRef(new Animated.Value(0.85)).current;
  const opacityAnim = useRef(new Animated.Value(0)).current;
  const pulseAnim = useRef(new Animated.Value(1)).current;
  const lineAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.timing(opacityAnim, {
        toValue: 1,
        duration: 400,
        useNativeDriver: true,
      }),
      Animated.spring(scaleAnim, {
        toValue: 1,
        friction: 6,
        tension: 45,
        useNativeDriver: true,
      }),
    ]).start();

    Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 1.06,
          duration: 900,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 900,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ])
    ).start();

    Animated.loop(
      Animated.sequence([
        Animated.timing(lineAnim, {
          toValue: 1,
          duration: 1200,
          easing: Easing.inOut(Easing.cubic),
          useNativeDriver: false,
        }),
        Animated.timing(lineAnim, {
          toValue: 0,
          duration: 0,
          useNativeDriver: false,
        }),
      ])
    ).start();
  }, []);

  useEffect(() => {
    // Dismiss any active WebBrowser auth modal
    try {
      WebBrowser.dismissAuthSession();
    } catch {}

    if (hasHandled.current) return;
    hasHandled.current = true;

    async function processAuthRedirect() {
      try {
        const error = params.error as string | undefined;
        if (error) {
          console.warn('[OAuthRedirect] OAuth error param:', error);
          router.replace('/auth');
          return;
        }

        const token = params.token as string | undefined;
        const userRaw = params.user as string | undefined;
        const isProfileComplete = params.isProfileComplete === 'true';
        const redirect = params.redirect as string | undefined;

        if (token && userRaw) {
          let user: any;
          try {
            user = typeof userRaw === 'string' ? JSON.parse(decodeURIComponent(userRaw)) : userRaw;
          } catch {
            user = userRaw;
          }

          // Persist credentials
          await AsyncStorage.setItem('user_token', token);
          await AsyncStorage.setItem('user_data', JSON.stringify(user));
          await refreshAuth();

          // Background tasks
          registerForPushNotificationsAsync().catch(() => {});
          if (!user.address) {
            tryAutoDetectAndSaveAddress(token).catch(() => {});
          }

          // Decide target route
          const isCustomerWithoutPhone =
            !isProfileComplete &&
            (!user.phone || !user.phone.trim()) &&
            user.role === 'CUSTOMER';

          if (isCustomerWithoutPhone) {
            router.replace({
              pathname: '/complete-profile',
              params: {
                email: user.email || '',
                fullName: user.fullName || '',
                redirect: redirect || '',
              },
            });
            return;
          }

          const targetRoute = getParticularLoggedPage(user, redirect);
          router.replace(targetRoute as any);
          return;
        }

        // If no token in params, check if user is already logged in
        const existingToken = await AsyncStorage.getItem('user_token');
        const existingUserStr = await AsyncStorage.getItem('user_data');
        if (existingToken && existingUserStr) {
          try {
            const parsedUser = JSON.parse(existingUserStr);
            const targetRoute = getParticularLoggedPage(parsedUser, redirect);
            router.replace(targetRoute as any);
            return;
          } catch {}
        }

        // Fallback: Return to home
        router.replace('/');
      } catch (err) {
        console.error('[OAuthRedirect] Error processing redirect:', err);
        router.replace('/auth');
      }
    }

    processAuthRedirect();
  }, [params, router]);

  const lineWidth = lineAnim.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: ['10%', '75%', '100%'],
  });

  return (
    <View style={styles.container}>
      <Animated.View
        style={[
          styles.centerContent,
          {
            opacity: opacityAnim,
            transform: [{ scale: Animated.multiply(scaleAnim, pulseAnim) }],
          },
        ]}
      >
        <Image
          source={require('../assets/images/logo-mark.png')}
          style={styles.logo}
          resizeMode="contain"
        />
        <Text style={styles.brandTitle}>
          City<Text style={styles.brandAccent}>Links</Text>
        </Text>
        <Text style={styles.subtitle}>Completing Google Sign-In...</Text>
      </Animated.View>

      <View style={styles.loaderTrack}>
        <Animated.View style={[styles.loaderFill, { width: lineWidth }]} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#ffffff',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  centerContent: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  logo: {
    width: 110,
    height: 110,
    marginBottom: 12,
  },
  brandTitle: {
    fontSize: 24,
    fontWeight: '800',
    color: '#0f172a',
    letterSpacing: -0.5,
    marginBottom: 8,
  },
  brandAccent: {
    color: '#2563eb',
  },
  subtitle: {
    fontSize: 14,
    color: '#64748b',
    fontWeight: '500',
    textAlign: 'center',
  },
  loaderTrack: {
    position: 'absolute',
    bottom: 84,
    width: 192,
    height: 5,
    backgroundColor: '#f1f5f9',
    borderRadius: 999,
    overflow: 'hidden',
  },
  loaderFill: {
    height: '100%',
    backgroundColor: '#2563eb',
    borderRadius: 999,
  },
});

import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import { apiClient } from '../api/apiClient';
import { registerForPushNotificationsAsync } from './pushNotifications';
import { getParticularLoggedPage } from '../utils/authRedirect';

// Safely obtain GoogleSignin if available in the current native binary
let GoogleSignin: any = null;
let statusCodes: any = {};
try {
  const gModule = require('@react-native-google-signin/google-signin');
  GoogleSignin = gModule.GoogleSignin;
  statusCodes = gModule.statusCodes;
} catch (e) {
  // Not registered in this build
}

const GOOGLE_WEB_CLIENT_ID =
  '135616861808-sp3ljmk453u9pmhcf54muasgtm286vpb.apps.googleusercontent.com';

// Configure once on load
try {
  if (GoogleSignin && typeof GoogleSignin.configure === 'function') {
    GoogleSignin.configure({
      webClientId: GOOGLE_WEB_CLIENT_ID,
      scopes: ['profile', 'email'],
      offlineAccess: false,
      forceCodeForRefreshToken: false,
    });
  }
} catch (e) {
  console.warn('[GoogleAuth] GoogleSignin configure error:', e);
}

export interface GoogleAuthResult {
  success: boolean;
  user?: any;
  token?: string;
  targetRoute?: string;
  isProfileComplete?: boolean;
  error?: string;
}

/**
 * Automatically detects the user's location & address from GPS and syncs it with profile.
 */
export async function tryAutoDetectAndSaveAddress(token: string): Promise<string | null> {
  try {
    const { status } = await Location.requestForegroundPermissionsAsync();
    if (status !== 'granted') return null;

    let position = await Location.getLastKnownPositionAsync();
    if (!position) {
      position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
    }

    if (position?.coords) {
      const [geo] = await Location.reverseGeocodeAsync({
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
      });

      if (geo) {
        const parts = [
          geo.name || geo.streetNumber,
          geo.street,
          geo.district || geo.subregion,
          geo.city,
          geo.region || 'Karnataka',
          geo.postalCode,
        ].filter(Boolean);

        const fullAddress = parts.join(', ');
        if (fullAddress) {
          apiClient
            .put(
              '/auth/profile',
              { address: fullAddress },
              { headers: { Authorization: `Bearer ${token}` } }
            )
            .then((res) => {
              if (res.data?.user) {
                AsyncStorage.setItem('user_data', JSON.stringify(res.data.user)).catch(() => {});
              }
            })
            .catch(() => {});

          return fullAddress;
        }
      }
    }
  } catch (locErr) {
    console.warn('[GoogleAuth] Auto-address detection error:', locErr);
  }
  return null;
}

/**
 * Native Google Play Services Sign-In implementation matching the reference pattern.
 */
export async function startGoogleOAuthFlow(
  redirectParam?: string | string[] | null
): Promise<GoogleAuthResult> {
  try {
    if (!GoogleSignin || typeof GoogleSignin.signIn !== 'function') {
      return {
        success: false,
        error: 'Google Sign-In module is not loaded in this build.',
      };
    }

    if (Platform.OS === 'android') {
      await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
    }

    // Clear any previously cached session so user always gets the native account chooser
    try {
      await GoogleSignin.signOut();
    } catch (signOutErr) {}

    const response = await GoogleSignin.signIn();
    console.log('[GoogleAuth] Sign-in response received');

    // Handle v12 and v13+ response shapes
    let resUser = (response as any)?.data?.user || (response as any)?.user;
    let resIdToken = (response as any)?.data?.idToken || (response as any)?.idToken;

    // Fallback: check getTokens if idToken is absent in the response object
    if (!resIdToken && typeof GoogleSignin.getTokens === 'function') {
      try {
        const tokens = await GoogleSignin.getTokens();
        resIdToken = tokens?.idToken;
      } catch (tErr) {}
    }

    // Fallback: check getCurrentUser if user object is absent
    if (!resUser && typeof GoogleSignin.getCurrentUser === 'function') {
      try {
        const currentUser = await GoogleSignin.getCurrentUser();
        resUser = (currentUser as any)?.data?.user || (currentUser as any)?.user;
        if (!resIdToken) {
          resIdToken = (currentUser as any)?.data?.idToken || (currentUser as any)?.idToken;
        }
      } catch (uErr) {}
    }

    const email = resUser?.email || (response as any)?.email;
    const name = resUser?.name || resUser?.givenName || (response as any)?.name;
    const photo = resUser?.photo || (response as any)?.photo;

    if (!email && !resIdToken) {
      return {
        success: false,
        error: 'No Google account was selected.',
      };
    }

    // Authenticate with CityLinks backend
    const backendRes = await apiClient.post('/auth/google', {
      idToken: resIdToken,
      user: {
        email,
        name,
        photo,
      },
    });

    const data = backendRes.data;
    if (!data?.token || !data?.user) {
      throw new Error(data?.error || 'Authentication failed on server');
    }

    const { token, user, isProfileComplete } = data;

    // Persist credentials
    await AsyncStorage.setItem('user_token', token);
    await AsyncStorage.setItem('user_data', JSON.stringify(user));

    registerForPushNotificationsAsync().catch(() => {});

    if (!user.address) {
      tryAutoDetectAndSaveAddress(token).catch(() => {});
    }

    const targetRoute = getParticularLoggedPage(user, redirectParam);

    return {
      success: true,
      user,
      token,
      targetRoute,
      isProfileComplete: Boolean(isProfileComplete),
    };
  } catch (error: any) {
    if (
      error.code === statusCodes?.SIGN_IN_CANCELLED ||
      error.code === '12501' ||
      error.message?.includes('12501') ||
      error.message?.includes('cancelled')
    ) {
      return { success: false, error: 'Sign-in was cancelled' };
    } else if (error.code === statusCodes?.IN_PROGRESS) {
      return { success: false, error: 'Google Sign-In is already in progress' };
    } else if (error.code === statusCodes?.PLAY_SERVICES_NOT_AVAILABLE) {
      return { success: false, error: 'Google Play Services are not available on this device' };
    }

    console.error('Google Sign-In Error:', error);
    return {
      success: false,
      error: error.message || 'Unable to sign in with Google',
    };
  }
}

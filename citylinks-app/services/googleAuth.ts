import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import * as WebBrowser from 'expo-web-browser';
import * as Linking from 'expo-linking';
import { apiClient, getLocalApiUrl } from '../api/apiClient';
import { registerForPushNotificationsAsync } from './pushNotifications';
import { getParticularLoggedPage } from '../utils/authRedirect';

WebBrowser.maybeCompleteAuthSession();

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
 * Initiates Google Sign-In using the in-app WebBrowser OAuth session.
 */
export async function startGoogleOAuthFlow(
  redirectParam?: string | string[] | null
): Promise<GoogleAuthResult> {
  return await startWebBrowserOAuthFallback(redirectParam);
}

/**
 * In-app WebBrowser OAuth fallback (works without Android SHA-1 / in Expo Go)
 */
async function startWebBrowserOAuthFallback(
  redirectParam?: string | string[] | null
): Promise<GoogleAuthResult> {
  let linkSubscription: any = null;
  try {
    const clientRedirectUri = Linking.createURL('oauthredirect');
    const baseUrl = apiClient.defaults.baseURL || getLocalApiUrl();
    const startUrl = `${baseUrl}/auth/google/start?redirect_uri=${encodeURIComponent(clientRedirectUri)}`;

    const authPromise = new Promise<string>((resolve) => {
      linkSubscription = Linking.addEventListener('url', (event) => {
        if (event.url && (event.url.includes('token=') || event.url.includes('error='))) {
          try {
            WebBrowser.dismissAuthSession();
          } catch {}
          resolve(event.url);
        }
      });

      WebBrowser.openAuthSessionAsync(startUrl, clientRedirectUri)
        .then((result) => {
          if (result.type === 'success' && result.url) {
            resolve(result.url);
          } else if (result.type === 'cancel' || result.type === 'dismiss') {
            resolve('CANCELLED');
          }
        })
        .catch(() => {});
    });

    const returnedUrl = await authPromise;
    if (linkSubscription && typeof linkSubscription.remove === 'function') {
      linkSubscription.remove();
    }

    if (returnedUrl === 'CANCELLED') {
      return { success: false, error: 'Google sign-in was cancelled' };
    }

    if (returnedUrl && returnedUrl.includes('token=')) {
      const parsed = Linking.parse(returnedUrl);
      const query = parsed.queryParams || {};
      if (query.error) {
        return { success: false, error: String(query.error) };
      }

      const token = query.token as string;
      const userRaw = query.user as string;
      const isProfileComplete = query.isProfileComplete === 'true';

      if (token && userRaw) {
        let user: any;
        try {
          user = typeof userRaw === 'string' ? JSON.parse(decodeURIComponent(userRaw)) : userRaw;
        } catch {
          user = userRaw;
        }

        await AsyncStorage.setItem('user_token', token);
        await AsyncStorage.setItem('user_data', JSON.stringify(user));
        registerForPushNotificationsAsync().catch(() => {});
        if (!user.address) {
          tryAutoDetectAndSaveAddress(token).catch(() => {});
        }

        return {
          success: true,
          user,
          token,
          targetRoute: getParticularLoggedPage(user, redirectParam),
          isProfileComplete,
        };
      }
    }

    return { success: false, error: 'Google authentication was not completed' };
  } catch (err: any) {
    if (linkSubscription && typeof linkSubscription.remove === 'function') {
      linkSubscription.remove();
    }
    return {
      success: false,
      error: err.message || 'Unable to sign in with Google',
    };
  }
}

import axios from 'axios';
import AsyncStorage from '@react-native-async-storage/async-storage';

// ==============================================================================
// CITYLINKS API URL CONFIGURATION
// Controlled by your .env file:
// - When EXPO_PUBLIC_API_URL is active in .env -> Uses Live Production (https://connect.linkbek.com/api)
// - When EXPO_PUBLIC_API_URL is commented (#) in .env -> Automatically runs on Localhost
// ==============================================================================
import Constants from 'expo-constants';
import { Platform } from 'react-native';

export const PROD_API_URL = 'https://connect.linkbek.com/api';

// Dynamically detect the local machine's IP address from Expo/Metro:
export const getLocalApiUrl = () => {
  if (Platform.OS === 'web') return 'http://localhost:5001/api';
  const metroHost = Constants.expoConfig?.hostUri?.split(':')[0];
  if (metroHost) return `http://${metroHost}:5001/api`;
  if (Platform.OS === 'android') return 'http://10.0.2.2:5001/api';
  return 'http://192.168.31.20:5001/api';
};

export const LOCAL_FALLBACK_URL = getLocalApiUrl();

// Automatically resolve base URL:
// In standalone/production APK builds (no Metro server attached or !__DEV__), ALWAYS default to PROD_API_URL (https://connect.linkbek.com/api).
export const getInitialApiUrl = (): string => {
  if (process.env.EXPO_PUBLIC_API_URL) {
    return process.env.EXPO_PUBLIC_API_URL;
  }
  // Standalone APK / production release has no Metro hostUri
  if (!__DEV__ || !Constants.expoConfig?.hostUri) {
    return PROD_API_URL;
  }
  return LOCAL_FALLBACK_URL;
};

const INITIAL_BASE_URL = getInitialApiUrl();

export const apiClient = axios.create({
  baseURL: INITIAL_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Automatically attach stored JWT token to all requests if present
apiClient.interceptors.request.use(async (config) => {
  try {
    const token = await AsyncStorage.getItem('user_token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
  } catch (error) {
    console.error('Failed to get token from storage:', error);
  }
  return config;
});

let sessionEnded: (() => void) | null = null;

/** Called when the server no longer accepts the stored sign-in (expired, or the password was changed). */
export const onSessionEnded = (callback: () => void) => {
  sessionEnded = callback;
  return () => {
    sessionEnded = null;
  };
};

apiClient.interceptors.response.use(undefined, async (error) => {
  const refused = error?.response?.status === 403 && /invalid token/i.test(error.response.data?.error || '');
  // A late answer for an older sign-in must not end the new one.
  const sent = String(error?.config?.headers?.Authorization || '').replace('Bearer ', '');
  if (refused && sent && sent === (await AsyncStorage.getItem('user_token').catch(() => null))) sessionEnded?.();
  return Promise.reject(error);
});




import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  Linking,
  StyleSheet,
  Dimensions,
  Alert,
  Modal,
  Platform,
  Animated,
  PanResponder,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import * as Location from 'expo-location';
import {
  Menu,
  User,
  MapPin,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  Home,
  Search,
  Car,
  X,
  Crosshair,
  Check,
  Clock,
  Navigation,
  ShieldCheck,
  Phone,
  RotateCcw,
  RefreshCw,
  AlertCircle,
  MessageCircle,
} from 'lucide-react-native';
import { useToast } from '../context/ToastContext';
import { useApp } from '../context/AppContext';
import { calculateDistanceInMeters } from '../utils/distance';
import { apiClient } from '../api/apiClient';
import { queryCache } from '../utils/queryCache';

// Modular Components
import { RealLocationMap, LiveVehicleItem } from '../components/transport/RealLocationMap';
import { PickupDropCard } from '../components/transport/PickupDropCard';
import { SavedPlaces } from '../components/transport/SavedPlaces';
import { RideChat } from '../components/transport/RideChat';
import { DriverDistance } from '../components/transport/DriverDistance';
import { followRide, isLive, useDriverPlace } from '../services/live';
import { SHARED_STATES } from '../services/shareLocation';
import { PausedNotice } from '../components/PausedNotice';
import { ActionButton, AskSheet, ProgressLine, Question, RateOrder, Sheet } from '../components/orders/OrderParts';
import { currentPosition } from '../services/location';
import { useFeature } from '../services/features';
import { call, errorOf } from '../services/orders';
import { SavedAddress } from '../services/addresses';
import { RIDE_STEPS, useMayCancel } from '../services/rides';
import {
  RideOptionsSheet,
  RouteOption,
  NearbyDriverItem,
} from '../components/transport/RideOptionsSheet';
import { BOTTOM } from '../utils/insets';
import { DriverStatusSheet, RideBookingStatus } from '../components/transport/DriverStatusSheet';
import { OngoingRideSheet } from '../components/transport/OngoingRideSheet';

const { width: SCREEN_WIDTH, height: SCREEN_HEIGHT } = Dimensions.get('window');

// Local High-Resolution Generated Vehicle & Driver Assets
const RIDE_ASSETS = {
  normal: require('../assets/images/rides/ride_normal.jpg'),
  go: require('../assets/images/rides/ride_mini.jpg'),
  xl: require('../assets/images/rides/ride_xl.jpg'),
  auto: require('../assets/images/rides/ride_auto.jpg'),
  bike: require('../assets/images/rides/ride_bike.jpg'),
  driver: require('../assets/images/rides/ride_driver.jpg'),
};

type RideStep = 'HOME' | 'DRIVER_ACCEPTED' | 'ONGOING_RIDE';

interface Coords {
  latitude: number;
  longitude: number;
}

// Where the map and the drivers show before the pickup is known: Haveri Town Center
const DEFAULT_COORDS: Coords = {
  latitude: 14.7968,
  longitude: 75.401,
};

// Popular Karnataka cities for the city selector modal
const POPULAR_CITIES = [
  { name: 'Haveri', state: 'Karnataka', isHub: true },
  { name: 'Hubballi-Dharwad', state: 'Karnataka' },
  { name: 'Bengaluru', state: 'Karnataka' },
  { name: 'Belagavi', state: 'Karnataka' },
  { name: 'Davanagere', state: 'Karnataka' },
  { name: 'Mysore', state: 'Karnataka' },
  { name: 'Mangaluru', state: 'Karnataka' },
  { name: 'Shivamogga', state: 'Karnataka' },
  { name: 'Kalaburagi', state: 'Karnataka' },
];

const NOT_FOUND = 'This address was not found. Check the spelling, or press the place on the map under “Save a place”.';

const pointOf = (latitude?: number | null, longitude?: number | null): Coords | null =>
  latitude != null && longitude != null ? { latitude, longitude } : null;

export default function BookTransportScreen() {
  const { showSuccess, showError } = useToast();
  const { userToken, userData } = useApp();

  // Ride Booking Step State Machine
  const [currentStep, setCurrentStep] = useState<RideStep>('HOME');
  const [bottomNavTab, setBottomNavTab] = useState<'home' | 'search' | 'rides'>('home');

  // Sheet expansion state: opens only when user clicks "Choose a Ride"
  const [isRideSheetOpen, setIsRideSheetOpen] = useState<boolean>(false);

  // 3. CHOOSE A DRIVER BOTTOM SHEET PULL-UP & PULL-DOWN HEIGHTS
  // Resting: 44% of SCREEN_HEIGHT - leaves destination section & map route completely visible
  // Expanded: 58% of SCREEN_HEIGHT - stops below destination section, NEVER covering it!
  // Peek: 18% of SCREEN_HEIGHT - shows just the handle/title bar to reveal full map
  const CHOOSE_DRIVER_RESTING_HEIGHT = Math.round(SCREEN_HEIGHT * 0.44);
  const CHOOSE_DRIVER_EXPANDED_HEIGHT = Math.round(SCREEN_HEIGHT * 0.58);
  const CHOOSE_DRIVER_PEEK_HEIGHT = Math.round(SCREEN_HEIGHT * 0.18);

  const chooseDriverAnimatedHeight = useRef(new Animated.Value(CHOOSE_DRIVER_RESTING_HEIGHT)).current;
  const chooseDriverStageRef = useRef<'resting' | 'expanded' | 'peek'>('resting');
  const [chooseDriverStage, setChooseDriverStage] = useState<'resting' | 'expanded' | 'peek'>('resting');

  const snapChooseDriverTo = useCallback((stage: 'resting' | 'expanded' | 'peek') => {
    chooseDriverStageRef.current = stage;
    setChooseDriverStage(stage);
    let toVal = CHOOSE_DRIVER_RESTING_HEIGHT;
    if (stage === 'expanded') toVal = CHOOSE_DRIVER_EXPANDED_HEIGHT;
    if (stage === 'peek') toVal = CHOOSE_DRIVER_PEEK_HEIGHT;

    Animated.spring(chooseDriverAnimatedHeight, {
      toValue: toVal,
      useNativeDriver: false,
      friction: 8,
      tension: 40,
    }).start();
  }, [chooseDriverAnimatedHeight]);

  const chooseDriverPanResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, gesture) => Math.abs(gesture.dy) > 5,
      onPanResponderMove: (_, gesture) => {
        let startH = CHOOSE_DRIVER_RESTING_HEIGHT;
        if (chooseDriverStageRef.current === 'expanded') startH = CHOOSE_DRIVER_EXPANDED_HEIGHT;
        if (chooseDriverStageRef.current === 'peek') startH = CHOOSE_DRIVER_PEEK_HEIGHT;

        const newH = startH - gesture.dy;
        if (newH >= CHOOSE_DRIVER_PEEK_HEIGHT - 10 && newH <= CHOOSE_DRIVER_EXPANDED_HEIGHT + 15) {
          chooseDriverAnimatedHeight.setValue(newH);
        }
      },
      onPanResponderRelease: (_, gesture) => {
        if (gesture.dy < -20 || gesture.vy < -0.4) {
          if (chooseDriverStageRef.current === 'peek') {
            snapChooseDriverTo('resting');
          } else {
            snapChooseDriverTo('expanded');
          }
        } else if (gesture.dy > 20 || gesture.vy > 0.4) {
          if (chooseDriverStageRef.current === 'expanded') {
            snapChooseDriverTo('resting');
          } else {
            snapChooseDriverTo('peek');
          }
        } else if (Math.abs(gesture.dy) < 8) {
          if (chooseDriverStageRef.current === 'resting') {
            snapChooseDriverTo('expanded');
          } else if (chooseDriverStageRef.current === 'expanded') {
            snapChooseDriverTo('resting');
          } else {
            snapChooseDriverTo('resting');
          }
        } else {
          snapChooseDriverTo(chooseDriverStageRef.current);
        }
      },
    })
  ).current;

  const handleToggleViewMap = useCallback(() => {
    if (chooseDriverStageRef.current === 'peek') {
      snapChooseDriverTo('resting');
    } else {
      snapChooseDriverTo('peek');
    }
  }, [snapChooseDriverTo]);

  // Location State (auto-filled from device GPS / profile)
  const [cityName, setCityName] = useState<string>('Detecting...');
  const [pickupAddress, setPickupAddress] = useState<string>('');
  const [destinationAddress, setDestinationAddress] = useState<string>('');
  const [pickupCoords, setPickupCoords] = useState<Coords | null>(null);
  const [destinationCoords, setDestinationCoords] = useState<Coords | null>(null);
  const [isLocating, setIsLocating] = useState<boolean>(false);

  // Real-time Database Vehicles on Map
  const [liveVehicles, setLiveVehicles] = useState<LiveVehicleItem[]>([]);

  // Dynamic Route & Fare Calculation State
  const [distanceKm, setDistanceKm] = useState<number>(3.5);
  const [availableRoutes, setAvailableRoutes] = useState<RouteOption[]>([]);
  const [selectedRouteId, setSelectedRouteId] = useState<string>('fastest');
  const [activeBooking, setActiveBooking] = useState<any>(null);
  const [selectedDriver, setSelectedDriver] = useState<NearbyDriverItem | null>(null);
  const [bookingStatus, setBookingStatus] = useState<RideBookingStatus>('IDLE');
  const [isRequestingRide, setIsRequestingRide] = useState<boolean>(false);
  const canCancel = useMayCancel(activeBooking && { ...activeBooking, status: bookingStatus });
  const bookingOpen = useFeature('transport_booking');
  const [question, setQuestion] = useState<Question | null>(null);
  const [chatWith, setChatWith] = useState<{ id: string; name: string } | null>(null);
  const [finished, setFinished] = useState<any>(null);
  const [rating, setRating] = useState<string | null>(null);
  // The address was typed after its point was found.
  const typed = useRef({ pickup: false, drop: false });
  const [isOtpVerified, setIsOtpVerified] = useState<boolean>(false);
  const [isDestinationReached, setIsDestinationReached] = useState<boolean>(false);
  const [isCompletingRide, setIsCompletingRide] = useState<boolean>(false);

  const [cityModalVisible, setCityModalVisible] = useState<boolean>(false);
  const [citySearchQuery, setCitySearchQuery] = useState<string>('');

  // Passenger My Rides & Trip History
  const [passengerRides, setPassengerRides] = useState<any[]>([]);
  const [passengerActiveRides, setPassengerActiveRides] = useState<any[]>([]);
  const [passengerHistoryRides, setPassengerHistoryRides] = useState<any[]>([]);
  const [loadingMyRides, setLoadingMyRides] = useState<boolean>(false);
  const [ridesSheetSubTab, setRidesSheetSubTab] = useState<'ongoing' | 'history'>('ongoing');

  // Fetch passenger's active & past rides from server with caching
  const fetchMyRides = useCallback(async (forceParam?: boolean | any) => {
    if (!userToken) return;
    const force = typeof forceParam === 'boolean' ? forceParam : false;
    const cacheKey = `passenger-my-rides-${userData?.id}`;
    if (!force) {
      const cached = queryCache.get<any>(cacheKey);
      if (cached && cached.success) {
        setPassengerRides(cached.rides || []);
        setPassengerActiveRides(cached.activeRides || []);
        setPassengerHistoryRides(cached.historyRides || []);
      }
    }
    try {
      if (passengerRides.length === 0 && !queryCache.get(cacheKey)) {
        setLoadingMyRides(true);
      }
      const res = await queryCache.fetchWithDeduplication(cacheKey, () =>
        apiClient.get('/transport/my-rides')
      );
      if (res.data?.success) {
        queryCache.set(cacheKey, res.data, 15_000, true);
        setPassengerRides(res.data.rides || []);
        setPassengerActiveRides(res.data.activeRides || []);
        setPassengerHistoryRides(res.data.historyRides || []);

        // Auto-sync active booking from server
        if (res.data.activeRides && res.data.activeRides.length > 0) {
          const matched = (activeBooking?.id ? res.data.activeRides.find((r: any) => r.id === activeBooking.id) : null) || res.data.activeRides[0];
          setActiveBooking((prev: any) => ({
            ...prev,
            ...matched,
            fare: `₹${matched.totalFare}`,
          }));
          setBookingStatus(matched.status as any);
          if (matched.status === 'ACCEPTED' || matched.status === 'REQUESTED') {
            if (currentStep === 'HOME') setCurrentStep('DRIVER_ACCEPTED');
          } else if (matched.status === 'ONGOING' || matched.status === 'DESTINATION_REACHED') {
            if (currentStep === 'HOME' || currentStep === 'DRIVER_ACCEPTED') setCurrentStep('ONGOING_RIDE');
          }
        } else if (activeBooking?.id) {
          const matchedHistory = res.data.historyRides?.find((h: any) => h.id === activeBooking.id);
          if (matchedHistory?.status === 'CANCELLED') {
            setBookingStatus('CANCELLED');
            setActiveBooking((prev: any) => (prev ? { ...prev, status: 'CANCELLED', otp: null } : null));
          }
        }
      }
    } catch (e) {
      // ignore
    } finally {
      setLoadingMyRides(false);
    }
  }, [activeBooking?.id, passengerRides.length, currentStep, userToken, userData?.id]);

  const handleRidesTabPress = useCallback(() => {
    setBottomNavTab('rides');
    fetchMyRides();
    if (activeBooking?.id && bookingStatus !== 'IDLE') {
      setRidesSheetSubTab('ongoing');
    } else if (passengerHistoryRides.length > 0) {
      setRidesSheetSubTab('history');
    } else {
      setRidesSheetSubTab('ongoing');
    }
  }, [fetchMyRides, activeBooking?.id, bookingStatus, passengerHistoryRides.length]);

  const handleBookAgain = useCallback((trip: any) => {
    if (trip?.destinationAddress) {
      typed.current = { pickup: false, drop: false };
      const from = pointOf(trip.pickupLat, trip.pickupLng);
      const to = pointOf(trip.destinationLat, trip.destinationLng);
      setDestinationAddress(trip.destinationAddress);
      setDestinationCoords(to);
      if (from && trip.pickupAddress) {
        setPickupAddress(trip.pickupAddress);
        setPickupCoords(from);
      }
      setBottomNavTab('home');
      setCurrentStep('HOME');
      showSuccess(`Rebooking trip to ${trip.destinationAddress}`, 'Trip Selected');
    }
  }, [showSuccess]);

  // Fetch Real-time Vehicles from Database with high-performance caching
  const fetchLiveVehicles = useCallback(async (lat?: number, lng?: number) => {
    try {
      const pLat = lat ?? pickupCoords?.latitude ?? DEFAULT_COORDS.latitude;
      const pLng = lng ?? pickupCoords?.longitude ?? DEFAULT_COORDS.longitude;
      const cacheKey = `live-vehicles-${pLat.toFixed(3)}-${pLng.toFixed(3)}`;
      const cached = queryCache.get<any[]>(cacheKey);
      if (cached) {
        setLiveVehicles(cached);
      }
      const res = await queryCache.fetchWithDeduplication(cacheKey, () =>
        apiClient.get('/transport/live-vehicles', {
          params: { userLat: pLat, userLng: pLng, type: 'passenger' },
        })
      );
      if (res.data && Array.isArray(res.data)) {
        queryCache.set(cacheKey, res.data, 10_000, false);
        setLiveVehicles(res.data);
      }
    } catch (e) {
      // ignore
    }
  }, [pickupCoords]);

  // Helper: Geocode address string to Coordinates
  const geocodeAddress = async (addr: string): Promise<Coords | null> => {
    if (!addr || !addr.trim()) return null;
    try {
      const results = await Location.geocodeAsync(addr.trim());
      if (results && results.length > 0) {
        return { latitude: results[0].latitude, longitude: results[0].longitude };
      }
    } catch (err) {
      // ignore
    }
    return null;
  };

  // Auto Fetch Real Device GPS Location (Called automatically on mount)
  const handleAutoFetchLocation = useCallback(async (silent = false) => {
    setIsLocating(true);
    try {
      const coords = await currentPosition();
      const [geo] = await Location.reverseGeocodeAsync(coords).catch(() => []);
      const parts = [geo?.name, geo?.street, geo?.district || geo?.subregion || geo?.city].filter((part, i, all) => part && all.indexOf(part) === i);
      const address = parts.join(', ') || 'Your location';
      typed.current.pickup = false;
      setPickupCoords(coords);
      setPickupAddress(address);
      setCityName(geo?.city || geo?.district || geo?.subregion || 'Your area');
      fetchLiveVehicles(coords.latitude, coords.longitude);
      if (!silent) showSuccess(`Located at ${address}`, 'Pickup Set');
    } catch (err: any) {
      // Without a location the pickup stays what it was; the passenger can type it.
      setCityName((now) => (now === 'Detecting...' ? 'Haveri' : now));
      if (!silent) showError(err.message, 'Location');
    } finally {
      setIsLocating(false);
    }
  }, [showError, showSuccess, fetchLiveVehicles]);

  // ON MOUNT: Auto-fill user's location immediately on starting
  useEffect(() => {
    if (userData?.address && !pickupAddress) {
      setPickupAddress(userData.address);
      geocodeAddress(userData.address).then((c) => {
        if (c) {
          setPickupCoords(c);
          fetchLiveVehicles(c.latitude, c.longitude);
        }
      });
    }
    handleAutoFetchLocation(true);
  }, []);

  // Periodic Real-Time Refresh for Live DB Vehicles & Passenger Rides
  useEffect(() => {
    fetchMyRides();
    const liveTimer = setInterval(() => {
      if (isLive(activeBooking?.id)) return; // the news of the ride comes by itself
      fetchLiveVehicles();
      fetchMyRides();
    }, 8000);
    return () => clearInterval(liveTimer);
  }, [fetchLiveVehicles, fetchMyRides, activeBooking?.id]);

  // Calculate Dynamic Distance & Fares (km x rate/km)
  const calculateRouteAndFares = useCallback(
    async (pCoords: Coords | null, dCoords: Coords | null, destText: string) => {
      let dist = 3.5;
      if (pCoords && dCoords) {
        const straightMeters = calculateDistanceInMeters(
          pCoords.latitude,
          pCoords.longitude,
          dCoords.latitude,
          dCoords.longitude
        );
        dist = Math.max(0.8, parseFloat(((straightMeters * 1.25) / 1000).toFixed(1)));
      }
      setDistanceKm(dist);

      try {
        const { data } = await apiClient.post('/transport/calculate-fare', { distanceKm: dist, pickupAddress, destinationAddress: destText });
        setAvailableRoutes(data?.routes ?? []);
      } catch {
        setAvailableRoutes([]); // the distance above is enough to choose a driver
      }
    },
    [pickupAddress]
  );

  // Nearby Drivers List with dynamic rates per km and total fares based on distance
  const nearbyDrivers: NearbyDriverItem[] = useMemo(() => {
      return liveVehicles.map((v) => {
        const ratePerKm = v.ratePerKm || 20;
        const baseFare = v.baseFare || 30;
        const totalFare = Math.round(distanceKm * ratePerKm + baseFare);

        let driverImg = RIDE_ASSETS.driver;
        const vCat = (v.categoryCode || '').toLowerCase();
        const vType = (v.vehicleType || '').toLowerCase();
        if (vCat === 'auto' || vType.includes('auto')) {
          driverImg = RIDE_ASSETS.auto;
        } else if (vCat === 'bike' || vType.includes('bike')) {
          driverImg = RIDE_ASSETS.bike;
        } else if (vCat === 'xl' || vType.includes('suv') || vType.includes('xl')) {
          driverImg = RIDE_ASSETS.xl;
        } else if (vCat === 'go' || vType.includes('mini')) {
          driverImg = RIDE_ASSETS.go;
        } else {
          driverImg = RIDE_ASSETS.normal;
        }

        return {
          id: v.id,
          name: v.name,
          driverCar: v.driverCar || v.vehicleType || 'Vehicle',
          driverPlate: v.driverPlate || '',
          vehicleType: v.vehicleType || 'Car',
          categoryCode: v.categoryCode || 'normal',
          ratePerKm,
          baseFare,
          rating: v.rating || 0,
          phone: v.phone || '',
          eta: v.eta || '',
          totalFare,
          formula: `${distanceKm} km × ₹${ratePerKm}/km + ₹${baseFare} base = ₹${totalFare}`,
          image: driverImg,
          location: v.location || '',
          latitude: v.latitude,
          longitude: v.longitude,
        };
      });
  }, [liveVehicles, distanceKm]);

  // Swap Pickup & Destination
  const handleSwapAddresses = () => {
    const tempAddr = pickupAddress;
    const tempCoords = pickupCoords;
    setPickupAddress(destinationAddress);
    setPickupCoords(destinationCoords);
    setDestinationAddress(tempAddr);
    setDestinationCoords(tempCoords);
    typed.current = { pickup: typed.current.drop, drop: typed.current.pickup };
    if (destinationCoords && tempCoords) calculateRouteAndFares(destinationCoords, tempCoords, tempAddr);
  };

  // Submit edited pickup address
  const handlePickupSubmit = async () => {
    if (!pickupAddress.trim()) return;
    const coords = await geocodeAddress(pickupAddress);
    if (!coords) return showError(NOT_FOUND, 'Pickup Not Found');
    typed.current.pickup = false;
    setPickupCoords(coords);
    fetchLiveVehicles(coords.latitude, coords.longitude);
    if (destinationCoords && !typed.current.drop) calculateRouteAndFares(coords, destinationCoords, destinationAddress);
  };

  const handleSelectSavedPlace = (place: SavedAddress) => {
    const to = { latitude: place.latitude, longitude: place.longitude };
    typed.current.drop = false;
    setDestinationAddress(place.address);
    setDestinationCoords(to);
    if (pickupCoords) calculateRouteAndFares(pickupCoords, to, place.address);
  };

  /** Both points, looked up again after typing. The fare follows from them. */
  const findPlaces = async () => {
    if (!destinationAddress.trim()) return void showError('Type where you want to go', 'Destination Required');
    if (!pickupAddress.trim()) return void showError('Type your pickup place, or use your location', 'Pickup Required');
    const from = pickupCoords && !typed.current.pickup ? pickupCoords : await geocodeAddress(pickupAddress);
    if (!from) return void showError(NOT_FOUND, 'Pickup Not Found');
    const to = destinationCoords && !typed.current.drop ? destinationCoords : await geocodeAddress(destinationAddress);
    if (!to) return void showError(NOT_FOUND, 'Destination Not Found');
    typed.current = { pickup: false, drop: false };
    setPickupCoords(from);
    setDestinationCoords(to);
    await calculateRouteAndFares(from, to, destinationAddress.trim());
    return { from, to };
  };

  const handleDestinationSubmit = () => { void findPlaces(); };

  const handleOpenRideSheet = async () => {
    if (!(await findPlaces())) return;
    setIsRideSheetOpen(true);
    snapChooseDriverTo('resting');
  };

  // Select / Change City
  const handleSelectCity = async (selectedCity: string) => {
    setCityName(selectedCity);
    setCityModalVisible(false);
    const coords = await geocodeAddress(`${selectedCity}, Karnataka, India`);
    if (coords) {
      typed.current.pickup = false;
      setPickupCoords(coords);
      setPickupAddress(`${selectedCity} Center`);
      fetchLiveVehicles(coords.latitude, coords.longitude);
      if (destinationCoords) {
        calculateRouteAndFares(coords, destinationCoords, destinationAddress);
      }
    }
    showSuccess(`City changed to ${selectedCity}`, 'City Updated');
  };

  // Map Stabilizer Callback
  const handleStabilizeMap = () => {
    showSuccess('Map stabilized to your current location', 'Map Stabilized');
  };

  // User selects a specific nearby driver -> advances to driver review stage (IDLE state, OTP NOT yet shown)
  const handleSelectDriver = (driver: NearbyDriverItem) => {
    if (!userToken) {
      showError('Please sign in to book a ride', 'Sign In');
      router.push('/auth');
      return;
    }
    if (!destinationAddress.trim()) {
      showError('Please enter a destination to choose a driver', 'Destination Required');
      return;
    }

    setSelectedDriver(driver);
    setBookingStatus('IDLE');
    setIsOtpVerified(false);
    setIsDestinationReached(false);

    const computedFare =
      driver.totalFare ||
      Math.round(distanceKm * (driver.ratePerKm || 20) + (driver.baseFare || 30));

    setActiveBooking({
      id: undefined,
      driverName: driver.name,
      driverCar: driver.driverCar,
      driverPlate: driver.driverPlate,
      driverPhone: driver.phone,
      driverRating: driver.rating,
      ratePerKm: driver.ratePerKm || 22,
      baseFare: driver.baseFare || 40,
      totalFare: computedFare,
      fare: `₹${computedFare}`,
      distanceKm,
      otp: null, // Hidden until driver approves!
      vehicleType: driver.vehicleType,
      pickupAddress: pickupAddress || 'Current Location',
      destinationAddress: destinationAddress.trim(),
      image: driver.image,
      location: driver.location,
      latitude: driver.latitude,
      longitude: driver.longitude,
    });

    setIsRideSheetOpen(false);
    setCurrentStep('DRIVER_ACCEPTED');
  };

  // User taps "Request Ride to [Driver Name]" button in DriverStatusSheet
  const handleRequestRide = async () => {
    const driver = selectedDriver || nearbyDrivers[0];
    if (!driver) {
      showError('Please select a driver first', 'No Driver Selected');
      return;
    }

    try {
      setIsRequestingRide(true);
      const places = await findPlaces();
      if (!places) return;

      const res = await apiClient.post('/transport/book', {
        driverId: driver.id,
        driverName: driver.name,
        driverPlate: driver.driverPlate,
        driverPhone: driver.phone,
        rideType: driver.categoryCode || 'normal',
        pickupAddress: pickupAddress.trim(),
        pickupLat: places.from.latitude,
        pickupLng: places.from.longitude,
        destinationAddress: destinationAddress.trim(),
        destinationLat: places.to.latitude,
        destinationLng: places.to.longitude,
        distanceKm,
        paymentMethod: 'CASH',
      });

      if (res.data?.booking) {
        setActiveBooking({
          ...res.data.booking,
          image: driver.image,
          vehicleType: driver.vehicleType,
          otp: null, // Hidden until driver approves!
        });
        setBookingStatus('REQUESTED');
        showSuccess(
          `Ride request sent to ${driver.name}! Driver has been notified in their dashboard.`,
          'Request Sent'
        );
      }
    } catch (err: any) {
      showError(errorOf(err), 'Request Failed');
    } finally {
      setIsRequestingRide(false);
    }
  };

  // Start Booking with first nearby driver
  const handleStartBooking = async () => {
    if (nearbyDrivers.length > 0) {
      handleSelectDriver(nearbyDrivers[0]);
    } else {
      showError('No drivers currently available', 'Unavailable');
    }
  };

  // Where the driver is, from accepting the ride to its end
  const withDriver = !!activeBooking?.id && SHARED_STATES.includes(bookingStatus);
  const driverPlace = useDriverPlace(withDriver ? activeBooking.id : null);
  const ridePickup = (withDriver && pointOf(activeBooking.pickupLat, activeBooking.pickupLng)) || pickupCoords;
  const rideDrop = (withDriver && pointOf(activeBooking.destinationLat, activeBooking.destinationLng)) || destinationCoords;
  const shownVehicles = useMemo(() => {
    if (!withDriver) return liveVehicles;
    if (!driverPlace) return [];
    return [{
      id: activeBooking.driverId, name: activeBooking.driverName || 'Driver', vehicleType: activeBooking.vehicleType || activeBooking.rideType || '', categoryCode: activeBooking.rideType || '',
      phone: '', driverPlate: activeBooking.driverPlate || '', driverCar: activeBooking.driverCar || '', rating: 0, ratePerKm: activeBooking.ratePerKm || 0, baseFare: activeBooking.baseFare || 0,
      latitude: driverPlace.latitude, longitude: driverPlace.longitude, heading: driverPlace.heading ?? undefined,
    }];
  }, [withDriver, driverPlace, liveVehicles, activeBooking]);

  // Follows booking status (REQUESTED -> ACCEPTED -> ONGOING -> DESTINATION_REACHED -> COMPLETED)
  useEffect(() => {
    let pollTimer: any = null;
    let stop: (() => void) | undefined;
    if (activeBooking?.id && bookingStatus !== 'IDLE' && bookingStatus !== 'CANCELLED' && bookingStatus !== 'COMPLETED') {
      const check = async () => {
        try {
          const res = await apiClient.get(`/transport/bookings/${activeBooking.id}`);
          const booking = res.data;
          if (!booking) return;

          // 1. Driver APPROVED the ride request
          if (booking.status === 'ACCEPTED' && bookingStatus !== 'ACCEPTED') {
            setBookingStatus('ACCEPTED');
            setActiveBooking((prev: any) => ({
              ...prev,
              ...booking,
              otp: booking.otp, // Real OTP now revealed!
            }));
            fetchMyRides();
            showSuccess(
              `Ride approved by ${booking.driverName}! Share OTP ${booking.otp} when driver arrives.`,
              'Ride Approved'
            );
          }

          // 2. Driver entered OTP in dashboard and started ride
          if (booking.status === 'ONGOING' && currentStep !== 'ONGOING_RIDE') {
            setIsOtpVerified(true);
            setBookingStatus('ONGOING');
            setCurrentStep('ONGOING_RIDE');
            fetchMyRides();
            showSuccess(
              `Driver verified OTP! Trip to ${booking.destinationAddress} has started.`,
              'Ride Started'
            );
          }

          // 3. Driver reached destination
          if (booking.status === 'DESTINATION_REACHED' && !isDestinationReached) {
            setIsDestinationReached(true);
            setBookingStatus('DESTINATION_REACHED');
            fetchMyRides();
            showSuccess(
              `📍 Destination reached! Please confirm and complete your ride.`,
              'Destination Reached'
            );
          }

          // 4. Driver declined or cancelled
          if (booking.status === 'CANCELLED') {
            setBookingStatus('CANCELLED');
            setActiveBooking((prev: any) => (prev ? { ...prev, status: 'CANCELLED', otp: null } : null));
            showError('Ride was cancelled or declined by driver.', 'Ride Cancelled');
            fetchMyRides();
          }

          // 5. Driver or passenger completed ride
          if (booking.status === 'COMPLETED') {
            fetchMyRides(true);
            setFinished(booking);
            handleResetToHome();
          }
        } catch (e) {
          // ignore polling errors
        }
      };
      // At once over the live connection, and by asking while there is none
      stop = followRide(activeBooking.id, (event) => { if (event.type === 'ride' || event.type === 'again') void check(); });
      pollTimer = setInterval(() => { if (!isLive(activeBooking.id)) void check(); }, 2000);
    }
    return () => {
      stop?.();
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [activeBooking?.id, bookingStatus, currentStep, isDestinationReached, fetchMyRides]);

  const handleResetToHome = () => {
    setCurrentStep('HOME');
    setIsRideSheetOpen(false);
    setActiveBooking(null);
    setSelectedDriver(null);
    setBookingStatus('IDLE');
    setIsOtpVerified(false);
    setIsDestinationReached(false);
    setIsRequestingRide(false);
    setDestinationAddress('');
    setDestinationCoords(null);
  };

  const handleCallDriver = () => { void call(activeBooking?.driverPhone || selectedDriver?.phone); };

  const openChat = (ride: any) => setChatWith({ id: ride.id, name: ride.driverName || 'Driver' });



  const handleCancelRide = () => {
    // If in IDLE state, simply return to driver selection
    if (bookingStatus === 'IDLE' || !activeBooking?.id) {
      setCurrentStep('HOME');
      setIsRideSheetOpen(true);
      setActiveBooking(null);
      return;
    }

    setQuestion({
      title: 'Cancel This Ride?',
      message: `${activeBooking.driverName || 'The driver'} is told that you do not need the ride.`,
      yes: 'Cancel Ride',
      no: 'Keep Ride',
      onYes: async () => {
        try {
          await apiClient.post(`/transport/bookings/${activeBooking.id}/cancel`);
          setBookingStatus('CANCELLED');
          setActiveBooking((prev: any) => (prev ? { ...prev, status: 'CANCELLED', otp: null } : null));
          showSuccess('Your ride is cancelled', 'Cancelled');
        } catch (err) {
          showError(errorOf(err), 'Not Cancelled');
        }
        fetchMyRides(true);
      },
    });
  };

  const handleStartOngoingRide = async () => {
    if (!isOtpVerified && activeBooking?.id) {
      try {
        const chk = await apiClient.get(`/transport/bookings/${activeBooking.id}`);
        if (chk.data?.status === 'ONGOING') {
          setIsOtpVerified(true);
          setCurrentStep('ONGOING_RIDE');
        } else {
          showError(
            `Ride cannot start yet! Driver must enter OTP (${activeBooking?.otp || 'PIN'}) in their dashboard.`,
            'Driver OTP Verification Required'
          );
          return;
        }
      } catch (e) {
        showError(
          `Waiting for driver to verify OTP (${activeBooking?.otp || 'PIN'}) in dashboard.`,
          'Verification Required'
        );
        return;
      }
    }
  };

  // Passenger SOS: Emergency call directly to Indian Police (100)
  const handleEmergencyPoliceCall = () => {
    Linking.openURL('tel:100').catch(() => {
      Alert.alert(
        'Emergency Assistance',
        'Unable to auto-dial. Please call 100 directly on your phone.',
        [{ text: 'OK' }]
      );
    });
  };

  const handleOpenGoogleMaps = useCallback((driver?: any) => {
    if (!driver) return;
    const dLat = driver.latitude;
    const dLng = driver.longitude;
    const label = encodeURIComponent(driver.name || 'Driver Location');

    let url = `https://www.google.com/maps/dir/?api=1&destination=${dLat},${dLng}&travelmode=driving`;
    if (pickupCoords?.latitude && pickupCoords?.longitude) {
      url += `&origin=${pickupCoords.latitude},${pickupCoords.longitude}`;
    }

    Linking.canOpenURL(url)
      .then((supported) => {
        if (supported) {
          Linking.openURL(url);
        } else {
          const fallback =
            Platform.OS === 'android'
              ? `geo:${dLat},${dLng}?q=${dLat},${dLng}(${label})`
              : `http://maps.apple.com/?ll=${dLat},${dLng}&q=${label}`;
          Linking.openURL(fallback);
        }
      })
      .catch(() => {
        Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${dLat},${dLng}`);
      });
  }, [pickupCoords]);

  // The passenger ends the ride, then may give stars
  const handleCompleteRide = async () => {
    if (!activeBooking?.id) return;
    setIsCompletingRide(true);
    try {
      const { data } = await apiClient.post(`/transport/bookings/${activeBooking.id}/complete`, {});
      setFinished(data.booking);
      handleResetToHome();
      fetchMyRides(true);
    } catch (err) {
      showError(errorOf(err), 'Ride Not Ended');
    }
    setIsCompletingRide(false);
  };

  const rateRide = async (ride: any, stars: number, feedback: string) => {
    setRating(ride.id);
    try {
      await apiClient.post(`/transport/bookings/${ride.id}/complete`, { rating: stars, feedback });
      setFinished(null);
      showSuccess('Thank you for the rating', 'Sent');
      await fetchMyRides(true);
    } catch (err) {
      showError(errorOf(err));
    }
    setRating(null);
  };

  // Filtered cities for modal
  const filteredCities = POPULAR_CITIES.filter((c) =>
    c.name.toLowerCase().includes(citySearchQuery.toLowerCase().trim())
  );

  return (
    <View style={styles.screenContainer}>
      {/* 1. TOP HEADER SECTION: TOP BAR & PICKUP/DROP CARD (WHITE & BLUE THEME) */}
      <SafeAreaView edges={['top']} style={styles.topHeaderSection}>
        {/* TOP BAR */}
        <View style={styles.topBarRow}>
          {/* Back / Menu Button */}
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => router.replace('/')}
            style={styles.circularIconBtn}
          >
            <Menu size={20} color="#1e293b" />
          </TouchableOpacity>

          {/* Center City Dropdown Pill */}
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={() => setCityModalVisible(true)}
            style={styles.centerCityPill}
          >
            <View style={styles.cityTitleRow}>
              <MapPin size={16} color="#2563eb" style={{ marginRight: 4 }} />
              <Text style={styles.cityNameText} numberOfLines={1}>
                {cityName}
              </Text>
              <ChevronDown size={14} color="#1e293b" style={{ marginLeft: 4 }} />
            </View>
            <Text style={styles.citySubText}>Live • Tap to change</Text>
          </TouchableOpacity>

          {/* Circular User Profile Button */}
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => router.push('/profile')}
            style={styles.circularIconBtn}
          >
            <User size={20} color="#1e293b" />
          </TouchableOpacity>
        </View>

        {/* PICKUP & DROP CARD WITH SEARCH BUTTON BESIDE DESTINATION */}
        <PickupDropCard
          pickupAddress={pickupAddress}
          setPickupAddress={(text) => { typed.current.pickup = true; setPickupAddress(text); }}
          destinationAddress={destinationAddress}
          setDestinationAddress={(text) => { typed.current.drop = true; setDestinationAddress(text); }}
          isLocating={isLocating}
          onAutoFetchLocation={() => handleAutoFetchLocation(false)}
          onSwapAddresses={handleSwapAddresses}
          onSubmitDestination={handleDestinationSubmit}
          onSubmitPickup={handlePickupSubmit}
        />
      </SafeAreaView>

      {/* 2. MAP AREA: POSITIONED DIRECTLY BELOW THE CARD WITH STABILIZER AND DB VEHICLES */}
      <View style={styles.mapArea}>
          <RealLocationMap
            style={StyleSheet.absoluteFill}
            pickupCoords={ridePickup}
            dropCoords={rideDrop}
            pickupAddress={pickupAddress || 'Your current location'}
            dropAddress={destinationAddress || 'Destination'}
            liveVehicles={shownVehicles}
            cityName={cityName}
            follow={withDriver}
            distanceKm={distanceKm}
            onStabilize={handleStabilizeMap}
          />

        {withDriver && <DriverDistance place={driverPlace} to={bookingStatus === 'ACCEPTED' ? ridePickup : rideDrop} riding={bookingStatus !== 'ACCEPTED'} />}

        {/* Quick Places Chips when destination is not set */}
        {!destinationAddress && currentStep === 'HOME' && !isRideSheetOpen && (
          <View style={styles.quickPlacesOverlay}>
            <SavedPlaces onPick={handleSelectSavedPlace} />
          </View>
        )}

        {/* "CHOOSE A DRIVER" BUTTON (CITYLINKS ROYAL BLUE THEME) */}
        {destinationAddress.trim().length > 0 && currentStep === 'HOME' && !isRideSheetOpen && (
          <View style={styles.chooseRideFloatingWrapper}>
            <TouchableOpacity
              activeOpacity={0.88}
              onPress={handleOpenRideSheet}
              style={styles.chooseRideMainBtn}
            >
              <View style={styles.chooseRideBtnLeft}>
                <View style={styles.chooseRideIconBubble}>
                  <Car size={22} color="#ffffff" />
                </View>
                <View style={{ marginLeft: 12 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                    <Text style={styles.chooseRideBtnTitle}>Choose a Driver</Text>
                  </View>
                </View>
              </View>
              <View style={styles.chooseRideBtnRight}>
                <Text style={styles.chooseRideBtnActionText}>View</Text>
                <ChevronRight size={18} color="#ffffff" />
              </View>
            </TouchableOpacity>
          </View>
        )}
      </View>

      {/* 3. "CHOOSE A DRIVER" SECTION (MOVABLE BOTTOM SHEET - PULL-UP & PULL-DOWN) */}
      {bottomNavTab === 'home' && isRideSheetOpen && currentStep === 'HOME' && (
        <Animated.View
          style={[styles.rideSheetContainer, { height: chooseDriverAnimatedHeight }]}
        >
          {/* MOVABLE TOP GRAY DRAG BAR (Pull up for full list, pull down to reveal map) */}
          <View {...chooseDriverPanResponder.panHandlers} style={styles.dragHandleTouchArea}>
            <View style={styles.dragHandle} />
            <View style={styles.dragHintRow}>
              {chooseDriverStage === 'expanded' ? (
                <ChevronDown size={13} color="#64748b" />
              ) : (
                <ChevronUp size={13} color="#64748b" />
              )}
              <Text style={styles.dragHintText}>
                {chooseDriverStage === 'expanded'
                  ? 'Pull down to view map'
                  : chooseDriverStage === 'peek'
                  ? 'Pull up to choose a driver'
                  : 'Pull up for full list • Pull down for map'}
              </Text>
            </View>
          </View>

          {/* Header Row with "View Map" collapse button */}
          <View style={styles.rideSheetHeader}>
            <View style={{ flex: 1 }}>
              <Text style={styles.rideSheetTitle}>Choose a Driver</Text>
              <Text style={styles.rideSheetSub} numberOfLines={1}>
                To: {destinationAddress || 'Destination'} ({distanceKm} km)
              </Text>
            </View>
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={handleToggleViewMap}
              style={styles.closeSheetBtn}
            >
              <Text style={styles.closeSheetBtnText}>
                {chooseDriverStage === 'peek' ? 'View Drivers' : 'View Map'}
              </Text>
              {chooseDriverStage === 'peek' ? (
                <ChevronUp size={16} color="#0f172a" />
              ) : (
                <ChevronDown size={16} color="#0f172a" />
              )}
            </TouchableOpacity>
          </View>

          <ScrollView keyboardShouldPersistTaps="handled"
            style={styles.rideSheetScroll}
            contentContainerStyle={styles.rideSheetScrollContent}
            showsVerticalScrollIndicator={false}
          >
            <PausedNotice feature="transport_booking" />
            <RideOptionsSheet
              drivers={nearbyDrivers}
              selectedDriverId={activeBooking?.driverId}
              onSelectDriver={handleSelectDriver}
              distanceKm={distanceKm}
              routes={availableRoutes}
              selectedRouteId={selectedRouteId}
              onTrackGoogleMaps={handleOpenGoogleMaps}
              onSelectRoute={(rtId) => {
                setSelectedRouteId(rtId);
                const rt = availableRoutes.find((r) => r.id === rtId);
                if (rt) {
                  setDistanceKm(rt.distanceKm);
                }
              }}
              onActionPress={(action) => {
                if (action === 'prices') {
                  showSuccess(
                    `Rate: ₹${selectedDriver?.ratePerKm || nearbyDrivers[0]?.ratePerKm || 20}/km • Base Price: ₹${selectedDriver?.baseFare || nearbyDrivers[0]?.baseFare || 30}`,
                    'Rate Breakdown'
                  );
                }
              }}
            />

            {nearbyDrivers.length > 0 && bookingOpen && <TouchableOpacity
              activeOpacity={0.88}
              onPress={handleStartBooking}
              style={styles.bookConfirmBtn}
            >
              <View style={{ flex: 1 }}>
                <Text style={styles.bookConfirmTitle}>
                  Instant Book with {nearbyDrivers[0]?.name || 'Driver'} • ₹{nearbyDrivers[0]?.ratePerKm || 20}/km
                </Text>
                <Text style={styles.bookConfirmSub}>
                  {distanceKm} km • Rate: ₹{nearbyDrivers[0]?.ratePerKm || 20}/km • Pay after ride
                </Text>
              </View>
              <ChevronRight size={22} color="#ffffff" />
            </TouchableOpacity>}
          </ScrollView>
        </Animated.View>
      )}

      {/* 4. DRIVER & VEHICLE DETAILS STEP (REQUEST BUTTON, WAITING BANNER, OTP DISPLAY ONLY ON APPROVAL) */}
      {bottomNavTab === 'home' && currentStep === 'DRIVER_ACCEPTED' && (
        <DriverStatusSheet
          bookingId={activeBooking?.id}
          driverName={activeBooking?.driverName || selectedDriver?.name || 'Driver'}
          driverCar={activeBooking?.driverCar || selectedDriver?.driverCar || 'Vehicle'}
          driverPlate={activeBooking?.driverPlate || selectedDriver?.driverPlate || ''}
          driverImage={activeBooking?.image || selectedDriver?.image || RIDE_ASSETS.driver}
          driverPhone={activeBooking?.driverPhone || selectedDriver?.phone || ''}
          driverLocation={activeBooking?.location || selectedDriver?.location || ''}
          ratePerKm={activeBooking?.ratePerKm || selectedDriver?.ratePerKm || 0}
          baseFare={activeBooking?.baseFare || selectedDriver?.baseFare || 0}
          totalFare={activeBooking?.totalFare || 0}
          distanceKm={activeBooking?.distanceKm || distanceKm}
          otp={activeBooking?.otp || null}
          vehicleType={activeBooking?.vehicleType || selectedDriver?.vehicleType || ''}
          pickupAddress={activeBooking?.pickupAddress || pickupAddress}
          destinationAddress={activeBooking?.destinationAddress || destinationAddress}
          bookingStatus={bookingStatus}
          isOtpVerified={isOtpVerified}
          onRequestRide={handleRequestRide}
          isRequesting={isRequestingRide}
          canCancel={canCancel}
          onTrackGoogleMaps={(driverPlace ?? activeBooking ?? selectedDriver)?.latitude ? () => handleOpenGoogleMaps(driverPlace ?? activeBooking ?? selectedDriver) : undefined}
          onMessage={activeBooking?.id ? () => openChat(activeBooking) : undefined}
          onCall={handleCallDriver}
          onStartRide={handleStartOngoingRide}
          onCancel={handleCancelRide}
          onChangeDriver={() => {
            setCurrentStep('HOME');
            void handleOpenRideSheet();
          }}
        />
      )}

      {/* 5. ONGOING RIDE STEP */}
      {bottomNavTab === 'home' && currentStep === 'ONGOING_RIDE' && (
        <OngoingRideSheet
          onEmergencyPress={handleEmergencyPoliceCall}
          onMessage={() => openChat(activeBooking)}
          onCompleteRide={handleCompleteRide}
          isDestinationReached={isDestinationReached}
          driverName={activeBooking?.driverName || selectedDriver?.name || 'Driver'}
          ratePerKm={activeBooking?.ratePerKm || selectedDriver?.ratePerKm || 20}
          baseFare={activeBooking?.baseFare || selectedDriver?.baseFare || 30}
          totalFare={activeBooking?.totalFare || 0}
          destinationAddress={activeBooking?.destinationAddress || destinationAddress}
          isCompleting={isCompletingRide}
        />
      )}

      {/* 6.5. PASSENGER RIDES OVERLAY (ONGOING RIDE & RIDE HISTORY) */}
      {bottomNavTab === 'rides' && (
        <View style={styles.passengerRidesOverlay}>
          {/* Header */}
          <SafeAreaView edges={['top']} style={{ backgroundColor: '#ffffff' }}>
            <View style={styles.passengerRidesHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.passengerRidesTitle}>My Rides & Trips</Text>
                <Text style={styles.passengerRidesSub}>
                  Live active ride tracking & completed trip history
                </Text>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <TouchableOpacity
                  activeOpacity={0.75}
                  onPress={() => fetchMyRides(true)}
                  disabled={loadingMyRides}
                  style={styles.ridesRefreshBtn}
                  accessibilityLabel="Refresh Rides"
                >
                  {loadingMyRides ? (
                    <ActivityIndicator size="small" color="#2563eb" />
                  ) : (
                    <RefreshCw size={17} color="#2563eb" />
                  )}
                </TouchableOpacity>
                <TouchableOpacity
                  activeOpacity={0.75}
                  onPress={() => setBottomNavTab('home')}
                  style={styles.ridesCloseBtn}
                  accessibilityLabel="Close Rides"
                >
                  <X size={18} color="#64748b" />
                </TouchableOpacity>
              </View>
            </View>

            {/* Sub-Tabs: Ongoing Ride vs Trip History */}
            <View style={styles.ridesSubTabRow}>
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() => setRidesSheetSubTab('ongoing')}
                style={[
                  styles.ridesSubTabBtn,
                  ridesSheetSubTab === 'ongoing' && styles.ridesSubTabBtnActive,
                ]}
              >
                <Car size={16} color={ridesSheetSubTab === 'ongoing' ? '#2563eb' : '#64748b'} />
                <Text
                  style={[
                    styles.ridesSubTabText,
                    ridesSheetSubTab === 'ongoing' && styles.ridesSubTabTextActive,
                  ]}
                >
                  Ongoing Ride
                </Text>
                {(passengerActiveRides.length > 0 || (activeBooking?.id && bookingStatus !== 'IDLE')) && (
                  <View style={styles.ridesCountPill}>
                    <Text style={styles.ridesCountPillText}>1</Text>
                  </View>
                )}
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() => setRidesSheetSubTab('history')}
                style={[
                  styles.ridesSubTabBtn,
                  ridesSheetSubTab === 'history' && styles.ridesSubTabBtnActive,
                ]}
              >
                <Clock size={16} color={ridesSheetSubTab === 'history' ? '#2563eb' : '#64748b'} />
                <Text
                  style={[
                    styles.ridesSubTabText,
                    ridesSheetSubTab === 'history' && styles.ridesSubTabTextActive,
                  ]}
                >
                  Trip History ({passengerHistoryRides.length})
                </Text>
              </TouchableOpacity>
            </View>
          </SafeAreaView>

          {/* Content Scroll View */}
          <ScrollView keyboardShouldPersistTaps="handled"
            style={{ flex: 1 }}
            contentContainerStyle={{ padding: 16, paddingBottom: 32 }}
            showsVerticalScrollIndicator={false}
          >
            {ridesSheetSubTab === 'ongoing' ? (
              /* ONGOING RIDE VIEW */
              (passengerActiveRides.length > 0 || (activeBooking?.id && bookingStatus !== 'IDLE')) ? (
                (() => {
                  const currentActive = passengerActiveRides[0] || activeBooking;
                  const st = currentActive?.status || bookingStatus;
                  const isCancelled = st === 'CANCELLED' || st === 'REJECTED';
                  const isAccepted = st === 'ACCEPTED' || st === 'APPROVED';
                  const isOngoing = st === 'ONGOING';
                  const isReached = st === 'DESTINATION_REACHED';
                  const isRequested = st === 'REQUESTED' || st === 'PENDING' || (!isAccepted && !isOngoing && !isReached && !isCancelled);

                  let statusBadgeText = 'Waiting for the driver to accept';
                  let statusBg = '#fef3c7';
                  let statusTextColor = '#92400e';
                  if (isCancelled) {
                    statusBadgeText = 'Ride Request Cancelled';
                    statusBg = '#ffe4e6';
                    statusTextColor = '#e11d48';
                  } else if (isAccepted) {
                    statusBadgeText = 'Driver Assigned & En Route';
                    statusBg = '#dcfce7';
                    statusTextColor = '#15803d';
                  } else if (isOngoing) {
                    statusBadgeText = 'Ride in Progress';
                    statusBg = '#e0f2fe';
                    statusTextColor = '#0369a1';
                  } else if (isReached) {
                    statusBadgeText = 'Reached Destination';
                    statusBg = '#f3e8ff';
                    statusTextColor = '#7e22ce';
                  }

                  return (
                    <View style={styles.activeRideCard}>
                      {/* Status Banner */}
                      <View style={[styles.activeRideStatusBanner, { backgroundColor: statusBg }]}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                          <View style={[styles.pulsingStatusDot, { backgroundColor: statusTextColor }]} />
                          <Text style={[styles.activeRideStatusText, { color: statusTextColor }]}>
                            {statusBadgeText}
                          </Text>
                        </View>
                        <Text style={styles.activeRideBookingId}>
                          #{String(currentActive.id || '').slice(-6).toUpperCase() || 'LIVE'}
                        </Text>
                      </View>

                      <View style={{ paddingHorizontal: 12 }}><ProgressLine steps={RIDE_STEPS} status={isCancelled ? 'CANCELLED' : st} /></View>

                      {/* Safety OTP Card: Display ONLY when driver accepts the ride! */}
                      {isAccepted && currentActive.otp ? (
                        <View style={styles.otpBanner}>
                          <View style={{ flex: 1 }}>
                            <Text style={styles.otpBannerLabel}>START RIDE OTP</Text>
                            <Text style={styles.otpBannerCode}>{currentActive.otp}</Text>
                          </View>
                          <View style={styles.otpSafetyBadge}>
                            <ShieldCheck size={18} color="#16a34a" />
                            <Text style={styles.otpSafetyText}>Share only with driver</Text>
                          </View>
                        </View>
                      ) : isRequested ? (
                        <View style={styles.otpPendingBanner}>
                          <Clock size={16} color="#b45309" />
                          <View style={{ flex: 1, marginLeft: 8 }}>
                            <Text style={styles.otpPendingLabel}>WAITING FOR DRIVER APPROVAL</Text>
                            <Text style={styles.otpPendingSub}>
                              OTP will be revealed immediately after driver accepts your ride.
                            </Text>
                          </View>
                        </View>
                      ) : isCancelled ? (
                        <View style={styles.otpCancelledBanner}>
                          <AlertCircle size={16} color="#e11d48" />
                          <View style={{ flex: 1, marginLeft: 8 }}>
                            <Text style={styles.otpCancelledLabel}>RIDE CANCELLED</Text>
                            <Text style={styles.otpCancelledSub}>
                              This ride request was cancelled or declined. You can find another driver.
                            </Text>
                          </View>
                        </View>
                      ) : null}

                      {/* Driver & Vehicle Box */}
                      <View style={styles.ongoingDriverBox}>
                        <View style={styles.ongoingDriverAvatar}>
                          <Car size={22} color="#ffffff" />
                        </View>
                        <View style={{ flex: 1, marginLeft: 12 }}>
                          <Text style={styles.ongoingDriverName}>
                            {currentActive.driverName || selectedDriver?.name || 'Driver'}
                          </Text>
                          <Text style={styles.ongoingDriverCar}>
                            {currentActive.driverCar || selectedDriver?.driverCar || 'Vehicle'}{' '}
                            {currentActive.driverPlate ? `• ${currentActive.driverPlate}` : ''}
                          </Text>
                          <Text style={styles.ongoingDriverRating}>
                            {currentActive.driverRating ? `⭐ ${currentActive.driverRating} • ` : ''}Verified Partner
                          </Text>
                        </View>
                        <View style={{ alignItems: 'flex-end' }}>
                          <Text style={styles.ongoingFareLabel}>Rate / KM</Text>
                          <Text style={styles.ongoingFareValue}>
                            ₹{currentActive.ratePerKm || 20}/km
                          </Text>
                          <Text style={{ fontSize: 12, color: '#64748b', fontWeight: '600', marginTop: 1 }}>
                            Base: ₹{currentActive.baseFare || 30}
                          </Text>
                        </View>
                      </View>

                      {/* Route Timeline */}
                      <View style={styles.ongoingRouteBox}>
                        <View style={styles.routeItemRow}>
                          <View style={styles.routeDotGreen} />
                          <View style={{ flex: 1, marginLeft: 8 }}>
                            <Text style={styles.routePointLabel}>PICKUP LOCATION</Text>
                            <Text style={styles.routePointAddress} numberOfLines={2}>
                              {currentActive.pickupAddress || pickupAddress}
                            </Text>
                          </View>
                        </View>

                        <View style={styles.routeConnectorLine} />

                        <View style={styles.routeItemRow}>
                          <View style={styles.routePinRed}>
                            <MapPin size={12} color="#ffffff" />
                          </View>
                          <View style={{ flex: 1, marginLeft: 8 }}>
                            <Text style={styles.routePointLabel}>DESTINATION</Text>
                            <Text style={styles.routePointAddress} numberOfLines={2}>
                              {currentActive.destinationAddress || destinationAddress}
                            </Text>
                          </View>
                        </View>
                      </View>

                      {/* Action Buttons Row */}
                      <View style={styles.ongoingActionsRow}>
                        {isCancelled ? (
                          <TouchableOpacity
                            activeOpacity={0.85}
                            onPress={() => {
                              handleResetToHome();
                              setBottomNavTab('home');
                            }}
                            style={styles.findAnotherRideBtn}
                          >
                            <RotateCcw size={15} color="#ffffff" />
                            <Text style={styles.findAnotherRideBtnText}>Book Another Ride</Text>
                          </TouchableOpacity>
                        ) : (
                          <>
                            {/* Call Driver */}
                            {(currentActive.driverPhone || selectedDriver?.phone) ? (
                              <TouchableOpacity
                                activeOpacity={0.8}
                                onPress={() =>
                                  Linking.openURL(`tel:${currentActive.driverPhone || selectedDriver?.phone}`)
                                }
                                style={styles.ongoingActionBtnCall}
                              >
                                <Phone size={15} color="#ffffff" />
                                <Text style={styles.ongoingActionBtnCallText}>Call</Text>
                              </TouchableOpacity>
                            ) : null}

                            {currentActive.id && (isAccepted || isOngoing || isReached) && (
                              <ActionButton kind="plain" label="Chat" icon={MessageCircle} onPress={() => openChat(currentActive)} />
                            )}

                            {/* Track on Map */}
                            <TouchableOpacity
                              activeOpacity={0.8}
                              onPress={() => {
                                setBottomNavTab('home');
                                if (isOngoing || isReached) {
                                  setCurrentStep('ONGOING_RIDE');
                                } else if (isAccepted || isRequested) {
                                  setCurrentStep('DRIVER_ACCEPTED');
                                }
                              }}
                              style={styles.ongoingActionBtnTrack}
                            >
                              <Navigation size={15} color="#2563eb" />
                              <Text style={styles.ongoingActionBtnTrackText}>Track Map</Text>
                            </TouchableOpacity>
                          </>
                        )}
                      </View>

                      {/* Cancel Ride Option */}
                      {canCancel && (
                        <TouchableOpacity
                          activeOpacity={0.7}
                          onPress={handleCancelRide}
                          style={styles.ongoingCancelLink}
                        >
                          <Text style={styles.ongoingCancelLinkText}>
                            Cancel this Ride
                          </Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  );
                })()
              ) : (
                /* EMPTY STATE FOR ONGOING RIDE */
                <View style={styles.emptyOngoingBox}>
                  <View style={styles.emptyOngoingIconCircle}>
                    <Car size={36} color="#94a3b8" />
                  </View>
                  <Text style={styles.emptyOngoingTitle}>No Active Rides</Text>
                  <Text style={styles.emptyOngoingSubtitle}>
                    You do not have any ride in progress right now. Search your destination and pick a cab to request a ride!
                  </Text>
                  <TouchableOpacity
                    activeOpacity={0.85}
                    onPress={() => {
                      setBottomNavTab('home');
                    }}
                    style={styles.emptyBookNowBtn}
                  >
                    <Text style={styles.emptyBookNowBtnText}>Find a Ride Now</Text>
                  </TouchableOpacity>
                </View>
              )
            ) : (
              /* RIDE HISTORY VIEW */
              passengerHistoryRides.length > 0 ? (
                <View style={{ gap: 12 }}>
                  {passengerHistoryRides.map((trip: any) => {
                    const isCompleted = trip.status === 'COMPLETED';
                    const dateFormatted = trip.createdAt
                      ? new Date(trip.createdAt).toLocaleDateString([], {
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })
                      : 'Past Trip';

                    return (
                      <View key={trip.id} style={styles.historyTripCard}>
                        {/* Top row: Status pill + Date + Fare */}
                        <View style={styles.historyCardTopRow}>
                          <View
                            style={[
                              styles.historyStatusPill,
                              isCompleted ? styles.statusCompleted : styles.statusCancelled,
                            ]}
                          >
                            <Text
                              style={[
                                styles.historyStatusPillText,
                                isCompleted
                                  ? styles.statusCompletedText
                                  : styles.statusCancelledText,
                              ]}
                            >
                              {isCompleted ? '✓ Completed' : '✕ Cancelled'}
                            </Text>
                          </View>
                          <Text style={styles.historyDateText}>{dateFormatted}</Text>
                          <Text style={styles.historyFareText}>₹{trip.ratePerKm || 20}/km (Base ₹{trip.baseFare || 30})</Text>
                        </View>

                        {/* Route display */}
                        <View style={styles.historyRouteBox}>
                          <View style={styles.historyRoutePointRow}>
                            <View style={styles.historyPickupDot} />
                            <Text style={styles.historyRouteText} numberOfLines={1}>
                              {trip.pickupAddress || 'Pickup Point'}
                            </Text>
                          </View>
                          <View style={styles.historyRouteLine} />
                          <View style={styles.historyRoutePointRow}>
                            <View style={styles.historyDropPin}>
                              <MapPin size={10} color="#ffffff" />
                            </View>
                            <Text style={styles.historyRouteText} numberOfLines={1}>
                              {trip.destinationAddress || 'Destination'}
                            </Text>
                          </View>
                        </View>

                        {/* Driver & Book Again Row */}
                        <View style={styles.historyCardBottomRow}>
                          <View style={{ flex: 1 }}>
                            <Text style={styles.historyDriverName} numberOfLines={1}>
                              {trip.driverName || 'Driver'} • {trip.driverCar || 'Vehicle'}
                            </Text>
                            <Text style={styles.historyDistanceText}>
                              {trip.distanceKm ? `${trip.distanceKm} km trip` : 'City Transport'}
                            </Text>
                          </View>
                          <TouchableOpacity
                            activeOpacity={0.8}
                            onPress={() => handleBookAgain(trip)}
                            style={styles.bookAgainBtn}
                          >
                            <RotateCcw size={14} color="#2563eb" />
                            <Text style={styles.bookAgainBtnText}>Book Again</Text>
                          </TouchableOpacity>
                        </View>
                        {isCompleted && (
                          <RateOrder
                            name={trip.driverName || 'the driver'} rating={trip.rating} feedback={trip.feedback} busy={rating === trip.id}
                            onRate={(stars, words) => { void rateRide(trip, stars, words); }}
                          />
                        )}
                      </View>
                    );
                  })}
                </View>
              ) : (
                /* EMPTY STATE FOR RIDE HISTORY */
                <View style={styles.emptyOngoingBox}>
                  <View style={styles.emptyOngoingIconCircle}>
                    <Clock size={36} color="#94a3b8" />
                  </View>
                  <Text style={styles.emptyOngoingTitle}>No Past Trips Found</Text>
                  <Text style={styles.emptyOngoingSubtitle}>
                    When you take trips with CityLinks Transport, your complete history, receipts, and invoices will show up here.
                  </Text>
                  <TouchableOpacity
                    activeOpacity={0.85}
                    onPress={() => {
                      setBottomNavTab('home');
                    }}
                    style={styles.emptyBookNowBtn}
                  >
                    <Text style={styles.emptyBookNowBtnText}>Start First Ride</Text>
                  </TouchableOpacity>
                </View>
              )
            )}
          </ScrollView>
        </View>
      )}

      {/* 7. CLEAN WHITE & BLUE BOTTOM NAVIGATION BAR (MATCHING HOME PAGE) */}
      <View style={styles.lightBottomNavBar}>
        {/* Home Tab */}
        <TouchableOpacity
          activeOpacity={0.7}
          onPress={() => {
            setBottomNavTab('home');
            setCurrentStep('HOME');
            setIsRideSheetOpen(false);
          }}
          style={styles.lightBottomNavItem}
        >
          <Home size={22} color={bottomNavTab === 'home' ? '#2563eb' : '#64748b'} />
          <Text
            style={[
              styles.lightBottomNavLabel,
              bottomNavTab === 'home' && styles.lightBottomNavLabelActive,
            ]}
          >
            Home
          </Text>
          {bottomNavTab === 'home' && <View style={styles.activeUnderline} />}
        </TouchableOpacity>

        {/* Search Tab */}
        <TouchableOpacity
          activeOpacity={0.7}
          onPress={() => {
            setBottomNavTab('search');
            handleDestinationSubmit();
          }}
          style={styles.lightBottomNavItem}
        >
          <Search size={22} color={bottomNavTab === 'search' ? '#2563eb' : '#64748b'} />
          <Text
            style={[
              styles.lightBottomNavLabel,
              bottomNavTab === 'search' && styles.lightBottomNavLabelActive,
            ]}
          >
            Search
          </Text>
        </TouchableOpacity>

        {/* Rides Tab */}
        <TouchableOpacity
          activeOpacity={0.7}
          onPress={handleRidesTabPress}
          style={styles.lightBottomNavItem}
        >
          <View style={{ position: 'relative' }}>
            <Car size={22} color={bottomNavTab === 'rides' ? '#2563eb' : '#64748b'} />
            {(passengerActiveRides.length > 0 || (activeBooking?.id && bookingStatus !== 'IDLE')) && (
              <View style={styles.ridesActiveBadgeDot} />
            )}
          </View>
          <Text
            style={[
              styles.lightBottomNavLabel,
              bottomNavTab === 'rides' && styles.lightBottomNavLabelActive,
            ]}
          >
            Rides
          </Text>
          {bottomNavTab === 'rides' && <View style={styles.activeUnderline} />}
        </TouchableOpacity>
      </View>

      {/* MODAL: EDIT / SELECT CITY (WHITE & BLUE) */}
      <Modal
        visible={cityModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setCityModalVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeaderRow}>
              <View>
                <Text style={styles.modalTitle}>Select City</Text>
                <Text style={styles.modalSub}>Choose or search your operational region</Text>
              </View>
              <TouchableOpacity
                onPress={() => setCityModalVisible(false)}
                style={styles.modalCloseCircle}
              >
                <X size={18} color="#64748b" />
              </TouchableOpacity>
            </View>

            {/* GPS Live Detect Button */}
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={() => {
                setCityModalVisible(false);
                handleAutoFetchLocation(false);
              }}
              style={styles.gpsDetectRow}
            >
              <View style={styles.gpsIconCircle}>
                <Crosshair size={18} color="#2563eb" />
              </View>
              <View style={{ flex: 1, marginLeft: 8 }}>
                <Text style={styles.gpsDetectTitle}>Use My Current GPS Location</Text>
                <Text style={styles.gpsDetectSub}>Accurate automatic city & street detection</Text>
              </View>
            </TouchableOpacity>

            {/* Search Input */}
            <TextInput
              style={styles.modalInputField}
              placeholder="Search city (e.g. Haveri, Bengaluru)..."
              placeholderTextColor="#94a3b8"
              maxLength={60}
              value={citySearchQuery}
              onChangeText={setCitySearchQuery}
            />

            {/* Cities List */}
            <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 240, marginTop: 12 }}>
              {filteredCities.map((item) => {
                const isCurrent = cityName.toLowerCase() === item.name.toLowerCase();
                return (
                  <TouchableOpacity
                    key={item.name}
                    activeOpacity={0.7}
                    onPress={() => handleSelectCity(item.name)}
                    style={[styles.cityItemRow, isCurrent && styles.cityItemRowActive]}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                      <MapPin size={16} color={isCurrent ? '#2563eb' : '#64748b'} />
                      <Text style={[styles.cityItemName, isCurrent && styles.cityItemNameActive]}>
                        {item.name}
                      </Text>
                      {item.isHub && (
                        <View style={styles.hubBadge}>
                          <Text style={styles.hubBadgeText}>Hub</Text>
                        </View>
                      )}
                    </View>
                    {isCurrent && <Check size={18} color="#2563eb" />}
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {question && <AskSheet question={question} onClose={() => setQuestion(null)} />}
      {chatWith && <RideChat rideId={chatWith.id} me="PASSENGER" other={chatWith.name} onClose={() => setChatWith(null)} />}
      {finished && (
        <Sheet title="Your Ride Is Done" onClose={() => setFinished(null)}>
          <Text className="text-sm text-slate-700">Pay the driver <Text className="font-extrabold text-slate-900">₹{finished.totalFare}</Text> in cash. Thank you for riding with CityLinks.</Text>
          <RateOrder
            name={finished.driverName || 'the driver'} rating={finished.rating} feedback={finished.feedback} busy={rating === finished.id}
            onRate={(stars, words) => { void rateRide(finished, stars, words); }}
          />
          <View className="my-4"><ActionButton kind="plain" label="Close" onPress={() => setFinished(null)} /></View>
        </Sheet>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screenContainer: {
    flex: 1,
    backgroundColor: '#ffffff',
  },

  // 1. TOP HEADER SECTION (White & Blue Theme)
  topHeaderSection: {
    backgroundColor: '#ffffff',
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
    zIndex: 25,
    shadowColor: '#2563eb',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 6,
    elevation: 4,
  },
  topBarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 4,
  },
  circularIconBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: '#ffffff',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 3,
    elevation: 2,
  },
  centerCityPill: {
    alignItems: 'center',
    backgroundColor: '#eff6ff',
    paddingHorizontal: 16,
    paddingVertical: 4,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#bfdbfe',
    maxWidth: SCREEN_WIDTH * 0.55,
  },
  cityTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  cityNameText: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0f172a',
    letterSpacing: -0.3,
  },
  citySubText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#2563eb',
    marginTop: 1,
  },

  // 2. MAP AREA
  mapArea: {
    flex: 1,
    position: 'relative',
    backgroundColor: '#ffffff',
  },

  // Quick Places Chips floating over the map
  quickPlacesOverlay: {
    position: 'absolute',
    bottom: 80 + BOTTOM,
    left: 0,
    right: 0,
    zIndex: 10,
  },
  // CHOOSE A RIDE FLOATING BUTTON (CityLinks Signature Blue)
  chooseRideFloatingWrapper: {
    position: 'absolute',
    bottom: 74 + BOTTOM,
    left: 16,
    right: 16,
    zIndex: 20,
  },
  chooseRideMainBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#2563eb', // Brand Royal Blue
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingVertical: 16,
    shadowColor: '#2563eb',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 10,
    elevation: 6,
  },
  chooseRideBtnLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
  },
  chooseRideIconBubble: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(255, 255, 255, 0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  chooseRideBtnTitle: {
    fontSize: 16,
    fontWeight: '900',
    color: '#ffffff',
    letterSpacing: -0.3,
  },
  chooseRideBtnSub: {
    fontSize: 12,
    fontWeight: '600',
    color: '#dbeafe',
    marginTop: 4,
  },
  chooseRideBtnRight: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    gap: 4,
  },
  chooseRideBtnActionText: {
    fontSize: 14,
    fontWeight: '800',
    color: '#ffffff',
  },

  // 3. CHOOSE A RIDE SECTION (BOTTOM SHEET - WHITE & BLUE)
  rideSheetContainer: {
    position: 'absolute',
    bottom: 64 + BOTTOM,
    left: 0,
    right: 0,
    backgroundColor: '#ffffff',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.12,
    shadowRadius: 12,
    elevation: 10,
    zIndex: 30,
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
    overflow: 'hidden',
  },
  dragHandleTouchArea: {
    width: '100%',
    paddingTop: 8,
    paddingBottom: 4,
    alignItems: 'center',
    backgroundColor: '#ffffff',
  },
  dragHandle: {
    width: 48,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: '#94a3b8',
    marginBottom: 4,
  },
  dragHintRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  dragHintText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#64748b',
  },
  rideSheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  rideSheetTitle: {
    fontSize: 16,
    fontWeight: '900',
    color: '#0f172a',
    letterSpacing: -0.3,
  },
  rideSheetSub: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748b',
    marginTop: 1,
  },
  closeSheetBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#eff6ff',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    gap: 4,
    borderWidth: 1,
    borderColor: '#bfdbfe',
  },
  closeSheetBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#1d4ed8',
  },
  rideSheetScroll: {
    flexGrow: 0,
  },
  rideSheetScrollContent: {
    paddingBottom: 60,
  },

  // Confirm Booking Button (CityLinks Signature Blue)
  bookConfirmBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#2563eb',
    marginHorizontal: 16,
    marginTop: 12,
    marginBottom: 8,
    paddingHorizontal: 16,
    paddingVertical: 16,
    borderRadius: 20,
    shadowColor: '#2563eb',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 4,
  },
  bookConfirmTitle: {
    fontSize: 16,
    fontWeight: '900',
    color: '#ffffff',
  },
  bookConfirmSub: {
    fontSize: 12,
    fontWeight: '600',
    color: '#bfdbfe',
    marginTop: 4,
  },

  // 7. CLEAN WHITE & BLUE BOTTOM NAVIGATION BAR
  lightBottomNavBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: 64 + BOTTOM,
    backgroundColor: '#ffffff',
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingBottom: BOTTOM || 4,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: -2 },
    shadowOpacity: 0.05,
    shadowRadius: 6,
    elevation: 6,
    zIndex: 35,
  },
  lightBottomNavItem: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    position: 'relative',
  },
  lightBottomNavLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748b',
    marginTop: 4,
  },
  lightBottomNavLabelActive: {
    color: '#2563eb',
    fontWeight: '800',
  },
  activeUnderline: {
    width: 20,
    height: 2.5,
    borderRadius: 1.5,
    backgroundColor: '#2563eb',
    position: 'absolute',
    bottom: -6,
  },

  // MODALS (WHITE & BLUE)
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.45)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  modalCard: {
    width: '100%',
    backgroundColor: '#ffffff',
    borderRadius: 24,
    padding: 16,
    shadowColor: '#2563eb',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.15,
    shadowRadius: 16,
    elevation: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  modalHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0f172a',
  },
  modalSub: {
    fontSize: 12,
    color: '#64748b',
    marginTop: 4,
  },
  modalCloseCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#f1f5f9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  gpsDetectRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#eff6ff',
    padding: 12,
    borderRadius: 16,
    marginTop: 12,
    marginBottom: 4,
    borderWidth: 1,
    borderColor: '#bfdbfe',
  },
  gpsIconCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#ffffff',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#dbeafe',
  },
  gpsDetectTitle: {
    fontSize: 14,
    fontWeight: '800',
    color: '#1d4ed8',
  },
  gpsDetectSub: {
    fontSize: 12,
    fontWeight: '500',
    color: '#2563eb',
    marginTop: 1,
  },
  modalInputField: {
    backgroundColor: '#f8fafc',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    paddingHorizontal: 16,
    paddingVertical: 12,
    fontSize: 14,
    color: '#0f172a',
    marginTop: 12,
  },
  cityItemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  cityItemRowActive: {
    backgroundColor: '#eff6ff',
  },
  cityItemName: {
    fontSize: 14,
    fontWeight: '700',
    color: '#334155',
    marginLeft: 8,
  },
  cityItemNameActive: {
    color: '#1d4ed8',
    fontWeight: '800',
  },
  hubBadge: {
    backgroundColor: '#2563eb',
    paddingHorizontal: 8,
    paddingVertical: 1,
    borderRadius: 6,
    marginLeft: 8,
  },
  hubBadgeText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#ffffff',
  },
  modalActionsRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 16,
  },
  modalCancelBtn: {
    flex: 1,
    backgroundColor: '#f1f5f9',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  modalCancelBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#64748b',
  },
  modalSaveBtn: {
    flex: 1,
    backgroundColor: '#2563eb',
    borderRadius: 14,
    paddingVertical: 12,
    alignItems: 'center',
    shadowColor: '#2563eb',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 3,
  },
  modalSaveBtnText: {
    fontSize: 14,
    fontWeight: '800',
    color: '#ffffff',
  },
  chatModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    justifyContent: 'flex-end',
  },

  // AUTHENTIC WHATSAPP CHAT MODAL STYLES (#075E54 & #EFEAE2)
  waModalContainer: {
    backgroundColor: '#efeae2',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    height: '80%',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
  },
  waHeader: {
    backgroundColor: '#075e54',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 12,
  },
  waHeaderLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
  },
  waHeaderBackBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(255,255,255,0.15)',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 8,
  },
  waAvatarContainer: {
    position: 'relative',
  },
  waAvatarCircle: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#054c44',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.25)',
  },
  waOnlineDot: {
    position: 'absolute',
    bottom: 0,
    right: 0,
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#25D366',
    borderWidth: 2,
    borderColor: '#075e54',
  },
  waHeaderTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#ffffff',
  },
  waHeaderSubtitle: {
    fontSize: 12,
    fontWeight: '600',
    color: '#a7f3d0',
    marginTop: 1,
  },
  waHeaderRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  waHeaderIconBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(255,255,255,0.15)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  waNoticeBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#fff3cd',
    borderBottomWidth: 1,
    borderBottomColor: '#ffeeba',
    paddingVertical: 8,
    paddingHorizontal: 12,
    gap: 8,
  },
  waNoticeText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#856404',
    textAlign: 'center',
  },
  waMessagesScroll: {
    flex: 1,
    backgroundColor: '#efeae2',
  },
  waEmptyState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 50,
    paddingHorizontal: 24,
  },
  waEmptyIconCircle: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: '#ffffff',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 3,
    elevation: 2,
  },
  waEmptyTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#1e293b',
  },
  waEmptySubtitle: {
    fontSize: 12,
    color: '#475569',
    textAlign: 'center',
    marginTop: 4,
    lineHeight: 18,
    maxWidth: 280,
  },
  waBubbleRow: {
    marginBottom: 8,
    maxWidth: '84%',
  },
  waBubbleRowMe: {
    alignSelf: 'flex-end',
  },
  waBubbleRowOther: {
    alignSelf: 'flex-start',
  },
  waBubble: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 2,
    elevation: 1,
  },
  waBubbleMe: {
    backgroundColor: '#dcf8c6',
    borderTopRightRadius: 2,
  },
  waBubbleOther: {
    backgroundColor: '#ffffff',
    borderTopLeftRadius: 2,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  waSenderLabel: {
    fontSize: 12,
    fontWeight: '800',
    color: '#075e54',
    marginBottom: 4,
  },
  waMessageText: {
    fontSize: 14,
    color: '#0f172a',
    fontWeight: '500',
    lineHeight: 20,
  },
  waMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    marginTop: 4,
    gap: 4,
  },
  waTimeText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748b',
  },
  waCheckmark: {
    fontSize: 12,
    fontWeight: '800',
    color: '#34b7f1',
  },
  waChipsContainer: {
    paddingVertical: 8,
    backgroundColor: 'rgba(255,255,255,0.95)',
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
  },
  waChip: {
    backgroundColor: '#f1f5f9',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  waChipText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
  },
  waInputBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: Platform.OS === 'ios' ? 24 : 12,
    backgroundColor: '#ffffff',
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    gap: 8,
  },
  waInputWrapper: {
    flex: 1,
    backgroundColor: '#f1f5f9',
    borderRadius: 22,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    paddingHorizontal: 16,
    paddingVertical: 4,
  },
  waTextInput: {
    fontSize: 14,
    color: '#0f172a',
    paddingVertical: 8,
  },
  waSendBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: '#25D366',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#25D366',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.3,
    shadowRadius: 3,
    elevation: 3,
  },
  waSendBtnDisabled: {
    backgroundColor: '#cbd5e1',
    shadowOpacity: 0,
    elevation: 0,
  },

  // PASSENGER RIDES OVERLAY (ONGOING RIDE & RIDE HISTORY)
  passengerRidesOverlay: {
    position: 'absolute',
    top: 0,
    bottom: 64 + BOTTOM,
    left: 0,
    right: 0,
    backgroundColor: '#f8fafc',
    zIndex: 60,
    elevation: 30,
  },
  passengerRidesHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  passengerRidesTitle: {
    fontSize: 16,
    fontWeight: '900',
    color: '#0f172a',
  },
  passengerRidesSub: {
    fontSize: 12,
    fontWeight: '500',
    color: '#64748b',
    marginTop: 1,
  },
  ridesRefreshBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#eff6ff',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#bfdbfe',
  },
  ridesCloseBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#f1f5f9',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  ridesSubTabRow: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    backgroundColor: '#ffffff',
  },
  ridesSubTabBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 12,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 8,
  },
  ridesSubTabBtnActive: {
    backgroundColor: '#eff6ff',
    borderColor: '#2563eb',
  },
  ridesSubTabText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#64748b',
  },
  ridesSubTabTextActive: {
    color: '#2563eb',
    fontWeight: '800',
  },
  ridesCountPill: {
    backgroundColor: '#16a34a',
    borderRadius: 12,
    paddingHorizontal: 8,
    paddingVertical: 1,
  },
  ridesCountPillText: {
    fontSize: 12,
    fontWeight: '900',
    color: '#ffffff',
  },

  // Ongoing Ride Card
  activeRideCard: {
    backgroundColor: '#ffffff',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 6,
    elevation: 3,
  },
  activeRideStatusBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  pulsingStatusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  activeRideStatusText: {
    fontSize: 12,
    fontWeight: '800',
  },
  activeRideBookingId: {
    fontSize: 12,
    fontWeight: '800',
    color: '#64748b',
  },
  otpBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#f0fdf4',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#dcfce7',
  },
  otpBannerLabel: {
    fontSize: 12,
    fontWeight: '800',
    color: '#15803d',
  },
  otpBannerCode: {
    fontSize: 24,
    fontWeight: '900',
    color: '#166534',
    letterSpacing: 2,
    marginTop: 4,
  },
  otpSafetyBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#ffffff',
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#bbf7d0',
  },
  otpSafetyText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#15803d',
  },
  otpPendingBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#fffbeb',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#fef3c7',
  },
  otpPendingLabel: {
    fontSize: 12,
    fontWeight: '800',
    color: '#b45309',
  },
  otpPendingSub: {
    fontSize: 12,
    fontWeight: '500',
    color: '#92400e',
    marginTop: 4,
    lineHeight: 16,
  },
  otpCancelledBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#fff1f2',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#ffe4e6',
  },
  otpCancelledLabel: {
    fontSize: 12,
    fontWeight: '800',
    color: '#e11d48',
  },
  otpCancelledSub: {
    fontSize: 12,
    fontWeight: '500',
    color: '#be123c',
    marginTop: 4,
    lineHeight: 16,
  },
  ongoingDriverBox: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  ongoingDriverAvatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#2563eb',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ongoingDriverName: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0f172a',
  },
  ongoingDriverCar: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748b',
    marginTop: 1,
  },
  ongoingDriverRating: {
    fontSize: 12,
    fontWeight: '700',
    color: '#f59e0b',
    marginTop: 4,
  },
  ongoingFareLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#64748b',
  },
  ongoingFareValue: {
    fontSize: 16,
    fontWeight: '900',
    color: '#0f172a',
    marginTop: 1,
  },
  ongoingRouteBox: {
    padding: 16,
    backgroundColor: '#fafafa',
  },
  routeItemRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  routeDotGreen: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#16a34a',
    marginTop: 4,
  },
  routePinRed: {
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: '#ef4444',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  routePointLabel: {
    fontSize: 12,
    fontWeight: '800',
    color: '#94a3b8',
  },
  routePointAddress: {
    fontSize: 14,
    fontWeight: '600',
    color: '#1e293b',
    marginTop: 1,
  },
  routeConnectorLine: {
    width: 2,
    height: 16,
    backgroundColor: '#cbd5e1',
    marginLeft: 4,
    marginVertical: 4,
  },
  ongoingActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    gap: 8,
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
    backgroundColor: '#ffffff',
  },
  ongoingActionBtnCall: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#16a34a',
    paddingVertical: 12,
    borderRadius: 12,
    gap: 4,
  },
  ongoingActionBtnCallText: {
    fontSize: 14,
    fontWeight: '800',
    color: '#ffffff',
  },
  ongoingActionBtnChat: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#dcf8c6',
    borderWidth: 1,
    borderColor: '#86efac',
    paddingVertical: 12,
    borderRadius: 12,
    gap: 4,
  },
  ongoingActionBtnChatText: {
    fontSize: 14,
    fontWeight: '800',
    color: '#075e54',
  },
  ongoingActionBtnTrack: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    paddingVertical: 12,
    borderRadius: 12,
    gap: 4,
  },
  ongoingActionBtnTrackText: {
    fontSize: 14,
    fontWeight: '800',
    color: '#2563eb',
  },
  ongoingCancelLink: {
    alignItems: 'center',
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
    backgroundColor: '#ffffff',
  },
  ongoingCancelLinkText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#ef4444',
  },
  findAnotherRideBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#2563eb',
    paddingVertical: 12,
    borderRadius: 12,
    gap: 8,
  },
  findAnotherRideBtnText: {
    fontSize: 14,
    fontWeight: '800',
    color: '#ffffff',
  },

  // Empty ongoing view
  emptyOngoingBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 60,
    paddingHorizontal: 24,
    backgroundColor: '#ffffff',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  emptyOngoingIconCircle: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: '#f1f5f9',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  emptyOngoingTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#1e293b',
  },
  emptyOngoingSubtitle: {
    fontSize: 14,
    color: '#64748b',
    textAlign: 'center',
    marginTop: 8,
    lineHeight: 20,
    maxWidth: 290,
  },
  emptyBookNowBtn: {
    marginTop: 16,
    backgroundColor: '#2563eb',
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 12,
  },
  emptyBookNowBtnText: {
    fontSize: 14,
    fontWeight: '800',
    color: '#ffffff',
  },

  // History Card
  historyTripCard: {
    backgroundColor: '#ffffff',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 3,
    elevation: 2,
  },
  historyCardTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  historyStatusPill: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  statusCompleted: {
    backgroundColor: '#dcfce7',
  },
  statusCompletedText: {
    color: '#15803d',
  },
  statusCancelled: {
    backgroundColor: '#ffe4e6',
  },
  statusCancelledText: {
    color: '#e11d48',
  },
  historyStatusPillText: {
    fontSize: 12,
    fontWeight: '800',
  },
  historyDateText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748b',
  },
  historyFareText: {
    fontSize: 16,
    fontWeight: '900',
    color: '#0f172a',
  },
  historyRouteBox: {
    backgroundColor: '#f8fafc',
    padding: 12,
    borderRadius: 12,
    marginBottom: 12,
  },
  historyRoutePointRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  historyPickupDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#16a34a',
  },
  historyDropPin: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#ef4444',
    alignItems: 'center',
    justifyContent: 'center',
  },
  historyRouteLine: {
    width: 2,
    height: 10,
    backgroundColor: '#cbd5e1',
    marginLeft: 4,
    marginVertical: 1,
  },
  historyRouteText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
    color: '#334155',
  },
  historyCardBottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  historyDriverName: {
    fontSize: 12,
    fontWeight: '700',
    color: '#0f172a',
  },
  historyDistanceText: {
    fontSize: 12,
    color: '#64748b',
    marginTop: 1,
  },
  bookAgainBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#eff6ff',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#bfdbfe',
    gap: 4,
  },
  bookAgainBtnText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#2563eb',
  },

  // Active indicator dot on Rides tab
  ridesActiveBadgeDot: {
    position: 'absolute',
    top: -2,
    right: -3,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#16a34a',
    borderWidth: 1.5,
    borderColor: '#ffffff',
  },
});

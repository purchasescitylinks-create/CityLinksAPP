import React, { useCallback, useRef, useState, useEffect } from 'react';
import { BOTTOM } from '../../utils/insets';
import {
  View,
  Text,
  TouchableOpacity,
  Image,
  ScrollView,
  StyleSheet,
  Dimensions,
  Animated,
  PanResponder,
  ActivityIndicator,
} from 'react-native';
import {
  Phone,
  Car,
  ShieldCheck,
  KeyRound,
  Navigation,
  ChevronLeft,
  ChevronUp,
  ChevronDown,
  CheckCircle,
  Clock,
  Lock,
  MapPin,
  ExternalLink,
  Send,
  MessageCircle,
} from 'lucide-react-native';
import { ProgressLine } from '../orders/OrderParts';
import { CANCEL_RULE, RIDE_STEPS } from '../../services/rides';

const { height: SCREEN_HEIGHT } = Dimensions.get('window');

// With a driver on the way: the map stays free to see the car
const LOW_HEIGHT = Math.round(SCREEN_HEIGHT * 0.3);

// Default resting stage
const COLLAPSED_HEIGHT = Math.round(SCREEN_HEIGHT * 0.58);

// When pulled up, it goes right up till below the destination entering section
const EXPANDED_HEIGHT = Math.round(SCREEN_HEIGHT * 0.84);

const STAGES = [LOW_HEIGHT, COLLAPSED_HEIGHT, EXPANDED_HEIGHT];
const HINTS = ['Pull up for the code and details', 'Pull up for full details', 'Pull down to collapse'];

export type RideBookingStatus =
  | 'IDLE'
  | 'REQUESTED'
  | 'ACCEPTED'
  | 'ONGOING'
  | 'DESTINATION_REACHED'
  | 'COMPLETED'
  | 'CANCELLED';

interface DriverStatusSheetProps {
  bookingId?: string;
  driverName: string;
  driverCar: string;
  driverPlate: string;
  driverImage: any;
  driverPhone?: string;
  driverLocation?: string;
  ratePerKm?: number;
  baseFare?: number;
  totalFare?: string | number;
  distanceKm?: number;
  otp?: string | null;
  vehicleType?: string;
  pickupAddress?: string;
  destinationAddress?: string;
  bookingStatus?: RideBookingStatus;
  isOtpVerified?: boolean;
  onRequestRide?: () => void;
  isRequesting?: boolean;
  canCancel?: boolean;
  onCall: () => void;
  onMessage?: () => void;
  onStartRide?: () => void;
  onCancel: () => void;
  onChangeDriver?: () => void;
  onTrackGoogleMaps?: () => void;
}

export const DriverStatusSheet: React.FC<DriverStatusSheetProps> = ({
  bookingId,
  driverName,
  driverCar,
  driverPlate,
  driverImage,
  driverPhone = '',
  driverLocation,
  ratePerKm = 22,
  baseFare = 40,
  totalFare = 140,
  distanceKm = 3.5,
  otp = null,
  vehicleType = '',
  pickupAddress,
  destinationAddress,
  bookingStatus = 'IDLE',
  isOtpVerified = false,
  onRequestRide,
  isRequesting = false,
  canCancel = true,
  onCall,
  onMessage,
  onStartRide,
  onCancel,
  onChangeDriver,
  onTrackGoogleMaps,
}) => {
  // Animated height for pull-up & pull-down
  const animatedHeight = useRef(new Animated.Value(COLLAPSED_HEIGHT)).current;
  const stageRef = useRef(1);
  const [stage, setStage] = useState(1);

  const snapTo = useCallback((to: number) => {
    stageRef.current = Math.max(0, Math.min(STAGES.length - 1, to));
    setStage(stageRef.current);
    Animated.spring(animatedHeight, {
      toValue: STAGES[stageRef.current],
      useNativeDriver: false,
      friction: 8,
      tension: 40,
    }).start();
  }, [animatedHeight]);

  useEffect(() => { if (bookingStatus === 'ACCEPTED') snapTo(0); }, [bookingStatus, snapTo]);

  // PanResponder on the gray bar & drag area
  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, gesture) => Math.abs(gesture.dy) > 5,
      onPanResponderMove: (_, gesture) => {
        const newHeight = STAGES[stageRef.current] - gesture.dy;
        if (newHeight >= LOW_HEIGHT - 30 && newHeight <= EXPANDED_HEIGHT + 20) {
          animatedHeight.setValue(newHeight);
        }
      },
      onPanResponderRelease: (_, gesture) => {
        if (gesture.dy < -25 || gesture.vy < -0.5) {
          snapTo(stageRef.current + 1);
        } else if (gesture.dy > 25 || gesture.vy > 0.5) {
          snapTo(stageRef.current - 1);
        } else if (Math.abs(gesture.dy) < 8) {
          snapTo(stageRef.current === 2 ? 1 : stageRef.current + 1);
        } else {
          snapTo(stageRef.current);
        }
      },
    })
  ).current;

  // Status flags
  const isIdle = bookingStatus === 'IDLE';
  const isRequested = bookingStatus === 'REQUESTED';
  const isAccepted = bookingStatus === 'ACCEPTED';
  const isCancelled = bookingStatus === 'CANCELLED';
  const isApprovedOrBeyond = isAccepted || bookingStatus === 'ONGOING' || isOtpVerified;

  return (
    <Animated.View style={[styles.sheetContainer, { height: animatedHeight }]}>
      {/* 1. INTERACTIVE GRAY DRAG HANDLE BAR (PULL UP / PULL DOWN) */}
      <View {...panResponder.panHandlers} style={styles.dragHandleTouchArea}>
        <View style={styles.dragHandle} />
        <View style={styles.dragHintRow}>
          {stage === 2 ? (
            <ChevronDown size={14} color="#64748b" />
          ) : (
            <ChevronUp size={14} color="#64748b" />
          )}
          <Text style={styles.dragHintText}>
            {HINTS[stage]}
          </Text>
        </View>
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
        bounces={false}
      >
        {/* TOP HEADER: STATUS / TITLE */}
        <View style={styles.headerRow}>
          {onChangeDriver && isIdle && (
            <TouchableOpacity
              activeOpacity={0.7}
              onPress={onChangeDriver}
              style={styles.backBtn}
              accessibilityLabel="Back to drivers list"
            >
              <ChevronLeft size={20} color="#1e293b" />
            </TouchableOpacity>
          )}
          <View style={{ flex: 1 }}>
            <Text style={styles.sheetTitle}>
              {isIdle
                ? 'Review & Request Ride'
                : isRequested
                ? 'Waiting for Driver Approval'
                : isCancelled
                ? 'Ride Cancelled'
                : 'Driver Confirmed & En Route'}
            </Text>
            <Text style={styles.sheetSubtitle}>
              {isIdle
                ? 'Selected driver • Tap Request Ride below'
                : isRequested
                ? `Request sent to ${driverName} • Awaiting response`
                : isCancelled
                ? 'You pay nothing. Choose another driver.'
                : `${driverName} approved your ride! Share OTP upon arrival.`}
            </Text>
          </View>
          <View style={styles.verifiedBadge}>
            <ShieldCheck size={14} color="#2563eb" />
            <Text style={styles.verifiedBadgeText}>Verified</Text>
          </View>
        </View>

        {!isIdle && <ProgressLine steps={RIDE_STEPS} status={bookingStatus} />}

        {/* STATUS BANNER */}
        {isRequested && (
          <View style={styles.requestedNoticeCard}>
            <View className="flex-row items-center gap-2 mb-1">
              <View style={styles.pulseDot} />
              <Text style={styles.requestedNoticeTitle}>Ride Request Sent!</Text>
            </View>
            <Text style={styles.requestedNoticeText}>
              Waiting for {driverName} to approve your request in the driver dashboard.
            </Text>
            <Text style={styles.requestedNoticeText}>Without an answer the request ends after 5 minutes.</Text>
          </View>
        )}

        {isAccepted && (
          <View style={styles.approvedNoticeCard}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 }}>
              <CheckCircle size={16} color="#15803d" />
              <Text style={styles.approvedNoticeTitle}>Ride Approved by {driverName}!</Text>
            </View>
            <Text style={styles.approvedNoticeText}>
              Driver is coming to pick you up. Please share the 4-digit OTP below when your driver arrives.
            </Text>
          </View>
        )}

        {/* 2. DRIVER DETAILS CARD */}
        <View style={styles.sectionCard}>
          <Text style={styles.sectionHeaderLabel}>DRIVER DETAILS</Text>
          <View style={styles.driverMainRow}>
            <View style={styles.avatarWrapper}>
              <Image source={driverImage} style={styles.avatar} />
              <View style={styles.onlineDotBadge}>
                <View style={styles.onlineInnerDot} />
              </View>
            </View>

            <View style={styles.driverCol}>
              <View style={styles.driverNameRow}>
                <Text style={styles.driverNameText}>{driverName}</Text>
                <CheckCircle size={15} color="#2563eb" style={{ marginLeft: 4 }} />
              </View>
              <Text style={styles.driverRoleText}>CityLinks Transport Partner</Text>
              {driverPhone ? <Text style={styles.driverPhoneText}>Ph: {driverPhone}</Text> : null}

              {/* Driver Location */}
              <View style={styles.driverLocationRow}>
                <MapPin size={12} color="#2563eb" />
                <Text style={styles.driverLocationText} numberOfLines={1}>
                  {driverLocation || 'Near you'}
                </Text>
              </View>

              <View style={styles.ratePill}>
                <Text style={styles.ratePillText}>
                  Rate: <Text style={{ fontWeight: '900', color: '#1d4ed8' }}>₹{ratePerKm}/km</Text> • Base: <Text style={{ fontWeight: '900', color: '#1d4ed8' }}>₹{baseFare}</Text>
                </Text>
              </View>
            </View>
          </View>

          {/* Contact Button (Call Driver) */}
          <View style={styles.contactRow}>
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={onCall}
              style={[styles.contactBtn, { flex: 1 }]}
            >
              <Phone size={16} color="#2563eb" />
              <Text style={styles.contactBtnText}>Call Driver</Text>
            </TouchableOpacity>
            {isAccepted && onMessage && (
              <TouchableOpacity activeOpacity={0.8} onPress={onMessage} style={[styles.contactBtn, { flex: 1 }]}>
                <MessageCircle size={16} color="#2563eb" />
                <Text style={styles.contactBtnText}>Chat</Text>
              </TouchableOpacity>
            )}
          </View>

          {/* Google Maps Live Track Connection */}
          {onTrackGoogleMaps && (
            <TouchableOpacity
              activeOpacity={0.85}
              onPress={onTrackGoogleMaps}
              style={styles.trackGoogleMapsBtn}
              accessibilityLabel="Track driver live on Google Maps"
            >
              <Navigation size={15} color="#1d4ed8" />
              <Text style={styles.trackGoogleMapsBtnText}>Track Driver Live on Google Maps</Text>
              <ExternalLink size={13} color="#1d4ed8" />
            </TouchableOpacity>
          )}
        </View>

        {/* 3. VEHICLE DETAILS CARD */}
        <View style={styles.sectionCard}>
          <Text style={styles.sectionHeaderLabel}>VEHICLE DETAILS</Text>
          <View style={styles.vehicleRow}>
            <View style={styles.vehicleIconCircle}>
              <Car size={22} color="#2563eb" />
            </View>

            <View style={{ flex: 1, marginLeft: 12 }}>
              <Text style={styles.vehicleModelText}>{driverCar}</Text>
              <Text style={styles.vehicleTypeText}>
                {vehicleType}
              </Text>
            </View>

            {/* Indian Style Number Plate */}
            <View style={styles.numberPlateBox}>
              <View style={styles.plateIndStripe}>
                <Text style={styles.plateIndText}>IND</Text>
              </View>
              <Text style={styles.plateNumberText}>{driverPlate}</Text>
            </View>
          </View>

          {/* Feature Tags */}
          <View style={styles.vehicleFeaturesRow}>
            <View style={styles.featureChip}>
              <Text style={styles.featureChipText}>✓ Sanitized & Clean</Text>
            </View>
            <View style={styles.featureChip}>
              <Text style={styles.featureChipText}>✓ GPS Monitored</Text>
            </View>
            <View style={styles.featureChip}>
              <Text style={styles.featureChipText}>✓ Digital Meter</Text>
            </View>
          </View>
        </View>

        {/* 4. PRICING & OTP DETAILS (WITH PROPER OTP DISPLAY LOGIC) */}
        <View style={styles.fareSummaryCard}>
          <View style={styles.fareHeaderRow}>
            <View>
              <Text style={styles.fareTitleText}>Pricing Details</Text>
              <Text style={styles.fareFormulaSub}>
                Base Price: ₹{baseFare} • Est. Distance: {distanceKm} km
              </Text>
            </View>
            <View style={styles.totalFareBadge}>
              <Text style={styles.totalFareText}>
                ₹{ratePerKm}/km
              </Text>
            </View>
          </View>

          {/* Boarding OTP Box: Hidden during IDLE/REQUESTED, Revealed upon APPROVED/ACCEPTED */}
          {isApprovedOrBeyond && otp ? (
            <View style={styles.otpBox}>
              <View style={styles.otpLeft}>
                <KeyRound size={20} color="#2563eb" />
                <View style={{ marginLeft: 8 }}>
                  <Text style={styles.otpLabel}>START RIDE OTP</Text>
                  <Text style={styles.otpSub}>Share this 4-digit PIN with driver</Text>
                </View>
              </View>
              <View style={styles.otpCodeBadge}>
                <Text style={styles.otpCodeText}>{otp}</Text>
              </View>
            </View>
          ) : (
            <View style={styles.otpLockedBox}>
              <Lock size={18} color="#64748b" />
              <View style={{ flex: 1, marginLeft: 8 }}>
                <Text style={styles.otpLockedLabel}>OTP PROTECTED</Text>
                <Text style={styles.otpLockedSub}>
                  {isIdle
                    ? 'OTP will appear once you request and driver approves'
                    : 'OTP will be revealed immediately after driver accepts your ride'}
                </Text>
              </View>
            </View>
          )}

          {/* OTP Driver Status Banner */}
          {isApprovedOrBeyond ? (
            <View
              style={[
                styles.otpStatusBanner,
                isOtpVerified ? styles.otpStatusBannerVerified : styles.otpStatusBannerWaiting,
              ]}
            >
              {isOtpVerified ? (
                <>
                  <CheckCircle size={14} color="#15803d" />
                  <Text style={styles.otpStatusTextVerified}>
                    OTP Verified by Driver • Ride Ready to Begin
                  </Text>
                </>
              ) : (
                <>
                  <Lock size={14} color="#b45309" />
                  <Text style={styles.otpStatusTextWaiting}>
                    Driver will enter this OTP ({otp}) in their Transport Dashboard to start trip
                  </Text>
                </>
              )}
            </View>
          ) : null}

          {destinationAddress && (
            <View style={styles.routePreviewRow}>
              <Navigation size={13} color="#2563eb" style={{ marginTop: 4, marginRight: 8 }} />
              <Text style={styles.routePreviewText} numberOfLines={1}>
                To: {destinationAddress}
              </Text>
            </View>
          )}
        </View>

        {/* 5. FOOTER ACTION BUTTONS */}
        <View style={styles.footerActionCol}>
          {/* A: IDLE STATE -> "Request Ride to {driverName}" */}
          {isIdle && (
            <TouchableOpacity
              activeOpacity={0.88}
              onPress={onRequestRide}
              disabled={isRequesting}
              style={styles.requestRideBtn}
            >
              {isRequesting ? (
                <ActivityIndicator size="small" color="#ffffff" />
              ) : (
                <>
                  <Send size={18} color="#ffffff" style={{ marginRight: 8 }} />
                  <Text style={styles.requestRideBtnText}>
                    Request Ride to {driverName}
                  </Text>
                </>
              )}
            </TouchableOpacity>
          )}

          {/* B: REQUESTED STATE -> Waiting indicator */}
          {isRequested && (
            <View style={styles.waitingBtnDisabled}>
              <ActivityIndicator size="small" color="#d97706" style={{ marginRight: 8 }} />
              <Text style={styles.waitingBtnText}>Waiting for {driverName} to approve...</Text>
            </View>
          )}

          {/* C: ACCEPTED STATE -> Driver en route banner */}
          {isAccepted && (
            <View style={styles.driverEnRouteBtn}>
              <Car size={18} color="#1d4ed8" style={{ marginRight: 8 }} />
              <Text style={styles.driverEnRouteBtnText}>
                Driver En Route • Share OTP {otp} when boarding
              </Text>
            </View>
          )}

          {/* SECONDARY BUTTONS ROW */}
          <View style={styles.secondaryActionsRow}>
            {/* Choose another driver button: Allowed in IDLE and REQUESTED, but locked once ACCEPTED */}
            {(isIdle || isCancelled) && onChangeDriver && (
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={onChangeDriver}
                style={styles.changeDriverBtn}
              >
                <Text style={styles.changeDriverBtnText}>Choose Another Driver</Text>
              </TouchableOpacity>
            )}

            {/* Cancel button: In IDLE cancels back; In REQUESTED or ACCEPTED enforces 1-min rule */}
            {isIdle || canCancel ? (
              <TouchableOpacity activeOpacity={0.8} onPress={onCancel} style={[styles.cancelBtn, { flex: 1 }]}>
                <Text style={styles.cancelBtnText}>{isIdle ? 'Back' : isRequested ? 'Cancel Request' : 'Cancel Ride'}</Text>
              </TouchableOpacity>
            ) : isAccepted ? (
              <Text className="flex-1 text-xs text-slate-600 text-center leading-4">{CANCEL_RULE}</Text>
            ) : null}
          </View>
        </View>
      </ScrollView>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  sheetContainer: {
    position: 'absolute',
    bottom: 64 + BOTTOM, // Positioned right above bottom navigation bar
    left: 0,
    right: 0,
    backgroundColor: '#ffffff',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
    shadowColor: '#2563eb',
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.15,
    shadowRadius: 12,
    elevation: 12,
    zIndex: 35,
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
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 4,
    paddingBottom: 32,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 12,
    gap: 8,
  },
  backBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#f1f5f9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetTitle: {
    fontSize: 16,
    fontWeight: '900',
    color: '#0f172a',
    letterSpacing: -0.3,
  },
  sheetSubtitle: {
    fontSize: 12,
    fontWeight: '500',
    color: '#64748b',
    marginTop: 1,
  },
  verifiedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#eff6ff',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#bfdbfe',
    gap: 4,
  },
  verifiedBadgeText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#1d4ed8',
  },

  // Notice banners
  requestedNoticeCard: {
    backgroundColor: '#fef3c7',
    borderRadius: 16,
    padding: 12,
    marginBottom: 12,
    borderWidth: 1.5,
    borderColor: '#fde68a',
  },
  pulseDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#d97706',
  },
  requestedNoticeTitle: {
    fontSize: 14,
    fontWeight: '900',
    color: '#92400e',
  },
  requestedNoticeText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#78350f',
    marginTop: 4,
    lineHeight: 16,
  },
  timerBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 8,
    backgroundColor: '#fef9c3',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderColor: '#fef08a',
  },
  timerBadgeText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#92400e',
  },
  timerExpiredBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 8,
    backgroundColor: '#f1f5f9',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    alignSelf: 'flex-start',
  },
  timerExpiredText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#64748b',
  },
  approvedNoticeCard: {
    backgroundColor: '#dcfce7',
    borderRadius: 16,
    padding: 12,
    marginBottom: 12,
    borderWidth: 1.5,
    borderColor: '#bbf7d0',
  },
  approvedNoticeTitle: {
    fontSize: 14,
    fontWeight: '900',
    color: '#166534',
  },
  approvedNoticeText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#15803d',
    lineHeight: 16,
  },

  // Cards
  sectionCard: {
    backgroundColor: '#ffffff',
    borderRadius: 18,
    padding: 12,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    shadowColor: '#2563eb',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 6,
    elevation: 2,
  },
  sectionHeaderLabel: {
    fontSize: 12,
    fontWeight: '800',
    color: '#64748b',
    marginBottom: 8,
  },
  driverMainRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 12,
  },
  avatarWrapper: {
    position: 'relative',
    marginRight: 12,
  },
  avatar: {
    width: 54,
    height: 54,
    borderRadius: 27,
    borderWidth: 2,
    borderColor: '#bfdbfe',
  },
  onlineDotBadge: {
    position: 'absolute',
    bottom: 0,
    right: 0,
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: '#ffffff',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: '#ffffff',
  },
  onlineInnerDot: {
    width: 9,
    height: 9,
    borderRadius: 4.5,
    backgroundColor: '#2563eb',
  },
  driverCol: {
    flex: 1,
  },
  driverNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  driverNameText: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0f172a',
  },
  driverRoleText: {
    fontSize: 12,
    fontWeight: '500',
    color: '#64748b',
    marginTop: 1,
  },
  driverPhoneText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#475569',
    marginTop: 1,
  },
  driverLocationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 4,
  },
  driverLocationText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#334155',
  },
  ratePill: {
    alignSelf: 'flex-start',
    backgroundColor: '#eff6ff',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#dbeafe',
    marginTop: 4,
  },
  ratePillText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#1e293b',
  },

  // Contact Row
  contactRow: {
    flexDirection: 'row',
    gap: 8,
  },
  contactBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#bfdbfe',
    backgroundColor: '#eff6ff',
    gap: 4,
  },
  contactBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#2563eb',
  },
  trackGoogleMapsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#bfdbfe',
    backgroundColor: '#eff6ff',
    marginTop: 8,
    gap: 8,
  },
  trackGoogleMapsBtnText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#1d4ed8',
  },

  // Vehicle Details
  vehicleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
  },
  vehicleIconCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#eff6ff',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#dbeafe',
  },
  vehicleModelText: {
    fontSize: 14,
    fontWeight: '800',
    color: '#0f172a',
  },
  vehicleTypeText: {
    fontSize: 12,
    fontWeight: '500',
    color: '#64748b',
    marginTop: 1,
  },
  numberPlateBox: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: '#ca8a04',
    borderRadius: 6,
    overflow: 'hidden',
    backgroundColor: '#fef08a',
  },
  plateIndStripe: {
    backgroundColor: '#1d4ed8',
    paddingHorizontal: 4,
    paddingVertical: 4,
    justifyContent: 'center',
    alignItems: 'center',
  },
  plateIndText: {
    fontSize: 12,
    fontWeight: '900',
    color: '#ffffff',
  },
  plateNumberText: {
    fontSize: 12,
    fontWeight: '900',
    color: '#0f172a',
    paddingHorizontal: 4,
    paddingVertical: 4,
  },
  vehicleFeaturesRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    paddingTop: 4,
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
  },
  featureChip: {
    backgroundColor: '#f8fafc',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  featureChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#475569',
  },

  // Fare & OTP Card
  fareSummaryCard: {
    backgroundColor: '#eff6ff',
    borderRadius: 16,
    padding: 12,
    marginBottom: 12,
    borderWidth: 1.5,
    borderColor: '#bfdbfe',
  },
  fareHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  fareTitleText: {
    fontSize: 14,
    fontWeight: '800',
    color: '#1e293b',
  },
  fareFormulaSub: {
    fontSize: 12,
    fontWeight: '600',
    color: '#2563eb',
    marginTop: 1,
  },
  totalFareBadge: {
    backgroundColor: '#2563eb',
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 12,
  },
  totalFareText: {
    fontSize: 16,
    fontWeight: '900',
    color: '#ffffff',
  },

  // OTP Box (Revealed)
  otpBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#ffffff',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: 1.5,
    borderColor: '#2563eb',
  },
  otpLeft: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  otpLabel: {
    fontSize: 12,
    fontWeight: '800',
    color: '#0f172a',
  },
  otpSub: {
    fontSize: 12,
    fontWeight: '500',
    color: '#64748b',
  },
  otpCodeBadge: {
    backgroundColor: '#eff6ff',
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: '#2563eb',
  },
  otpCodeText: {
    fontSize: 16,
    fontWeight: '900',
    color: '#1d4ed8',
    letterSpacing: 3,
  },

  // OTP Box (Locked/Masked)
  otpLockedBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f8fafc',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  otpLockedLabel: {
    fontSize: 12,
    fontWeight: '800',
    color: '#475569',
  },
  otpLockedSub: {
    fontSize: 12,
    fontWeight: '500',
    color: '#64748b',
    marginTop: 1,
  },

  otpStatusBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    marginTop: 8,
  },
  otpStatusBannerWaiting: {
    backgroundColor: '#fef3c7',
    borderWidth: 1,
    borderColor: '#fde68a',
  },
  otpStatusBannerVerified: {
    backgroundColor: '#dcfce7',
    borderWidth: 1,
    borderColor: '#bbf7d0',
  },
  otpStatusTextWaiting: {
    fontSize: 12,
    fontWeight: '700',
    color: '#92400e',
    flex: 1,
  },
  otpStatusTextVerified: {
    fontSize: 12,
    fontWeight: '800',
    color: '#15803d',
    flex: 1,
  },
  routePreviewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#dbeafe',
  },
  routePreviewText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#1e293b',
    flex: 1,
  },

  // Footers
  footerActionCol: {
    gap: 8,
  },
  requestRideBtn: {
    backgroundColor: '#2563eb',
    borderRadius: 16,
    paddingVertical: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#2563eb',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.3,
    shadowRadius: 6,
    elevation: 3,
  },
  requestRideBtnText: {
    fontSize: 14,
    fontWeight: '900',
    color: '#ffffff',
  },
  waitingBtnDisabled: {
    backgroundColor: '#fef3c7',
    borderRadius: 16,
    paddingVertical: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: '#fde68a',
  },
  waitingBtnText: {
    fontSize: 14,
    fontWeight: '800',
    color: '#b45309',
  },
  driverEnRouteBtn: {
    backgroundColor: '#eff6ff',
    borderRadius: 16,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: '#bfdbfe',
  },
  driverEnRouteBtnText: {
    fontSize: 14,
    fontWeight: '800',
    color: '#1d4ed8',
  },
  secondaryActionsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  changeDriverBtn: {
    flex: 1,
    backgroundColor: '#eff6ff',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#bfdbfe',
  },
  changeDriverBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#2563eb',
  },
  cancelBtn: {
    flex: 1,
    backgroundColor: '#f1f5f9',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelBtnDisabled: {
    backgroundColor: '#f8fafc',
    opacity: 0.6,
  },
  cancelBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#475569',
  },
  cancelBtnTextDisabled: {
    fontSize: 12,
    fontWeight: '600',
    color: '#94a3b8',
  },
});

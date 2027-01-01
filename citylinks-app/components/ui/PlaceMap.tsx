import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Text, TouchableOpacity, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { LocateFixed } from 'lucide-react-native';
import { currentPosition, Place } from '../../services/location';
import { useToast } from '../../context/ToastContext';

const WebViewComponent = WebView as any; // its types do not fit this React version
const HAVERI: Place = { latitude: 14.7968, longitude: 75.401 };

/** The pin moves without loading the page again; `setPlace` is called from the app. */
const html = `<!DOCTYPE html><html><head>
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
<style>html,body,#map{margin:0;width:100%;height:100%;background:#e2e8f0}</style></head><body><div id="map"></div>
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<script>
  var send = function (message) { window.ReactNativeWebView.postMessage(JSON.stringify(message)); };
  if (window.L) {
    var map = L.map('map', { attributionControl: false }).setView([${HAVERI.latitude}, ${HAVERI.longitude}], 12);
    var tiles = L.tileLayer('https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', { maxZoom: 20 }).addTo(map);
    tiles.once('load', function () { send({ ready: true }); });
    var pin;
    window.setPlace = function (lat, lng, move) {
      if (!pin) pin = L.circleMarker([lat, lng], { radius: 10, color: '#ffffff', weight: 3, fillColor: '#2563eb', fillOpacity: 1 }).addTo(map);
      pin.setLatLng([lat, lng]);
      if (move) map.setView([lat, lng], Math.max(map.getZoom(), 15));
    };
    map.on('click', function (e) { send({ latitude: e.latlng.lat, longitude: e.latlng.lng }); });
    send({ started: true });
  } else { send({ failed: true }); }
</script></body></html>`;

/** A map to press a point on, with a button for the place of the phone */
export function PlaceMap({ place, onPick, height = 240 }: { place: Place | null; onPick: (place: Place) => void; height?: number }) {
  const { showError } = useToast();
  const web = useRef<WebView>(null);
  const pressed = useRef<Place | null>(null);
  const [started, setStarted] = useState(false);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [finding, setFinding] = useState(false);

  useEffect(() => {
    if (!started || !place) return;
    // A point pressed on the map is already in view; others need the map to move there.
    web.current?.injectJavaScript(`setPlace(${place.latitude}, ${place.longitude}, ${place !== pressed.current}); true;`);
  }, [started, place]);

  useEffect(() => {
    if (state !== 'loading') return;
    const timer = setTimeout(() => setState((now) => (now === 'loading' ? 'ready' : now)), 15_000); // a tile that never comes
    return () => clearTimeout(timer);
  }, [state]);

  const locate = async () => {
    setFinding(true);
    try {
      onPick(await currentPosition());
    } catch (err: any) {
      showError(err.message);
    }
    setFinding(false);
  };

  return (
    <View>
      <TouchableOpacity accessibilityRole="button" disabled={finding} onPress={() => { void locate(); }} className="flex-row items-center self-start min-h-[44px]">
        {finding ? <ActivityIndicator size="small" color="#2563eb" /> : <LocateFixed size={16} color="#2563eb" />}
        <Text className="ml-1.5 text-xs font-bold text-blue-700">{finding ? 'Finding your location…' : 'Use my location'}</Text>
      </TouchableOpacity>
      <View style={{ height }} className="rounded-2xl overflow-hidden border border-slate-200 bg-slate-200">
        <WebViewComponent
          ref={web} source={{ html, baseUrl: 'https://www.linkbek.com' }} originWhitelist={['*']} nestedScrollEnabled accessibilityLabel="Map"
          style={{ backgroundColor: '#e2e8f0' }} onError={() => setState('failed')}
          onMessage={({ nativeEvent }: { nativeEvent: { data: string } }) => {
            const message = JSON.parse(nativeEvent.data);
            if (message.started) setStarted(true);
            else if (message.ready) setState('ready');
            else if (message.failed) setState('failed');
            else {
              pressed.current = message;
              onPick(message);
            }
          }}
        />
        {state !== 'ready' && (
          <View pointerEvents={state === 'failed' ? 'auto' : 'none'} className="absolute inset-0 items-center justify-center bg-slate-200/90 px-6">
            {state === 'loading' && <ActivityIndicator size="large" color="#2563eb" />}
            <Text className="text-xs font-semibold text-slate-700 mt-2 text-center">{state === 'loading' ? 'Loading the map…' : 'The map did not load. Check your internet, or use your location.'}</Text>
          </View>
        )}
      </View>
    </View>
  );
}

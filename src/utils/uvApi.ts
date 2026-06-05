import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { UVHourData } from '../types';

export interface WeatherNow {
  temp: number;       // 섭씨
  humidity: number;   // %
  emoji: string;
  label: string;
}

export interface UVApiResult {
  currentUVIndex: number;
  hourlyData: UVHourData[];
  weather: WeatherNow | null;
}

function getUVColor(uv: number): string {
  if (uv <= 2) return '#e1e3e4';
  if (uv <= 5) return '#ffe171';
  if (uv <= 7) return '#FFD600';
  if (uv <= 9) return '#FF9500';
  return '#ba1a1a';
}

// WMO weather code → 한글 라벨 + 이모지 (open-meteo 기준)
function weatherInfo(code: number): { emoji: string; label: string } {
  if (code === 0) return { emoji: '☀️', label: '맑음' };
  if (code === 1) return { emoji: '🌤️', label: '대체로 맑음' };
  if (code === 2) return { emoji: '⛅', label: '구름 조금' };
  if (code === 3) return { emoji: '☁️', label: '흐림' };
  if (code === 45 || code === 48) return { emoji: '🌫️', label: '안개' };
  if (code >= 51 && code <= 57) return { emoji: '🌦️', label: '이슬비' };
  if (code >= 61 && code <= 67) return { emoji: '🌧️', label: '비' };
  if (code >= 71 && code <= 77) return { emoji: '🌨️', label: '눈' };
  if (code >= 80 && code <= 82) return { emoji: '🌦️', label: '소나기' };
  if (code === 85 || code === 86) return { emoji: '🌨️', label: '눈 소나기' };
  if (code >= 95) return { emoji: '⛈️', label: '뇌우' };
  return { emoji: '🌡️', label: '날씨' };
}

const SEOUL = { lat: 37.5665, lon: 126.978 };

// 위치는 한 번만 가져와 캐시(메모리 + AsyncStorage)에서 재사용한다.
// 지역 단위(소수점 2자리 ≈ 1km)면 충분하므로 정확한 좌표는 저장하지 않는다.
const LOCATION_KEY = 'cachedLocation';
const LOCATION_TTL = 60 * 60 * 1000; // 1시간
let cachedLocation: { lat: number; lon: number } | null = null;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, rej) => setTimeout(() => rej(new Error('timeout')), ms)),
  ]);
}

export async function getUserLocation(): Promise<{ lat: number; lon: number }> {
  // 1) 메모리 캐시 — 앱 실행 중 재요청 시 즉시 반환
  if (cachedLocation) return cachedLocation;

  // 2) 저장된 캐시 — TTL 이내면 GPS를 다시 켜지 않음
  try {
    const stored = await AsyncStorage.getItem(LOCATION_KEY);
    if (stored) {
      const p = JSON.parse(stored);
      if (typeof p?.lat === 'number' && typeof p?.lon === 'number' &&
          typeof p?.ts === 'number' && Date.now() - p.ts < LOCATION_TTL) {
        cachedLocation = { lat: p.lat, lon: p.lon };
        return cachedLocation;
      }
    }
  } catch {}

  // 3) 실제 측정 — 모든 호출에 타임아웃을 걸어 어떤 경우에도 멈추지 않게 한다.
  try {
    // (a) 기기 위치 서비스(GPS)가 꺼져 있으면 측정이 무한 대기할 수 있으므로 먼저 확인
    const enabled = await Location.hasServicesEnabledAsync();
    if (!enabled) return SEOUL;

    // (b) 권한 요청 (거부 시 서울 폴백)
    const { status } = await Location.requestForegroundPermissionsAsync();
    if (status !== 'granted') return SEOUL;

    let coords: { latitude: number; longitude: number } | null = null;

    // (c) 최근 위치(5분 이내) 우선 사용. getLastKnownPositionAsync 는 자체 타임아웃이
    //     없어 드물게 멈출 수 있으므로 3초 상한을 둔다(무한 로딩 방지).
    try {
      const last = await withTimeout(
        Location.getLastKnownPositionAsync({ maxAge: 5 * 60 * 1000 }),
        3000,
      );
      if (last) coords = last.coords;
    } catch {}

    // (d) 최근 위치가 없으면 새로 측정.
    //     실기기 콜드 GPS fix 는 5초로는 부족하고, Low 정확도는 네트워크 공급자만
    //     써서 실내에서 fix 를 못 받는 경우가 많다 → Balanced + 넉넉한 타임아웃.
    if (!coords) {
      const pos = await withTimeout(
        Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
        10000,
      );
      coords = pos.coords;
    }

    const region = {
      lat: Math.round(coords.latitude * 100) / 100,
      lon: Math.round(coords.longitude * 100) / 100,
    };
    cachedLocation = region;
    AsyncStorage.setItem(LOCATION_KEY, JSON.stringify({ ...region, ts: Date.now() })).catch(() => {});
    return region;
  } catch {
    // 측위 실패/타임아웃 → 서울 폴백 (캐싱하지 않아 다음에 재시도)
    return SEOUL;
  }
}

export async function fetchUVData(lat: number, lon: number): Promise<UVApiResult> {
  // UV + 실제 날씨(기온/습도/날씨코드)를 한 번에 받는다 (같은 무료 API, 키 불필요).
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
    `&current=uv_index,temperature_2m,relative_humidity_2m,weather_code&hourly=uv_index&timezone=auto&forecast_days=1`;

  // fetch 와 res.json() 본문 읽기까지 9초로 한 번에 묶는다(무한 로딩 방지).
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return parseUVData(data);
  } finally {
    clearTimeout(timer);
  }
}

function parseUVData(data: any): UVApiResult {
  const currentUVIndex = Math.round(data.current?.uv_index ?? 0);

  const times: string[] = data.hourly?.time ?? [];
  const uvValues: number[] = data.hourly?.uv_index ?? [];
  const now = new Date();
  const nowHour = now.getHours();

  // 오늘 06~23시 전 구간을 돌려주어 스와이프로 볼 수 있게 하고, 현재 시각을 표시(isNow).
  const hourlyData: UVHourData[] = times
    .map((t, i) => ({ d: new Date(t), uv: Math.max(0, Math.round(uvValues[i])) }))
    .filter(({ d }) => {
      const sameDay = d.getFullYear() === now.getFullYear() &&
        d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
      return sameDay && d.getHours() >= 6 && d.getHours() <= 23;
    })
    .map(({ d, uv }) => ({
      hour: `${d.getHours()}시`,
      uvIndex: uv,
      bgColor: getUVColor(uv),
      isNow: d.getHours() === nowHour,
    }));

  // 실제 날씨
  const c = data.current ?? {};
  let weather: WeatherNow | null = null;
  if (typeof c.temperature_2m === 'number') {
    const wi = weatherInfo(Number(c.weather_code ?? -1));
    weather = {
      temp: Math.round(c.temperature_2m),
      humidity: Math.round(c.relative_humidity_2m ?? 0),
      emoji: wi.emoji,
      label: wi.label,
    };
  }

  return { currentUVIndex, hourlyData, weather };
}

export function getMockUVData(): UVApiResult {
  const h = new Date().getHours();
  const all = [
    { hour: '6시', uvIndex: 0 }, { hour: '7시', uvIndex: 1 }, { hour: '8시', uvIndex: 2 },
    { hour: '9시', uvIndex: 4 }, { hour: '10시', uvIndex: 6 }, { hour: '11시', uvIndex: 8 },
    { hour: '12시', uvIndex: 10 }, { hour: '13시', uvIndex: 11 }, { hour: '14시', uvIndex: 9 },
    { hour: '15시', uvIndex: 7 }, { hour: '16시', uvIndex: 5 }, { hour: '17시', uvIndex: 3 },
    { hour: '18시', uvIndex: 2 }, { hour: '19시', uvIndex: 1 }, { hour: '20시', uvIndex: 0 },
    { hour: '21시', uvIndex: 0 }, { hour: '22시', uvIndex: 0 }, { hour: '23시', uvIndex: 0 },
  ];
  const hourlyData: UVHourData[] = all.map((x) => ({
    hour: x.hour,
    uvIndex: x.uvIndex,
    bgColor: getUVColor(x.uvIndex),
    isNow: x.hour === `${h}시`,
  }));
  const nowData = all.find((x) => x.hour === `${h}시`);
  return {
    currentUVIndex: nowData?.uvIndex ?? 0,
    hourlyData,
    weather: { temp: 23, humidity: 55, emoji: '☀️', label: '맑음' },
  };
}

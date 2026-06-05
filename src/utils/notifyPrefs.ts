// 알림 방식 설정 — TimerScreen(표시)과 useAbsenceTracker(채널 생성)가 공유한다.
// 한 곳에서 관리해 옵션 인덱스가 두 파일에서 어긋나는 일을 막는다.

export const TIMER_SOUND_KEY = 'timerSound';

// 벨소리 옵션 제거: 단순 기본음 / 진동만 / 무음 세 가지.
export const SOUND_OPTIONS = ['🔔 기본음', '📳 진동만', '🔕 무음'] as const;

export interface SoundModeSpec {
  channelId: string;   // Android 채널은 생성 후 설정 변경 불가 → 모드별 별도 채널
  sound: boolean;      // 시스템 기본 알림음 사용 여부
  vibration: boolean;
  high: boolean;       // importance HIGH(헤드업 배너) 여부
}

// SOUND_OPTIONS 와 같은 순서.
export const SOUND_MODES: SoundModeSpec[] = [
  { channelId: 'absence_default', sound: true,  vibration: true,  high: true  }, // 기본음
  { channelId: 'absence_vibrate', sound: false, vibration: true,  high: true  }, // 진동만
  { channelId: 'absence_silent',  sound: false, vibration: false, high: false }, // 무음
];

export function soundModeAt(idx: number): SoundModeSpec {
  return SOUND_MODES[idx] ?? SOUND_MODES[0];
}

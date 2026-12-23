import type { MeetingSpeechLang } from '../../../shared/types.js';
import { t } from '../../i18n/index.js';

export interface CaptureStatus {
  livestreamActive?: boolean;
  offlineMicActive?: boolean;
  /** In Voice Chat, or recording alone at their own request. */
  usesOwnMic: boolean;
  isMuted: boolean;
  isListening: boolean;
  degradedNotice: string | null;
  lang: MeetingSpeechLang;
}

/** Tells this person whether their own words are being written down right now, and if not, why. */
export function getCaptureStatusText(status: CaptureStatus): string {
  if (status.livestreamActive) return t('📺 Đang nghe & chép lời Tab / Live Stream');
  if (status.offlineMicActive) return `${t('🎙 Đang ghi lời bạn nói bằng AI Offline')} (${status.lang})`;
  if (!status.usesOwnMic) return t('💬 Lời bạn nói chưa được ghi — bấm "Ghi lời tôi", vào Voice Chat, hoặc gõ ghi chú');
  if (status.isMuted) return t('🔇 Mic đang tắt — tạm dừng ghi lời bạn');
  if (status.degradedNotice) return t(status.degradedNotice);
  return `${status.isListening ? t('🎙 Đang ghi lời bạn nói') : t('🎙 Sẵn sàng ghi lời bạn nói')} (${status.lang})`;
}

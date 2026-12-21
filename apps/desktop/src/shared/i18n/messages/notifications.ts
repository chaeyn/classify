import { defineMessages } from '../core'

export const notifications = defineMessages(
  {
    'notifications.mutedHint': 'Unread badges stay visible while muted.',
    'notifications.unmutedHint': 'Get alerts for replies and Workers.',
    'notifications.muteName': 'Mute {name}',
    'notifications.title': 'Desktop alerts',
    'notifications.show': 'Show notifications',
    'notifications.showHint':
      'Get alerts for replies, Workers, and input requests outside the open chat.',
    'notifications.sound': 'Play a sound',
    'notifications.soundHint': 'Plays the system sound subject to Focus and Do Not Disturb.',
    'notifications.preview': 'Show message preview',
    'notifications.previewHint': 'Show the first line or only “New message” when off.',
    'notifications.phonePushIdle': 'Send to phone after the computer is idle for',
    'notifications.phonePushIdleHint':
      'Replies and approvals stay on this Mac while you use it. After this much idle time, they go to your phone.',
    'notifications.phonePushIdleOption': '{minutes} min',
    'notifications.error.phonePushIdle':
      'Phone push idle timeout must be 1, 5, 10, 15, or 30 minutes.',
    'notifications.muteBots': 'Mute bots',
    'notifications.noBots': 'No bots yet. Connect to Classify Server first.',
    'notifications.error.missing': 'Notification settings are missing.',
    'notifications.error.switch': 'Notification setting "{key}" must be on or off.',
    'notifications.error.mutedBots': 'Muted bots must be a list of bot ids.',
    'notifications.error.mutedTeams': 'Muted teams must be a list of session keys.',
  },
  {
    'notifications.mutedHint': '알림을 꺼도 읽지 않은 배지는 표시돼요.',
    'notifications.unmutedHint': '답장과 Worker 소식을 받아요.',
    'notifications.muteName': '{name} 알림 끄기',
    'notifications.title': '데스크톱 알림',
    'notifications.show': '알림 표시',
    'notifications.showHint': '열어 둔 채팅 외의 답장, Worker 결과, 입력 요청을 알려 줘요.',
    'notifications.sound': '소리 재생',
    'notifications.soundHint': '시스템 알림음을 쓰고 집중 모드와 방해 금지를 따라요.',
    'notifications.preview': '메시지 미리보기 표시',
    'notifications.previewHint': '답장 첫 줄을 보여 주고, 끄면 “새 메시지”만 표시해요.',
    'notifications.phonePushIdle': '컴퓨터를 사용하지 않은 뒤 휴대폰으로 보낼 때까지',
    'notifications.phonePushIdleHint':
      '사용 중에는 답장과 승인 요청을 이 Mac에서만 알려 줘요. 이 시간 동안 입력이 없으면 휴대폰으로 보내요.',
    'notifications.phonePushIdleOption': '{minutes}분',
    'notifications.error.phonePushIdle':
      '휴대폰 알림 대기 시간은 1, 5, 10, 15, 30분 중 하나여야 해요.',
    'notifications.muteBots': '봇 알림 끄기',
    'notifications.noBots': '아직 봇이 없어요. 먼저 Classify Server에 연결하세요.',
    'notifications.error.missing': '알림 설정이 없어요.',
    'notifications.error.switch': '알림 설정 "{key}"은(는) 켬 또는 끔이어야 해요.',
    'notifications.error.mutedBots': '알림 끈 봇은 봇 ID 목록이어야 해요.',
    'notifications.error.mutedTeams': '알림 끈 팀은 세션 키 목록이어야 해요.',
  },
)

import { defineMessages } from '../core'

export const voice = defineMessages(
  {
    'voice.readAloud': 'Read aloud',
    'voice.stopReading': 'Stop reading',
    'voice.read.notInstalled':
      'Read aloud needs {program} on Classify Server. The setup guide has the steps.',
    'voice.read.installBuiltin':
      'Read aloud needs the built-in voice engine. Install it with `classify settings set --voice-install`, or use the setup guide.',
    'voice.read.installGpu':
      'Read aloud needs the GPU voice pack. Install it with `classify settings set --voice-install-gpu`, or use the setup guide.',
    'voice.read.noModel':
      'Read aloud needs a {engine} model on Classify Server. The setup guide has the steps.',
    'voice.read.noEngine':
      'No text-to-speech engine is ready on Classify Server. The setup guide has the steps.',
    'voice.read.unspeakable': 'This reply has nothing to read aloud.',
    'voice.read.failed': 'Read aloud failed. {error}',
    'voice.section': 'Voice',
    'voice.intro': 'Talk to bots and hear their replies.',
    'voice.playback.title': 'Playback',
    'voice.autoRead.label': 'Read replies aloud',
    'voice.autoRead.description': 'Automatically read each new bot reply aloud when it finishes.',
    'voice.speaker.label': 'Voice',
    'voice.speaker.description':
      'The built-in engine reads replies in this voice. Seoyeon is a female voice, Minjun a male voice.',
    'voice.speaker.seoyeon': 'Seoyeon',
    'voice.speaker.minjun': 'Minjun',
    'voice.speaker.failed': 'Couldn’t change the voice: {error}',
    'voice.engine.title': 'Voice engine',
    'voice.engine.label': 'Engine',
    'voice.engine.description': 'Where speech becomes text and replies become speech.',
    'voice.engine.builtin': 'Built-in',
    'voice.engine.external': 'External',
    'voice.engine.checkAgain': 'Check again',
    'voice.engine.loadFailed': 'Couldn’t read the voice settings: {error}',
    'voice.builtin.label': 'Built-in engine',
    'voice.builtin.description':
      'Runs on Classify Server with no internet after the install. About 1 GB to download.',
    'voice.builtin.fallback': 'Takes over when the external server is unreachable.',
    'voice.builtin.install': 'Install',
    'voice.builtin.installing': 'Installing…',
    'voice.builtin.progress': '{done} MB of {total} MB',
    'voice.builtin.installed': 'Installed',
    'voice.builtin.unsupported': 'Not available on this system',
    'voice.builtin.failed': 'The install failed: {error}',
    'voice.external.address': 'Server address',
    'voice.external.about':
      'An OpenAI-compatible server, such as your own GPU server or a hosted API. Classify sends audio to /v1/audio/transcriptions and reply text to /v1/audio/speech. Nothing is sent before you save.',
    'voice.external.invalid': 'Enter an address that starts with http:// or https://.',
    'voice.external.key': 'API key (optional)',
    'voice.external.replaceKey': 'Replace API key',
    'voice.external.removeKey': 'Remove key',
    'voice.external.keySaved': 'Key saved',
    'voice.external.reachable': 'Reachable',
    'voice.external.unreachable': 'Unreachable, using the built-in engine',
    'voice.external.failed': 'Couldn’t change the voice engine: {error}',
    'voice.notice.sonioxRemoved':
      'Soniox is no longer supported. Classify deleted the saved Soniox key.',
  },
  {
    'voice.readAloud': '소리 내어 읽기',
    'voice.stopReading': '읽기 중지',
    'voice.read.notInstalled':
      '소리 내어 읽기에는 Classify Server에 {program}이(가) 필요해요. 설정 가이드에 방법이 있어요.',
    'voice.read.installBuiltin':
      '소리 내어 읽기에는 내장 음성 엔진이 필요해요. `classify settings set --voice-install`로 설치하거나 설정 가이드를 확인하세요.',
    'voice.read.installGpu':
      '소리 내어 읽기에는 GPU 음성 팩이 필요해요. `classify settings set --voice-install-gpu`로 설치하거나 설정 가이드를 확인하세요.',
    'voice.read.noModel':
      '소리 내어 읽기에는 Classify Server에 {engine} 모델이 필요해요. 설정 가이드에 방법이 있어요.',
    'voice.read.noEngine':
      'Classify Server에 준비된 음성 합성 엔진이 없어요. 설정 가이드에 방법이 있어요.',
    'voice.read.unspeakable': '이 답장에는 소리 내어 읽을 내용이 없어요.',
    'voice.read.failed': '소리 내어 읽기에 실패했어요. {error}',
    'voice.section': '음성',
    'voice.intro': '봇에게 말로 이야기하고 답장을 들을 수 있어요.',
    'voice.playback.title': '재생',
    'voice.autoRead.label': '답장 자동으로 소리 내어 읽기',
    'voice.autoRead.description': '새 봇 답장이 끝나면 자동으로 소리 내어 읽어요.',
    'voice.speaker.label': '목소리',
    'voice.speaker.description':
      '내장 엔진이 이 목소리로 답장을 읽어요. 서연은 여성, 민준은 남성 목소리예요.',
    'voice.speaker.seoyeon': '서연',
    'voice.speaker.minjun': '민준',
    'voice.speaker.failed': '목소리를 바꾸지 못했어요: {error}',
    'voice.engine.title': '음성 엔진',
    'voice.engine.label': '엔진',
    'voice.engine.description': '말을 글로, 답장을 소리로 바꾸는 곳이에요.',
    'voice.engine.builtin': '내장',
    'voice.engine.external': '외부',
    'voice.engine.checkAgain': '다시 확인',
    'voice.engine.loadFailed': '음성 설정을 읽지 못했어요: {error}',
    'voice.builtin.label': '내장 엔진',
    'voice.builtin.description':
      'Classify Server에서 돌아가고, 설치한 뒤에는 인터넷이 필요 없어요. 내려받는 크기는 약 1 GB예요.',
    'voice.builtin.fallback': '외부 서버에 연결할 수 없을 때 대신 맡아요.',
    'voice.builtin.install': '설치',
    'voice.builtin.installing': '설치 중…',
    'voice.builtin.progress': '{total} MB 중 {done} MB',
    'voice.builtin.installed': '설치됨',
    'voice.builtin.unsupported': '이 시스템에서는 쓸 수 없어요',
    'voice.builtin.failed': '설치하지 못했어요: {error}',
    'voice.external.address': '서버 주소',
    'voice.external.about':
      '직접 운영하는 GPU 서버나 호스팅 API 같은 OpenAI 호환 서버예요. 오디오는 /v1/audio/transcriptions로, 답장 텍스트는 /v1/audio/speech로 보내요. 저장하기 전에는 아무것도 보내지 않아요.',
    'voice.external.invalid': 'http:// 또는 https://로 시작하는 주소를 입력하세요.',
    'voice.external.key': 'API 키 (선택)',
    'voice.external.replaceKey': 'API 키 바꾸기',
    'voice.external.removeKey': '키 삭제',
    'voice.external.keySaved': '키 저장됨',
    'voice.external.reachable': '연결됨',
    'voice.external.unreachable': '연결할 수 없어 내장 엔진을 쓰는 중',
    'voice.external.failed': '음성 엔진을 바꾸지 못했어요: {error}',
    'voice.notice.sonioxRemoved': '이제 Soniox는 지원하지 않아요. 저장된 Soniox 키는 삭제했어요.',
  },
)

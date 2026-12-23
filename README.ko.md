# Classify

**한 방에 모인 내 AI 봇 팀.** 한마디만 남기면 맡을 봇만 답하고 일해요. Classify는 내 컴퓨터에서 돌고, 쓰던 AI 계정을 그대로 써요.

[웹사이트](https://classify.chaeyn.com/ko.html) | [설치](#install) | [가이드](docs/ko/guide/README.md) | [English](README.md)

![Classify 데모: Design이 버튼을 고치고, 글 하나로 Research, Design, Operations에게 일을 맡기면 각자 답해요](docs/assets/demo.gif)

Classify는 무료 오픈소스(Apache-2.0)예요. 봇, 대화, 메모리, 키는 내 Mac이나 Linux 컴퓨터에서 도는 **Classify Server**에 있고, 데스크톱 앱은 그 서버를 보여 주는 창이에요. 마음에 들면 이 저장소에 Star를 눌러 주세요.

## How a team works

1. **팀 채팅에 글을 올려요.** 누구를 부르지 않아도 돼요.
2. **판단하는 모델이 한 번 읽고** 누가 맡을지 정해요.
3. **맡을 봇만 움직여요.** 봇마다 답하기, 일하기, 읽기만, 건너뛰기 중 하나가 정해져요. 기본은 건너뛰기예요. 읽기만 하는 봇은 한 줄만 받아 두고, 보통은 따로 움직이지 않아요.
4. **맡은 봇이 직접 답해요.** 다른 봇이 일을 나눠 했다면 그 결과까지 담아 답해요. `@`로 봇을 부르거나 봇의 글에 답장하면 그 봇만 답해요.

| 정답을 붙인 시험용 글 57개 | 판단하는 모델 Jev가 나눌 때 | 모든 봇이 모든 글을 받을 때(계산값) |
| --- | --- | --- |
| 글 하나에 봇이 움직인 횟수 | 1.1번 | 3.7번 |
| 봇이 읽은 팀 글 가운데 자기와 상관없는 내용 | 7.4% | 58% |

[어떻게 쟀는지 보기 (English)](docs/benchmarks/team-routing.md). Jev를 쓰려면 내 TypeSafe 키가 필요하고(**설정 → 키**), 넣어 두기를 강력히 권장해요. 키가 없거나 Jev가 실패하거나 확신하지 못하면 팀 리더 봇이 정하고, 거기서도 정해지지 않으면 정해진 규칙을 따라요.

엉뚱한 봇이 답했다면 글 메뉴에서 **다른 봇에게 답변 맡기기**를 고르세요. 비슷한 글에 쓸 규칙을 배우고, 되돌릴 수도 있어요.

## What you get

| | |
| --- | --- |
| **긴 일은 Worker가 해요.** 지켜보다가 말을 더 걸거나 터미널을 넘겨받을 수 있어요. | **메일은 내 승인을 기다려요.** 고치거나, 보내거나, 버리면 돼요. |
| ![Mac, 홈 서버, GPU 박스에서 도는 Worker 세 개](images/screenshots/workers-light.png) | ![버리기와 보내기 버튼이 있는 메일 초안](images/screenshots/approval-light.png) |
| **이미 내고 있는 구독**이나 API 키를 써요. | **나와 봇이 함께 쓰는 노트예요.** Obsidian에서도 열려요. |
| ![모델 계정과 사용량](images/screenshots/models-light.png) | ![폴더 옆에 열린 노트](images/screenshots/notes-light.png) |

- **봇마다 따로 있는 메모리:** 방은 같이 쓰지만 메모리는 섞이지 않아요. 노트, 대화, 모델, 역할을 봇마다 따로 가져요.
- **내 어떤 컴퓨터에서든 도는 Worker:** Claude Code, Codex, GitHub Copilot, Kiro, Auggie, Grok Build, Antigravity, Qwen Code, OpenCode, Pi 중 하나를 실행해요. 정해 둔 컴퓨터나 메모리가 남는 컴퓨터로 가요.
- **제시간에 도는 루틴:** 앱을 닫아도 서버가 실행하고 결과를 채팅에 올려요.
- **쓰던 앱:** Gmail, Google Calendar, Google Drive, Slack, Notion, GitHub, Figma, Cloudflare, Flow, iCloud, 그리고 짝지은 Mac을 거치는 iPhone을 연결해요. 다른 앱은 MCP로 더해요.
- **쓰던 모델 계정:** 봇은 Claude, ChatGPT, Grok Build, Antigravity 구독이나 API 키로 대화해요. 사용 한도에 닿으면 정해 둔 순서대로 다음 계정으로 넘어가요.
- **앱을 꺼도 살아 있는 터미널:** 이 컴퓨터와 ssh로 접속한 컴퓨터에서 써요.

스크린샷과 영상은 실제 앱에 지어낸 영어 데이터를 넣어 찍었어요.

## Bring what your AI already knows

쓰던 AI의 기억을 **설정 → 가져오기**에서 옮겨요. 원본은 읽기만 하고, 로그인 정보는 복사하지 않아요.

| 쓰던 AI | 가져오는 것 |
| --- | --- |
| Claude Code, Codex | 메모리와 지침 파일, 직접 만든 스킬. 지난 작업은 끝난 Worker로 열어 볼 수 있어요. |
| Grok Bot | 내보낸 파일 하나로 봇과 메모리, 프로필, 스킬, 루틴. 루틴은 직접 켜기 전까지 꺼져 있어요. |
| OpenClaw | `classify import openclaw`로 봇, 대화, 루틴, 미디어. 시험 실행과 보고서가 있어요. |

## Install

약 5분이 걸려요. 전체 안내: [docs/install.md](docs/install.md) (English).

**쓰던 AI에게 맡기기.** Claude Code나 Codex처럼 내 컴퓨터에서 명령을 실행할 수 있는 AI에게 붙여넣으세요. [설치 문서](INSTALL_FOR_AGENTS.md)를 따라 단계마다 확인하면서 설치해요. 로그인은 직접 하면 돼요.

```text
이 컴퓨터에 Classify를 설치해 줘. 이 문서대로 하면 돼: https://github.com/chaeyn/classify/blob/main/INSTALL_FOR_AGENTS.md
```

**Mac(Apple Silicon)에서.** 데스크톱 앱을 설치해요. 앱을 처음 열 때 이 Mac에 Classify Server를 설치하고 실행하므로 Node나 npm이 필요 없어요.

```sh
curl -fsSL https://classify.chaeyn.com/install.sh | sh
```

[`releases.classify.chaeyn.com`](https://releases.classify.chaeyn.com)에서 서명과 공증을 마친 앱을 내려받아 SHA-512를 확인한 뒤 Applications에 설치해요. `MARU_CHANNEL=beta`는 Beta 라인을 설치해요. 직접 설치하려면 [최신 릴리스](https://github.com/chaeyn/classify/releases/latest)에서 안정 DMG를 내려받으세요. Classify를 열고 **Get started**를 따라가요.

**계속 켜 두는 Linux 서버에서.** Node 24+, npm, `make`, `python3`, C++ 컴파일러가 필요해요.

```sh
curl -fsSL https://classify.chaeyn.com/install.sh | sh -s -- --server --service
classify status
```

설치 스크립트는 GitHub에서 릴리스 소스를 내려받아 `~/.local/share/maru-server`에 서버를 빌드하고 `~/.local/bin/classify`와 `~/.local/bin/maru`(호환 별칭)를 링크해요. Mac에서 `--server`는 앱이 서버를 설치한다는 안내만 출력해요.

**체크아웃에서.** 직접 만든 빌드를 설치하려면 저장소를 clone하고 그 안에서 설치 스크립트를 실행해요: `MARU_SERVER_SOURCE=<checkout> sh scripts/install.sh --server --service`.

**짝짓기와 로그인.** **Get started**에서 **This computer**나 ssh로 접속할 내 서버를 골라요. 직접 짝지으려면 서버에서 `classify device pair <name>`을 실행하고 나온 코드를 앱에 입력해요. 그다음 **Models** 페이지에서 모델 계정을 연결하고 첫 메시지를 보내요.

앱은 스스로 업데이트해요. 연결되지 않으면 **Settings → Connection → Diagnostics**가 원인을 알려 주고 **Copy diagnostics**가 있어요.

## Questions

- **얼마인가요?** Classify는 무료고 유료 요금제가 없어요. 모델 비용만 지금처럼 모델 회사에 내면 돼요.
- **서버가 따로 있어야 하나요?** 아니요. Mac에서는 앱이 Classify Server를 설치하고 실행해요. Mac이 잠들면 봇도 멈추니, 밤에 루틴을 돌리려면 계속 켜 두는 컴퓨터를 쓰세요.
- **밖으로 나가는 건 무엇인가요?** 프롬프트는 내가 고른 모델 회사로, 앱 요청은 그 앱으로 가요. Gmail, Calendar, Drive는 내가 쓰는 Google 게이트웨이를 거치고, 게이트웨이는 내용을 저장하지 않아요. TypeSafe 키를 넣으면 팀 글이 최근 대화, 봇마다 하는 일을 적은 짧은 메모, 내 규칙, 최근에 고친 내용과 함께 TypeSafe로 가요.
- **봇이 묻지 않고 할 수 있는 일은요?** 권한 모드(읽기 전용, 먼저 묻기, 자동 검토, 전체 권한)에 따라 달라요. 다른 사람에게 보내는 메시지는 네 가지 모두에서 내 승인을 기다려요.
- **완성된 제품인가요?** 아직 아니에요. [Status](#status)를 봐 주세요.

## Status

초기 단계예요. 안정 버전을 내고 있지만 버전 사이에 많이 바뀌어요([변경 기록](CHANGELOG.md)). 앱은 Apple Silicon Mac용으로 나와 있고, Classify Server는 macOS와 Linux에서 돌아요. Windows와 Linux용 데스크톱 앱은 없어요. iPhone과 Android 앱은 아직 스토어에 없고, 소스는 [`apps/mobile`](apps/mobile)에 있어요.

## Documents

- [Classify는 이렇게 동작해요](docs/ko/how-classify-works.md): 서버, 기기, 봇, SOUL과 메모리, 커넥터, Worker, 팀, Routine, 승인을 쉬운 말로 설명해요.
- [가이드](docs/ko/guide/README.md): Gmail 연결, Routine 만들기, Worker 실행, 팀 쓰기, Quick chat, 웹 검색 키 설정.
- 영어 문서: [Install Classify](docs/install.md), [set up voice](docs/voice.md), [host your own Google gateway](docs/self-hosting-google-gateway.md).

## How it's built

```mermaid
flowchart LR
  App["데스크톱 앱<br/>Electron, React"]
  subgraph Host["내 컴퓨터"]
    Server["Classify Server<br/>Node, SQLite, 127.0.0.1:8787"]
    Agents["채팅용 에이전트 CLI<br/>Claude Code 등"]
  end
  Workers["Worker와 터미널<br/>이 컴퓨터나 다른 기기에서"]
  Models["모델 계정<br/>구독 또는 API 키"]
  Apps["연결한 앱<br/>Gmail, Slack 등"]

  App <-->|"짝지은 뒤 WebSocket"| Server
  Server <-->|"ACP, Classify 도구는 MCP로"| Agents
  Server -->|"시작하고 지켜봐요"| Workers
  Server --> Models
  Server --> Apps
```

| 구성 요소                                             | 위치                                       |
| ----------------------------------------------------- | ------------------------------------------ |
| 데스크톱 앱 (Electron, React)                         | [`apps/desktop`](apps/desktop)             |
| Classify Server (Node, SQLite)와 `classify` CLI        | [`apps/server`](apps/server)               |
| 프로토콜, runner, 로그인, 공용 패키지                 | [`packages/`](packages)                    |
| 커넥터 카탈로그                                       | [`catalog/`](catalog)                      |
| 내장 스킬과 선택 플러그인                             | [`skills/`](skills), [`plugins/`](plugins) |
| Cloudflare Workers (설치 스크립트, Google 게이트웨이, Connect 릴레이) | [`workers/`](workers)                      |
| 랜딩 페이지 (정적 HTML, CSS, JavaScript)              | [`apps/web`](apps/web)                     |

Claude, Grok Build, Antigravity 구독을 쓰면 Classify Server가 그 에이전트 CLI를 Agent Client Protocol(ACP)로 구동하고, Classify의 도구를 MCP 서버로 넘겨줘요. Claude Code와 Grok Build는 자체 도구를 끈 채 돌아요. Antigravity는 자체 도구도 쓰고, 봇의 권한 모드를 따라요. ChatGPT 로그인이나 API 키를 쓰면 서버가 Classify의 도구를 넘기며 모델을 직접 호출해요.

설계와 결정: [제품](docs/PRODUCT.md), [스펙](docs/specs/) (코드보다 먼저 써요), [ADR](docs/adr/), [디자인 시스템](DESIGN.md).

## Development

Node.js 24 이상이 필요해요 (`.nvmrc`).

```sh
npm ci
npm run check                          # CI와 같은 검사
npm run dev -w @chaeyn/classify-desktop    # 핫 리로드되는 데스크톱 앱
```

Linux에서 Electron이 `chrome-sandbox` 오류로 멈추면 `node_modules/electron/dist/chrome-sandbox`의 소유자를 root로, 모드를 4755로 바꿔요.

릴리스를 만들지 않고 변경을 확인하는 방법과 릴리스 절차: [docs/releasing.md](docs/releasing.md).

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md)와 [AGENTS.md](AGENTS.md)를 보세요. 질문과 아이디어는 GitHub Discussions로 보내요. 보안 문제: [SECURITY.md](SECURITY.md).

## License

[Apache License 2.0](LICENSE). [NOTICE](NOTICE)와 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)를 보세요.

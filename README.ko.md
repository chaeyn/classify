# Classify

[English](README.md)

**한 방에 모인 내 AI 봇 팀.**
한마디만 남기면 맡을 봇만 답하고 일해요. Classify는 내 컴퓨터에서 돌고, 쓰던 AI 계정을 그대로 써요.

![팀 채팅에서 Design, Operations, Research가 각자 맡은 글에 직접 답해요](images/screenshots/team-dark.png)

Classify는 오픈소스(Apache-2.0) AI 워크스페이스예요. 내가 가진 컴퓨터에서 도는 전용 서버 **Classify Server**가 있고, 데스크톱 앱은 이 서버와 대화해요. 봇, 메모리, 키는 서버에 남아요.

웹사이트: [classify.chaeyn.com](https://classify.chaeyn.com). Classify가 쓸 만했다면 이 저장소에 Star를 눌러 주세요. 다른 사람이 찾는 데 도움이 돼요.

## How a team works

1. 팀 채팅에 글을 올려요. 누구를 부르지 않아도 돼요.
2. 판단하는 모델이 글을 한 번 읽고 누가 맡을지 정해요.
3. 맡을 봇만 움직여요. 다른 봇은 건너뛰거나 한 줄만 받아 읽어요.
4. 맡은 봇이 직접 답해요. `@`로 여러 봇을 부르면 각자 맡은 일에 답해요.

판단하는 모델 Jev를 쓰려면 내 TypeSafe 키가 필요해요. 키가 없으면 팀 리더가 정하고, 그것도 안 되면 정해진 규칙을 따라요. 정답을 붙인 시험용 글 57개에서 Jev는 글 하나에 봇을 1.1번 움직였어요. 모든 봇이 모든 글을 받으면 3.7번이에요(계산값). [어떻게 쟀는지 보기 (English)](docs/benchmarks/team-routing.md)

## Demo

![Classify 데모: Dev 봇이 실시간 작업 기록과 함께 불안정한 테스트를 살피는 동안 Worker 세 개가 돌고, 승인 카드가 이메일을 붙잡아 둬요](docs/assets/demo.gif)

Dev 봇에게 테스트가 왜 가끔 실패하는지 물어요. 봇이 파일을 읽고 테스트를 돌리는 동안 다른 컴퓨터에서는 Worker 세 개가 계속 돌고, 답이 오면 작업 기록에 모든 단계가 남아요. Chief of Staff가 쓴 이메일은 승인 카드에서 내 결정을 기다려요. 데스크톱 앱을 지어낸 영어 데모 데이터로 돌려 녹화했고, `npm run readme:gif`로 다시 녹화해요.

## Screenshots

스크린샷은 모두 지어낸 영어 데모 데이터로 찍었어요 (`npm run ui:screenshots`로 다시 찍어요).

|                                                               |                                                           |
| ------------------------------------------------------------- | --------------------------------------------------------- |
| **Workers**: Mac, 메인 기기, GPU 박스에서 도는 일과 그 상세   | **승인 카드**: Gmail 전송이 내 답을 기다려요              |
| ![Workers](images/screenshots/workers-dark.png)               | ![Approval card](images/screenshots/approval-dark.png)    |
| **Models**: 구독, API 키, 사용량 링                           | **Connect apps**: 연결된 앱 넷과 더 연결할 앱             |
| ![Models](images/screenshots/models-dark.png)                 | ![Connect apps](images/screenshots/connect-apps-dark.png) |
| **노트 보관함**과 백링크                                      | **Team**: 봇마다 맡은 일에 직접 답해요                    |
| ![Notes vault](images/screenshots/notes-dark.png)             | ![Team chat](images/screenshots/team-dark.png)            |

라이트 테마: [Workers](images/screenshots/workers-light.png), [Models](images/screenshots/models-light.png), [Notes](images/screenshots/notes-light.png).

## What you get

**봇 팀**

- 봇들이 팀 채팅방 하나를 같이 쓰고, 메모리와 모델, 역할은 봇마다 따로 가져요.
- 엉뚱한 봇이 답했다면 글 메뉴에서 **다른 봇에게 답변 맡기기**를 고르세요. 비슷한 글에 쓸 규칙을 배우고, 되돌릴 수도 있어요.
- Claude Code, Codex, Grok Bot에서 가져와요. 메모리 파일, 직접 만든 스킬, 지난 작업 기록을 옮기고, Grok Bot은 봇째로 옮겨요(루틴은 꺼진 채로 와요). 원본은 읽기만 하고 로그인 정보는 복사하지 않아요.

**AI 워크스페이스**

- 봇과 채팅해요. 실시간 작업 기록, 최대 1 GiB 첨부, 아티팩트 창이 있어요.
- 앱을 종료해도 살아 있는 터미널(tmux)을 로컬과 ssh로 써요.
- Obsidian과 호환되는 보관함에 노트를 두면 모든 봇이 읽고 쓸 수 있어요.

**개인 비서**

- 일정에 따라 도는 Routine, 내 어떤 컴퓨터에서든 긴 일을 맡는 Worker. Worker는 Claude Code, Codex, Copilot, Kiro, Auggie, Grok Build, Antigravity, Qwen Code, OpenCode, Pi 중 하나를 실행해요.
- 커넥터: Gmail, Google Calendar, Google Drive, Notion, GitHub, Slack, Figma, Cloudflare, Flow, iCloud, 그리고 짝지은 Mac을 거치는 iPhone.
- 승인 카드: 메일 전송, 게시, 삭제 같은 바깥으로 나가는 행동은 내 승인을 기다려요.
- 봇마다 SOUL(역할, 범위, 임무)을 갖고, 범위 밖 요청은 어울리는 봇에게 넘겨요.
- Linux 데스크톱 컨테이너와 macOS에서 컴퓨터 사용.

**여러 기기, 여러 구독**

- 서버 하나에 기기 여러 대: 홈 서버, GPU 박스, 내 Mac. Worker는 메모리가 남는 기기로 가요.
- 가진 구독(Claude, ChatGPT/Codex, Copilot, Kiro, Auggie, Grok Build(옛 Cursor), Antigravity)으로 로그인하거나 API 키를 더해요. 봇마다 대체 순서가 있어서, 사용 한도에 닿으면 다음 계정으로 넘어가요.
- 작업 모델(Fast, Standard, Deep, Visual)이 일의 종류마다 모델을 골라요.

## Status

안정 릴리스는 macOS arm64 데스크톱 앱으로 나와요 (현재 버전은 [릴리스](https://releases.classify.chaeyn.com/desktop/0/latest/latest-mac.yml)와 [변경 이력](CHANGELOG.md)을 보세요). Classify Server는 macOS와 Linux에서 돌아요. 상태는 초기예요. 안정 릴리스는 나오지만, 릴리스 사이에 프로젝트가 빠르게 바뀌어요.

## Install

약 5분이 걸려요. 전체 안내: [docs/install.md](docs/install.md) (영어).

**쓰던 AI에게 맡기기.** Claude Code나 Codex처럼 내 컴퓨터에서 명령을 실행할 수 있는 AI에게 붙여넣으세요. GitHub 로그인은 필요 없고, 모델 로그인만 직접 하면 돼요 ([llms.txt](llms.txt)).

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

## Documents

- [Classify는 이렇게 동작해요](docs/ko/how-maru-works.md): 서버, 기기, 봇, SOUL과 메모리, 커넥터, Worker, 팀, Routine, 승인을 쉬운 말로 설명해요.
- [가이드](docs/ko/guide/README.md): Gmail 연결, Routine 만들기, Worker 실행, 팀 쓰기, Quick chat, 웹 검색 키 설정.
- 영어 문서: [Install Classify](docs/install.md), [set up voice](docs/voice.md), [host your own Google gateway](docs/self-hosting-google-gateway.md).

## How it's built

```mermaid
flowchart LR
  App["데스크톱 앱<br/>Electron, React"]
  subgraph Host["내 컴퓨터"]
    Server["Classify Server<br/>Node, SQLite, 127.0.0.1:8787"]
    Agents["에이전트 CLI<br/>ACP로 연결"]
  end
  Other["다른 기기<br/>Worker, 터미널"]
  Models["모델 계정<br/>구독 또는 API 키"]
  Apps["연결한 앱<br/>Gmail, Slack 등"]

  App <-->|"짝지은 뒤 WebSocket"| Server
  Server -->|"Classify 도구를 MCP 서버로"| Agents
  Server --> Other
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
| Cloudflare Workers (설치 스크립트, Google 게이트웨이) | [`workers/`](workers)                      |
| 랜딩 페이지                                           | [`apps/web`](apps/web)                     |

에이전트 CLI는 자체 도구를 끈 채 Agent Client Protocol(ACP)로 구동해요. Classify의 도구는 MCP 서버로 CLI에 전달되므로 모든 행동이 Classify의 권한과 승인을 거쳐요.

설계와 결정: [제품](docs/PRODUCT.md), [스펙](docs/specs/) (코드보다 먼저 써요), [ADR](docs/adr/), [디자인 시스템](DESIGN.md).

## Development

Node.js 24 이상이 필요해요 (`.nvmrc`).

```sh
npm ci
npm run check                          # CI와 같은 검사
npm run dev -w @chaeyn/maru-desktop    # 핫 리로드되는 데스크톱 앱
```

Linux에서 Electron이 `chrome-sandbox` 오류로 멈추면 `node_modules/electron/dist/chrome-sandbox`의 소유자를 root로, 모드를 4755로 바꿔요.

릴리스를 만들지 않고 변경을 확인하는 방법과 릴리스 절차: [docs/releasing.md](docs/releasing.md).

OpenClaw에서 오셨다면: `classify import openclaw`가 봇, 대화, Routine, 미디어를 가져와요. 먼저 dry run과 보고서를 보여 줘요.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md)와 [AGENTS.md](AGENTS.md)를 보세요. 질문과 아이디어는 GitHub Discussions로 보내요. 보안 문제: [SECURITY.md](SECURITY.md).

## License

[Apache License 2.0](LICENSE). [NOTICE](NOTICE)와 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)를 보세요.

# Worker 실행하기

Worker는 Claude Code 같은 코딩 도구가 내 컴퓨터의 터미널에서 돌리는 긴 작업이에요. 리팩터링, 테스트 실행, 빌드처럼 몇 분에서 몇 시간 걸리는 일에 써요. [English](../../guide/run-a-worker.md)

## 시작하기

1. 봇의 채팅에서 **Workers**를 누르거나, 명령 팔레트에서 **Workers**를 골라요.
2. **새 Worker**를 눌러요.
3. 내용을 채워요.
   - **봇**: Worker가 소속될 봇이에요.
   - **프롬프트**: Worker가 할 일이에요.
   - **제목**: 짧은 이름이에요(선택).
   - **기기**: **자동**은 고정 설정으로, 없으면 남은 메모리로 정해요. 직접 고르려면 기기를 골라요.
   - **엔진**: 그 기기에서 **준비됨**인 도구예요.
   - **폴더**: 작업할 위치예요. 기본은 `~`예요.
4. **Worker 시작**을 눌러요.

**Classify Server에 준비된 Worker 엔진이 없어요.**라는 안내가 나오면 **설정 → 설치 점검**을 열어요. 컴퓨터마다 필요한 도구와 설치나 복사 명령이 있어요.

## 작업 규칙

Classify의 코딩 지침은 다음 기본 작업 규칙으로 시작해요.

- 저장소의 규칙(`AGENTS.md`, `CONTRIBUTING.md`, README)을 먼저 읽고 따라요.
- 논리적인 변경마다 따로 커밋해요. 요청하지 않으면 squash나 rebase로 정리하지 않고, AI 공동 작성자 줄이나 `Generated with` 트레일러를 넣지 않아요.
- 파일은 `/tmp`나 홈 폴더가 아니라 봇 폴더(`work/`, `artifacts/`)나 Worker 폴더에 둬요.
- 독립적인 변경마다 Worker 하나를 쓰고, 병렬로 돌면 각 Worker에 자기 브랜치, 워크트리, 폴더를 줘요.
- 바뀐 파일의 검사만 실행하고 전체 검사는 CI에 맡겨요.
- 실제 호스트 이름, IP 주소, 개인 데이터, 실제 앱 스크린샷을 공개 저장소에 넣지 않아요. 지어낸 데이터를 쓰고, 스크린샷은 비공개 gist나 풀 리퀘스트 첨부에 올려요.
- 단순 작업에는 더 싼 모델을, 어려운 설계나 구현에는 더 강한 모델을 써요.

팀의 자체 규칙은 [팀 메모리](use-a-team.md#작업-규칙)에 두고, 위 기본값에 더해요.

## 지켜보기

Worker에는 상태가 있어요. **대기 중**, **실행 중**, **기다리는 중**, **막힘**, **완료**, **실패**, **중지됨**이에요. 열면 Worker 창이 나와요.

- **대화**는 Worker가 한 말과 일을, **터미널**은 터미널을 보여 줘요. 다른 컴퓨터의 Worker 터미널을 보려면 **설정 → 작업 공간**에 그 컴퓨터를 추가하거나, 창에 나온 `tmux attach` 명령을 실행해요.
- 입력창에 **Worker에게 이어서 보내기**로 지시를 보내요.
- **제어하기**를 누르면 터미널에 직접 입력할 수 있고, **제어 돌려주기**로 돌려줘요.
- **중지**는 끝내고, **다시 실행**은 같은 프롬프트로 다시 시작해요.
- **계정 바꾸기**는 Claude Code Worker를 다른 Claude 계정으로 이어서 실행해요.

Worker가 하는 모든 일은 내 승인을 거쳐요. 끝난 Worker는 **완료된 Workers**로 옮겨지고, **숨기기**로 목록에서 치워요.

## Claude 코딩 Worker의 pstack

메인 기기의 Claude Code(`claude`, `claude-code`) 또는 Claude Agent SDK(`claude-sdk`) 코딩 Worker는 기본으로 pstack 0.15.51을 받아요. 서버는 검증된 고정 트리를 데이터 디렉터리에 두고 그 세션에만 불러와요. Claude Code에는 `--plugin-dir`를, SDK에는 로컬 플러그인을 넘기고, 사람의 Claude 설정, 계정 플러그인 설정, 모델, 계정, 권한 모드는 바꾸지 않아요. Claude 설정에 pstack이 이미 켜져 있어도 세션 사본만 불러와 명령이 중복되지 않아요.

새 코딩 Worker 프롬프트는 팀 규칙 앞에 `/pstack:poteto-mode`를 첫 줄로 시작해요. 프롬프트가 이미 슬래시 명령이나 명시적인 스킬 지시로 시작하면 그대로 두고, 그 스킬이 풀리도록 pstack은 불러요. 이어 보내기와 재개 프롬프트에는 이 줄을 넣지 않아요. `classify worker start --without-pstack`은 그 Worker에서 불러오기와 첫 줄을 끄고, `classify worker rerun --id <id> --with-pstack` 또는 `--without-pstack`은 다시 실행할 때 선택을 바꿔요. 플래그가 없으면 이전 선택을 따라요.

`classify worker start`와 `classify worker ls`는 pstack 상태를 보여 줘요. Claude Code는 `active`와 버전, 진입점, SDK는 세션에 플러그인만 넘긴 `loaded`, 끈 경우 `disabled`, 고정 트리를 검증하지 못하면 이유가 있는 `missing`, 조인·ssh 기기나 다른 엔진은 이유가 있는 `unsupported`예요. 명령 Worker, 일반 채팅, 다른 Worker 종류에는 pstack 상태나 프롬프트 변경이 없어요.

## 긴 명령을 Worker로 실행하기

학습, 배치 추론, 평가, 긴 빌드처럼 코딩 에이전트가 아닌 작업은 백그라운드 셸 프로세스로 남기지 말고 명령 Worker로 시작해요:

```bash
classify worker start --kind command --title "Evaluation" --command "python eval.py" --folder ~/work/eval
```

명령 Worker는 메인 기기나 ssh 기기의 터미널에서 명령을 실행해요. 명령은 `$CLASSIFY_WORKER_PROGRESS`(Worker 폴더의 `.classify-progress.md`가 기본값이고 `--progress-file`로 상대 경로를 정해요), `$CLASSIFY_WORKER_ID`, `$CLASSIFY_RUN_DIR`를 받아요. 서버는 `--progress-every`초(기본 10초)마다 진행 파일을 읽어 Worker 창에 Markdown으로 보여 주고, 파일이 없거나 비어 있으면 명령 출력 로그의 마지막 줄을 보여 줘요. 제목, 인라인 코드로 그린 막대, 표, 할 일 목록을 써 보세요. 예: `` `[████░░] 47%` step 470/1000 ``. 폴링하지 않아도 돼요. 보고서가 바뀌면 서버가 Worker를 갱신하고, 종료 코드가 0이면 **완료**, 아니면 **실패**와 종료 코드로 끝나요. 명령 Worker에는 중지, 다시 실행, 터미널만 있고 steer나 후속 입력창은 없어요. 조인된 기기는 아직 명령 Worker를 실행하지 않으니 메인 기기나 ssh 기기를 써요.

## 같은 폴더의 Worker 두 개

같은 기기에서 한 폴더에 Worker가 실행 중이면 그 폴더의 두 번째 Worker는 거부돼요. 다른 폴더에서 시작하거나 `--worktree`(`classify worker start ... --worktree`)로 별도 git worktree를 만들어 시작해요. worktree는 저장소 옆 `wt/<worker id>`에 `worker/<worker id>` 브랜치로 만들어지고 Worker는 그곳에서 실행돼요. `classify settings set --worktree on`은 git 폴더의 Worker에 이 설정을 기본값으로 적용하고, `--no-worktree`는 한 번의 시작에 대해 이를 끄요.

## 팀의 Worker

팀이 시작한 Worker는 **Workers**에 보이고 멤버별로 거를 수 있어요. [팀 쓰기](use-a-team.md)를 보세요.

const en = {
  person: "Alex Kim",
  bots: { chief: "Chief of Staff", research: "Research", dev: "Dev", ops: "Operations", design: "Design" },
  devices: { primary: "Home server", gpu: "GPU box", laptop: "Laptop", mac: "Mac" },
  team: "Launch week",
  room: {
    copy: "Morning. Where are we on the onboarding copy?",
    copyReply: "The final copy is in the file. Two screens still need a screenshot, and I will add them before lunch.",
    status: "@Operations is the status page ready for Friday?",
    statusReply: "Yes. It is live, and the on-call rota covers Friday and Saturday.",
    post: "Friday is launch day. Check how competitors price, and refresh our pricing page.",
    tasks: { research: "Check how competitors price", design: "Refresh the pricing page" },
    results: {
      research: "Two of three competitors charge per seat. The third bills per shipment, from $0.40.",
      design: "The pricing page has three tiers and a yearly switch. Contrast passes in light and dark.",
    },
    steps: {
      research: ["Searched the web for logistics software pricing", "Read three pricing pages"],
      design: ["Read Pricing page.md", "Edited the pricing page draft"],
    },
    report:
      "Both parts are done.\n\n- **Research** compared three competitors. Two charge per seat, and one bills per shipment from $0.40.\n- **Design** refreshed the pricing page with three tiers and a yearly switch.\n\nOne decision for you: should the yearly price show first?",
  },
  chief: {
    before: "What is on for today?",
    beforeReply:
      "Three things need you.\n\n1. The pricing review with Mina at 14:00\n2. The Q3 report, due to Dana today\n3. A yes or no on the Friday launch time",
    ask: "Send Dana the Q3 report with the summary attached.",
    reply: "The email to Dana is ready with both files attached. It goes out when you approve it.",
    summary: "Send the Q3 report to Dana",
    to: "dana.lee@example.com",
    subject: "Q3 report and summary",
    body: "Hi Dana,\n\nHere is the Q3 report with a one-page summary. Revenue is up 12% on the quarter, and the three open risks are listed on page 2.\n\nBest,\nAlex",
  },
  research: {
    ask: "Draft a two-page brief on the mid-size logistics software market.",
    reply:
      "The brief is in your notes under Research: **Logistics market brief**.\n\n- The market grows about 9% a year.\n- Buyers rank integrations above price.\n- Two questions are still open. I listed them at the end.",
    more: "Which competitor should we watch first?",
    moreReply: "The one that bills per shipment. It is the only one that got cheaper this year. I added a short comparison to the brief.",
  },
  dev: {
    before: "Review the export feature branch and fix anything small.",
    beforeReply:
      "I opened a pull request with 2 fixes and 4 review comments: https://github.com/example/app/pull/128\n\nThe CSV header was missing a column, and the PDF export ignored the chosen dates.",
    ask: "Good. The checkout test fails one run in ten. Can you find out why? Get the release build going too.",
    reply:
      "Three Workers are on it. The test fix runs on the GPU box, the Linux package on the home server, and the onboarding check on your Mac. I will report here when each one is done.",
  },
  ops: {
    digest:
      "**Overnight**\n\n- Two disk alerts on the build runners, both cleared by 03:10.\n- One open incident: search is slow, and the on-call engineer has it.\n- The nightly backup finished at 03:12.\n\nNothing needs you before the 10:00 sync.",
    ask: "Check the archive checksum for last night's backup too.",
    reply: "The checksum matches the one recorded at 03:12. I also restored the archive on the GPU box, and it opened cleanly.",
    digestName: "Morning digest",
    digestPrompt: "Summarize overnight alerts, open incidents, and what needs me before the first meeting.",
    backupName: "Nightly backup check",
    backupPrompt: "Verify the nightly backup finished and the archive checksum matches.",
  },
  design: {
    ask: "Which onboarding screens still need work?",
    reply: "Two of nine. The invite screen needs a new picture, and the last one is too long for a small phone.",
  },
  workers: {
    tests: {
      title: "Fix the flaky checkout test",
      progress: "Re-running the suite 20 times. 17 of 20 passed so far.",
      placement: "pinned for this job: the test suite needs the GPU box",
      prompt: "Find why checkout.spec.ts fails one run in ten and fix it.",
      notes: "The test reads the cart total before the discount request returns.\n\n- Waited for the response instead of a fixed 200 ms\n- Added a slow-network case\n\nNow I am running the suite 20 times to be sure.",
    },
    package: {
      title: "Build the Linux package",
      progress: "Packaging, step 3 of 5",
      placement: "the main device",
      prompt: "Build the Linux package from the release branch and run the smoke test.",
    },
    screens: {
      title: "Check the onboarding screens on macOS",
      progress: "Capturing screen 4 of 9",
      placement: "pinned for this job: needs a macOS desktop",
      prompt: "Open the onboarding flow on macOS and capture every screen.",
    },
    prices: {
      title: "Compare three pricing pages",
      progress: "Reading the second of three pages",
      placement: "the main device",
      prompt: "Open the pricing pages of the three competitors in the brief and list what each one charges for.",
    },
    page: {
      title: "Rebuild the pricing page",
      progress: "Checking contrast in dark mode",
      placement: "pinned for this job: needs a macOS desktop",
      prompt: "Rebuild the pricing page with three tiers and a yearly switch.",
    },
    pictures: {
      title: "Retake two onboarding pictures",
      progress: "Saved 1 of 2",
      placement: "pinned for this job: needs a macOS desktop",
      prompt: "Retake the invite and finish screens for the onboarding copy.",
    },
  },
  notes: null,
  note: "Weekly report",
};

const ko = {
  person: "김하늘",
  bots: { chief: "총괄", research: "리서치", dev: "개발", ops: "운영", design: "디자인" },
  devices: { primary: "홈 서버", gpu: "GPU 박스", laptop: "노트북", mac: "Mac" },
  team: "출시 준비",
  room: {
    copy: "좋은 아침! 온보딩 문구는 어디까지 됐어?",
    copyReply: "문구는 다 정리해서 파일에 넣어 뒀어요. 화면 두 개에 들어갈 이미지만 남았는데, 점심 전에 넣을게요.",
    status: "@운영 금요일에 쓸 상태 페이지 준비됐어?",
    statusReply: "네, 지금 열려 있어요. 금요일과 토요일 당직도 정해 뒀어요.",
    post: "금요일에 출시하자. 경쟁사 가격 좀 알아보고, 우리 가격 페이지도 새로 다듬어 줘.",
    tasks: { research: "경쟁사 가격 알아보기", design: "가격 페이지 다듬기" },
    results: {
      research: "세 곳 중 두 곳은 인원수대로 받아요. 나머지 한 곳은 배송 건당 500원부터예요.",
      design: "가격 페이지를 세 가지 요금제로 정리하고 연간 결제 버튼을 넣었어요.",
    },
    steps: {
      research: ["물류 소프트웨어 가격 검색", "가격 페이지 세 곳 읽기"],
      design: ["가격 페이지.md 읽기", "가격 페이지 초안 고치기"],
    },
    report:
      "두 가지 다 끝났어요.\n\n- **리서치**가 경쟁사 세 곳을 비교했어요. 두 곳은 인원수대로 받고, 한 곳은 배송 건당 500원부터 받아요.\n- **디자인**이 가격 페이지를 요금제 세 개로 정리하고 연간 결제 버튼을 넣었어요.\n\n하나만 정해 주세요. 연간 가격을 먼저 보여 줄까요?",
  },
  chief: {
    before: "오늘 뭐 있어?",
    beforeReply:
      "챙기실 일이 세 가지 있어요.\n\n1. 오후 2시 가격 회의\n2. 오늘까지 다은 님께 보낼 3분기 보고서\n3. 금요일 출시 시간 정하기",
    ask: "다은 님한테 3분기 보고서 보내 줘. 요약본도 같이 첨부하고.",
    reply: "다은 님께 보낼 메일을 써 뒀어요. 파일 두 개도 첨부했고, 승인하시면 바로 보낼게요.",
    summary: "다은 님께 3분기 보고서 보내기",
    to: "daeun.lee@example.com",
    subject: "3분기 보고서와 요약본",
    body: "다은 님, 안녕하세요.\n\n3분기 보고서와 한 장짜리 요약본을 보내 드려요. 매출은 지난 분기보다 12% 늘었고, 남은 위험 세 가지는 2쪽에 적었습니다.\n\n김하늘 드림",
  },
  research: {
    ask: "중견기업용 물류 소프트웨어 시장을 두 쪽으로 정리해 줘.",
    reply:
      "노트의 Research 폴더에 **물류 시장 정리**로 넣어 뒀어요.\n\n- 시장은 해마다 9%쯤 커져요.\n- 고객은 가격보다 연동을 먼저 봐요.\n- 아직 답을 못 찾은 질문 두 개는 맨 아래에 적었어요.",
    more: "경쟁사 중에 어디를 먼저 봐야 해?",
    moreReply: "배송 건당 받는 곳이요. 올해 가격을 내린 건 거기뿐이에요. 짧은 비교표도 노트에 넣었어요.",
  },
  dev: {
    before: "내보내기 기능 브랜치 리뷰하고, 작은 건 바로 고쳐 줘.",
    beforeReply:
      "두 군데를 고치고 리뷰를 네 개 남겨서 PR을 올렸어요: https://github.com/example/app/pull/128\n\nCSV 머리글에 열이 하나 빠져 있었고, PDF는 고른 날짜를 무시하고 있었어요.",
    ask: "좋아. 결제 테스트가 열 번에 한 번은 실패하던데 왜 그런지 찾아 줘. 릴리스 빌드도 돌려 주고.",
    reply:
      "Worker 셋이 나눠서 하고 있어요. 테스트는 GPU 박스에서, Linux 패키지는 홈 서버에서, 온보딩 확인은 Mac에서 해요. 하나씩 끝날 때마다 여기에 알려 드릴게요.",
  },
  ops: {
    digest:
      "**밤사이 있었던 일**\n\n- 빌드 서버 디스크 경고가 두 번 있었고, 03:10에 모두 풀렸어요.\n- 검색이 느려진 문제가 하나 남아 있어요. 당직자가 보고 있어요.\n- 야간 백업은 03:12에 끝났어요.\n\n10시 회의 전에 챙기실 일은 없어요.",
    ask: "어젯밤 백업 파일 체크섬도 확인해 줘.",
    reply: "03:12에 기록한 체크섬과 같아요. GPU 박스에서 복원도 해 봤는데 잘 열려요.",
    digestName: "아침 브리핑",
    digestPrompt: "밤사이 온 경고와 진행 중인 장애, 첫 회의 전에 내가 챙길 일을 정리해 줘.",
    backupName: "야간 백업 확인",
    backupPrompt: "야간 백업이 끝났는지, 체크섬이 맞는지 확인해 줘.",
  },
  design: {
    ask: "온보딩 화면 중에 뭐가 남았어?",
    reply: "아홉 개 중 두 개 남았어요. 초대 화면은 이미지를 바꿔야 하고, 마지막 화면은 작은 폰에서 글이 넘쳐요.",
  },
  workers: {
    tests: {
      title: "가끔 실패하는 결제 테스트 고치기",
      progress: "테스트를 20번 다시 돌리는 중. 지금까지 17번 통과했어요.",
      placement: "이 작업은 GPU 박스로 지정: 테스트에 GPU가 필요해요",
      prompt: "checkout.spec.ts가 열 번에 한 번 실패하는 이유를 찾아서 고쳐 줘.",
      notes: "할인 요청이 끝나기 전에 테스트가 장바구니 합계를 읽고 있었어요.\n\n- 200ms를 기다리는 대신 응답을 기다리게 바꿨어요\n- 네트워크가 느린 경우도 추가했어요\n\n확실히 하려고 테스트를 20번 돌리고 있어요.",
    },
    package: {
      title: "Linux 패키지 빌드하기",
      progress: "패키지 만드는 중, 5단계 중 3단계",
      placement: "주 기기",
      prompt: "릴리스 브랜치로 Linux 패키지를 만들고 기본 동작을 확인해 줘.",
    },
    screens: {
      title: "macOS에서 온보딩 화면 확인하기",
      progress: "화면 9개 중 4번째 찍는 중",
      placement: "이 작업은 Mac으로 지정: macOS 화면이 필요해요",
      prompt: "macOS에서 온보딩을 열고 모든 화면을 찍어 줘.",
    },
    prices: {
      title: "가격 페이지 세 곳 비교하기",
      progress: "세 곳 중 두 번째 읽는 중",
      placement: "주 기기",
      prompt: "정리해 둔 경쟁사 세 곳의 가격 페이지를 열고 무엇에 돈을 받는지 적어 줘.",
    },
    page: {
      title: "가격 페이지 다시 만들기",
      progress: "다크 모드에서 글자가 잘 보이는지 확인 중",
      placement: "이 작업은 Mac으로 지정: macOS 화면이 필요해요",
      prompt: "요금제 세 개와 연간 결제 버튼을 넣어 가격 페이지를 다시 만들어 줘.",
    },
    pictures: {
      title: "온보딩 이미지 두 장 다시 찍기",
      progress: "두 장 중 한 장 저장했어요",
      placement: "이 작업은 Mac으로 지정: macOS 화면이 필요해요",
      prompt: "온보딩의 초대 화면과 마지막 화면을 다시 찍어 줘.",
    },
  },
  notes: {
    "주간 보고.md": [
      "# 주간 보고",
      "",
      "내보내기 기능을 출시하고 이슈 14개를 닫았어요. 자세한 내용은 [[내보내기 기능]]에 있어요.",
      "",
      "- [x] 내보내기 PR 리뷰하기",
      "- [x] 다은 님께 3분기 숫자 보내기",
      "- [ ] 리스본 여행 계획하기, [[리스본 여행]] 참고",
      "",
      "시장 조사는 [[물류 시장 정리]]에 있어요. #주간",
    ].join("\n"),
    "Daily/2026-12-22.md": "## 화요일\n\n10시 회의. 가격 회의는 목요일로 옮겼어요.\n\n이어서 볼 것: [[주간 보고]], [[내보내기 기능]].",
    "Projects/내보내기 기능.md": "# 내보내기 기능\n\n보고서 화면에서 CSV와 PDF로 내보내요.\n\n- 담당: 개발 봇\n- 상태: 리뷰 중\n\n[[주간 보고]]에 넣을 것. #프로젝트",
    "Research/물류 시장 정리.md":
      "# 물류 시장 정리\n\n_리서치 봇이 공개 자료 12개를 읽고 썼어요._\n\n## 요약\n\n중견기업용 물류 소프트웨어 시장은 해마다 9%쯤 커져요. 고객은 가격보다 연동을 먼저 봐요.\n\n## 남은 질문\n\n- 온보딩이 가장 빠른 곳은 어디일까요?\n- 쓴 만큼 내는 요금제가 이탈을 줄일까요?\n\n[[주간 보고]]에 넣을 것. #리서치",
    "Travel/리스본 여행.md": "# 리스본 여행\n\n3월에 사흘. 강가 근처 숙소로.\n\n- [ ] 항공권 예약\n- [ ] 숙소 예약\n- [ ] 일정 짜기\n\n[[주간 보고]]에서 챙기는 중. #여행",
    "People/이다은.md": "재무 담당. 분기 숫자를 받아요. [[주간 보고]] 참고.",
  },
  note: "주간 보고",
};

export const TEXT = { en, ko };

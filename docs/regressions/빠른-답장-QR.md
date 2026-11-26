# 빠른 답장(QR) 회귀 방지 규칙

> 이 영역을 수정할 때만 읽는다. 규칙은 실제 사고에서 얻은 불변식이며, 구현이 바뀌면 현재의 올바른 경로만 남도록 갱신한다.

- **QR의 1회용 삽화 지침을 활성 설정에 저장하지 않는다.** — `qr-illustration.ts` → `generateForNode(..., { instruction })`로 전달하고 미디어 매크로는 삽화 파이프에서 결합한다. 후처리·캐릭터 분리·variant 저장도 같은 파이프를 쓴다. 대상 노드는 이미지 요청 전에 확정해 생성 중 분기 이동으로 귀속이 바뀌지 않게 한다.

- **LALib 계산식을 JavaScript 우선순위로 해석하지 않는다.** — `qr-expression.ts`는 원본의 산술 우선순위와 첫 변수에만 허용되는 대입을 별도로 해석한다. 정규식 리터럴은 평가마다 새 객체여야 반복 평가의 `g`/`y` 상태가 다음 항목에 새지 않는다. 이름 붙은 인자의 증감과 부모 변수 대입은 원본에서도 저장 범위가 다르다.

- **메시지 조회는 활성 분기에서 편집 확정 뒤 읽는다.** — `qr-data.ts`는 flush → store 재조회 → `buildChatMessages` 순서를 지킨다. 다른 분기의 노드나 편집 전 텍스트를 번호로 노출하지 않는다. ST 필드가 없는 경우 임의의 파일 ID나 스와이프 정보를 만들어 내지 않는다.

- **클로저 지역 변수를 부모에서 복사해 만들지 않는다.** — `QrScope`의 부모 연결로 가장 가까운 선언을 수정해야 `/var`의 부모 갱신과 `/let`의 가림이 구분된다. 클로저는 `QrValue`로 전달하고 문자열 치환·재파싱으로 함수처럼 실행하지 않는다. 실행 범위 값은 세션 변수 저장에 섞지 않는다.

- **하위 QR 실행은 세션 변수를 다시 읽는 별도 최상위 실행이 아니다.** — `qr-runner.ts`의 `runClosure`는 파이프·호출 인자·반복 변수만 격리하고 세션/전역 변경과 abort를 공유한다. `tests/qr-runtime.test.ts`가 반환 후의 변수와 중첩 인자 격리를 검사한다. 오류로 끝나도 이미 수행한 변수 변경은 finally에서 저장한다.

- **LALib `/re-exec` 결과는 캡처 문자열이 아니라 JSON 매치 객체다.** — EDEN의 `/re-exec first= … | /getat index=1`이 이 계약을 쓴다. `util/qr-script.ts`에서 매치 메타데이터·미일치·원본 플래그를 보존하며 `tests/qr-compatibility.test.ts`로 연결을 검사한다. 전역 플래그를 임의로 추가하지 않는다.

- **`||` 는 파이프 값을 지우는 게 아니다.** — ST 원본에서 `||` 가 막는 것은 "맨 인자를 안 적었을 때 앞 결과를 자동으로 끼워 넣기"뿐이고, 손으로 적은 `{{pipe}}` 는 값을 그대로 읽는다. 우리는 `state.pipe` 를 통째로 비웠고, 그래서 `/input … || /setvar key=x {{pipe}} || /if left={{getvar::x}} right="" rule=eq {: /abort :}` 라는 **가장 흔한 대필/입력 QR 관용구**가 항상 "취소"로 빠졌다(입력값이 저장 전에 증발). → 파이프 값은 항상 이어지고, `breaksPipe` 는 `implicitPipe` 플래그로 **자동 주입만** 끈다(`services/qr-runner.ts`). 남의 문법을 우리 직관으로 요약하지 말고 원본 문서를 확인한다(CLAUDE.md 8).

- **세션에 글을 남기는 새 경로를 만들면 "마무리 파이프"를 반드시 같이 태운다.** — 생성이 끝날 때 도는 후처리는 (1) 저장 원문 정규식 `applyRawRegexToGeneration` (2) `extensions.runGenerationComplete`(자동 번역·삽화·요약·로어북 자동 생성·반복 표현·폰·알림) 두 단계인데, 오랫동안 **소설 뷰·챗 뷰·선채팅 세 곳에만** 복사돼 있었다. 그래서 QR 이 남긴 글(`/sendas` `/comment` `/impersonate`)은 요청 쪽은 같은 `planSessionRequest` 를 쓰면서 결과 쪽만 통째로 갈라져, 마법 신문·가십지·대필에 정규식도 번역도 삽화도 붙지 않았다. → QR 쪽 진입점은 `qr-runner.ts` 의 `appendSessionMessage` + `runGenerationPipe` **한 쌍**. 앞으로 "본문에 글을 붙이는" 경로를 새로 만들면 이 두 단계를 빼먹지 않았는지부터 확인한다. 확장마다 별도 실행 경로를 만들지 않는다.

- **QR 변수는 생성을 넘기기 전에 저장하고, 바꾼 이름만 저장한다.** — ST setvar는 즉시 chat_metadata에 반영되므로 같은 버튼의 `/gen`·`/trigger`·`/send`·`/sendas`·`/impersonate`가 앞 명령의 값을 봐야 한다. 시작 때 복사한 값을 끝에 통째로 저장하면 그 사이 생성·자동 QR이 바꾼 값을 되돌린다. → `flushQrVariables`(마지막 저장 이후 diff만) 후 실행, 끝나면 `reloadQrVariables`. `/addvar`는 ST `addLocalVariable`(배열 추가·글자 이어 붙이기·덧셈, 공용 `addStVariable`), `/setvar index=`는 JSON 한 칸 수정, `/if`는 `parseBooleanOperands`/`evalBoolean`(a/left/first/x, 변수 이름 해석, 대소문자 무시, 오른쪽 값 없으면 참/거짓 판정, `else=`)을 따른다.

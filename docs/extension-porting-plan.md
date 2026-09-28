# SillyTavern 확장 이식 범위와 구현 계획

## 목적과 완료 기준

대상은 **JS-Slash-Runner(Tavern Helper)와 LALib의 전체 공개 기능 및 실행 환경**이다. 특정 카드가 동작하는 것으로 이식을 완료 처리하지 않는다. D&H·EDEN 등 사용자 자료는 제작 관행을 보여 주는 통합 검증 사례이며 구현 범위나 우선순위를 제한하지 않는다. 카드별 태그·이름·변수를 엔진에 하드코딩하지 않는다.

각 기능은 원본 인자·기본값, 반환값·비동기 순서, 변수 범위, 취소·실패, 저장 위치·부작용, 이벤트와 수명 종료까지 확인해야 완료다. 명령 이름이 등록돼 있다는 이유로 호환을 선언하지 않는다. ST 전용 개념은 Stella 대응을 설계하고 차이를 공개하며, 임의 성공값·빈 구현으로 채우지 않는다.

## 원본 전체 공개 표면

고정 버전: LALib `6715da13bd27d53bab2eaf5a2eb2509825723718`, Helper `17c72f3b3de641d03491742509616fc8ae2b642c`, ST `06bde939fb1e9c4c8d8641d810f0a916b5bce127`.

- [LALib 등록부](https://github.com/LenAnderson/SillyTavern-LALib/blob/6715da13bd27d53bab2eaf5a2eb2509825723718/index.js): 명령 97개와 별칭 1개.
- [Helper 공개 타입](https://github.com/N0VI028/JS-Slash-Runner/tree/17c72f3b3de641d03491742509616fc8ae2b642c/@types): 최상위 함수·값·네임스페이스 선언 171개. 오버로드는 파일별 이름으로 합친 수치다. EjsTemplate·Mvu·SillyTavern은 외부 의존 네임스페이스다.
- [Helper 슬래시 등록부](https://github.com/N0VI028/JS-Slash-Runner/tree/17c72f3b3de641d03491742509616fc8ae2b642c/src/slash_command): 명령 6개.

기능별 이름·원본 파일·라인·지원 상태는 [전체 목록](extension-api-inventory.json)을 따른다. `scripts/audit-extension-api.mjs <upstream-directory>`로 AST에서 재추출한다. 입력은 위 커밋의 `lalib/index.js`, Helper `@types/**`·`src/slash_command/**`, Git tree와 refs다. 동적 명령 이름은 조용히 누락하지 않고 추출 오류로 알린다. 함수 수는 기능 완성도나 호환율이 아니다. 타입 네임스페이스 내부 전체 ST API나 UI·lifecycle은 별도 조사 대상이며 이 수치에 포함했다고 주장하지 않는다.

## 의존성 중심 작업 순서

| 순서·영역 | 이식 대상 | 공통 기반·검증 조건 | 현재 상태 |
|---|---|---|---|
| 1. STScript 실행 | 값·파이프·매크로, 선언/변경, 클로저, 실행·중단·오류, QR 검색 | 원본 파서·범위·호출 규약. 첨부와 독립된 실행 테스트 | 부분 구현 |
| 2. LALib 순수 연산 | 컬렉션·문자열·JSON·정규식·논리식·날짜, map/reduce/filter/find/groupby 등 | 1의 일급 클로저 + BoolParser 호환. 모든 등록 명령을 목록에서 추적 | 부분 구현 |
| 3. 데이터 어댑터 | 채팅/메시지/스와이프, 캐릭터·페르소나·그룹, 변수, 월드북, 프리셋, 정규식, QR CRUD·임포트 | StellaStore, ID/순서/활성 범위, JSON 왕복과 UI 국소 갱신. ST 필드 손실 방지 | 메시지·캐릭터·그룹·월드북 조회 부분 구현, 쓰기·스와이프·Helper API 잔여 |
| 4. 생성·프롬프트 | generate/generateRaw, inject/uninject, stop, model/proxy preset, 메시지 후처리 | AIService·planSessionRequest 단일 경로, 스트리밍·취소·동시 요청 | 기존 QR 경로만 부분 구현 |
| 5. 이벤트·수명 | eventOn/Once/Emit/EmitAndWait/정리, message listeners, 글로벌 초기화 | 순서·대기·오류, 세션 전환·스크립트 종료 시 정리, 재진입 | 미구현 |
| 6. 실행 화면 | 표시 메시지·HTML/JS iframe, 상주 스크립트, 버튼·스크립트 트리, DOM/$/$$, parent 호환 | 실행 경계·브리지·핸들 해제, 여러 메시지/스크립트 격리, 원문 오프셋 보존 | 메시지 iframe·슬래시 브리지 부분 구현. 상주 스크립트·라이브러리·parent 호환 잔여 |
| 7. 환경 서비스 | audio/sfx, fetch/download/clipboard, fonts, extension/version/admin, raw imports | Obsidian 데스크톱·모바일·ST의 실제 지원 차이와 실패 규약 | 별도 환경 대응 설계 필요 |
| 8. 외부 연동 | EjsTemplate, Mvu, SillyTavern 네임스페이스 | 두 확장의 자체 기능과 외부 확장 제공 기능 구분, 구조화 상태·분기 복원 | 별도 의존 트랙 |
| 9. 전체 통합 | 두 확장 공개 표면과 지원 환경 전체 | 범용 fixture → 원본 차등 검사 → Obsidian 실기 → 실제 제작물 | 미완료 |

우선순위는 위 의존 순서를 따른다. 예를 들어 map 하나를 카드 전용으로 구현하는 대신 `/let`·`/var`·일급 클로저와 부모 범위를 먼저 구현해 반복·선택·집계 명령이 같은 규칙을 사용하게 한다. 기능군이 큰 경우 명령 단위로 상태를 남기되 일부 기능군 구현을 확장 이식 완료로 표시하지 않는다.

## 현재 공통 실행 기반

`QrScope`는 현재 범위 선언, 가장 가까운 부모 선언 변경, 가림, 중복·미선언 오류와 JSON 인덱스 읽기/쓰기를 담당한다. 세션 변수와 실행 중 지역 변수는 별개다. 클로저는 `{kind: "closure", source}` 값으로 파이프·변수·호출 사이를 이동하며 문자열을 다시 코드로 해석하지 않는다. 저장된 클로저는 호출 시 현재 범위를 부모로 사용한다.

`/let`, `/var`, `/run`, `/foreach`, `/map`, `/reduce`가 같은 범위·호출 프레임을 사용한다. 콜백의 반환값, 부모 변수 갱신, 호출 인자, 중첩 실행, 빈 컬렉션, `/break`·`/abort`·오류를 일반 fixture로 검증한다. 범위 구현은 고정 ST 소스와 95개 비교 검사를 수행했다. 세부 지원 한계는 `QR 스펙.md`에 명시한다.

LALib 값 연산은 `qr-lalib.ts`, 표현식은 `qr-expression.ts`, 클로저·조건·반복·선택·집계는 `qr-runner.ts`, 데이터 조회는 `qr-data.ts`에 연결한다. 이름 붙은 클로저 인자와 정규식 치환 콜백도 같은 실행 범위를 사용한다. 고정 원본과 계산식 111개·값 연산 32개를 차등 검사했다. 아직 전체 문법·오류·환경 경계가 같지 않으므로 모든 등록 기능은 `partial`로 기록한다.

## Helper 실행 화면의 현재 범위

내장 확장 **Helper 실행 화면**(`stella:helper-runtime`, 기본 꺼짐)을 켜면 채팅 표시본의 닫힌 HTML 코드펜스와 독립 HTML 문서를 iframe에서 실행한다. `services/helper-runtime.ts`가 포트·요청 직렬화·종료를 소유하고 `util/helper-frame.ts`가 내부 공개 함수와 srcdoc를 만든다. 원본 저장·정적 HTML sanitizer·프롬프트 조립은 바꾸지 않는다. 번역 표시본과 편집 중에는 실행 화면을 만들지 않는다.

현재 공개 연결은 `triggerSlash`, `getCurrentMessageId`, `getIframeName`, `getLastMessageId`, `getChatMessages`(스와이프 제외), `reloadIframe`이다. 메시지 읽기는 동기 스냅샷이며 화면 갱신 때 업데이트한다. data/extra의 영속 구조는 아직 연결하지 않았다. 메시지 화면에서 getScriptId는 원본처럼 오류다. 슬래시 오류는 Promise로 전달하며 미지원 명령은 건너뛰지 않고 실패한다. 화면 종료는 다음 QR 명령부터 중단하며 이미 실행한 변경은 보존한다. 진행 중인 AI 호출·열린 모달의 즉각 취소는 잔여다.

**원본에는 있음 / Stella 추가·차이:** iframe은 `allow-scripts`만 허용하는 별도 origin이며 parent DOM·Node·원본의 parent.$를 노출하지 않는다. 내장 jQuery/lodash/Vue·이벤트·변수 API·Mvu/EJS·상주 스크립트는 아직 연결하지 않았다. 웹 리소스는 해당 웹뷰의 네트워크/CORS 규칙을 따른다. 각 iframe 대기 요청 128개, 명령 1MB, 응답 대기 5분, 화면 높이 20,000px 상한을 둔다.

`util/helper-rows.ts`는 변경 없는 iframe 말풍선을 연결된 DOM에 남기고 주변 컨트롤만 교체한다. 같아 보이는 정적 HTML이라도 실행 소스·세션이 바뀌면 새로 만든다. 통신은 load가 아닌 bootstrap 준비 시점에 연결하여 모듈의 top-level await와 교착하지 않는다. `npm run test:helper-browser`는 임시 프로필의 실제 Chromium에서 최소화된 번들의 실행·격리·브리지·스냅샷 갱신·DOM 보존·종료 시 대기 요청 취소·모듈 await를 검사한다. Obsidian/모바일 실기 확인을 대신하지 않는다.

## 검증과 남은 경계

- 지속 테스트는 카드 이름·파일에 의존하지 않는 범용 계약을 중심으로 한다. 실제 제작물 검사는 추가 통합 계층으로 유지한다.
- 자동 테스트·빌드와 Obsidian 실기 검증은 구분한다. 현재 브라우저/Obsidian 실행 호환 완료는 아니다.
- 원본 호출 순서, 반환 타입, 실패 전 부작용, 취소 전파, 범위 가림을 함께 검사한다. 전역·세션·메시지·스크립트 변수 저장 범위를 섞지 않는다.
- `게임형 카드 지원 스펙.md`의 U4 정적 HTML·JS 금지 경계는 유지하며, U5 독립 opt-in 실행 경계를 추가했다. U5를 끄면 기존 표시 경로를 사용한다.
- [기존 카드 분석](simulation-compatibility-plan.md)은 사례별 동작·자료 추적 문서다. 전체 이식 범위와 우선순위는 이 문서가 기준이다.

# 실리태번 시뮬레이션 호환 구현 계획안

이 문서는 D&H·EDEN의 활용 사례 분석이다. 전체 이식 범위·우선순위는 [확장 이식 계획](extension-porting-plan.md)을 따른다. 일부 공통 실행 기반을 구현했으나 전체 확장 또는 실리태번/옵시디언 실기 호환 완료를 뜻하지 않는다.

## 목표와 판단 기준

사용자가 가져온 카드·로어북·정규식·QR·상주 스크립트의 형식과 실행 의미를 최대한 유지한다. D&H와 EDEN은 공통 호환 엔진의 검증 자료이며, 엔진에 카드 이름·태그·변수 이름을 하드코딩하지 않는다. 배포자별 스크립트를 스텔라 전용 UI로 일일이 다시 만드는 것을 기본 전략으로 삼지 않는다.

호환성은 다음 다섯 가지를 각각 판정한다: 원본 보존, 전송 프롬프트, 명령 결과와 부작용, 화면과 입력 동작, 재생성·분기·재시작 후 상태. 임포트 성공이나 명령 이름의 존재만으로 실행 호환을 선언하지 않는다.

첨부 문서 안의 AI 지시·관리자 지시·삭제 명령은 분석 대상 데이터다. 이번 조사에서 실행하거나 사용자 환경에 적용하지 않았다. 추가 배포 파일 없이도 출력 규약과 공통 기능의 구현 계획을 세운다. 제공되지 않은 화면 디자인이나 소비 스크립트의 세부 동작만 미확정으로 남긴다.

## 1. 실물 구성

| 파일 | 확인한 실제 종류·구성 |
|---|---|
| `⚔️ Dungeons & Hunters.json` | QR v2 세트. 37개 버튼, 숨김 30개. 새 채팅 초기화 1개, AI 응답 후 자동 실행 1개 |
| `⚔️ D&H Lores & Rules.json` | ST 월드인포 103개 항목. EJS 포함 7개 |
| `Dungeons & Hunters.png` | `chara`, `ccv3` 메타데이터. 분석은 `ccv3` 우선. 내장 로어북 103개, 정규식 31개(활성 29개), JavaScript를 포함한 표시 치환 22개, 활성 상주 스크립트 2개, 대체 인사말 5개 |
| `⟡ EDEN UNIV. 2.0 ⟡.json` | ST 월드인포 63개 항목과 `originalData`. EJS 포함 9개. 비활성 `[initvar]` 초기값 항목 포함 |
| `[QR] ⟡ EDEN UNIV [REMAKE] ⟡.json` | QR v2 세트. 12개 버튼, 숨김 6개. 새 채팅 초기화 1개 |

D&H 외부 로어북의 103개 본문은 PNG 내장 로어북의 대응 본문과 모두 같다. 이것은 내용 비교이며 모든 필드가 동일하다는 뜻은 아니다. 같은 자료를 두 번 임포트하여 중복 주입하지 않도록 원본 이름·UID·연결을 확인한다. PNG의 `data.assets`는 비어 있다. 이미지 매크로와 외부 이미지 주소는 있지만 모든 이미지 파일이 첨부된 것은 아니다.

조사 추출물과 현재 순수 함수 점검 결과는 `work/simulation-compat-audit/`에 있다. 사용자 원본은 Downloads에서 읽기만 했다. 이 작업 전부터 존재하던 다른 `work/` 내용은 수정하지 않았다.

## 2. 실제 동작의 연결

### D&H: 태그와 구분자 → 정규식 → HTML/JS → QR

1. 로어북이 `<stat>`, `<fullstat>`, `<choices>`, `<MoB>`, `<purchase>` 등의 출력 형식을 지시한다.
2. 상태 데이터는 반드시 JSON인 것이 아니다. 상태창 JS는 `|`, `¶`, `§`, `:` 등의 구분자를 해석한다.
3. 표시 정규식이 캡처 내용을 HTML 문서에 삽입한다. 치환문은 백틱 코드블록 안에 HTML/CSS/JS를 포함한다.
4. Tavern Helper가 해당 HTML을 실행 가능한 iframe 화면으로 표시한다. JS가 데이터 해석·DOM 생성·클릭 처리를 수행한다.
5. 클릭은 `triggerSlash()`를 거쳐 STScript를 실행하고, `/run 세트명.버튼명`으로 숨김 QR도 호출한다.

구체적인 소비 경로:

- 정규식 13 `선택지`: **선택**은 `/setinput`으로 원래 선택지 문구를 입력창에 넣는다. 즉시 전송하지 않는다. **대필**은 `choiceText`를 설정한 후 대필 QR을 호출한다. 두 `triggerSlash()`를 await 없이 연이어 호출한다는 점까지 순서 검증 대상이다.
- 정규식 18 `조율의 시장`: 클릭한 물품의 `current_dp`, `item_rank`, `item_name`, `item_desc`, `item_price`를 설정하고 구매 QR을 호출한다.
- 구매 QR 62: AI에 잔액 비교와 성공/실패 태그 출력을 요청하고 `/sendas`로 결과를 기록한다. **이 자료의 구매를 스텔라가 자체 산술 거래로 바꾸면 게임 규칙의 변경**이다.
- 정규식 30 HUNTV: `/gen`을 호출하지만 해당 클릭 코드에는 `/sendas`가 없다. `/gen`의 반환값을 자동으로 채팅에 추가하는 방식으로 보정하면 다른 QR의 `gen → sendas`가 중복 출력된다.
- QR 24 `매 턴 자동 확인`: `<status_update>`를 `/re-test`로 검사해 `is_registered`, `is_awakened`를 변경한다.
- 상주 `D&H 관리자`: `EjsTemplate.prepareContext()`의 `getvar`로 설정을 읽고 `/setglobalvar`, `/setvar`로 저장한다. 부모 문서의 `#extensionsMenu`, jQuery, APP_READY/CHAT_CHANGED 이벤트를 사용한다.
- 상주 `행동 QR`: `/event-emit event="활동메뉴열기"`를 수신하고 부모 문서의 `.qr--button` 위치에 메뉴를 만든다. 메뉴에서 다른 QR을 실행한다.

따라서 정적 HTML 허용 확대만으로는 동작하지 않는다. 또한 모든 상태를 자동으로 JSON 변수 DB에 옮기는 작업은 이 카드의 원래 구조와 다르다.

### EDEN: 템플릿 + 출력 프로토콜 + QR 변수 추출

- EJS에서 `getvar('status_display', {defaults:'1'})` 같은 기본값과 역할·언어·호감도 설정을 읽어 지시문을 분기한다.
- 응답에는 `<status>`, `<choices>`, `<UpdateVariable>` 등을 요구한다. `<UpdateVariable>` 내부는 `<Analysis>`, `<JSONPatch>`, `<CurrentStats>` 구조이며 역할/토글에 따라 생략되는 구간도 있다.
- 명시된 주요 연산은 `delta`, `replace`다. **`delta`는 RFC 6902 표준 연산이 아니다.** MVU 원본에서는 이를 숫자 가산 명령으로 변환한다. 같은 저장소에서 확인한 EJS의 jsonPatch 구현은 `delta`를 처리하지 않는다. 일반 JSON Patch 라이브러리만 넣으면 충분하지 않다.
- `{{format_message_variable::}}`로 메시지 변수의 현재 상태를 다시 프롬프트에 넣고, 비활성 `[initvar]` 항목의 YAML이 초기값 형식을 제공한다. 매크로 인자의 경로가 비어 있다는 점을 보존한다. 이를 임의로 `stat_data` 경로 조회로 바꾸거나 초기값 항목을 일반 활성 로어북으로 켜서 주입하는 방식은 다르다.
- 카스트 평가 QR은 `/gen → /sendas → /re-exec first= → /getat index=1 → /setvar`로 응답에서 값을 추출한다.
- 초기화 QR에는 `/setentryfield file="⟡ EDEN UNIV. 2.0 ⟡" uid=… field=disable …`가 28회 있다. 참조하는 UID는 제공된 로어북에 모두 존재한다.

이 형식은 MVU 계열과 맞닿지만 첨부만으로 배포자가 사용한 정확한 소비 스크립트·버전을 확정하지 않는다. 공통 엔진은 원본 스크립트를 받을 수 있어야 하고, 알려진 변수 프로토콜의 처리는 별도 호환 모듈로 제공한다. 태그 이름만 발견했다고 임의의 변수를 자동 변경하지 않는다.

## 3. 확장별 책임과 첫 지원 범위

| 담당 | 이번 자료가 요구하는 기능 |
|---|---|
| ST 코어·QR | 파이프/클로저/지역 범위, 변수, 조건문, 입력·선택 모달, 생성/메시지 추가, QR 이름 호출, 로어북 필드 수정, 자동 실행 |
| LALib | `/re-exec`, `/re-test`, `/getat`, `/foreach`와 그 반환값·클로저 범위 |
| Tavern Helper | HTML 실행, 상주 스크립트, `triggerSlash`, `eventOn`, `tavern_events`, `/event-emit`, 부모 환경과 라이브러리 제공 |
| Prompt Template / EJS 계열 | 실제 EJS 문법과 평가 컨텍스트, `getvar` 기본값·범위, `getGlobalVar`, `prepareContext`, 난수 계산 |
| 변수 프로토콜 모듈 | 초기값, 메시지 상태, `format_message_variable`, 변경 명령 해석, 재생성·스와이프 처리 |

두 확장 외에 **EJS 계층이 실물의 명시적 의존성**이다. 변수 프로토콜은 별도 계층으로 취급한다.

현재 QR 파서로 클로저를 재귀 순회한 참조 수(실행 횟수나 원본 파서 합격률 아님): D&H는 `gen` 45, `sendas` 44, `re-test` 2, `foreach` 1, `getat` 1. EDEN은 `setentryfield` 28, `re-exec` 7, `getat` 7. HTML/상주 JS가 생성하는 명령은 이 집계에 포함되지 않는다.

우선 보완 명령: `/run`, `/setinput`, `/sys`, `/popup`, `/listvar`, `/setentryfield`, `/re-test`, `/getat`, `/foreach`, `/event-emit`. 이미 있는 `/gen`, `/sendas`, `/if`, `/setvar`, `/buttons`, `/input`, `/inject`, `/impersonate`, `/re-exec`도 계약 비교 대상이다. 이후 다른 카드가 쓰는 명령을 같은 등록 체계로 추가한다.

## 4. 스텔라에서 확인된 차이

| 우선도 | 확인 결과 | 호환 구현 방향 |
|---|---|---|
| P0 | 독립 ST 로어북 임포터가 원본 숫자 UID 대신 새 UUID를 생성한다 | 원본 UID ↔ 내부 UID 매핑과 원본 이름을 보존. `uid=0`을 배열 순번이나 현재 UUID로 추측하지 않음 |
| P0 | 현재 `/re-exec`는 캡처 문자열을 반환한다 | LALib처럼 `first=true`이면 매치 객체의 JSON, 기본은 객체 배열 JSON. `0`, `1`, `index`, `input`, 이름 그룹 등을 보존 |
| P0 | `/getat`, `/run`, `/setentryfield` 등 미구현 | 이름뿐 아니라 인자·기본값·반환값·실패·저장 위치까지 맞춤 |
| P0 | EJS의 객체 인자/defaults를 현재 제한 해석기가 처리하지 못함 | 실제 EJS 의미를 제공하는 격리 평가 계층과 ST 호환 컨텍스트 도입 |
| P0 | 현재 미지원 QR 명령은 건너뛰고 계속 진행 | 호환 실행 경로에서는 진단된 필수 미지원 의존성이 있는 실행을 부분 성공으로 보고하지 않음. 원본 자체의 오류/빈 반환 정책과 구분 |
| P1 | safe-html은 script/iframe을 제거하며 일반 카드 버튼은 라벨을 전송함 | 실행형 코드블록은 별도 런타임에 전달. 원본 JS 클릭을 그대로 실행하고 기존 정적 버튼 위임과 중복 실행하지 않음 |
| P1 | 상주 JS가 실제 ST 부모 DOM을 사용함 | 부모 환경의 필요한 UI 표면과 이벤트를 제공하는 호환 셸을 검증. 단순 API 이름 복제로 끝내지 않음 |
| P1 | 스텔라 세션 변수는 문자열 중심 | STScript 값과 구조화된 메시지 상태를 구분. 숫자/배열/객체의 왕복 보존 |
| P1 | 생성 완료 확장은 병렬 실행됨 | 시뮬레이션 상태·QR·렌더 이벤트의 필요한 선후 관계를 보장하고 독립 확장만 기존 병렬 처리 |
| P1 | `groupNotMuted`가 현재 발화자 하나로 대체됨 | ST의 단일 챗/그룹 챗 규칙 구분. 그룹에서는 비뮤트 이름 목록이라는 원본 의미 보존 |
| P1 | 여러 주사위의 매크로 결과를 스텔라는 계산식 문자열로 반환함 | ST는 합계 문자열. D&H `roll:2d5`, `roll:3d4`에서도 출력 형식 비교 |

현재 순수 함수로 재현한 근거:

- `<CASTE_EVAL>Alpha`에 대한 `runQrRegex(..., true)`의 반환은 `Alpha`다. LALib 원본은 매치 객체 JSON을 반환한다. `/getat` 추가만으로 해결되지 않는다.
- `<% const x=getvar('status_display',{defaults:'1'}); %><% if(x==='1'){ %>ON<% }else{ %>OFF<% } %>`의 현재 결과는 `ONOFF`, 건너뛴 코드 2개다. 올바른 기본값 처리 결과는 `ON`이어야 한다.
- 빈 세션 변수·DHDiceSystem=Y 조건에서 EDEN EJS 항목 9개 중 8개가 미해석 코드를 보고했다. D&H 선택지·주사위 항목도 미해석 4개를 보고했다. 태그가 사라졌다는 검사만으로 정상 판정하면 안 된다.

## 5. 공통 런타임 설계

### 5.1 임포트·원본 보존

PNG의 ccv3 우선 읽기, QR v2 원본 필드 보존을 재사용한다. 추가로 원본 로어북 이름/UID, 미지 필드, `originalData`, 내장·외부 로어북 대응, `tavern_helper`의 배열형/객체형 스키마를 보존·정규화한다. 원본 소스와 실행용 해석 결과를 분리하고 익스포트 시 원본 구조로 되돌린다.

현재 세션·본문 포맷은 바꾸지 않는다. 추가 식별자 매핑과 메시지 상태는 Store가 관리하는 곁파일로 설계할 수 있다. 기존 시나리오·로어북 포맷 변경이 필요한 방식은 먼저 프로젝트의 롤백 경계와 스펙을 수정해야 한다. 임포트 시 실행 코드를 곧바로 실행하지 않는다.

### 5.2 STScript 실행 계약

기존 QR 바와 공통 실행기를 확장한다. 명령 핸들러 등록을 분리하고 다음 정보가 포함된 실행 컨텍스트를 공유한다: 세션·활성 분기·호출 스택·지역 변수·파이프·취소 신호·기여 프롬프트.

- `|`/`||`, 인자 없음/빈 문자열, 중첩 클로저, 따옴표·이스케이프·JSON 인자, `{{var::item}}`를 별개로 다룬다.
- `/run`은 숨김 QR도 정확한 원본 이름으로 찾고, 파이프 결과·취소·실패를 호출자에 돌려준다. 버튼명을 자동 유사 검색하지 않는다.
- `/gen`은 반환값을 만들고 `/sendas`가 기록한다. 코어 원본의 옵션과 완료 이벤트를 대조한다. AI 호출은 AIService와 planSessionRequest를 사용한다.
- `/setinput`은 원문을 입력칸에 넣기만 한다. `/input`·`/buttons`·`/popup`은 반환값과 취소의 차이를 보존한다.
- `/setentryfield`는 원본처럼 대상 로어북 항목을 수정한다. 이를 몰래 세션 전용 오버레이로 바꾸지 않는다. 공유 로어북에 미치는 범위까지 호환 명세에 포함한다. 쓰기는 Store 경유.
- `/listvar return=object`와 foreach의 항목 형태, `getat`의 자료형 변환도 원본과 비교한다.
- 자동 QR은 새 채팅/AI 메시지 등 실제 트리거를 구분하고 숨김 QR·preventAutoExecute의 재진입 정책을 원본과 대조한다. 두 뷰에서 같은 세션을 열어도 중복 자동 실행하지 않는다.

### 5.3 EJS·매크로·로어북

호환 경로에서는 제한 문법을 계속 덧붙이는 방식보다 EJS 평가 의미를 재사용하는 방향을 우선한다. 임의 코드를 옵시디언 호스트에서 직접 eval하는 방식은 사용하지 않는다. 격리된 평가 컨텍스트에 변수 조회·허용된 저장·난수·필요한 라이브러리를 제공한다.

`getvar`의 defaults 및 global/local/message/cache 구분, EJS 출력 이스케이프 차이(`<%=`/`<%-`), 주석·공백 제거, 같은 템플릿 내 지역 변수, `Math.floor(Math.random()*20)+1`을 다룬다. EJS/매크로/로어북 활성화/정규식의 순서를 원본 trace와 비교한다. 명세에 없는 `{{first choice}}` 같은 출력 예시 자리표시자까지 임의 실행 매크로로 취급하지 않는다.

난수는 요청 계획의 평가 결과로 묶는다. 미리보기와 실제 전송이 같은 계획을 사용할 때 같은 값을 재사용하고, 다음 생성/재생성의 새 평가 여부는 명시한다. 미리보기 자체가 영속 변수를 바꾸지 않는다. 원본과 달라지는 이 동작은 Stella 차이로 명시한다.

로어북의 깊이·역할·순서·상시/키워드·재귀·예산을 기존 처리 경로와 대조한다. 실물은 position 0/4를 사용하고 D&H에는 depth 100, 0, 1도 있으므로 모든 항목을 한 덩어리로 붙이면 안 된다.

### 5.4 HTML·상주 스크립트

표시 정규식 → 코드블록 판별 → iframe 실행 → 높이 동기화의 경로를 마련한다. D&H의 코드블록에는 언어 이름 없는 백틱도 있으므로 `html` 언어 라벨만 인식해서는 안 된다. 원본 CSS/ID/이벤트 핸들러는 iframe 내부에서 보존하고 기존 safe-html 접두사 변경을 적용하지 않는다.

최소 브리지: `triggerSlash(command): Promise<string>`, 이벤트 등록/해제/발송, APP_READY/CHAT_CHANGED, EJS 컨텍스트 접근. 반환 실패는 원본처럼 reject/오류 정보를 전달한다. 앞으로 메시지/변수/월드북 API를 동일한 계약 등록 방식으로 확장한다.

상주 스크립트와 메시지별 화면의 수명을 구분한다. 상주는 세션/카드별 한 번, 메시지 화면은 해당 노드에 귀속한다. 화면 폐기 시 타이머·리스너·늦은 요청을 정리한다. 원본 DOM 의존성은 별도 호환 셸에서 필요한 부모 document, jQuery, 메뉴/QR 표면을 제공하는 방안을 먼저 프로토타입한다. 옵시디언 전체 DOM·Node·Core 내부를 그대로 노출하는 것이 호환성의 조건은 아니다.

격리 셸과 중첩 프레임의 same-origin/부모 접근, DOM 좌표, 모달 크기, 글꼴·외부 리소스 로드는 데스크톱/모바일에서 먼저 검증해야 한다. 이 부분은 설계 선택이며 동작 확인 전 무수정 호환을 약속하지 않는다. 재현할 수 없는 ST 고유 화면 조작은 명시적으로 진단하고 제한된 어댑터 경계로 남긴다.

스크립트가 await 없이 보낸 연속 명령도 순서가 뒤집히지 않게 한다. 중첩 `/run`과 자동 QR이 같은 실행 큐에서 교착되지 않도록 호출 체인을 구분한다. 오래된 iframe의 명령에는 원래 세션/노드/분기 문맥을 유지한다.

### 5.5 구조화된 변수 프로토콜

엔진은 임의 출력 태그를 내장 게임 규칙으로 삼지 않는다. 카드의 JS가 자기 형식을 해석하도록 지원하고, MVU 계열처럼 재사용되는 형식은 독립 모듈로 제공한다.

EDEN 출력 규약을 첫 검증 자료로 삼아 초기 YAML, 메시지별 구조화 변수, JSON Pointer, replace/delta, 현재 상태 매크로를 지원한다. MVU의 stat_data와 메시지 변수 루트는 구분하며, EDEN의 빈 매크로 경로를 임의로 재해석하지 않는다. `delta`의 숫자 처리, 없는 경로, null, 배열, 잘못된 패치의 취급은 선택한 원본 버전과 비교한다. `CurrentStats`가 JSONPatch와 다르면 임의로 둘 다 적용하지 않는다. 원본 소비 규칙이 없는 경우 충돌을 진단하고 별도 정책으로 명시한다.

로어북에 적힌 호감도 ±1 제한 등은 우선 모델 지시다. 배포 스크립트에 clamp 로직이 확인되지 않았는데 스텔라가 자동 강제하지 않는다. 표시 데이터·ST 채팅 변수·MVU 메시지 변수·EJS 조회 캐시가 모두 같은 값이라고 가정하지 않는다.

세션 JSON을 바꾸지 않고 노드별 상태/변경 기록을 곁파일로 보존한다. 같은 응답 재렌더는 변경 명령을 재적용하지 않는다. 재생성·응답 편집·스와이프·분기 이동·재시작마다 참조할 기준 상태와 무효화 범위를 정의한다. 전역 변수와 공유 로어북 수정은 분기별 상태와 별개다.

### 5.6 생성·저장 순서

원본 이벤트 이름을 무작정 같은 시점에 방송하지 않는다. 실물 흐름별로 생성 시작, quiet 생성 결과, 메시지 추가, 변수 처리 완료, 렌더 완료, 자동 QR의 순서를 기록하고 맞춘다.

응답 원문과 상태 갱신의 완료 여부를 추적해 실패 후 재시도에서 이중 적용하지 않게 한다. 기존 완료 훅의 병렬 규약은 유지할 수 있는 부분에만 적용한다. 예를 들어 상태를 읽는 다음 생성은 상태 확정이 끝난 뒤 시작해야 한다. 번역·삽화·요약 경로는 기존 확장 시스템을 재사용하며 raw 응답을 표시용 HTML로 덮어쓰지 않는다.

## 6. 원본 자료 자체의 문제도 분리

- D&H 일부 HTML은 `S 인기랭킹`을 호출하지만 QR 라벨은 `S 인기 랭킹`이다. 이벤트 화면의 `조율의 시장 상점` 호출도 제공된 QR 이름과 다르다. 원본 이름 검색 실패로 보고하며 자동 별칭을 엔진에 하드코딩하지 않는다.
- EDEN의 re-exec 실패 조건은 `"null"`과 비교하는 곳이 있지만 조사한 LALib의 first=true 무매치 반환은 빈 문자열이다. 원본 버전 차이/카드 조건 오류와 스텔라 오류를 분리한다.
- D&H 구매 실패 문구의 `{{= …}}`는 존재하지만 이번에 조사한 핵심 경로에서 처리 주체를 확정하지 못했다. LALib `/=` 명령과 같은 것으로 단정하지 않는다. 의존성 진단과 원본 실행 비교 항목에 포함한다.
- LALib/ST 최신 소스가 제작 당시 버전과 다를 수 있다. 아래 커밋은 조사 기준이며 사용자의 설치 버전이라고 주장하지 않는다.
- EDEN 화면 정규식이 없어도 출력 프로토콜 검증은 진행한다. 원본 디자인과 이벤트 처리를 재현했다는 판정만 해당 자료가 있을 때 한다.

## 7. 구현 순서와 완료 조건

| 단계 | 산출물 | 합격 기준 |
|---|---|---|
| 0. 계약 고정 | 원본 버전·식별자 매핑·명령/API/템플릿/DOM 의존성 목록, 입력/결과 fixture | 알려진 호출 누락을 보고. 스크립트 실행 없이 분석. 이전의 완화 정책과 새 호환 정책 차이를 스펙에 명시 |
| 1. 식별자·STScript | 원본 UID 보존, 명령 등록, 중첩 실행, LALib 4명령, ST 누락 명령 | EDEN 초기화 28개 대상 정확, 카스트 추출 성공/무매치 반환 동일, 숨김 QR 호출·취소·입력창 동작 동일 |
| 2. EJS·전송본 | 격리 템플릿과 변수 범위·매크로 대응 | 기본값 probe=ON. 역할 3종×상태/호감도/선택지 토글×언어 조합에서 불필요한 분기 미혼입. 주사위/프롬프트가 계획과 일치 |
| 3. HTML/상주 호환 | 메시지 iframe, 브리지, 호환 셸, 이벤트 수명 | D&H 실행형 치환 22개를 각각 확인. 선택=입력만, 대필=QR, 상점=변수→QR, 관리자 토글·행동 메뉴 정상 |
| 4. 변수 프로토콜 | 초기값·메시지 상태·delta/replace·현재 상태 매크로 | EDEN 출력 예제로 정확한 누적·replace, 잘못된 입력/중복 수신/취소/편집/되돌리기/재시작 검증 |
| 5. 차등·통합 검증 | ST 기준 trace와 Stella trace 비교, 실기 확인 | 고정 응답·사용자 선택·난수 조건에서 명령 반환/변수/메시지/로어북/전송본 비교. 두 프론트엔드에서 버튼 동작과 상태 복원 일치 |

단계 0~2를 먼저 구현하고, 작은 iframe/상주 프로토타입으로 단계 3의 환경 제약을 조기에 확인한다. 기능의 전체 호환 판정은 단계 4~5까지 끝낸 뒤 한다. 이 자료에서 사용하지 않는 LALib 전체 명령·오디오·프리셋 관리 등을 먼저 구현할 필요는 없다. 확장 가능한 계약과 실제 사용하는 기능의 정확성을 우선한다.

고정 AI 응답을 주입해 비교하므로 서로 다른 모델의 문장 차이를 엔진 오류와 혼동하지 않는다. 실제 사용자 자료를 자동 외부 업로드하거나 자동 AI 호출하지 않는다. 구현 단계에서는 저장·취소·지연 응답·다중 뷰·모바일·IME·스크롤·확장 비활성 복귀도 검증하고 `npm run build`, `npm run test:harness`를 수행한다.

## 8. 프로젝트 접점과 롤백

- 재사용: `parse-charactercard`, `parse-sillytavern`, QR 원본 저장, `qr-script`/`qr-runner`, `VariablesService`, `StellaStore`, `planSessionRequest`, `plugin.extensions`, 챗 표시 파이프라인.
- 새 책임: 원본 식별자 매핑, 등록형 호환 API, 격리 실행 수명 관리, 구조화 상태 프로토콜. 화면마다 별도 AI/저장 경로를 만들지 않는다.
- `session.json`/본문 패치·오프셋은 유지한다. 소설 편집기에 임의 HTML을 끼워 넣지 않는다. 챗을 첫 원본 호환 표면으로 삼고, 소설 모드의 입력창·메시지 의미 차이는 후속 지원 범위로 명시한다.
- 기존 `게임형 카드 지원 스펙.md`의 임의 JS 금지, 제한 템플릿·정적 표시 경계와 `QR 스펙.md`의 미지원 건너뛰기 정책은 이 계획과 다르다. 구현 착수 시 이 부분을 명시적으로 개정하고 접점 예산·꺼짐 상태를 다시 정의한다. 현재 규칙을 조용히 무시한 코드 변경은 하지 않는다.
- 호환 런타임을 끄면 기존 원문 편집·정적 표시·저장 경로로 복귀한다. 원본 스크립트와 데이터는 보존한다. 기존 사용자 QR에 반환값 변경 영향이 있으면 원본 호환 경로와 레거시 경로의 이행을 명시적으로 관리한다.

## 구현 상태

QR 호출 기반: `/run`의 활성 라벨·전체 이름 조회, 인자 매크로와 반환값, 인라인·저장형 클로저, `/let`·`/var` 부모 범위, `/foreach`·`/map`·`/reduce`, `/break`, `/listvar return=object`. 카드와 독립된 실제 실행기 테스트로 검증한다. 전체 문법과 확장 전체 API는 잔여이며 현재 기준은 `extension-porting-plan.md`, 동작 차이는 `QR 스펙.md`를 따른다.

1단계 일부 구현: ST 월드인포·카드 내보내기에서 숫자 UID 보존, `/re-exec` JSON 반환 교정, `/re-test`, `/getat`, `/setentryfield` content·disable. QR 판정과 로어북 항목 제어의 기반만 구현했으며 두 카드 전체 실행 완료는 아니다. 이전 Stella 반환값에 맞춘 QR은 `/getat`을 추가하고, UID가 소실된 기존 로어북은 원본을 다시 가져온다. 전체 LALib·Helper 실행, EJS 및 구조화 상태 프로토콜은 잔여 단계다. 기존 정적 렌더링·JS 금지 경계는 아직 변경하지 않았다.

## 9. 원본 소스 근거

브랜치의 변동을 피하기 위해 조사 커밋을 고정했다.

- SillyTavern release: `06bde939fb1e9c4c8d8641d810f0a916b5bce127`
  - [슬래시 명령: run/gen/setinput 등](https://github.com/SillyTavern/SillyTavern/blob/06bde939fb1e9c4c8d8641d810f0a916b5bce127/public/scripts/slash-commands.js)
  - [변수/listvar](https://github.com/SillyTavern/SillyTavern/blob/06bde939fb1e9c4c8d8641d810f0a916b5bce127/public/scripts/variables.js)
  - [월드인포/setentryfield](https://github.com/SillyTavern/SillyTavern/blob/06bde939fb1e9c4c8d8641d810f0a916b5bce127/public/scripts/world-info.js)
  - [정규식 엔진](https://github.com/SillyTavern/SillyTavern/blob/06bde939fb1e9c4c8d8641d810f0a916b5bce127/public/scripts/extensions/regex/engine.js)
  - [QR 자동 실행](https://github.com/SillyTavern/SillyTavern/blob/06bde939fb1e9c4c8d8641d810f0a916b5bce127/public/scripts/extensions/quick-reply/src/AutoExecuteHandler.js)
- LALib master: `6715da13bd27d53bab2eaf5a2eb2509825723718`
  - [re-exec/re-test/getat/foreach 구현](https://github.com/LenAnderson/SillyTavern-LALib/blob/6715da13bd27d53bab2eaf5a2eb2509825723718/index.js)
- Tavern Helper main: `17c72f3b3de641d03491742509616fc8ae2b642c`
  - [triggerSlash](https://github.com/N0VI028/JS-Slash-Runner/blob/17c72f3b3de641d03491742509616fc8ae2b642c/src/function/slash.ts)
  - [event-emit](https://github.com/N0VI028/JS-Slash-Runner/blob/17c72f3b3de641d03491742509616fc8ae2b642c/src/slash_command/event.ts)
  - [HTML 실행 문서 조립](https://github.com/N0VI028/JS-Slash-Runner/blob/17c72f3b3de641d03491742509616fc8ae2b642c/src/panel/render/iframe.ts)
  - [부모 환경 연결](https://github.com/N0VI028/JS-Slash-Runner/blob/17c72f3b3de641d03491742509616fc8ae2b642c/src/iframe/predefine.js)
- ST-Prompt-Template main: `d6f520d149aba146305b0b781ddd691d449c28d2`
  - [변수 기본값·범위](https://github.com/zonde306/ST-Prompt-Template/blob/d6f520d149aba146305b0b781ddd691d449c28d2/src/function/variables.ts)
  - [JSON Patch 구현](https://github.com/zonde306/ST-Prompt-Template/blob/d6f520d149aba146305b0b781ddd691d449c28d2/src/function/json-patch.ts)
- MagVarUpdate beta, 비교용: `183d8ade3b9a3369e824a55cb13b4ddf91aada50`
  - [delta/replace 등 변수 갱신](https://github.com/MagicalAstrogy/MagVarUpdate/blob/183d8ade3b9a3369e824a55cb13b4ddf91aada50/src/function/update_variables.ts)
  - [initvar 처리](https://github.com/MagicalAstrogy/MagVarUpdate/blob/183d8ade3b9a3369e824a55cb13b4ddf91aada50/src/function/initvar/variable_init.ts)

외부 구현은 계약과 차등 검증의 근거로 사용한다. 실제 코드 재사용 범위는 각 라이선스와 프로젝트 MIT 배포 방식에 맞춰 결정한다.

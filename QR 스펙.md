# QR 스펙.md — 빠른 답장(Quick Reply) 확정 설계

> 실리태번 Quick Reply v2 이식. QR 관련 작업 전 필독.
> 규칙 본문은 `CLAUDE.md`, 사고 교훈은 `회귀금지.md`, 배선 현황은 `구현현황.md`.

---

## 무엇인가

버튼 하나 = **실행할 내용 한 덩어리**. 세션 하단에 버튼 바로 떠 있고, 누르면 그 내용이 실행된다.

실리태번 QR 의 힘은 대부분 QR 확장이 아니라 그 밑의 **STscript 슬래시커맨드 엔진**에서 나온다.
이식 범위는 **범위 2** — 자주 쓰이는 코어 커맨드만 해석하고, 모르는 커맨드는 조용히 건너뛴다.

---

## 저장

`GGAI/QUICKREPLIES/<이름>.json` — 세트 하나 = 파일 하나 (프롬프트 세트와 같은 단일 JSON 정책).

파일 shape = **ST QR v2 export 그대로 + `stella` 메타만 추가**. 익스포트는 `stella` 만 떼면 되고,
임포트는 `stella` 만 주입하면 되므로 ST 왕복이 무손실이다.

```json
{
  "version": 2,
  "name": "내 세트",
  "disableSend": false,
  "placeBeforeInput": false,
  "injectInput": false,
  "color": "",
  "onlyBorderColor": false,
  "idIndex": 3,
  "qrList": [ /* 버튼들 */ ],
  "stella": { "id": "<uuid>", "favorite": false }
}
```

버튼(`qrList[]`) 필드는 **ST 이름 그대로** 쓴다 (CLAUDE.md 8 — 같은 것에 Stella 전용 식별자 금지):

`id`(number) · `icon` · `showLabel` · `label` · `title` · `message` · `contextList[]` ·
`preventAutoExecute` · `isHidden` · `executeOnStartup` · `executeOnUser` · `executeOnAi` ·
`executeOnChatChange` · `executeOnGroupMemberDraft` · `executeOnNewChat` ·
`executeBeforeGeneration` · `automationId`

`contextList[]` 항목 = `{ set: "<세트 이름>", isChained: bool }` — 세트를 **이름으로 참조**(ST 규칙).
이게 "QR 안의 QR"(하위 메뉴)이다. `isChained: true` 면 하위 버튼 명령이 부모 명령 **뒤에 이어붙어** 실행된다.

ST 파일에 있는 모르는 키는 라운드트립을 위해 그대로 보존한다.

---

## 활성화 (어느 세트가 켜져 있나)

- 세션별 = `ActiveSettings.quickReply.setIds[]` (다른 활성 설정과 같은 규칙 — 세션 meta / `PluginData.current`).
- 바 열림·닫힘 = `PluginData.quickReplyBarOpen` (전역 UI 선호, `branchShowTranslation` 과 같은 급).

세트를 켜고 끄는 곳은 **세션 QR 바**(사용), 세트를 만들고 고치는 곳은 **대시보드 탭**(라이브러리).
역할을 섞지 않는다.

---

## UI

### 세션 QR 바
하단 툴바 **바로 위 좌측**에 작은 `QR △` 토글. 누르면 버튼 바가 열린다(상태 영속).
바에는 활성 세트의 버튼들이 뜨고, 우측 끝 `⚙` 로 세트 켜기/끄기 + 대시보드 이동.
`contextList` 가 있는 버튼은 △ 표시 — 누르면 하위 메뉴가 위로 열린다.

### 대시보드 "빠른 답장" 탭
드롭다운 금지. **세트 = 폴더, 버튼 = 항목**인 트리를 한 화면에 편다.

- 항목 우측 꼬리표로 그 버튼이 뭘 하는지 표시 (`입력/전송` · `생성 전` · `하위메뉴 → <세트>`).
- **드래그**: 항목을 다른 폴더 위로 = 그 세트로 이동 / 같은 폴더 안 = 순서 변경 / 폴더끼리 = 세트 순서.
- 항목 **클릭 = 편집 페이지**(다른 탭과 동일한 `EditorRoute` 패턴, 뒤로가기로 복귀).
- 폴더 `⋮` = 이름 변경 / 내보내기 / 삭제 / 버튼 추가. 상단 툴바 = `새 세트` · `가져오기`.

### 버튼 편집 페이지
`표시`(아이콘·라벨) → `동작`(입력·전송 ↔ 커맨드 토글 + 내용) → 접힌 `자동 실행 시점` → 접힌 `하위 메뉴`.
자동실행 8개 플래그를 평면 나열하지 않는다 — 접어 두고 요약만 보인다(ST 편집기가 복잡한 주원인).

---

## 실행 (범위 2)

### 수동 삽화 QR

`/imagine instruction="미디어 지침 전문"`은 실행 지점에 기존 삽화 파이프(첨부량·삽화 로어북·프롬프트 모델·후처리 정규식·이미지 프로필·노드 variant)를 한 번 실행한다. `instruction`은 QR 매크로로 미리 확장하지 않고 `{{main}}`·`{{lorebook}}`를 미디어 조립 단계에서 결합한다. 선택된 기본 삽화 프롬프트나 설정에는 저장하지 않는다. 인자 없이 실행하면 기본 삽화, 맨 인자만 있으면 완성 이미지 프롬프트로 생성한다. 세션별 중복 실행을 막고 편집 확정 후 대상 노드를 고정한다. 반환값은 저장된 이미지의 vault 상대 경로이며 실패는 실행 오류로 전달한다.

**원본에는 있음 / Stella 추가·차이:** [ST 이미지 확장 원본](https://github.com/SillyTavern/SillyTavern/blob/release/public/scripts/extensions/stable-diffusion/index.js)의 `/imagine`은 이미지 URL을 반환하고 채팅 메시지를 추가한다. Stella는 본문을 추가하지 않고 현재 노드의 삽화 variant에 저장하며 `instruction`을 1회용 LLM 지침 인자로 추가했다. 원본의 예약 트리거·별칭·quiet·gallery·크기·샘플러 옵션은 이 경로에서 지원하지 않는다(미지원 이름 인자는 오류).

배포 예제 `examples/quick-replies/scene-comic.json`은 수동 실행 전용 QR v2 세트다. 장면에 맞는 2~4컷과 한국어 대사·효과음을 메인 블록에, 기본 외형만 인물별 블록에 담는다. [컷 분할 글](https://note.com/itsuki_ailab/n/n47ab7e0afd59)의 큰 영역→행·열→개별 컷 순서로 배치를 설명한다. [글자 배치 글](https://note.com/itsuki_ailab/n/neba8d55aa8ac)의 말풍선·효과음 분리를 응용하되, 대사는 각 컷에서 `speech bubble containing "대사"` 고정 양식으로 한 번만 쓰고 별도 Text 목록은 만들지 않는다. 효과음도 곧은 큰따옴표를 사용하며 렌더링 기법 태그는 추가하지 않는다.

### 시뮬레이션 호환 명령

`/re-exec`는 LALib과 같이 캡처 번호(`0`, `1`…), 이름(`:name`), `index`, `input`을 가진 JSON 객체 배열을 반환한다. `first=`가 켜지면 첫 객체만 반환하고, 미일치는 각각 `[]`/빈 문자열이다. 정규식 플래그는 원문대로 사용하며 깨진 패턴은 실행 오류다. 이전 Stella의 캡처 문자열 직접 반환은 교정했으므로 그 동작에 맞춰 만든 QR은 `/getat index=1`(전체 매치는 `0`)을 붙여야 한다. 레거시 반환 모드는 두지 않는다.

`/getat`은 JSON 객체·배열의 키, 음수 인덱스, 배열로 지정한 중첩 경로를 읽는다. `/re-test`는 매치 여부를 `true`/`false` 문자열로 반환한다. 두 명령은 `var=`/`globalvar=`도 읽는다. `getat`의 undefined 결과는 Stella 파이프 경계에서 빈 문자열로 통일한다.

`/setentryfield file="로어북 이름" uid=N field=disable false`와 기본 `content` 필드를 지원한다. 저장은 `StellaStore.saveLorebook`을 통과하고 다른 항목의 활성 상태는 보존한다. **원본에는 있음 / Stella 추가·차이:** 다른 필드 편집은 아직 지원하지 않는다. 책 이름이 중복되거나 UID가 없으면 안내하고 쓰지 않는다. Stella에서 만든 항목(uid = UUID)은 `/wi-list-entries`·내보내기가 보여 준 숫자 번호를 같은 배정 규칙으로 되짚어 찾는다(항목 순번으로 추정하지 않는다).

`/run`은 활성 세트의 정확한 라벨을 먼저 찾고, 없으면 첫 점으로 `세트.라벨`을 나눠 전체 세트에서 찾는다. 숨김·비활성 세트도 전체 이름으로 호출할 수 있다. 활성 범위는 Stella QR 바와 동일한 세션 설정(없으면 현재 설정)이며 ST의 전역+채팅+캐릭터 세 목록 병합과는 다르다. `{{arg::이름}}`은 호출 인자, 미지정 인자는 빈 문자열이며 하위 호출 밖으로 새지 않는다. 세션·전역 변수와 `/abort`는 공유하고 하위 QR은 새 파이프로 시작해 마지막 반환값을 호출자에게 돌려준다. 이름 누락·불일치·64단계 초과는 오류다. 후속 오류가 앞에서 수행한 변수 변경을 취소하지 않는다.

인라인 `/run {: … :}`, `/if` 클로저와 `/foreach JSON {: item= index= … :}`를 지원한다. 반복은 배열·객체, 이름 붙은 인자 선언, `{{var::item}}`·`{{var::index}}` 및 이전 `{{item}}`·`{{index}}` 매크로, 중첩 반복과 `/break`를 처리한다. 인자·반복 변수는 해당 클로저 범위에만 존재하며 세션 변수로 저장되지 않는다. 원문 따옴표·이스케이프 안의 `{: :}`는 실행 블록으로 바꾸지 않는다.

`/if`는 원본 `ifCallback`과 같이 `a`/`left`/`first`/`x`·`b`/`right`/`second`/`y`, 변수 이름 해석, 대소문자 무시 비교, 오른쪽 값 없는 참/거짓 판정, `else=`를 따른다. 원본에는 없음 / Stella 추가: 두 번째 위치 클로저도 else로 받는다. 원본과 차이: 왼쪽 값이 없거나 모르는 규칙이면 원본은 오류로 멈추지만 Stella는 그 `/if`를 건너뛰고 '지원하지 않는 커맨드' 안내에 합친다.

`/inject`는 원본 `injectCallback`과 같이 id가 없으면 새 id를 만들어(기존 주입을 덮지 않는다) 그 id를 반환하고, 기본 위치 `after`·깊이 4를 쓴다. `position=before`는 캐릭터 정의 앞, `after`는 뒤, `chat`은 히스토리 `depth`, `none`은 프롬프트에 넣지 않는다. `scan=true`면 그 글도 로어북 키워드 검색 대상이 된다(깊이와 무관). `role=`과 `ephemeral=`도 따른다. **Stella 차이:** 위치는 Stella 로어북 위치(before_char/after_char/at_depth)로 대응한다.

`/input`은 취소하면 빈 값으로 이어 가며 파이프라인을 멈추지 않는다. `onCancel=`/`onSuccess=` 클로저가 있으면 결과에 맞는 쪽을 실행한다(원본과 같음). 없는 변수를 `{{getvar::}}`·`{{getglobalvar::}}`로 읽으면 빈 문자열이다(원본과 같음).

`/let`은 현재 실행 범위에 선언하고 `/var`는 가장 가까운 선언을 조회·변경한다. 자식 선언은 부모를 가리며 자식에서 부모 변수를 수정하면 부모에 반영된다. 중복 선언과 미선언 접근은 오류다. `key=`와 위치 인자를 지원하고 `/var index= as=`는 JSON 속성·배열을 편집한다. 이 변수는 `/setvar` 세션 변수와 별개이며 영속 저장되지 않는다.

`/let fn {: arg=default … :} | /run arg=value fn`으로 클로저를 저장·호출하고, `/var fn`, `{{var::fn}}`, `{{pipe}}`로 클로저 값을 전달할 수 있다. `/run 이름`은 지역 변수를 QR보다 먼저 찾으며 문자열 변수는 호출 오류다. 클로저 원문을 문자열로 바꿨다가 실행하는 방식은 쓰지 않는다. `QrRunResult.pipe`는 문자열 또는 `{kind:"closure",source}` 실행 값을 반환한다.

`/map`은 배열·객체의 콜백 결과를 JSON으로 모으며 JSON으로 읽을 수 있는 각 결과는 숫자·불리언·객체 등 원래 타입으로 변환한다. 객체 입력의 `aslist=`도 지원한다. `/reduce`는 배열과 선언 순서대로 누적값·현재값·인덱스를 받는 클로저를 사용한다. `initial=`이 없으면 첫 원소부터 시작하고 빈 배열은 오류다. foreach/map/reduce는 인라인 또는 `{{var::fn}}`으로 전달한 저장형 클로저를 같은 호출 프레임에서 실행한다.

`/listvar return=object`는 `{key,value,scope}` 배열을 반환한다. **원본에는 있음 / Stella 추가·차이:** 조회한 ST 버전은 JSON 반환에서 scope 필터를 적용하지 않지만 Stella는 명시한 `local`/`global`을 적용한다. 팝업 반환, 문자열로 된 foreach/map 명령, 즉시 실행 `:}()` 문법, 문자열과 클로저를 섞은 매크로 인자 목록은 미지원이다. 클로저를 일반 문자열에 끼워 넣으면 오류다. JSON이 아닌 값을 index로 수정하면 명시적 오류로 처리하며 특수 객체 키는 프로토타입 변경 없이 데이터로 저장한다. QR 일반 텍스트는 기존 호스트 입력 경로를 쓰므로 소설 모드에서는 입력창 대신 본문 노드에 들어간다. 64단계 제한은 Stella의 순환 호출 방지 규칙이다.

`/=`의 산술·비교·논리·정규식·타입 검사, 변수 경로, 단일 중괄호 매크로 `{user}`, 대입·증감을 `qr-expression.ts`에서 해석한다. JavaScript eval은 사용하지 않는다. LALib의 연산자 우선순위를 따라 `8 / 2 * 2`는 `2`다. 대입은 첫 변수에만 허용하며 이름 붙은 인자의 증감은 계산기 지역 값에 적용된다. **Stella 추가·차이:** 이중 따옴표 문자열과 `{{user}}`도 받는다. 전체 BoolParser 오류·경계 사례의 동등성은 미완료다.

`/filter`, `/find`(last·index), `/groupby`, `/sorte`는 표현식 또는 클로저를 사용한다. sorte의 `key={: … :}`와 비교 클로저도 지원한다. `/whilee`, `/ife`·`/elseif`·`/else`·`/then`, `/switch`·`/case`, `/try`·`/catch`를 같은 범위에 연결한다. whilee는 Stella에서 10,000회 상한을 두며 100회마다 화면 처리를 양보한다. `/run callback={: … :} {: callback= … :}`처럼 이름 붙은 인자로 클로저를 넘길 수 있다. `/re-replace cmd=`는 클로저·문자열 명령과 `{{$1}}`·`{{$:name}}`·`{{$index}}`·`{{$input}}`을 지원한다. 원본의 동일 위치 콜백 중복 실행 대신 실제 치환 매치당 한 번 실행한다.

`qr-lalib.ts`가 목록 추가·제거·평탄화·슬라이스·삽입·섞기·추출·역순, 객체·키, 문자열 분할·결합·패딩·트림, JSON 정돈, URI 인코딩, 단어·문장·grapheme 분할, setat, 빈 값 대체, 시각·정규식 이스케이프를 담당한다. 모든 변수 변경은 실행기 범위/세션/전역 저장 경로를 사용한다. 전체 목록은 공개 API 인벤토리의 partial 항목으로 추적한다.

`qr-data.ts`는 `/message-get`·`/message-list`, `/char-get`·`/group-get`, `/wi-list-books`·`/wi-list-entries`를 조회한다. 메시지는 편집 확정 뒤 활성 분기에서 복원하며 음수 번호와 범위, 숨김·익명 발화자를 반영한다. 로어북은 시나리오/세션/그룹의 연결과 비활성 설정을 반영한다. **Stella 추가·차이:** avatar는 파일명이 아닌 시나리오 UUID이고, 그룹은 Stella 필드에 members·disabled_members를 대응한다. 메시지의 ST 전용 extra·스와이프 정보는 아직 제공하지 않는다. `wi-list-books source=`는 복수 세션 로어북을 단일 ST chat 필드로 변환할 수 없어 명시적 오류다. 표시용 가상 로어북과 확장 선택기의 임시 기여는 목록에 넣지 않는다. 새 UUID 항목도 목록에 보인 숫자 ID로 setentryfield를 호출할 수 있다.

이 명령 추가는 전체 STScript·LALib·Tavern Helper 호환 완료를 뜻하지 않는다. 남은 실행 문법, LALib 전체 연산과 환경 기능, Helper 전체 API·이벤트·iframe, 외부 EJS·구조화 변수 연동은 [확장 전체 이식 계획](docs/extension-porting-plan.md)을 따른다. 첨부 제작물에 쓰이지 않은 공개 기능도 범위에 포함한다.

`message` 가 `/` 로 시작하면 커맨드 파이프라인, 아니면 입력/전송.

**모르는 커맨드는 조용히 건너뛰고 알림만** — 임포트한 세트가 지원 밖 커맨드를 써도 버튼 전체가 죽지 않는다.

세트 플래그 해석 (ST `QuickReplySet.execute`):
`injectInput` 이면 입력창 텍스트와 `message` 를 공백 하나로 합치고(`placeBeforeInput` 으로 앞/뒤, 자동 실행 버튼은 합치지 않음),
`disableSend` 면 실행·전송하지 않고 입력창에 넣기만 한다 — 원본처럼 합치기를 먼저 적용하고, 전송이 켜져 있을 때만 명령을 실행한다.

### 모드별 "입력/전송"
- **챗 모드**: 입력창에 넣고, `disableSend` 아니면 전송.
- **소설 모드**: 입력창이 없다 → 본문 끝에 `user-write` 노드로 붙이고, `disableSend` 아니면 이어쓰기.

### 생성 개입
`executeBeforeGeneration` 버튼은 `planSessionRequest` 앞단에서 실행된다.
컨텍스트에 넣는 길은 확장 공용 `custom` 슬롯 하나뿐 — QR 전용 삽입 배선을 새로 만들지 않는다
(구현현황.md "확장 시스템" 참조). **전송본 단일 진실 소스**는 깨지 않는다: 미리보기와 생성이 같은 payload.

---

## 실물 QR 조사 결과 (2026-07-25)

실제 배포되는 QR 파일 2종을 뜯어 얻은 실측. **추측이 아니라 이 수치를 기준으로 우선순위를 잡는다.**

조사 대상 (사용자 다운로드 폴더):
- `[QR] ⟡ EDEN UNIV [REMAKE] ⟡.json` — 복잡. 세트 1개 / 버튼 12개(그중 **6개가 `isHidden`** = 다른 버튼이 부르는 서브루틴). 12개 **전부** `/` 로 시작.
- `🏭 서사공장.qr.json` — 간단. **세트가 아니라 버튼 1개짜리 파일**(아래 gap 참조).

### 커맨드 사용 빈도 (두 파일 합산, 실제 실행 위치 기준)

| 커맨드 | 횟수 | 슬라이스 1 시점 계획 |
|---|---|---|
| `/if` | **106** | ❌ 누락 — 1위인데 계획에 없었음 |
| `/setvar` | 67 | ✅ |
| `/flushvar` | 50 | ❌ |
| `/echo` | 37 | ✅ |
| `/abort` | 33 | ❌ |
| `/gen` | 28 | ✅ |
| `/sendas` | 28 | ❌ |
| `/input` | 19 | ✅ |
| `/buttons` | 13 | ✅ |
| `/re-exec` | 7 | ❌ (버튼이 버튼 호출) |
| `/inject` | 2 | ✅ |
| `/impersonate` | 1 | ❌ |
| `/comment` | 1 | ❌ |

원래 계획이 "모달·생성" 중심이었는데 **실제로는 조건 분기와 변수가 압도적**이다.

### 매크로 사용 빈도

| 매크로 | 횟수 | 우리 상태 |
|---|---|---|
| `{{getvar::x}}` | **160** | ❌ 없음 |
| `{{user}}` | 58 | ✅ `util/macros.ts` |
| `{{pipe}}` | 54 | ❌ 없음 |
| `{{groupnotmuted}}` | 27 | ❌ 없음 |
| `{{lastmessage}}` | 7 | ✅ |
| `{{char}}` `{{persona}}` | 6 | ✅ |
| `{{history}}` `{{tag}}` | 2 | ❌ 없음 |

### 커맨드보다 먼저 필요한 것 — 문법

커맨드를 하나씩 늘려서 되는 게 아니다. 이 파일들은 작은 스크립트 언어를 쓴다:

```
/if left={{getvar::role}} right="student" rule=neq {:
/echo color=#c23396 [접근 거부] 이 기능은 학생 역할만 이용 가능합니다.
|
/abort
:} ||
```

- `|` 파이프 연결, 앞 명령 결과를 `{{pipe}}` 로 받음
- `{: ... :}` 클로저 블록 (조건문 몸통)
- `left=` `right=` `rule=` `key=` `color=` 이름붙은 인자
- `||` 는 **맨 인자 자동 주입만** 끊는다 (ST 원본). 파이프 **값은 남아서** 손으로 적은
  `{{pipe}}` 로 계속 읽힌다 — `/input … || /setvar key=x {{pipe}}` 관용구가 여기 기댄다.

**파서가 먼저 있어야 커맨드가 의미를 갖는다.**

### 우리에게 개념 자체가 없는 것

- **변수 저장소** (`setvar`/`getvar`/`flushvar`) — 세션에 딸린 임시 변수. EDEN 은 이걸로 역할·카스트·상태를 기억한다.
- **특정 캐릭터로 발화** (`/sendas`), **AI 가 유저 대신 쓰기** (`/impersonate`)
- **버튼이 버튼 호출** (`/re-exec`) — EDEN 숨김 버튼 6개가 이 방식.

### 발견된 gap — 버튼 1개짜리 파일 임포트 불가 (버그)

`🏭 서사공장.qr.json` 은 `qrList` 없이 **버튼 객체 하나만** 들어 있다
(`{id, showLabel, label, title, message, contextList, ...}`).
현재 `import/detect.ts` 는 `Array.isArray(d.qrList)` 로만 QR 을 판별해 이 파일이 `unknown` 으로 튕긴다.
→ **단일 QR 객체(= `message` + `label` 이 있고 `qrList` 가 없음)도 QR 로 인식**해 세트 1개로 감싸 임포트해야 한다.

---

## 표시 확정 (`/echo` vs `/comment`)

실측에서 둘의 성격이 뚜렷이 갈렸다. **다르게 취급한다.**

### `/echo` → 옵시디언 Notice (토스트). 본문에 안 남긴다.
37회 전부 짧은 시스템 알림이다 — `[접근 거부] …` / `[오류] …` / `투표 작성이 취소되었습니다.` / `🎖️ 카스트 평가를 시작합니다...`.
`color=` 는 빨강(거부·취소) / 보라(진행) 두 갈래로만 쓴다. 본문에 남길 이유가 없다.

### `/comment` → **본문 노드 + "AI 에게 숨김"** (2026-08-05 정정)

원래는 본문 밖 노트(`notes.json`, 인라인 삽화와 같은 앵커 기계)로 남겼다. 요구 자체는 맞았지만
**있어야 할 자리가 틀렸다.** ST 문서의 정의는 이렇다:

> `/comment (text)` — adds a hidden comment that is displayed in the chat but is not visible to the prompt

즉 **결과는 항상 대화 로그에 남고**, 프롬프트에서만 빠진다("눈감기기"). QR 을 프롬프트 숏컷으로
쓰는 카드들은 그 자리에 결과가 있다고 가정하고 다음 커맨드를 잇는다 — 본문 밖 노트로 빼면
그 가정이 깨진다.

→ `/comment` 는 다른 발화와 똑같이 **본문 노드**로 붙고, `node-meta.json` 의 `hidden` 으로
전송본에서만 빠진다. `<details><summary>` 는 여전히 원시 HTML 로 렌더하지 않고 제목/본문만 뽑는다.
**이미 쌓인 노트는 그대로 보이고 지울 수 있다**(읽기·삭제만 남는 레거시).

### 노드 단위 "AI 에게 숨김" (`node-meta.json`)

`session.json` 은 건드리지 않는다. 세션 폴더의 곁파일 하나(`node-meta.json`)에
노드 id → `{ hidden?, speakerName? }` 만 담는다 — 파일을 지우면 도입 전과 완전히 같아진다
(illustrations/notes/variables 와 같은 급, 게임형 카드 지원 스펙.md 의 C급 금지 준수).

- 전송본 제외는 `planSessionRequest` 한 곳: 챗은 `buildChatMessages` 의 nodeId 로 걸러내고,
  소설은 `spansExcludingNodes`(노드 귀속 세그먼트)로 그 구간만 뺀 스팬을 쓴다.
  미리보기도 같은 경로라 자동으로 같은 결과다.
- 표시: 챗 = 말풍선 흐림 + 이름 옆 `eye-off`, 소설 = 그 구간 글자 흐림(점선 밑줄).
  **글자는 그대로 두고 클래스만 얹는다** — 본문 textContent 가 바뀌면 편집 diff·오프셋이 깨진다.
- 조작: 챗 말풍선 메뉴 `AI 에게 숨기기 / 다시 보내기`, 어디서나 `/hide` `/unhide`.

### `<details>` / `<summary>` — 원시 HTML 을 렌더하지 않는다
현재 어디서도 처리되지 않는다. `util/chat-format.ts` `formatChatText` 는 `<` `>` 를 전부 이스케이프하고,
마크다운 렌더러도 안 쓴다. 그대로 넣으면 태그가 **글자로 보인다**.

그래도 원시 HTML 렌더를 도입하지 않는다. `<details><summary>제목</summary>본문</details>` 가 뜻하는 건
**"제목 달린 접이식 블록"** 하나뿐이므로, 내용에서 제목/본문만 뽑아 **우리 접이식 위젯**으로 그린다
(삽화 캐러셀이 네이티브 위젯인 것과 같은 방식). AI 생성물에 이상한 마크업이 섞여도 안전하다.

---

## 구현 순서 (실측 반영 개정)

슬라이스 1 시점의 "슬라이스 2 = 커맨드 몇 개" 계획은 **폐기**. 위 실측대로 다시 나눈다.

- **슬라이스 1 — 완료.** 그릇: 저장/스캔/store 배선, ST 임포트·익스포트, 대시보드 탭(트리+드래그+편집 페이지),
  세션 QR 바. 버튼 동작은 입력/전송만.

- **슬라이스 1.5 — 완료.** 단일 QR 객체 파일 임포트 (위 gap). `detect.ts` 가 `message`+`contextList[]`
  시그니처도 QR 로 보고, 감싸기는 `normalizeQuickReplySet` 한 곳에서 한다(세트 이름 = 버튼 `label`).

- **슬라이스 2a — 완료.** 합격 기준이던 "🏭 서사공장이 실제로 돌아간다"를 충족한다
  (실측: 서사공장은 건너뛰는 커맨드 0개, EDEN 은 지원 284회 / 미지원 136회로 위 표와 일치).
  문법 뼈대(파이프 `|` / `{{pipe}}` / 클로저 `{: :}` / 이름붙은 인자) = `util/qr-script.ts`,
  커맨드 7개 `/input` `/setvar` `/if` `/echo` `/abort` `/gen` `/comment` = `services/qr-runner.ts`,
  매크로 `{{pipe}}` `{{getvar::x}}`(변수는 `session.meta.variables` — 이미 있던 저장소 재사용).
  `/comment` 는 세션 노트(`notes.json`)로 남고 인라인 접이식 위젯으로 표시된다.

- **슬라이스 2b — 완료.** `/flushvar` `/buttons` `/re-exec` `/inject`(+`/flushinject`) `/sendas` `/impersonate`.
  `isChained` 체인 실행은 2a 시점에 바에서 이미 붙었다.
  **실물 파일 확인으로 정정된 것**: `/re-exec` 는 "버튼이 버튼 호출"이 아니라 **정규식 실행**
  (`/re-exec first= find="/pattern/" {{lastMessage}}` — AI 응답에서 값 뽑기)이다. 배선은 `구현현황.md`.

- **슬라이스 2d — 완료.** 결과가 조용히 증발하던 원인 3종 + 게임형 카드용 커맨드 4종.
  - **암묵적 파이프**: 맨 인자가 **적혀 있지 않으면** `{{pipe}}` 가 그 자리에 온다(ST 규칙).
    `/gen … | /sendas name="{{char}}"` 같은 관용구가 빈 값으로 통과해 가십지·자동사냥·
    마법 신문·비밀 일기장·극대본이 전부 결과 없이 끝나던 원인.
    예외: 인자가 **대상 지정**인 커맨드(`/hide` `/unhide` `/trigger` `/flushvar`
    `/flushinject` `/getglobalvar`)는 파이프를 흘리지 않는다 — 원본과 다른 점이고,
    `/gen … | /hide` 가 엉뚱한 메시지를 숨기는 사고를 막는다.
  - **`/sendas` 이름표**: `name=` 이 그룹 멤버가 아니면 예전엔 이름이 버려져 캐릭터 본인의
    말풍선으로 떴다. 이제 익명 발화자로 남는다 — 챗은 이니셜 아바타 + 그 이름(다음 발화자
    순번에서 제외), 소설은 문단 앞 이름표 위젯(글자 0개 원자 블록, 전송본·내보내기 무영향).
    **본문에 `이름:` 접두어를 박지 않는다** — 본문은 문자 오프셋 기준이라 편집/번역/삽화
    앵커가 전부 밀린다.
  - **`/trigger`**: 유저 메시지 없이 생성 1회. 챗=전송, 소설=이어쓰기 **같은 경로**를 탄다.
    앞의 `/inject` 가 이번 전송에 실린다. 인자로 그룹 멤버 이름/순번을 주면 그 멤버가 답한다.
  - **`/comment` 정정 + `/hide` `/unhide`**: 위 "표시 확정" 절.
  - **`/setglobalvar` `/getglobalvar` `/rand` `/addvar`**: ST 문서 그대로.
    `/rand` 는 `from`(기본 0) `to`(기본 1, 맨 인자 하나 = `to`) `round=round|ceil|floor`,
    범위는 양끝 포함이고 기본은 소수다. QR 스크립트 안에서 `{{getglobalvar::x}}` 도
    이제 풀린다(예전엔 전역 값이 매크로 맵에 없어 원형 그대로 남았다).

- **슬라이스 2e — 완료. QR 산출물도 이어쓰기와 같은 마무리 파이프를 탄다.**
  요청 쪽은 이미 단일 경로였지만(`planSessionRequest`) **결과 쪽이 갈라져** 있었다 —
  소설 뷰·챗 뷰·선채팅만 (1) 저장 원문 정규식 (2) `extensions.runGenerationComplete`
  를 돌려서, QR 이 남긴 글에는 정규식도 자동 번역·자동 삽화·자동 요약·로어북 자동 생성·
  반복 표현·폰·알림도 붙지 않았다.
  - 진입점은 `services/qr-runner.ts` 의 `appendSessionMessage` + `runGenerationPipe`
    **한 쌍뿐**이다(선채팅과 같은 규약 — 확장마다 별도 실행 경로를 만들지 않는다).
  - 적용: `/sendas` `/comment` `/impersonate`(AI 발화). `/send` 는 유저 발화라
    `runUserText` 쪽 — 뷰의 입력 경로와 같다.
  - 정규식은 **저장 전에** 돈다(AI 발화만). 치환 결과가 비면 노드를 만들지 않는다.
  - `/comment` 처럼 숨긴 노드도 파이프를 통과시킨다: 숨김은 "전송본에서 빼기"라
    요약·로어북 자동 생성은 본문 통로에서 알아서 빠지고, 화면에 보이는 번역·삽화만 붙는다.
  - **`/impersonate`(대필)은 유저 초고가 아니라 AI 생성 노드**로 남는다 — 프롬프트만
    다를 뿐 이어쓰기와 같은 생성이므로 재생성·분기 대상이 된다. 챗에서는 말풍선이
    캐릭터 쪽에 서므로 `speakerName` 이름표로 누구의 말인지 남긴다(`/sendas` 와 같은 기계).
  - 소설에서 "외전을 AI 에게 안 보이게 남기기" = `/comment` 또는 `/sendas … || /hide`
    (번호 없는 `/hide` = 방금 붙은 덩어리). 소설 뷰가 숨김 구간을 흐리게 그린다.

- **슬라이스 3 — 완료.** 자동실행 훅 6종. 선별은 순수 함수(`collectAutoQuickReplies`),
  실행은 **누른 것과 같은 경로**(바의 `execute()`), 시점은 기존 확장 훅(`onUserText`/`onGenerationComplete`)과
  뷰의 `setState`/`runGeneration` 에 얹었다. `숨김` 버튼도 자동 실행 대상이고 `preventAutoExecute` 는 게이트가 아니다.
  배선·판단 근거는 `구현현황.md` "자동 실행".

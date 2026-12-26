# 세션 뷰 SDK v1

## 지원 범위

엔진 인스턴스의 `sessionViewApiVersion === 1`을 확인한다. 소스 타입 진입점은 `src/session-view-api.ts`이며 별도 npm 패키지는 아니다. 연결은 반드시 실행 중인 엔진의 `connectSessionView(sessionFile)`로 얻는다. 새 store를 만들거나 내부 캐시를 직접 고치지 않는다.

이 SDK는 신뢰하는 Obsidian 플러그인용이며 보안 샌드박스가 아니다. 기본 소설·챗은 동일한 하위 store 명령/문서 계약을 사용한다. 기존 화면 전체를 이 외부용 어댑터로 다시 감싼 것은 아니다.

| API | 계약 |
|---|---|
| `state()` | 본체 revision·저장 상태·현재 파일·삭제 상태. 번역 등 다른 파일의 저장 성공을 뜻하지 않음 |
| `snapshot()` | 분리된 JSON v1 복사본. 수정해도 저장되지 않음 |
| `document()` | 불변 본문·범위/줄 조회·문단 ID/기존 번역 키. 전체 문자열/문단 열거는 비용이 있음 |
| `addons()` | 번역·삽화·요약·노트·첨부·미지 payload와 별도 유효성 판정. 자동 표시/실행 허가가 아님 |
| `translations()` / `translate(version, command)` | 분리된 번역과 비교용 version; 일괄 명령 승인·저장. version은 불투명 비교값이며 문서 전체 크기에 비례 |
| `edit(command)` / `append(command)` | 기존 원문/리프 조건으로 편집·완성 메시지(첨부 포함) 승인 후 저장. v1 `append`는 사용자 글(`user-write`)만 받는다 — AI 글은 생성 엔진의 마무리 파이프(저장 정규식·자동 번역·삽화·요약)를 거쳐야 하므로 `unsupported-ai-append`로 거절한다 |
| `navigate(command)` | 공통 Undo/Redo/노드 이동 후 저장. 호출 전 자기 화면의 초안을 flush할 것 |
| `createAnchor` / `resolveAnchor` | 기존 영속 범위 앵커. 충돌을 다른 반복 문자열로 대체하지 않음 |
| `selectPresentation(expected, id)` | 생성 mode는 유지하고 표시 선택만 비교 후 저장. undefined는 기본 화면. 미설치 ID도 보존/폴백 |
| `subscribe(listener)` | 본체 변경/저장 상태 및 알려진 부가 파일 변경 알림. 최초 콜백 없음. 반환 함수로 해제 |
| `save()` / `dispose()` | 승인된 본체 저장 재시도 / 연결·구독 종료. 이미 승인된 쓰기를 롤백하지 않음 |

쓰기 결과는 `ok`, `applied`, `persisted`를 구분한다. `applied:false`이면 입력을 남기고 충돌을 안내한다. `applied:true, persisted:false`이면 메모리에는 반영됐으므로 같은 명령을 재전송하지 말고 저장을 재시도한다. 번역 저장 재시도는 엔진의 기존 저장 재시도 안내를 이용한다. 조회 실패는 예외이며 빈 데이터로 대체 저장하지 않는다.

파일 이름 변경은 같은 연결을 유지한다. 삭제된 연결은 새로 같은 경로에 생긴 파일로 부활하지 않는다. 뷰 종료/확장 unload에서 연결을 dispose하며 엔진 unload도 남은 연결을 종료한다. dispose 이후 조회/구독은 거절되고 쓰기는 실패 결과를 반환한다. 승인 후 진행 중인 저장은 완료될 수 있다.

## 등록과 선택

외부 플러그인이 Obsidian view factory와 자체 수명을 소유한다.

```ts
if (engine.sessionViewApiVersion !== 1) throw new Error("지원하지 않는 세션 SDK");
this.registerView("my-outline-view", leaf => new MyOutlineView(leaf, engine));
this.register(engine.registerSessionPresentation({
  id: "my-extension:outline",
  viewType: "my-outline-view",
  // 생략하면 novel/chat/textgame 모두 표시 가능. 생성 정책을 바꾸지는 않는다.
}));
const connection = await engine.connectSessionView(sessionFile);
this.register(() => connection.dispose());
const current = connection.snapshot().session.meta.presentation?.viewId;
const selected = await connection.selectPresentation(current, "my-extension:outline");
if (!selected.ok) throw new Error(selected.reason);
// 열린 입력창을 강제로 교체하지 않는다. 다음 정상 세션 열기에서 등록 화면으로 라우팅된다.
```

등록 해제는 새 선택의 라우팅만 해제한다. 기존 열린 창이 편집 flush 대상에서 사라지지 않도록 호스트 타입은 엔진 수명 동안 남는다. 외부 플러그인은 `SessionHostView`의 파일 조회·flush·작업 상태·스크롤 계약을 구현하고, detach로 사용자 탭을 임의 삭제하지 않는다. 엔진 재로드 때 `ggai-stella-engine-ready` 신호에서 이전 연결/등록을 정리한 후 새 엔진에 재연결한다.

## 제3의 검증 뷰

`src/examples/session-sdk-view.ts`의 `SessionSdkExampleView`는 내부 store나 소설/챗 클래스를 사용하지 않는다. 직접 편집 가능한 textarea와 `SessionSdkEditor`로 공통 문서를 읽고 명령을 저장한다. 예제는 개발 시 factory와 표시 정의를 명시적으로 등록해야 하며 기본 제품 메뉴에 자동 추가하지 않는다.

입력마다 초안을 모델에 보관하고 debounce·blur·백그라운드·전환/종료 flush를 사용한다. 공용 EditGuard로 IME/포커스 중 외부 덮어쓰기를 막는다. 충돌은 로컬 초안을 보존하며 자동 병합하지 않는다. 학습용 전체 텍스트 교체 편집기이므로 대용량/저자별 span 보존용 제품 편집기는 아니다. 실제 확장은 범위 패치와 가상화 표시를 사용해야 한다.

## 명시적 한계

- v1은 읽기·편집·저장·표시 확장의 경계다. AI 생성/양방향 변환 실행을 외부 화면에 자동 제공하는 고수준 서비스, QR UI, 기본 미디어 위젯 세트는 제공하지 않는다.
- 새 임의 addon 타입의 저장/프롬프트 실행 등록이나 외부 확장 파일 스캔은 지원하지 않는다. 기존 payload 조회와 완성 메시지의 부가 필드 보존을 신규 타입 실행 지원으로 혼동하지 않는다.
- JSON v1·파일 배치·기존 번역 키는 유지한다. 두 파일 원자성, 자동 충돌 병합, 앱 종료 후 충돌 초안 복구는 보장하지 않는다.
- 자동 하네스와 격리 브라우저는 실제 Obsidian 플러그인 로드·모바일 네이티브 IME 검증을 대신하지 않는다.

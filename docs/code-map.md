# 코드 탐색 지도

기능 추가·수정 시 기존 소유자와 공용 경로를 찾는 색인이다. 작업 규칙은 [CLAUDE.md](../CLAUDE.md), 현재 지원 범위와 배선은 [구현현황.md](../구현현황.md), 수정 영역별 필독 사항은 [회귀금지.md](../회귀금지.md)를 따른다. 아래 지도는 전체 함수 목록이 아니며, 호출부와 테스트를 확인한 뒤 사용한다.

## 세션의 책임 경계

```text
소설 View / 챗 View                 외부 세션 View
  │ 입력·선택·표시·UI 수명              │ 공개 SDK 계약
  └─────────────┬──────────────────────┘
                ↓
  StellaStore: 조회·명령 승인·캐시·저장·이벤트
                ↓
  session/*: 문서·편집/분기 명령·번역·미디어 정책
                ↓
  기존 세션 JSON + 번역/미디어 등 부가 데이터

  생성: 편집 확정 → 요청 계획 → 공통 실행 → AIService → Core
  표시: 공통 문서/부가 데이터 → 화면별 렌더러/위젯
```

공통 데이터 계약과 화면별 표현을 구분하는 책임 지도이며, 모든 내부 호출 순서를 표현한 것은 아니다. 내부 View는 store 경계를, 외부 확장은 SDK 경계를 사용한다. 외부 확장에 private store나 View 메서드 접근을 안내하지 않는다.

## 변경 목적 → 먼저 찾을 경로

| 변경 목적 | 기존 진입점과 소유자 | 관련 검증 시작점 |
|---|---|---|
| 본문 조회·편집·메시지 추가 | [store](../src/state/store.ts)의 `getSessionDocument`, `getSessionText`, `applySessionEdit`, `appendSessionMessage`; 순수 명령은 [edit-command](../src/session/edit-command.ts), [message-command](../src/session/message-command.ts) | [편집 명령](../tests/session-edit-command.test.ts), [메시지](../tests/session-message-command.test.ts) |
| 분기 이동·트리·메타데이터 | store의 `navigateSession`, `pruneSessionTree`, `patchSessionMetadata`; [navigation](../src/session/navigation.ts), [tree-command](../src/session/tree-command.ts), [metadata-command](../src/session/metadata-command.ts) | [분기 이동](../tests/session-navigation.test.ts), [트리](../tests/session-tree-command.test.ts) |
| 편집 확정·열린 화면 협조 | [main](../src/main.ts)의 `flushSessionEdits`, `prepareSessionTreeChange`; [session-host](../src/views/session-host.ts) | [데이터 왕복](../tests/session-dataset.test.ts), 아래 화면별 브라우저 검사 |
| 오래 걸리는 작업의 대상 범위 | store의 `captureSessionRangeSource`, `resolveSessionRangeAnchor`; [range-anchor](../src/session/range-anchor.ts), [work-coordinator](../src/session/work-coordinator.ts) | [앵커](../tests/session-range-anchor.test.ts) |
| 생성·미리보기 요청 | [build-session-context](../src/util/build-session-context.ts)의 `planSessionRequest`; [generation-execution](../src/session/generation-execution.ts)의 `runSessionGeneration`; [AIService](../src/services/ai-service.ts); 줄바꿈 통일은 [line-endings](../src/util/line-endings.ts)의 `normalizeLineEndings`(세션 전송본은 `planSessionRequest`, 부가 기능은 `AIService` 호출 단계, 카드·ST 로그 가져오기가 공용) | [공통 생성 실행](../tests/session-generation-execution.test.ts), [줄바꿈](../tests/line-endings.test.ts) 및 해당 generation 단계 테스트 |
| 번역 편집·선택·양방향 반영 | store의 `applyTranslationCommand`; [translation-document](../src/session/translation-document.ts), [translation-editor](../src/session/translation-editor.ts), [translation-command](../src/session/translation-command.ts); DOM 경계는 [translation-boundary](../src/views/translation-boundary.ts); 양방향 번역의 변환·접합은 `plugin.bidirectional`([bidirectional-service](../src/services/bidirectional-service.ts)), 용어집 자동 수집은 [translation-glossary-service](../src/services/translation-glossary-service.ts) | [번역 모델](../tests/translation-document.test.ts), [번역 브라우저](../tests/translation-editor-browser.ts), [변환 명령](../tests/bidirectional-convert-command.test.ts) |
| 부가 데이터의 표시·유효성·AI 입력 | [addons](../src/session/addons.ts), [addon-validity](../src/session/addon-validity.ts), [media-contributions](../src/session/media-contributions.ts), [summary-contribution](../src/session/summary-contribution.ts); AI 본문은 [ai-body-text](../src/util/ai-body-text.ts) | [유효성](../tests/session-addon-validity.test.ts), [미디어 기여](../tests/session-media-contributions.test.ts) |
| 에셋 해석·삽화 표시 | store의 `resolveCharacterAssetResource`; [character-assets](../src/util/character-assets.ts), [illustration-anchors](../src/util/illustration-anchors.ts), [session-image-widget](../src/views/session-image-widget.ts), [image-lightbox](../src/views/image-lightbox.ts) | [에셋](../tests/character-assets.test.ts), [소설 브라우저](../tests/novel-editor-browser.ts), [번역 브라우저](../tests/translation-editor-browser.ts) |
| 화면 갱신·입력 상태 보존 | [render-plan](../src/session/render-plan.ts), [edit-guard](../src/views/edit-guard.ts), [tap-to-edit](../src/util/tap-to-edit.ts), [helper-rows](../src/util/helper-rows.ts) | [렌더 계획](../tests/session-render-plan.test.ts), 화면별 브라우저 검사 |
| 사용자 세션 View 확장 | [session-view-api](../src/session-view-api.ts), [view-sdk](../src/session/view-sdk.ts), [presentation-registry](../src/session/presentation-registry.ts); main의 `registerSessionPresentation`, `connectSessionView`; [예제](../src/examples/session-sdk-view.ts) | [SDK](../tests/session-view-sdk.test.ts), [계약 문서](세션-뷰-SDK.md) |
| 설정 UI·생성 확장 | [setting-controls](../src/views/detail/setting-controls.ts), [media-prompt-panel](../src/views/detail/media-prompt-panel.ts); `plugin.registerSettingsPanel`, `plugin.extensions.register` | 해당 확장 테스트와 설정 저장/재열기 확인 |
| 기본 묶음(프리셋·모델·파라미터·프롬프트·보조 프롬프트) | [basic-pane](../src/views/detail/basic-pane.ts)의 `BasicPane`(우측 패널 기본 탭과 설정 창 기본 탭이 함께 쓴다), [basic-options](../src/views/detail/basic-options.ts)의 `saveBasicOption`·`BASIC_OPTIONS_CHANGED`, [aux-prompts-section](../src/views/detail/aux-prompts-section.ts) | 우측 패널과 설정 창을 함께 띄워 한쪽에서 바꾼 값(모델·스위치·랜덤 순환)이 다른 쪽에 따라오는지 |
| 설정 줄·구획 모양 | [setting-controls](../src/views/detail/setting-controls.ts)의 `renderSectionHead`·`renderSwitchRow`·`renderRowDesc`, 선택지의 `desc` | 폰 화면의 계산값(이름·설명 글씨, 고른 알약 색, 스위치) |
| 설정 창·확장 설정 호스트 | [settings-tab](../src/settings/settings-tab.ts)의 `StellaSettingTab`, [main](../src/main.ts)의 `openStellaSettings`; [settings-panel-host](../src/views/detail/settings-panel-host.ts)의 `SettingsPanelHost`(등록된 패널 하나를 그린다) | 설정 창을 열어 탭 이동·확장 펼치기·세션 없음 상태 확인 |
| 설정 리모컨(우측 패널) | [remote-config](../src/views/detail/remote-config.ts)의 `readRemoteItemIds`·`saveRemoteItemIds`·`setRemoteItemStarred`·`dropDeletedPromptItem`과 항목 id 규칙, [remote-item-ids](../src/util/remote-item-ids.ts)(옛 id 옮기기·쓸 수 없는 항목의 이름 — 순수 계산), [remote-items](../src/views/detail/remote-items.ts)의 `resolveRemoteItems`(id → 그릴 항목), [remote-section](../src/views/detail/remote-section.ts)의 `RemoteSection`; 글 모델 고르기 [model-actions](../src/views/detail/model-actions.ts) | 별·순서 변경, 값 변경 시 제자리 갱신, 이름표 꾹 누르기 |
| 설정 옆의 별·확장 설정의 줄 | [remote-star](../src/views/detail/remote-star.ts)의 `renderRemoteStar`·`syncRemoteStars`·`renameRemoteItem`(이름이 열쇠인 항목), [panel-rows](../src/views/detail/panel-rows.ts)의 `listPanelRows`·`createPanelContext`·`PanelRowSource`·`savePanelPluginData`·`notifyPanelDataChanged`, 목록 항목(정규식·변수)의 열쇠는 [remote-item-ids](../src/util/remote-item-ids.ts)의 `listItemRowKey`, 저장 실패 안내 [save-notice](../src/views/detail/save-notice.ts)의 `withSaveNotice`, 줄 표식은 [setting-controls](../src/views/detail/setting-controls.ts)의 `markSettingRow` | [remote-list-items.test](../tests/remote-list-items.test.ts), 설정 창·기본 탭에서 별 누르기, 올린 줄이 리모컨에서 값 변경·고정되는지 |
| 확장을 지금 쓰는가(켜짐 판정) | [extension-gates](../src/util/extension-gates.ts)의 `isTranslationActive`·`isBidirectionalActive`·`isIllustrationActive`·`isSummaryActive`·`isLorebookGenActive`·`isRepetitionActive`·`isRegexActive`·`activeLorebookPlus`, 스위치 읽기·쓰기 `readExtensionSwitch`·`writeExtensionSwitch`; 옛 두 겹 스위치 이전 [extension-switch-migration](../src/util/extension-switch-migration.ts) | [extension-switches.test](../tests/extension-switches.test.ts), 확장을 끈 상태에서 버튼·자동 실행·미리보기가 모두 멈추는지 |
| 설정이 고칠 대상(세션 또는 공통값) | [main](../src/main.ts)의 `getSettingsSessionFile`, [session-host](../src/views/session-host.ts)의 `getOpenSessionFiles`·`OPEN_SESSIONS_CHANGED`; 고정 표시 [pin-mark](../src/views/detail/pin-mark.ts)의 `syncPinMark`·`syncHeadPin` | [settings-target.test](../tests/settings-target.test.ts) |
| 활성 설정 읽기·쓰기, 공통값과 세션 고정 | [main](../src/main.ts)의 `resolveActiveSettings`·`patchActiveSettings`·`setSettingPinned`·`releaseDeadModelPins`; [settings-pins](../src/util/settings-pins.ts)(순수 계산); 옛 저장 이름을 읽을 때 옮기는 [legacy-names](../src/util/legacy-names.ts); store의 `syncCommonSettings`·`setSessionSettingPins`·`writeSessionSettingLeaves` | [settings-pins.test](../tests/settings-pins.test.ts), [session-runtime-lifecycle.test](../tests/session-runtime-lifecycle.test.ts)의 목록 스캔·직접 읽기 분류 |
| 세션창 상단 버튼 줄 | [session-top-bar](../src/views/session-top-bar.ts)의 `SessionTopBar`·`TopBarButtonSpec`·`setTopBarButtonDisabled`(폰=뷰 헤더 액션, PC=떠 있는 바 — 기기 분기는 이 파일만), 넘친 줄을 마우스로 끌어 미는 [mouse-drag-scroll](../src/util/mouse-drag-scroll.ts)의 `attachMouseDragScroll`(하단 막대와 공용), 제목은 [native-title](../src/views/native-title.ts)의 `refreshNativeTitle` | [세션창·스크롤](regressions/세션창-스크롤.md) |
| 세션창 하단 막대(버튼 줄·순서·폴더) | [session-bottom-bar](../src/views/session-bottom-bar.ts)의 `SessionBottomBar`·`BarButtonSpec`·`commitBarLayout`, [session-bar-editor](../src/views/session-bar-editor.ts), [session-bar-layout](../src/util/session-bar-layout.ts)의 순서·폴더 순수 함수; 손잡이 끌기(설정 › 리모컨 목록과 공용) [grip-drag](../src/util/grip-drag.ts)의 `trackGripDrag`·`renderDragGrip`·`placeDropLine`; 뷰는 `barButtons()` 만 제공. 확장 버튼은 `sessionActions` | [session-bar-layout.test](../tests/session-bar-layout.test.ts), `하단 막대 스펙.md` |
| 임포트·엔티티 작업 | [import 진입점](../src/import/index.ts), [형식 판정](../src/import/detect.ts), store의 기존 import/저장 경로; UI 동작은 [entity-actions](../src/views/entity-actions.ts) | [임포트 회귀 규칙](regressions/임포트.md), 포맷별 테스트 |
| Quick Reply·Helper | [qr-runner](../src/services/qr-runner.ts), [helper-runtime](../src/services/helper-runtime.ts), [helper-frame](../src/util/helper-frame.ts) | [QR 회귀 규칙](regressions/빠른-답장-QR.md), [Helper 브라우저](../tests/helper-browser.ts) |

## 설정과 자동 실행 검증

[삽화 버튼 표시](../src/views/illustration-carousel.ts)의 `bindIllustrationControls`를 소설·챗·분기·출력 창이 공유한다. 실행 차단은 [삽화 서비스](../src/services/illustration-service.ts)와 [번역 서비스](../src/services/translation-service.ts)가 소유한다. [재구성 검증표](migration-checks.md)를 참고한다.

[화면 설정](../src/views/view-style-popover.ts)과 [설정 탭](../src/settings/settings-tab.ts)은 같은 보기 항목을 쓰고 저장은 플러그인이 맡는다. [선채팅](../src/services/proactive-service.ts)과 [빠른 답장 줄](../src/views/session-quick-reply-bar.ts)의 꺼짐, 소설·챗의 변환 시점은 [통합 검사](../tests/migration-controls.mjs)로 확인한다.

## 화면 어댑터를 확인할 때

- [session-view.ts](../src/views/session-view.ts): 소설 호스트, 원문/번역 표시와 미디어 배치. 편집 모델·저장 정책을 새로 정의할 장소가 아니다.
- [novel-editor.ts](../src/views/novel-editor.ts): 원문 편집기, viewport·장식·키 입력. [소설 브라우저 검사](../tests/novel-editor-browser.ts).
- [chat-session-view.ts](../src/views/chat-session-view.ts): 메시지별 표시·편집과 국소 갱신. [챗 브라우저 검사](../tests/chat-render-browser.ts).
- [view-sdk-editor.ts](../src/session/view-sdk-editor.ts): SDK 소비 편집기. 내부 View 전용 상태에 의존하지 않는지 확인할 비교 대상.
- [styles.css](../styles.css): 공용 위젯 스타일과 화면별 배치. 공용 클래스 변경 시 모든 소비 화면을 검색한다.

예를 들어 에셋 기능은 **해석(store/util) → 표시(widget/각 View) → 조작(store 편집 명령) → 저장/재열기**를 따라 확인한다. 소설에 챗 렌더러를 복사하거나, 이미지를 지우려고 무관한 재생성 메서드를 공용 API처럼 사용하는 방식은 피한다. 기존 private 배선이 있더라도 공용 계약이라는 뜻은 아니다.

## 현재 경계를 오해하지 않기

- 동일 저장 기반이 모든 화면의 동일 UI를 뜻하지 않는다. 공통 데이터 동작과 모드별 표현을 각각 검사한다. presentation 등록에는 interaction mode 제약이 있다.
- SDK v1은 임의 addon 쓰기 등록이나 고수준 AI 생성까지 제공하는 범용 확장 API가 아니다. 지원 범위는 SDK 계약 문서에서 확인한다.
- 소설 원문 viewport 처리와 챗의 국소 DOM 갱신은 다른 구현이다. 번역 전체 가상화까지 완료했다고 가정하지 않는다.
- 부가 데이터 유효성 판정만으로 리소스 파일 존재·HTML 안전성·외부 서비스 권한이 보장되지는 않는다.
- 메모리 명령 승인과 파일 저장은 별도 결과다. 세션과 부가 파일의 다중 파일 디스크 원자성을 가정하지 않는다.

## 검증과 지도 유지

[architecture-rules.mjs](../tests/architecture-rules.mjs)는 일부 구조 경계를 자동 검사한다. 이 문서의 모든 설계 판단을 자동으로 보장하는 것은 아니다. 변경한 경로의 단위 테스트와 관련 화면의 정상 흐름 검사를 함께 선택한다. 실행 방법은 [개발·검증](개발-검증.md)을 따른다.

새 공용 경로가 생기거나 소유자가 바뀌면 위 표의 해당 행만 갱신한다. 개별 함수 전수 목록·날짜별 변경 이력·규칙 사본을 추가하지 않는다. 파일을 옮기면 링크와 호출부를 함께 검사한다.

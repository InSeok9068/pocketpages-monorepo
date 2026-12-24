# VSCode PocketPages

PocketPages 앱(`apps/<service>`)을 위한 VS Code 언어 확장입니다. EJS의 서버 코드, 파일 라우팅, `_private` 모듈, PocketBase 스키마를 앱 단위로 함께 분석합니다.

같은 분석 엔진을 두 곳에서 씁니다.

- **편집기:** 자동완성, 이동, 이름 변경, 진단
- **CLI:** `./task.sh diag`(진단), `./task.sh index`(구조 조회)

| 알고 싶은 것 | 볼 곳 |
| --- | --- |
| 설치하고 쓰기 | [설치](#설치), [명령](#명령), [문제 해결](#문제-해결) |
| 어떤 파일에서 무엇이 되는지 | [지원 범위](#지원-범위), [편집 기능](#편집-기능) |
| 무엇을 검사하고 무엇을 놓치는지 | [진단](#진단), [PocketBase 타입 검사](#pocketbase-타입-검사), [알려진 한계](#알려진-한계) |
| 이름 변경이 거부되는 이유 | [이름 변경](#이름-변경) |
| CLI 사용법 | [CLI](#cli) |
| 코드를 고칠 때 볼 곳 | [구조](#구조), [설계 원칙](#설계-원칙), [개발과 테스트](#개발과-테스트) |

## 설치

`tools/vscode-pocketpages`에서 실행합니다.

```bash
npm install
npm run install:vscode-pocketpages
```

VSIX를 만들어 VS Code(있으면 Antigravity도)에 설치합니다. 설치한 뒤 `Developer: Reload Window`를 실행해야 새 코드가 적용됩니다. CLI는 저장소 코드를 바로 읽으므로 다시 설치할 필요가 없습니다.

workspace에 `apps/*/pocketpages-globals.d.ts`가 있으면 확장이 켜집니다.

## 지원 범위

앱 루트는 파일의 상위 폴더에서 `pb_hooks/pages`를 찾아 정합니다. 앱마다 다음 파일을 함께 읽습니다.

| 파일 | 쓰임 |
| --- | --- |
| `pb_hooks/pages/**` | 라우트, partial, 모듈, asset |
| `pb_schema.json` | 컬렉션과 필드 |
| `pb_data/types.d.ts` | PocketBase JSVM API |
| `pocketpages-globals.d.ts` | PocketPages 전역 함수 |
| `types.d.ts` | 앱의 공용 타입 |

파일 종류에 따라 제공하는 기능이 다릅니다.

| 기능 | EJS | pages 스크립트 | 그 밖의 hook 스크립트 |
| --- | :-: | :-: | :-: |
| 스키마 자동완성·hover | ✅ | ✅ | ✅ |
| 경로 자동완성·hover | ✅ | ✅ | – |
| JS 자동완성·이동·이름 변경 | ✅ | ✅ | VS Code 기본 기능 |
| JS 변수 hover | ✅ | VS Code 기본 기능 | VS Code 기본 기능 |
| 정적 `require()` 링크·이동 | ✅ | ✅ | ✅ |
| PocketPages 진단(`pp-*`) | ✅ | ✅ | 일부 ([진단](#진단) 참고) |
| TypeScript 타입 오류 | ✅ | `./task.sh tsc` | `./task.sh tsc` |
| CodeLens | ✅ | ✅ | ✅ |
| 코드 색상, 문서 개요 | ✅ | – | – |

- **pages 스크립트:** `pb_hooks/pages` 안의 `.js`, `.cjs`, `.mjs`
- **그 밖의 hook 스크립트:** `pb_hooks/jobs/*.js`, `*.pb.js`처럼 `pages` 밖의 파일. 코드에서는 schema-only hook script라고 부릅니다.
- **asset 스크립트:** `pages/**/assets/**`의 JS는 정적 `fetch('/...')` 경로만 지원합니다.
- **제외:** `*.min.js`와 외부에 공개되는 `vendor/**`. `_private/vendor/**`는 내부 의존성이라 분석합니다.

## 편집 기능

### 경로

문자열로 적은 경로를 실제 파일과 연결합니다. 자동완성, hover, 이동, 참조 찾기, 링크, 없는 경로 진단, 파일 이름 변경 반영을 제공합니다.

| 대상 | 인식하는 코드 |
| --- | --- |
| `_private` 모듈 | `resolve('...')`, `api.resolve('...')` |
| `_private` partial | `include('...')` |
| asset | `asset('...')`, `href` |
| 라우트 | `href`, `action`, `hx-*`, `data-hx-*`, `redirect()`, `fetch()`, `datastar.redirect()`, `datastar.replaceURL()`, `data-*` 속성 안의 `@get()` 등 |
| JS 파일 | `require('...')`, `require(__hooks + '/...')`, ``require(`${__hooks}/...`)`` |

- `_private`는 현재 파일에서 가장 가까운 폴더부터 상위로 찾습니다. 이름이 같은 모듈이 여럿이면 가까운 쪽을 씁니다.
- `action`은 `method`를, `fetch()`는 `method` 옵션을 보고 GET·POST 라우트를 고릅니다.
- `require()`는 링크, 참조, 파일 이름 변경만 보강합니다. 자동완성은 VS Code에 맡깁니다.
- 실행 중에 조립하는 경로는 추측하지 않습니다.

### 스키마

- `$app.find...()`의 컬렉션 이름과 `record.get()` / `record.set()`의 필드 이름을 자동완성합니다.
- 정적 filter와 sort 문자열 안의 필드도 자동완성합니다.
- hover에서 필드 타입, 선택 값, 관계 대상을 보여 줍니다.
- 조회 결과에 컬렉션별 타입이 붙어 `record.get('title')`의 값 타입까지 이어집니다.

### 이름 변경

**쓰이는 곳을 모두 바꿀 수 있을 때만 바꾸고, 일부만 바뀔 수 있으면 이유를 보여 주고 거부합니다.**

바뀌는 것:

- 파일 안의 변수와 함수
- `_private` 모듈이 내보내는 함수와 모든 호출부(`pages` 밖의 job 포함)
- partial, 모듈, 라우트, asset의 파일 이름과 폴더 이름을 바꿨을 때 이를 가리키는 경로

거부하는 것:

| 경우 | 예 |
| --- | --- |
| PocketBase·PocketPages가 제공하는 이름 | `require`, `Record`, `sendVerificationEmail` 옵션 |
| 다른 파일에서도 쓰는 속성이나 타입 | include로 넘기는 값, `types.d.ts`의 타입 |
| 호출부를 다 찾을 수 없는 모듈 함수 | 모듈을 통째로 인자로 넘겨 `deps.service.run()`으로 호출 |
| 새 이름이 예약어이거나 다른 변수와 충돌 | `delete`, 같은 범위에 이미 있는 이름 |

- 주석의 설명 문장에 적힌 이름은 바꾸지 않습니다.
- 파일을 `[param]` 폴더 밖으로 옮겨 값을 알 수 없게 된 링크는 그대로 두고 진단으로 알립니다.

### 그 밖의 기능

- **참조 찾기:** partial, 모듈, 라우트, asset을 쓰는 파일을 모두 찾습니다.
- **함수 시그니처:** JS 함수와 `include()`의 인자를 보여 줍니다.
- **CodeLens:** 라우트 주소, include 대상, 참조 보기, 템플릿 시작 위치를 표시합니다. 참조는 눌렀을 때 계산합니다.
- **symbol 검색:** 라우트, partial, 모듈을 이름으로 찾습니다.
- **JSDoc 타입 추가:** `let record = null` 다음에 `$app.find...()`를 대입하는 코드에 타입 주석을 제안합니다.
- **Partial 추출:** 선택한 마크업을 `_private` partial로 옮깁니다. 동작이 달라질 수 있는 선택은 이유를 보여 주고 거부합니다.

### 명령

| 명령 (`PocketPages:`) | 하는 일 |
| --- | --- |
| `Inspect Current File` | 앱 루트 인식 여부와 진단 개수 확인 |
| `Explain Current File` | 라우트, 실행 순서, 참조 요약 |
| `Find File References` | 현재 파일을 쓰는 곳 찾기 |
| `Extract Selection to Partial` | 선택 영역을 partial로 추출 |
| `Refresh Diagnostics` | 현재 문서 진단 다시 계산 |
| `Reload PocketPages Cache` | 경로·스키마·참조 캐시 다시 읽기 |
| `Copy Debug Bundle` | 진단 정보와 최근 로그 복사 |

## 진단

**오탐을 줄이는 것이 우선입니다.** 확실하지 않으면 경고하지 않으므로, 경고가 없다고 오류가 없다는 뜻은 아닙니다.

"수정"은 빠른 수정이 있는 경우(비슷한 이름이 있을 때만 제안하는 코드 포함)이고, "hook"은 `pages` 밖의 hook 스크립트에도 적용된다는 뜻입니다.

### 스키마와 PocketBase 앱

| 코드 | 잡는 문제 | 수정 | hook |
| --- | --- | :-: | :-: |
| `pp-schema-collection` | 없는 컬렉션 | ✅ | ✅ |
| `pp-schema-field` | 없는 필드(filter·sort, `author.email` 같은 관계 경로 포함) | ✅ | ✅ |
| `pp-schema-filter-param` | filter의 `{:name}`과 전달한 값이 맞지 않음 | – | ✅ |
| `pp-app-method` | PocketBase 앱에 없는 메서드 호출 | ✅ | ✅ |
| `pp-transaction-app` | 트랜잭션 안에서 바깥 앱으로 DB 호출 | ✅ | ✅ |

### JSVM

| 코드 | 잡는 문제 | 수정 | hook |
| --- | --- | :-: | :-: |
| `pp-jsvm-async-flow` | `async`, `await`, `Promise`, `.then()` | – | ✅ |
| `pp-jsvm-esm-syntax` | `import`, `export` 문법 | – | ✅ |
| `pp-jsvm-node-builtin` | `fs` 같은 Node.js 내장 모듈 | – | ✅ |
| `pp-jsvm-handler-capture` | 격리 실행되는 handler(`cronAdd`, `routerAdd`, `on...`)에서 바깥 변수 사용 | – | ✅ |

### 경로

| 코드 | 잡는 문제 | 수정 | hook |
| --- | --- | :-: | :-: |
| `pp-unresolved-resolve-path` | 없는 모듈 | ✅ | – |
| `pp-unresolved-include-path` | 없는 partial | ✅ | – |
| `pp-unresolved-asset-path` | 없는 asset | ✅ | – |
| `pp-unresolved-route-path` | 없는 라우트 | ✅ | – |
| `pp-resolve-private-prefix` | `resolve()`에 `_private`를 직접 적음 | ✅ | – |

### PocketPages 규칙

| 코드 | 잡는 문제 | 수정 | hook |
| --- | --- | :-: | :-: |
| `pp-include-missing-local` | partial이 쓰는 값을 넘기지 않음 | ✅ | – |
| `pp-include-unknown-local` | partial이 쓰지 않는 값을 넘김 | ✅ | – |
| `pp-partial-full-context` | partial에 `request` 같은 전체 context를 넘김 | ✅ | – |
| `pp-private-resolve` | `_private` 안에서 `resolve()` 사용 | – | – |
| `pp-query-via-params` | query 값을 `params`로 읽음 | ✅ | – |
| `pp-manual-flash-query` | URL에 `__flash`를 직접 붙임 | ✅ | – |
| `pp-redirect-missing-return` | `redirect()` 뒤에 `return` 없음 | ✅ | – |
| `pp-middleware-next-missing-call` | `+middleware.js`에서 `next()`를 부르지 않음 | – | – |
| `pp-middleware-next-bare-return` | `+middleware.js`에서 값 없는 `return` | – | – |
| `pp-middleware-next-empty-return` | `+middleware.js`에서 `return {}` | – | – |

### TypeScript 오류

EJS의 서버 코드와 템플릿에는 `TS2339` 같은 TypeScript 오류도 표시합니다. `<script server>` 안 함수의 JSDoc `@param`, `@returns`도 검사합니다. `fetch`, `setTimeout`처럼 JSVM에 없는 전역은 그 이유를 메시지로 알려 줍니다.

`.js` 파일의 타입 오류는 이 확장이 표시하지 않습니다. `./task.sh tsc`로 확인합니다.

## PocketBase 타입 검사

어떤 값을 PocketBase 앱이나 레코드로 보는지에 따라 검사 범위가 정해집니다. **함수 인자는 JSDoc 타입이 있어야 검사합니다.**

```js
/**
 * @param {types.BooklogApp} app DB 앱
 * @param {core.Record} book 책
 */
function renameBook(app, book) {
  app.savee(book)                 // pp-app-method
  app.findRecordById('boks', '')  // pp-schema-collection
  book.get('titel')               // pp-schema-field
}
```

| 값 | 앱 또는 레코드로 보는 조건 |
| --- | --- |
| 앱 | `$app` |
| 앱 | `PocketBase`, `core.App`, 이를 가리키는 `types.d.ts` 별칭으로 적은 인자 |
| 앱 | 앱에서 연 `runInTransaction()` 콜백의 첫 인자 |
| 앱 | `const db = app`처럼 식별자를 그대로 대입한 `const` |
| 레코드 | 컬렉션을 알 수 있는 `$app.find...()` 결과(반복문의 원소, 이를 반환하는 `_private` 함수의 결과 포함) |
| 레코드 | `core.Record`, `Record`, 이를 가리키는 별칭으로 적은 인자 |
| 레코드 | `types.d.ts`에서 이름이 `Record`로 끝나고 `get(name: string)`이 있는 interface로 적은 인자 |

- 조회한 레코드는 그 컬렉션의 필드로 검사합니다.
- 인자로 받은 레코드는 컬렉션을 알 수 없어서, **앱의 어떤 컬렉션에도 없는 필드만** 경고합니다.
- 메서드 이름은 `pb_data/types.d.ts`의 선언과 비교합니다. PocketBase 선언이 모든 이름을 허용해서 TypeScript만으로는 오타를 잡을 수 없습니다.
- 함수에 JSDoc 반환 타입이 있으면 추론보다 그 타입을 우선합니다.

## 알려진 한계

검사하지 않는 코드:

- JSDoc이 없거나 `{any}`인 인자
- `event.app.savee()`처럼 객체를 거쳐 부른 메서드 이름. 객체의 타입을 알면 컬렉션 이름은 검사합니다.
- `let`으로 선언한 앱 별칭
- `core.Record[]` 인자에서 꺼낸 레코드
- 인자로 받은 레코드에서, 다른 컬렉션에는 있는 필드를 잘못 쓴 경우
- 변수로 조립한 컬렉션 이름, filter, 경로
- SQL 문자열 안의 필드 이름

이 확장이 맡지 않는 일: 코드 포맷, HTML 전체 검사, UnoCSS 클래스 검사, 실행 중 데이터 흐름 추적.

## CLI

저장소 루트에서 실행합니다. 저장된 파일을 기준으로 분석합니다.

### 진단: `./task.sh diag`

```bash
./task.sh diag                 # 모든 앱
./task.sh diag booklog         # 앱 하나
./task.sh diag <파일 경로>       # 파일 하나
```

- `./task.sh verify`에 포함되어 있습니다(lint + tsc + diag).
- 편집기의 진단에 더해 EJS의 브라우저용 `<script>` 문법도 검사합니다. EJS 태그가 섞인 `<script>`는 제외합니다.
- 수정 후보는 메시지에 함께 표시하며, 파일은 고치지 않습니다.
- 백그라운드 프로세스가 결과를 재사용하고 바뀐 앱만 다시 검사합니다. 재사용한 결과에는 `(cached)`가 붙습니다. 쓰지 않으려면 `--no-daemon`을 붙입니다.
- `--profile`은 느린 파일의 소요 시간을 보여 줍니다.

### 구조 조회: `./task.sh index`

코드를 고치기 전에 영향받는 파일을 JSON으로 확인합니다.

```bash
./task.sh index todo --section impactByFile --file '_private/work-view.js'
./task.sh index booklog --collection books
```

| 옵션 | 내용 |
| --- | --- |
| `--section routes` | 라우트 목록 |
| `--section partials` | partial과 호출부 |
| `--section resolveGraph` | `resolve()`와 정적 `require()` 연결 |
| `--section routeLinks` | 라우트를 가리키는 링크와 호출 |
| `--section schemaUsage` | 컬렉션과 필드 사용처 |
| `--section impactByFile` | 파일을 바꾸면 영향받는 라우트와 hook 스크립트 |
| `--collection <이름>` | 컬렉션 하나의 사용 파일, 줄 번호, 필드, 영향 범위 |
| `--file <경로>` | 파일 하나로 좁히기. 이름이 겹치면 오류를 냅니다. |
| `--json` | 한 줄 JSON으로 출력 |

`--collection`은 `--section`, `--file`과 함께 쓸 수 없습니다.

결과를 읽을 때 주의할 점:

- **결과가 비어 있어도 사용처가 없다는 증거는 아닙니다.** 변수로 조립한 경로와 filter는 나오지 않습니다.
- SQL과 `$app.db()`가 쓰는 테이블은 나오지만, SQL 안의 필드는 나오지 않습니다.
- `uninferredFieldCount`는 어느 컬렉션의 필드인지 알 수 없는 사용 횟수입니다.
- 영향 범위는 include, resolve, require를 따라 넓어집니다. URL 링크는 따라가지 않습니다.
- `pages` 밖의 파일은 `../jobs/...`처럼 표시합니다. 이 저장소의 공용 패키지처럼 `pb_hooks` 밖에 있는 모듈은 직접 연결만 표시합니다.

## 구조

```text
VS Code ── packages/vscode-pocketpages   확장 시작, 명령, 파일 감시
   │ LSP
   ▼
packages/language-server                 요청 처리, 취소, 진단 시점 조절
   ▼
packages/language-core                   EJS 파싱, 가상 코드, 위치 변환
   ▼
packages/language-service  ◄── CLI       진단, 스키마, 이름 변경, 프로젝트 인덱스
   (scripts/diag-pocketpages*.js, scripts/index-pocketpages.js)

VS Code의 TypeScript 서버 ── packages/typescript-plugin
```

**EJS를 분석하는 방식:** `<script server>`와 `<% %>`를 TypeScript용 가상 파일로 만들고, 여기에 스키마와 전역 타입 선언을 붙입니다. TypeScript가 준 결과는 원본 위치로 되돌립니다. 경로와 스키마 문자열처럼 TypeScript가 모르는 것만 직접 처리합니다.

### 고칠 때 볼 곳

경로는 `packages/` 기준입니다.

| 하려는 일 | 파일 |
| --- | --- |
| 진단 추가·수정 | `language-service/language-service.js` |
| 진단 실행 순서와 재사용 | `language-service/features/diagnostics-features.js` |
| 진단 시점과 지연 | `language-server/services/diagnostics-features.js` |
| 앱·레코드 타입 판별 | `language-service/pocketbase-parameter-type.js` |
| 컬렉션 추론, 라우트·모듈 찾기 | `language-service/project-index.js` |
| 문자열이 경로인지 스키마인지 판별 | `language-core/custom-context.js` |
| EJS 파싱과 위치 변환 | `language-core/virtual-code.js`, `ejs-template.js`, `script-server.js` |
| 이름 변경 안전 검사 | `language-service/rename-safety.js`, `features/navigation-features.js` |
| 자동완성 | `language-service/features/completion-features.js` |
| Partial 추출 | `language-service/extract-partial.js` |
| handler의 바깥 변수 검사 | `language-service/hook-handler-scope-analysis.js` |
| `index` 결과 | `language-service/project-index-report.js`, 저장소의 `scripts/index-pocketpages.js` |
| 문서 열기·닫기, 파일 변경 처리 | `language-server/services/lifecycle-features.js` |
| VS Code 명령과 화면 | `vscode-pocketpages/index.js` |

진단 코드를 추가할 때 함께 확인합니다.

1. `pages` 밖의 hook 스크립트에도 적용하려면 `isSchemaSupportOnlyDiagnosticCode()`에 코드를 넣습니다.
2. 정상 코드에 경고가 없는지 테스트하고, `./task.sh verify`로 모든 앱을 확인합니다.
3. 이 문서의 [진단](#진단) 표에 추가합니다.

## 설계 원칙

- **확실할 때만 경고합니다.** 추론이 불확실하면 자동완성에만 쓰고 진단에는 쓰지 않습니다.
- **일부만 바꾸지 않습니다.** 모든 사용처를 찾지 못하면 이름 변경을 거부합니다.
- **열린 문서가 우선입니다.** 저장하지 않은 내용이 디스크 내용보다 앞섭니다.
- **TypeScript에 맡깁니다.** 별도의 타입 엔진을 만들지 않고, 모르는 정보만 선언으로 알려 줍니다.
- **앱끼리 섞지 않습니다.** 캐시와 분석은 앱 루트 단위로 나눕니다.
- **편집 순서가 결과를 바꾸지 않습니다.** 여러 번 편집한 문서와 새로 연 문서의 진단은 같아야 합니다.

### 캐시와 갱신

- 파일이 바뀌면 그 앱의 캐시만 비웁니다. 공용 `packages/**`가 바뀌면 그 파일을 읽은 앱을 갱신합니다.
- `node_modules`는 감시하지 않습니다. 패키지를 설치한 뒤에는 `Reload PocketPages Cache`를 실행합니다.
- `pb_schema.json`이 잠시 깨져도 마지막 정상 내용을 씁니다.

### 큰 EJS 문서

5만 자가 넘는 문서는 입력이 느려지지 않도록 다르게 처리합니다. 기준값은 `language-server/server.js`의 `LARGE_DOCUMENT_*` 상수에 있습니다.

- 수정 직후 약 3초 동안 이전 진단을 유지한 뒤 다시 계산합니다. 분석이 빨랐던 문서는 기다리지 않습니다.
- 한 번에 일부 영역만 계산하고 나머지는 이어서 계산합니다.
- 따옴표를 입력했을 때는 경로·스키마 자동완성만 시도할 수 있습니다.

## 개발과 테스트

`tools/vscode-pocketpages`를 VS Code로 열고 `F5`를 누르면 개발용 창이 열립니다.

```bash
npm test                                      # 전체 회귀 테스트
node --test scripts/rename-safety.test.js     # 파일 하나
```

저장소 루트의 `./task.sh verify`도 실행해 실제 앱에 새 경고가 없는지 확인합니다.

| 확인하는 것 | 테스트 (`scripts/`) |
| --- | --- |
| 전체 흐름(편집기 연동, 자동완성, 진단, 복구) | `pocketpages.test.js` |
| 앱·레코드 타입 검사 | `app-parameter-schema`, `app-method-record-field`, `ejs-function-types`, `schema-field-inference` |
| 이름 변경과 파일 이동 | `rename-safety`, `module-rename`, `file-refactor` |
| 오류 표시 위치 | `source-position` |
| 여러 번 편집한 뒤의 일관성 | `editor-consistency`, `virtual-identity`, `diagnostics-identity` |
| 진단 시점, 메모리, 파일 읽기 | `diagnostic-scheduling`, `lifecycle-memory`, `prepare-file-reads` |
| 캐시 | `collection-method-cache`, `include-contract-source-cache` |
| 구조 조회 | `project-index-report`, `route-query-paths`, `database-table-usage` |
| CLI | 저장소 루트의 `scripts/diag-pocketpages*.test.js`, `scripts/index-pocketpages.test.js` |

- 버그를 고칠 때는 수정 전 코드에서 실패하는 테스트를 추가합니다.
- 새 테스트 파일은 `package.json`의 `test` 스크립트에 등록해야 실행됩니다.
- `npm run package:vsix`는 설치하지 않고 `dist/`에 VSIX만 만듭니다.

## 문제 해결

| 증상 | 확인할 것 |
| --- | --- |
| 기능이 전혀 동작하지 않음 | `Inspect Current File`로 앱 루트를 찾았는지 확인 |
| 새로 고친 기능이 편집기에 없음 | 확장을 다시 설치하고 `Developer: Reload Window` 실행 |
| 예전 경로나 스키마가 계속 나옴 | `Reload PocketPages Cache` 실행 |
| 필드나 메서드 오타를 잡지 못함 | 인자에 JSDoc 타입이 있는지, [알려진 한계](#알려진-한계)에 해당하는지 확인 |
| `.js`의 타입 오류가 보이지 않음 | `./task.sh tsc` 실행 |
| 원인을 알 수 없음 | Output 패널의 `VSCode PocketPages` 로그나 `Copy Debug Bundle` 확인 |

## 문서 관리

- 사용자가 겪는 동작과 코드를 고칠 때 필요한 규칙만 적습니다. 세부 동작은 테스트가 기준입니다.
- 같은 내용은 한 곳에만 적고 다른 곳에서는 링크합니다.
- 진단 코드, 명령, 지원 파일, 앱·레코드 판별 조건, 한계가 바뀌면 해당 표를 함께 고칩니다.

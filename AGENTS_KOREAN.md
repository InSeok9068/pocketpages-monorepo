# AGENTS_KOREAN.md

## 0. 원칙과 코드 스타일

- 명시적이고 사용처에 가까운 코드와 SSR-first 요청 흐름을 우선한다
- 파일 경로와 trace path만 봐도 요청 흐름이 읽혀야 하며, helper는 가독성이나 재사용이 명확할 때만 만든다
- shared named shape는 `apps/<service>/types.d.ts`에 정의한다
- JSDoc에서는 `types.*`를 직접 사용하고 local typedef bridge는 사용하지 않는다
- exported/shared module function에는 JSDoc이 필요하다; 짧은 page-local helper는 역할이 명확하면 생략한다
- 한글 설명은 짧게 쓰고, 구현보다 함수와 params의 역할을 설명한다
- `MUST` = 필수; `DEFAULT` = 특별한 이유가 없으면 선택; `EXCEPTION` = 근거가 있을 때만 허용

---

## 1. 스택과 구조

- 스택: PocketBase (JSVM), PocketPages (SSR, file routing), EJS, HTMX (2.x), Alpine.js, UnoCSS presetWind4 (Tailwind CSS v4 호환 유틸리티)
- 서비스 루트: `apps/<service>/*`
- `pb_hooks/pages` = 라우팅 루트
- `apps/<service>/pb_hooks/pages/+config.js` = 서비스 plugin/config entry
- `apps/<service>/pocketpages-globals.d.ts` = 에디터 globals/plugin helper typing
- `(site)`, `(reader)` 같은 route group은 URL segment를 추가하지 않고 layout을 묶는다
- `xapi/*` = layout 없는 HTMX/partial HTML interaction
- `api/*` = `fetch`용 JSON API; PocketBase 기본 `/api/*` 경로 이름은 피한다
- `_private/*` = internal partial, service, util, module

---

## 2. Shared Packages

- DEFAULT: AI 또는 OneSignal 로직을 추가하기 전에 `packages/ai`, `packages/onesignal`의 기존 구현을 먼저 확인하고 재사용한다.
- DEFAULT: PocketBase `$app.store()` 또는 PocketPages `store()` 기반 TTL 캐시는 직접 index/만료 로직을 만들기 전에 `packages/utils/store-cache.js`를 우선 사용한다.
- MUST: 비즈니스 날짜/date-only 값의 파싱, 포맷, 비교, 일자 범위, 타임존 처리는 `packages/utils/dateutil.js`를 사용한다.
- MUST: PocketBase `date` 필드에 날짜-only 값을 저장할 때는 `dateutil.toDateOnlyIso(...)`를 사용한다.
- MUST: 필터·SQL에서 PocketBase 날짜와 비교하거나 raw SQL로 저장하는 값은 일자 범위에 `dateutil.dbStartOfDay(...)` / `dateutil.dbEndOfDay(...)`, 그 밖의 시각에 `dateutil.toDbDateTime(...)`을 사용하고, `toISOString()` 결과를 그대로 바인딩하지 않는다.
- `dateutil.startOfDay(...)` / `dateutil.endOfDay(...)`는 코드 안의 날짜 계산에만 사용한다.

---

## 3. 라우팅과 Params

- filename이 URL 의미를 드러내야 한다
- `index.ejs` = 디렉터리 기본 route
- `new.ejs`, `edit.ejs`, `[slug].ejs` 같은 명시적인 이름을 우선한다
- `[param]`은 정적 경로로 의미를 충분히 드러낼 수 없을 때만 사용한다
- `params` = route params 전용
- query = `request.url.query`
- EXCEPTION: `params.__flash`만 허용

---

## 4. Page / Middleware / Load

- `+load.js`는 page level에서 한 번 실행된다
- `+middleware.js`는 계층적으로 실행된다
- DEFAULT: page 전용 data나 meta는 page `<script server>`에 둔다
- DEFAULT: 여러 하위 route가 공유하는 request 전처리 또는 data loading은 `+middleware.js`에 둔다
- DEFAULT: 구조적으로 필요하지 않으면 `+load.js`는 피한다
- MUST: page 전용 로직은 page에 둔다
- MUST: 서로 무관한 route가 공유하는 domain 또는 pure logic은 `_private` module에 둔다
- MUST: middleware가 early return 하면 응답을 명시적으로 보낸다

---

## 5. 렌더링

- 공통 UI는 `+layout.ejs`
- page 전용 UI는 page 파일
- layout은 leaf page data만 본다
- template는 render에만 집중한다
- template 안에 무거운 로직이나 formatting 로직을 두지 않는다
- 허용: 단순 `if`, 단순 loop, 짧은 expression
- DEFAULT: full-page form mutation은 POST -> redirect -> message -> GET을 우선한다
- DEFAULT: HTMX는 스크롤, 포커스, 열린 패널, 목록 위치 유지처럼 부분 갱신 이점이 명확할 때만 사용한다
- HTMX는 partial HTML, redirect 또는 response header를 포함한 빈 200을 반환하고 layout HTML은 반환하지 않는다
- DEFAULT: 공통 마크업은 `_private` partial로 재사용한다

---

## 6. `_private` 와 `resolve`

- `_private`는 internal 전용이며 partial, service, util, internal module 용도로만 사용하고 route로 노출하지 않는다
- partial에는 필요한 최소 props만 넘긴다
- `request`, `response`, `api`, `resolve`, full `params`, full `data` 같은 전체 context는 넘기지 않는다
- `_private` module은 CommonJS만 사용한다
- `_private` 내부 일반 `require()`는 고정 구현 연결이면 괜찮다
- page-only 큰 로직은 `_private`로 빼기 전에 같은 파일 local helper로 먼저 정리한다
- route/page 흐름을 더 잘 읽게 하는 named domain step일 때만 `_private`로 분리한다
- DB write, redirect, response 생성, request-context 선택을 애매한 helper 뒤에 숨기지 않는다
- request-context 의존성은 entry에서 먼저 고르고 주입한다
- `resolve('moduleName')`처럼 `_private` 기준 이름을 사용하고 `resolve('/_private/...')`는 사용하지 않는다
- `_private` 내부에서 `resolve()`를 연쇄하거나 기본 패턴처럼 쓰지 않는다

### `_private` 명명

- `*-service.js`: 외부 연동 또는 명확한 domain step
- `*-data.js`: 기능별 조회와 data 준비
- `*-view.js`: Record를 화면용 data로 변환
- `*-response.js`: HTMX/API response helper
- `roles/*.js`: DB access나 response 생성이 없는 순수 domain rule
- `_private/*.ejs`: shared UI partial
- EXCEPTION: 역할이 더 명확하면 domain-first 이름을 사용하며, 이 규칙만으로 기존 파일을 rename하지 않는다

---

## 7. Redirect, Roles, Logging

- `redirect('/path', { status, message })` 패턴을 사용한다
- redirect option은 `flash`가 아니라 `message`를 사용한다
- flash query를 수동으로 만들지 않는다
- flash는 `params.__flash`로 읽는다
- MUST: redirect 전에 `dbg(event, { status, redirectTo, message })` 또는 `dbg(event, { status, redirectTo, error })`로 로그를 남긴다
- role은 `_private/roles/*`에 둔다
- role은 domain logic만 담당한다
- MUST: role 안에서 DB write, redirect, response 생성, 숨은 DB query를 하지 않는다
- MUST: role 입력값은 준비된 data만 사용한다
- `dbg` = debug, `info` = normal flow, `warn` = 예상 가능한 문제, `error` = 실패
- DEFAULT: request entry, branch point, DB access, mutation, error 지점에서 로그를 남긴다
- DEFAULT: 전체 `Record` dump보다 핵심 필드만 로그로 남긴다

---

## 8. PocketBase / JSVM

- 적용 범위: PocketBase JSVM server code와 여기서 import하는 shared module; browser asset, test, Node tooling은 제외한다
- ES6만 사용한다
- sync code만 사용한다
- CommonJS만 사용한다
- `async/await`는 사용하지 않는다
- Promise 기반 흐름은 사용하지 않는다
- `apps/<service>/pb_data/types.d.ts` = JSVM runtime API 기준
- `apps/<service>/pb_schema.json` = schema 기준
- MUST: `pb_schema.json`이나 collection/field를 변경하기 전에 `DBSCHEMA.md`를 따른다
- `apps/<service>/types.d.ts` = shared JSDoc shape 기준
- `record.field` 대신 `record.get('field')`를 사용한다
- DEFAULT: app/domain collection API rule은 `null`로 잠그고 record는 PocketPages route를 통해 접근한다; direct Record API나 realtime이 명확히 필요한 기능만 예외로 연다
- MUST: PocketPages request route의 `$app`/`txApp` DB 접근에는 collection API rule이 적용되지 않는다; user-owned record는 create 시 `request.auth`의 user ID를 설정하고, read/update/delete 시 query 자체 또는 이미 ownership을 검증한 parent relation을 통해 현재 user의 소유임을 확인한다
- MUST: 여러 DB write가 하나의 business operation으로 함께 성공하거나 rollback되어야 하면 `$app.runInTransaction(function (txApp) { ... })`로 묶는다
- MUST: transaction 안의 모든 DB read/write는 `$app`이 아니라 `txApp`을 사용하고, external I/O나 오래 걸리는 작업은 밖에서 수행한다
- schema relation 연결 시 target collection을 resolve하여 실제 `collection.id`를 사용하고 relation ID를 하드코딩하지 않는다
- self relation은 생성 후 업데이트로 처리한다

---

## 9. Frontend

- HTML·CSS·브라우저 JavaScript의 UI 구현·동작 수정 시 `modern-web-guidance` 스킬을 참고한다.
- 기존 SSR·PRG·HTMX·Alpine·UnoCSS 규칙을 우선하며, 요청하지 않은 일괄 현대화나 의존성 추가는 하지 않는다.
- 서버 JSVM 코드·백엔드 로직·단순 문구 및 경로 변경에는 이 스킬을 적용하지 않는다.
- Alpine은 UI helper로만 사용한다
- business logic이나 complex state를 넣지 않는다
- toggle, modal, tab, 짧은 local UI state에 사용한다
- Datastar는 server-driven patch나 realtime state가 복잡도를 명확히 줄이는 page에서만 opt-in으로 사용한다
- 한 page에서 같은 UI state를 Alpine과 Datastar가 함께 소유하지 않는다
- UnoCSS Wind4 preflight reset은 비활성화한다. `tailwindcss`는 앱 CSS runtime이 아니라 editor/formatting 도구로만 사용한다
- UnoCSS class는 스캔되는 파일 안에 완성된 문자열로 둔다

---

## 10. AI Workflow 와 Structure Analysis

- 먼저 작업 layer가 PocketPages인지 PocketBase인지 구분한다
- single-file, low-impact change는 대상 파일을 바로 연다
- multi-file change 또는 영향이 불명확한 change는 `./task.sh index <service> --section <name>`로 필요한 section만 먼저 본다
- 전체 `./task.sh index <service>`는 여러 section이 필요할 때만 실행한다
- 서비스 코드 수정이 모두 끝나면 **Windows Git Bash**에서 `./task.sh verify <service>`(lint + tsc + diag)를 한 번 실행한다
- 공유 `packages/*`를 수정하면 서비스 이름 없이 `./task.sh verify`를 실행해 전체 앱을 검사한다
- PocketBase 또는 `scripts/patches/*`를 바꾸면 `npm run test:pocketpages-compat`를 실행하고, 패치를 바꿨으면 `npm run test:pocketpages-patches`도 실행한다
- MUST: `scripts/patches/*`로 동작을 고치면 회귀 테스트를 추가한다. 실제 PocketBase와 맞물리는 동작은 `apps/sample/__tests__`, 순수 로직은 `scripts/pocketpages-*.test.mjs`에 둔다. 고친 내용을 잠시 되돌려 테스트가 실패하는지 확인한 뒤 원복한다

필요한 경우 index section을 확인한다:

- 영향 범위가 불명확하면 `impactByFile`을 먼저 본다
- `_private/*.ejs` partial 변경 전에는 `partials`
- `_private/*.js` module 변경 전에는 `resolveGraph`
- route, redirect, `href`, `action`, `hx-*` 변경 전에는 `routeLinks`
- collection 또는 field 변경 전에는 `--collection <name>`으로 조회한다. SQL 속 field는 분석되지 않으므로 `sql`로 표시된 줄은 직접 열어 확인한다
- route 목록이나 path 자체가 중요하면 `routes`

---

## 11. Source of Truth

- 프로젝트 정책과 코드 스타일: `AGENTS.md`
- 컬렉션과 필드 정의: `apps/<service>/pb_schema.json`
- PocketBase 스키마 동작과 `pb_schema.json` 작성 규칙: `DBSCHEMA.md`
- PocketBase JSVM runtime API: `apps/<service>/pb_data/types.d.ts`
- 서비스 공용 타입: `apps/<service>/types.d.ts`
- PocketPages framework 동작: `.docs/pocketpages/*`
- PocketPages 버전별 주의사항: `.docs/pocketpages-notes.md` (동작 보충 문서이며 프로젝트 규칙은 아님)
- PocketBase 동작: `.docs/pocketbase/*`
- 문서 해석이 애매하면 schema나 runtime type을 무시하지 않는 범위에서 기존 서비스의 로컬 패턴을 확인한다.

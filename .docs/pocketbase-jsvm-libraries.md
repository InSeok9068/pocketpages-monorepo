# PocketBase JSVM 라이브러리 호환성

검증 기준: 2026-12-01, Windows amd64, 공식 PocketBase **0.43.0**([`.pb.version`](../.pb.version)). 저장소의 `.download/pocketbase.exe`는 검증 당시 0.42.3이어서 [`preparePocketBase`](../scripts/pocketbase-binary.js)로 0.43.0을 따로 준비했다. 버전은 **검증한 배포본**을 뜻하며, 모든 API의 지원이나 보안 승인을 뜻하지 않는다.

## 이 문서에서 말하는 Pure JS

- **순수 JS 구현**: 기능을 JavaScript로 구현하고 네이티브 애드온이나 별도 바이너리가 필요 없다. `setTimeout`을 호출하는 `lodash/debounce`도 이 의미에서는 순수 JS지만 PocketBase JSVM에서 동작하지 않는다.
- **런타임 독립적 호출 경로**: 사용하는 기능과 해당 엔트리의 초기화·전이 의존성이 엔진이 지원하는 ECMAScript만 요구한다. 예: 문자열 기반 `decimal.js` 산술, `jmespath.search`. 구현 언어가 Go인지 C++인지는 기준이 아니다. `Intl`은 표준이지만(ECMA-402), 실측 JSVM에는 없었다. `URL`, `File`, `TextDecoder`, `atob`, `setTimeout`도 없었다. `Buffer`와 `Buffer.from`은 있었지만 Node 호환 전체가 아니었다(`Buffer.isEncoding` 없음, `utf16le` 오류).
- **JSVM에서 로드 가능**: 위 조건과 별개로 실제 배포 파일의 구문 및 모듈 해석이 맞아야 한다. CommonJS/UMD를 우선 검토한다. Node의 `exports` 조건으로 선택되는 파일과 JSVM에서 `require()`가 읽는 파일이 같다고 가정하지 않는다. 의존성 0개, 번들 불필요, 런타임 독립성은 각각 다른 조건이다.

참고: [PocketBase 모듈 로딩 문서](https://pocketbase.io/docs/js-overview/#loading-modules), [저장소 JSVM 문서](pocketpages/jsvm.md). 프로젝트 서버 코드는 `AGENTS.md`에 따라 ES6·동기·CommonJS로 작성한다. 배포본에 더 최신 문법이 있어도 아래 결과는 해당 PocketBase 버전에서 실제 실행한 범위만 뜻한다.

## 기존 후보: 검증한 버전과 호출 범위

`사용 중`은 현재 저장소 코드에 호출이 있는 경우, `통과`는 임시 JSVM에서 해당 기능을 호출한 경우다. 표의 배포 소스 링크는 해당 정확 버전을 가리킨다.

| 라이브러리 · 검증 버전 | JSVM 실측 | 실제 사용 시 주의점 / 배포 소스 |
| --- | --- | --- |
| `fflate@0.8.3` | 사용 중 · `require('fflate')`로 `zipSync` → `unzipSync` 통과 | `Uint8Array`와 동기 API를 사용한다. 비동기·Worker API는 검증하지 않았다. Booklog는 JSVM에서 `strFromU8` 대신 `toString(bytes)`를 사용하고 `unzipSync`의 `filter`에서 본문 항목당 16 MiB·합계 200 MiB를 검사한다. [배포 엔트리 설정](https://cdn.jsdelivr.net/npm/fflate@0.8.3/package.json) · [Booklog 호출](../apps/booklog/pb_hooks/pages/_private/epub-reading-metrics.js) |
| `fast-xml-parser@5.12.1` | 사용 중 · `require('fast-xml-parser')`의 `XMLParser.parse` 통과 | Booklog OPF는 속성·CDATA·텍스트 노드를 분리하고 `parseTagValue`/`parseAttributeValue`를 끈다. 식별자의 선행 0과 문자열을 보존하려는 용도다. 외부 XML은 크기를 제한하고, DTD/엔티티 해석이 필요 없는 신규 기능에서는 허용 정책을 명시한다. [CJS](https://cdn.jsdelivr.net/npm/fast-xml-parser@5.12.1/lib/fxp.cjs) · [OPF 설정](../apps/booklog/pb_hooks/pages/_private/epub-reading-metrics.js#L7) |
| `xlsx@0.18.5` / 공식 CDN `0.20.3` | npm `0.18.5`의 `xlsx/dist/xlsx.mini.min.js`로 메모리 XLSX 셀 쓰기·읽기 통과. CDN `0.20.3` mini는 **로딩 실패** | npm `0.18.5`는 아래 공지 영향으로 외부 파일 처리에 채택하지 않는다. CDN `0.20.3` mini도 이 JSVM에서 `Buffer`의 `utf16le` 미지원으로 초기화에 실패했다. 현재 이 문서에서 확인한 배포본 중 외부 업로드용 권장 버전은 없다. [npm mini](https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.mini.min.js) · [공식 배포 안내](https://docs.sheetjs.com/docs/getting-started/installation/nodejs/) |
| `papaparse@5.7.1` | `require('papaparse').parse(문자열)` 통과 | 이미 디코딩된 CSV를 동기로 파싱한다. Node 스트림, 브라우저 파일·URL 다운로드·Worker 경로는 별개다. 코드·식별자 열은 `dynamicTyping`으로 숫자 변환하지 않도록 하고 `errors`를 검사한다. [UMD/CJS](https://cdn.jsdelivr.net/npm/papaparse@5.7.1/papaparse.js) |
| `node-html-parser@7.0.2` / `9.0.7` | `7.0.2`의 `parse` → `querySelector` 통과. `9.0.7`은 **로딩 실패** | `9.0.7` 배포 CJS에서 `atob`가 필요하다. 신규 도입 시 이 환경에서는 `7.0.2`가 직접 로드할 수 있는 실측 후보이며, 중간 버전의 실패 여부는 미확인이다. 파서는 HTML 정화기가 아니다. [7.0.2 CJS](https://cdn.jsdelivr.net/npm/node-html-parser@7.0.2/dist/index.js) · [9.0.7 CJS](https://cdn.jsdelivr.net/npm/node-html-parser@9.0.7/dist/index.cjs) |
| `html-to-text@9.0.5` | 사용 중 · 커밋된 번들과 패키지 직접 `require('html-to-text')` 모두 `compile` → 변환 통과 | 현재 Booklog는 재현 가능한 vendor 번들을 유지한다. **0.43.0에서 번들이 필수라는 기존 기록은 재현되지 않았다.** 직접 사용으로 바꾸면 런타임 의존성 배치와 EPUB 실제 입력을 다시 검증해야 한다. 출력은 텍스트이며 HTML 정화 결과가 아니다. [CJS](https://cdn.jsdelivr.net/npm/html-to-text@9.0.5/lib/html-to-text.cjs) · [프로젝트 번들](../apps/booklog/pb_hooks/pages/_private/vendor/html-to-text.bundle.js) |
| `linkify-it@6.1.0` | `require('linkify-it').linkifyit().match(...)` 통과 | `6.x`는 `LinkifyIt`/`linkifyit` named export이고 `uc.micro`를 로드한다. [`5.0.1`](https://cdn.jsdelivr.net/npm/linkify-it@5.0.1/build/index.cjs.js)의 생성자 직접 export와 다르다. URL 탐지는 안전성 검증이나 외부 요청 허용 정책이 아니다. [6.1.0 CJS](https://cdn.jsdelivr.net/npm/linkify-it@6.1.0/build/index.cjs.js) |
| `sentence-splitter@5.1.0` | `require('sentence-splitter').split(...)`의 영어 문장 두 개 통과 | 결과는 문자열 배열이 아니라 노드 배열이다. 영어·일본어 중심이므로 한국어, 소수점, 인용부호를 실제 자료로 확인한다. [CJS](https://cdn.jsdelivr.net/npm/sentence-splitter@5.1.0/lib/sentence-splitter.js) |
| `he@1.2.0` | 사용 중 · `require('he').decode(...)` 통과 | 텍스트와 속성 문맥을 구분한다. 디코딩 결과에 `<` 등이 포함될 수 있으므로 HTML로 출력할 때는 다시 이스케이프한다. 이미 파서가 디코딩한 값에 중복 적용하지 않는다. [배포 소스](https://cdn.jsdelivr.net/npm/he@1.2.0/he.js) · [Booklog 호출](../apps/booklog/pb_hooks/pages/_private/epub-book-metadata-service.js#L490) |
| `fuse.js@7.5.0` | `new (require('fuse.js'))(목록).search(...)` 통과 | 동기 인메모리 검색만 확인했다. Worker 엔트리는 제외한다. 실행마다 큰 목록을 인덱싱하기보다 먼저 SQLite 필터로 범위를 줄이고, 한글 매칭 품질을 확인한다. [CJS](https://cdn.jsdelivr.net/npm/fuse.js@7.5.0/dist/fuse.cjs) |
| `dayjs@1.11.23` | 사용 중 · 기본 `format`, `require('dayjs/plugin/utc')` 통과 | `timezone` 플러그인은 `Intl.DateTimeFormat`에 의존한다. 업무 날짜와 PocketBase DB 날짜 변환은 기존 [`dateutil.js`](../packages/utils/dateutil.js)를 사용한다. [플러그인 소스](https://cdn.jsdelivr.net/npm/dayjs@1.11.23/plugin/timezone.js) · [utils lock](../packages/utils/package-lock.json) |
| `slugify@1.6.9` | `require('slugify')('a b')` 통과 | 한글 보존, 빈 slug, 중복 규칙을 서비스에서 정한다. `extend()`는 공유 문자 매핑을 바꾸므로 요청마다 호출하지 않는다. Sample은 이 npm 패키지가 아닌 [로컬 `slugify.js`](../apps/sample/pb_hooks/pages/_private/slugify.js)를 쓴다. [배포 소스](https://cdn.jsdelivr.net/npm/slugify@1.6.9/slugify.js) |
| `lodash@4.18.1` | `require('lodash/get')` 통과. `lodash/debounce`는 **호출 실패** | 메서드별 경로는 로딩 범위를 줄이지만 호스트 의존성은 없애지 않는다. `debounce`/`throttle` 등 타이머 계열은 JSVM에서 사용하지 않는다. [get](https://cdn.jsdelivr.net/npm/lodash@4.18.1/get.js) · [debounce](https://cdn.jsdelivr.net/npm/lodash@4.18.1/debounce.js) |
| `validator@13.15.35` | `require('validator/lib/isEmail')` 통과 | 문자열인지 먼저 확인한다. `isEmail`은 주소 소유권, `isURL`은 서버에서 접속 가능한 안전한 URL을 보장하지 않는다. [isEmail](https://cdn.jsdelivr.net/npm/validator@13.15.35/lib/isEmail.js) · [isURL](https://cdn.jsdelivr.net/npm/validator@13.15.35/lib/isURL.js) |
| `qs@6.17.1` / 과거 `6.9.7` | `6.17.1`은 **기본 로딩 실패**, `require('qs/dist/qs.js')`의 중첩 파싱 통과. `6.9.7` 기본 로딩·파싱 통과 | 새 도입은 **`6.17.1` + 배포 단일 파일** 조합을 사용하고 과거 `6.9.7` 고정은 재사용하지 않는다. 평면 쿼리라면 별도 도입부터 피한다. 중첩 입력은 전체 길이와 깊이·개수를 제한하고 프로토타입 속성 허용 옵션은 켜지 않는다. [기본 엔트리](https://cdn.jsdelivr.net/npm/qs@6.17.1/lib/index.js) · [단일 배포본](https://cdn.jsdelivr.net/npm/qs@6.17.1/dist/qs.js) |
| `zod@4.6.7` | `require('zod')`와 `zod/index.cjs`의 동기 객체 `safeParse` 통과 | `URL`/`File`이 필요한 스키마와 비동기 스키마는 이 검증 범위가 아니다. 객체 스키마의 동적 코드 생성 분기와 `jitless` 설정 차이를 고려하고, 실제 사용할 스키마를 별도 테스트한다. [CJS 엔트리](https://cdn.jsdelivr.net/npm/zod@4.6.7/index.cjs) · [스키마 구현](https://cdn.jsdelivr.net/npm/zod@4.6.7/v4/core/schemas.cjs) |

Booklog에서 확인한 정확 버전은 [서비스 잠금 파일](../apps/booklog/package-lock.json)에 있다. `html-to-text`는 빌드용 `devDependency`이며 서비스는 결과물만 읽는다. `./task.sh bundle`은 [번들 스크립트](../scripts/bundle-pocketpages-vendor.mjs)의 esbuild CJS/ES2015 빌드를 호출한다. 이 스크립트는 Node 내장 모듈이 남았는지 확인하지만 타이머, `Intl`, `atob` 등의 전역 API까지 검증하지는 않는다.

## 추가 후보: 동기 사용 범위

아래는 아직 서비스에 추가하지 않은 후보다. 표의 정확 버전·엔트리에서 대표 기능이 JSVM을 통과했다. 먼저 가져올 만한 것은 호스트 의존이 작은 `decimal.js` 기본 산술, `jmespath`, `simple-statistics` 기본 통계다.

| 라이브러리 · 검증 버전 | JSVM 실측 / 배포 소스 | 실제 사용 시 주의점 |
| --- | --- | --- |
| `decimal.js@10.5.0` | `require('decimal.js')`로 문자열 `0.1 + 0.2` → `0.3`. [CJS](https://cdn.jsdelivr.net/npm/decimal.js@10.5.0/decimal.js) | 정밀도·반올림은 `Decimal.clone()`으로 분리하고 값은 문자열로 받는다. 기본 산술과 달리 난수의 `crypto: true` 경로는 호스트 `crypto`가 필요하다. |
| `markdown-it@14.3.3` | `require('markdown-it')`, `markdown-it/dist/markdown-it.js` 모두 굵은 글씨 렌더링 통과. [CJS](https://cdn.jsdelivr.net/npm/markdown-it@14.3.3/dist/index.cjs.js) · [단일 배포본](https://cdn.jsdelivr.net/npm/markdown-it@14.3.3/dist/markdown-it.js) | 외부 입력은 기본 `html: false`를 유지한다. 플러그인과 하이라이터가 HTML을 만들면 그 출력도 따로 검토한다. |
| `jmespath@0.16.0` | `require('jmespath').search(...)` 통과. [CJS](https://cdn.jsdelivr.net/npm/jmespath@0.16.0/jmespath.js) | 파일이나 DB를 읽는 코드가 아니다. 준비된 JSON에만 적용하며 표현식·입력 크기를 제한한다. |
| `simple-statistics@7.8.8` | `require('simple-statistics').mean([1, 3])` 통과. [CJS](https://cdn.jsdelivr.net/npm/simple-statistics@7.8.8/dist/simple-statistics.js) | 유한한 수·최소 표본 수를 확인한다. 셔플·샘플링을 재현해야 하면 난수 함수를 주입한다. |
| `json-logic-js@2.0.5` | `require('json-logic-js').apply(...)` 숫자 비교 통과. [CJS](https://cdn.jsdelivr.net/npm/json-logic-js@2.0.5/logic.js) | 외부 규칙은 연산 허용 목록과 깊이·크기를 제한한다. `log`는 호스트 로그, `add_operation`은 공유 상태를 사용한다. 규칙 평가가 소유권·인가 검사를 대신해서는 안 된다. |
| `rrule@2.8.1` | `require('rrule')`의 UTC `DTSTART` 반복 통과. `TZID=America/New_York`는 **호출 실패**(`Intl` 없음). [시간대 분기](https://cdn.jsdelivr.net/npm/rrule@2.8.1/dist/esm/datewithzone.js) | UTC 경로로 한정한다. 현지 시각·DST 반복을 고정 오프셋으로 대체하지 않는다. 끝 없는 `all()` 대신 `between()` 등 조회 범위를 제한한다. |
| `diff@8.0.4` | `require('diff').diffChars(...)` 동기 호출 통과. [CJS](https://cdn.jsdelivr.net/npm/diff@8.0.4/libcjs/index.js) · [콜백 분기](https://cdn.jsdelivr.net/npm/diff@8.0.4/libcjs/diff/base.js) | 콜백 모드는 `setTimeout`이 필요하다. 동기에서도 입력 크기, `maxEditLength`·`timeout`을 제한한다. |
| `js-yaml@4.3.2` | `require('js-yaml').load(...)` 문자열 파싱 통과. [CJS](https://cdn.jsdelivr.net/npm/js-yaml@4.3.2/index.js) | 라이브러리와 파일 CLI를 구분한다. 외부 입력은 필요한 스키마와 문서·결과 크기 한도를 정한다. 날짜나 바이너리를 문자열과 같은 것으로 가정하지 않는다. |
| `fast-json-patch@3.1.1` | `require('fast-json-patch').applyPatch(...)` 동기 `replace` 통과. [core](https://cdn.jsdelivr.net/npm/fast-json-patch@3.1.1/commonjs/core.js) · [observe](https://cdn.jsdelivr.net/npm/fast-json-patch@3.1.1/commonjs/duplex.js) | `observe`/`unobserve`의 브라우저·타이머 경로는 제외한다. 신뢰하지 않는 패치는 허용 필드·경로, 연산 수를 먼저 검사하고 검증을 켠다. 기본으로 원본을 변경하므로 필요하면 이를 끈다. |
| `qrcode-generator@2.0.4` | `require('qrcode-generator')`로 ASCII `hi` → SVG 생성 통과. [CJS](https://cdn.jsdelivr.net/npm/qrcode-generator@2.0.4/dist/qrcode.js) | 캔버스 출력은 별개다. 기본 Byte 인코더는 한글 UTF-8을 보장하지 않으므로 인코더를 명시하고 실제 스캔 결과까지 확인한다. |

이전 대화의 다른 후보(`big.js`, `ramda`, `mathjs`, `marked`, `minisearch` 등)는 이 표의 JSVM 실측 대상이 아니므로 버전을 권장하지 않는다. 압축·검증·데이터 가공처럼 이미 같은 용도의 도구가 있는 경우 구체적인 필요가 생겼을 때 비교한다.

## 버전 고정과 재검증

- **`qs`**: 과거 README의 `6.9.7`은 당시 기본 엔트리 호환 기록이자 [CVE-2022-24999](https://github.com/advisories/GHSA-hrpp-h998-j3pp)의 백포트 버전이다. 이후 [별도 공지](https://github.com/advisories/GHSA-6pq8-jhm2-2vcw)의 영향 범위에는 들어간다. `6.17.1` 기본 경로는 `qs → side-channel → object-inspect`를 거쳐 `util.inspect.custom` 접근에서 실패했다. 같은 버전의 단일 파일은 통과했으므로 패키지 버전과 호출 경로를 함께 기록한다.
- **`xlsx`**: npm 배포 `0.18.5`는 [프로토타입 오염](https://github.com/advisories/GHSA-4r6h-8v6p-xvw6)·[ReDoS](https://github.com/advisories/GHSA-5pgg-2g8v-p4x9) 공지의 영향 범위다. [공식 CDN `0.20.3`](https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz)은 npm 버전과 다른 배포본이며 mini가 JSVM에서 실패했다. 외부 XLSX 처리가 필요하면 이 구버전에 머물기보다 지원 런타임으로 파싱을 분리하거나 CSV 입력을 받는다.
- **`markdown-it`, `diff`, `js-yaml`**: 초기 소스 검토 버전 `14.1.0`, `8.0.2`, `4.1.1`은 기능은 통과했지만 임시 트리의 `npm audit`에서 지적됐다. 각각 **`14.3.3`, `8.0.4`, `4.3.2`**로 바꿔 위 기능을 재검증했다. 세 패키지와 `qs@6.17.1`, `node-html-parser@7.0.2`를 담은 재검증용 트리는 당시 `npm audit --json` 보고 건수 0이었다. 서비스 전체나 향후 버전에 대한 보안 보증은 아니다.
- **`node-html-parser`**: 신규로 이 엔트리를 쓰는 경우 `7.0.2`를 정확히 고정하고 업그레이드할 때 다시 확인한다. `9.0.7`은 CJS여도 빌드가 사용하는 호스트 API가 달라 실패했다. 기존 Booklog처럼 HTML→텍스트만 필요하면 이 패키지를 추가할 이유는 없다.

새 패키지 도입 시 서비스별 `package.json`과 잠금 파일에 검증 버전을 남긴다. 호환성이 특정 버전과 엔트리에 묶인 경우 exact pin을 사용하되, 보안 업데이트를 막는 영구 고정으로 해석하지 않는다. 배포 출처, 사용한 엔트리, 의존성 트리, PocketBase 버전을 함께 비교한다.

### 스모크 테스트를 다시 돌리는 방법

1. 서비스 디렉터리 밖의 임시 작업 디렉터리에 정확 버전으로 설치한다. 설치 스크립트는 필요한 이유가 없으면 `--ignore-scripts`로 끄고, 설치 트리는 `npm audit`로 확인한다.
2. 임시 작업 디렉터리의 `hooks/smoke.pb.js`에서 `require`와 대표 호출을 테스트한다. 예: `require('qs/dist/qs.js').parse('a[b]=1').a.b === '1'`. 로딩 오류와 호출 오류를 따로 기록한다.
3. 그 디렉터리를 CWD로 잡고 고정 버전 바이너리의 `migrate up --dir=data --hooksDir=hooks --migrationsDir=migrations --hooksPool=0`으로 실행하면 서버를 띄우지 않고 확인할 수 있다. CLI 종료 코드만 보지 말고 훅의 출력 또는 오류 로그를 확인한다.
4. 실제 도입 전에는 서비스 cwd·설치 트리에서 라우트 또는 훅을 실행해 실제 입력, 한글·날짜·바이너리, 잘못된 값, 처리 한도까지 확인한다. 임시 테스트의 통과는 배포 환경의 통합 테스트를 대신하지 않는다.

이번 변경의 저장소 검증: [Booklog EPUB 메타데이터 테스트](../apps/booklog/__tests__/epub-metadata.test.mjs) 12개, [접근 제어 통합 테스트](../apps/booklog/__tests__/access-control.test.mjs)의 정상 EPUB 업로드·과도한 압축 해제 크기 거부 2개가 통과했다.

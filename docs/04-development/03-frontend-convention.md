# Frontend 컨벤션

> 근거: README §8, §9, §11.3. frontend/에는 Vite + React 스켈레톤이 있으며, 렌더러는 Three.js + React Three Fiber이며, 렌더링 모듈 루트는 `src/render/`다. (코드 기준)

- 타일 좌표(건물 배치·도로 연결성·경로 계산)와 3D 월드 좌표(렌더링·마우스 선택·이동 애니메이션, 1 타일 = 1 월드 단위, XZ 지면, Y 위)를 분리한다. (README §8.1)
- 렌더링 계층은 Terrain, Road, World Entities, Overlay, React UI로 나눈다. (README §8.3)
- 렌더링 프레임 속도와 시뮬레이션 Tick은 독립적으로 동작한다. (README §8.4)
- 클라이언트가 계산한 애니메이션 위치는 영속 상태를 변경하지 않는다. (README §9.4)
- 중복 SSE 이벤트는 Sequence 기준으로 무시한다. (README §9.4)
- 시민의 매 프레임 위치는 서버와 주고받지 않는다. (README §9.2)

## 기술 스택 (코드 기준)

- 언어: TypeScript. `tsconfig.app.json`에서 `noUnusedLocals`, `noUnusedParameters`, `verbatimModuleSyntax`, `erasableSyntaxOnly`를 켠다. (`frontend/tsconfig.app.json`)
- 빌드 / 개발 서버: Vite 8 + `@vitejs/plugin-react` + `@tailwindcss/vite`. `yarn build`는 `tsc -b && vite build`를 실행한다. (`frontend/package.json`, `frontend/vite.config.ts`)
- 패키지 매니저: Yarn 4.18.1, `nodeLinker: node-modules`. (`frontend/package.json` packageManager, `frontend/.yarnrc.yml`)
- 3D 렌더링: three, @react-three/fiber, @react-three/drei. 2D 렌더러 패키지는 쓰지 않는다.
- 스타일: Tailwind CSS v4. (`frontend/src/index.css`)
- 상태 / 서버 데이터: zustand, @tanstack/react-query. (`frontend/package.json`, `frontend/src/main.tsx`)
- 린터: oxlint. 규칙은 `react/rules-of-hooks`(error), `react/only-export-components`(warn)다. `yarn lint`로 실행한다. (`frontend/.oxlintrc.json`, `frontend/package.json`)
- 타입 검사: `yarn typecheck` = `tsc -b --noEmit`. (`frontend/package.json`)
- 테스트: Vitest 5, environment `node`. `yarn test`로 실행한다. (`frontend/vite.config.ts`, `frontend/src/smoke.test.ts`)
- 개발 프록시: `/api` 요청을 `http://localhost:8000`으로 넘긴다. (`frontend/vite.config.ts`)

## 디렉터리 구조 (코드 기준)

- `src/App.tsx`, `src/main.tsx`(StrictMode, QueryClientProvider 설정), `src/index.css`
- `src/render/`: 3D 렌더링 모듈 루트. `city-map/`(지형, 도로), `buildings/`, `camera/`를 두고 `citizens/`(Phase 3, 시민 렌더링·이동), `animation/`은 이후 추가한다. (README 디렉터리 구조)
- 시민처럼 프레임마다 바뀌는 상태(위치, 방향)는 React state가 아니라 컴포넌트 밖 typed array에 두고 `useFrame`에서 갱신한다. 패널의 휘발 값은 ref/`textContent`로 갱신하며, 선택 변경 외에는 React를 다시 렌더링하지 않는다.
- `src/stores/`: 빈 폴더 (`.gitkeep`만 있음)
- `src/api/`: REST 계층. 구성은 API client(base URL, 오류 처리, abort), DTO 타입, 런타임 타입 가드다. 응답은 가드를 통과한 값만 쓰고, 실패하면 명확한 오류를 내되 렌더 자원은 해체하지 않는다. DTO 키는 backend와 같은 snake_case이며 새 검증 라이브러리는 추가하지 않는다. (Phase 7 계획, [phase-07](../05-phases/phase-07-frontend-rest-integration.md))
- 데이터 소스 계층: `DataSource` 인터페이스를 Mock과 REST로 구현하고 `?source=mock`으로 고른다. REST 구현은 mock 생성기·Mock 엔진을 import하지 않는다. 세계 ID는 `?world=` > `VITE_WORLD_ID`, API 기본 주소는 `VITE_API_BASE_URL`(기본 `/api/v1`)이다.
- Snapshot과 Live 분리: `WorldSnapshot`은 `/view` 1회 응답(`as_of_tick`, `event_cursor`)의 불변 결과이고, `LiveState`는 별도 계층(Phase 7은 no-op, 다음 phase에서 SSE가 채움)이다. 서로 다른 `as_of_tick`의 응답을 한 상태로 섞어 보여주지 않는다.
- `src/map/`, `public/maps/`는 제거했다 (타일 맵 파일 포맷을 쓰지 않는다). `public/favicon.svg`

## 미정

- 코드 포매터 / 스타일 규칙(예: 들여쓰기, 세미콜론): TBD. 포매터 설정 파일이 없다. (코드 기준)
- 컴포넌트 배치 규칙: 렌더링 관련 코드는 `src/render/` 하위로 모으고, 대시보드·정보 패널 등 React UI의 배치는 TBD.

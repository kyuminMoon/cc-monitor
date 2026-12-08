# claude-code-monitor (model-routing)

Opus가 먼저 계획을 세우고, 작은 작업은 Sonnet과 Haiku 서브에이전트에 나눠 맡기는 Claude Code 구성입니다. 이 흐름을 실시간으로 보여주는 패널도 함께 들어 있습니다.

```
내 명령 → Opus (lead: 계획 → 분배 → 검증)
            ├─ 구현 조각 → Sonnet (build 등)
            └─ 조사·검토 → Haiku (search / grep / audit 등)   ← Sonnet을 거치지 않고 Opus에서 바로
          ← 결과를 Opus가 통합·검증 → 답변
```

Sonnet과 Haiku는 둘 다 Opus에게서 직접 일을 받습니다. 필요한 쪽만 쓰거나 둘을 동시에 쓸 수 있습니다.

## 설치

`<owner>`는 이 저장소를 올린 GitHub 계정으로 바꾸세요. Claude Code 터미널 세션에서 입력합니다.

```
/plugin install model-routing --marketplace <owner>/claude-code-monitor
```

`Add marketplace?`에 `y`를 누른 뒤 scope를 고릅니다. user를 고르면 모든 세션에 적용됩니다.
셸에서는 `claude plugin install model-routing --marketplace <owner>/claude-code-monitor`를 씁니다.

- private 저장소는 그 컴퓨터에 GitHub 인증(SSH 키 또는 `gh auth login` 후 `gh auth setup-git`)이 있어야 설치됩니다.
- 설치 없이 폴더에서 바로 쓰기: `claude --plugin-dir <clone한 폴더>`
- mod(function hooks)를 지원하는 Claude Code가 필요합니다. 2.1.339에서 만들고 테스트했습니다.

## 설치 후 할 일

1. 메인 모델을 Opus로 둡니다: `/model opus`
2. advisor를 끕니다: `/advisor off`. 이 구성에서는 Opus가 이미 lead라서, Opus advisor를 켜 두면 비용만 늘고 얻는 게 거의 없습니다.
3. 새 대화를 시작합니다(`/clear` 또는 새 세션). 위임 규칙은 시스템 프롬프트에 들어가므로 새 대화부터 적용됩니다.

## 들어 있는 것

### 위임 규칙
메인 모델이 Opus이고 Agent 도구를 쓸 수 있을 때만, 시스템 프롬프트에 아래 규칙을 추가합니다. Sonnet이나 Haiku가 메인일 때는 추가하지 않습니다.

- 코드를 건드리기 전에 계획을 세우고, 작업을 파일 범위와 검증 방법이 분명한 조각으로 나눕니다.
- 무엇이 어디 있는지 찾기 → `model-routing:search`
- 바꾸기 전에 사용처 찾기 → `model-routing:grep`
- 이미 설계한 구현 조각 → `model-routing:build`. 서로 독립적인 조각은 병렬로 맡깁니다.
- 완성된 diff 검토 → `model-routing:audit`
- 한 군데만 고치는 작은 수정이나, 전체 설계 판단이 필요한 일만 Opus가 직접 합니다.

`/routing delegate off`로 끄고 `/routing delegate on`으로 켭니다. 설정은 세션이 바뀌어도 유지되고, 새 대화부터 적용됩니다.

### 서브에이전트

| 에이전트 | 모델 | 역할 |
|---|---|---|
| `model-routing:build` | Sonnet | 설계된 구현 조각을 받아 코드 수정, 지정된 검증 실행. 넓은 조회는 Haiku(`search`/`grep`)에 다시 맡길 수 있음 |
| `model-routing:search` | Haiku | 저장소 구조 파악(읽기 전용) |
| `model-routing:grep` | Haiku | 심볼·문자열 사용처 찾기(읽기 전용) |
| `model-routing:audit` | Haiku | diff 버그 검토, worktree에서 실행 |

### 모니터링 패널

지금 무슨 일이 일어나는지를 실시간으로 보여줍니다. 무언가 실행되는 동안에는 0.3초마다 다시 그리고, 모두 쉬고 있으면 다시 그리지 않습니다.

```
 CLAUDE CODE MODEL ROUTING   OPUS PLANS · SONNET 5.5 BUILDS · HAIKU 5.5 SWARMS
 ─────────────────────────────────────────────────────────────────────
   ■ opus 5.5 · lead   ■ sonnet 5.5 · build   ■ haiku 5.5 · swarm   ■ opus · advisor
╭ OPUS 5.5 ────╮      ┏━━━━━━ Opus 5.5 · main session ━━━━━━┓
│ advisor      │ ┄●┄► ┃ ◐ dispatching · 12s                 ┃
│ ◆ consult    │      ┃ ▸ Agent build                       ┃
│ calls     3  │      ┗━━━━━━━━━━━━━━━━━┯━━━━━━━━━━━━━━━━━━━┛
│ ...          │                        ●  delegate to subagents
│ output tokens│      ┌────────●─────────┼─────────●──────────┐
│ opus   ██ 62%│      ▼                  ▼                    ▼
│ sonnet █  25%│  ┏ build ━━━━━┓   ┏ search ━━━━┓     ╭ audit ─────╮
│ haiku     13%│  ┃ sonnet 5.5 ┃   ┃ haiku 5.5  ┃     │ haiku      │
╰──────────────╯  ┃ ██░░░░  9s ┃   ┃ ░██░░░  4s ┃     │ ░░░░░░     │
                  ┃ ▸ Edit a.ts┃   ┃ ▸ Grep "x" ┃     │ ○ idle     │
                  ┗━━━━━━━━━━━━┛   ┗━━━━━━━━━━━━┛     ╰────────────╯
                        │   ← Sonnet이 Haiku를 부른 경우
                        ▼
                  ┏ ◐ grep haiku ┓
                  ┃ ▸ Grep "auth"┃
                  ┗━━━━━━━━━━━━━━┛
                  └──────────────────┬──────────────────┘
                                     ▼
                       ╭ back to opus 5.5 · lead ╮
                       │   integrate + verify    │
                       ╰─────────────────────────╯
 session log …
 opus [dispatching]  sonnet [building 1]  haiku [swarming 2]  subagents [3/3]  advisor [on call]
```

| 구역 | 표시 내용 |
|---|---|
| 맨 위 | 제목, 범례(모델별 색: lead · build · swarm · advisor) |
| advisor 칸 (왼쪽, 넓을 때) | advisor 모델, 상태(`off` / `on call` / `advising`), 호출 수, 마지막 호출 시각과 누가 불렀는지, 모델별 출력 토큰 비율. 자문 중이면 `┄●┄►` 화살표가 lead 쪽으로 움직입니다 |
| lead 박스 | 메인 모델, 상태(`thinking` / `working` / `dispatching` / `waiting`), 지금 하는 일, 경과 시간, 요청 수와 출력 토큰 |
| `delegate to subagents` 갈림길 | lead가 **직접** 띄운 서브에이전트마다 기둥이 하나씩 생깁니다. Opus가 Haiku를 바로 부르면 Haiku 카드가 이 줄에 바로 붙습니다. 일하는 기둥의 가지만 그 모델 색으로 켜지고 `●`가 lead에서 카드 쪽으로 움직입니다 |
| 카드 | 이름 / 모델 / 막대와 경과 시간(실행 중이면 움직이는 막대, 끝나면 모델 색 실선 `━━━`, 중단되면 점선 `╌╌╌`) / 지금 하는 일(또는 설명) / `◐ running` · `✓ done` · `■ stopped`. 빈 기둥은 `build`/`search`/`grep`/`audit` 자리로 흐리게 `○ idle` 표시 |
| 카드 아래 `│ ▼` 작은 카드 | 그 서브에이전트가 **다시** 띄운 하위 에이전트. 예를 들어 Sonnet `build`가 Haiku `grep`을 부르면 build 카드 아래에 붙습니다. 최대 2개, 나머지는 `+N more` |
| 합류선 `└──┬──┘`, `back to … lead` | 서브에이전트가 방금 끝나 결과가 lead로 돌아갈 때 그 가지가 켜지고 `●`가 lead 쪽으로 움직입니다 |
| session log | 최근 5건(전체 화면에서는 8건) |
| 하단 상태줄 | `opus [thinking]  sonnet [building 1]  haiku [swarming 2]  subagents [2/3]  advisor [on call]  delegate [on]` |

폭이 84칸 이상이면(보통 `/routing full`) 왼쪽에 advisor 칸이 생깁니다. 그보다 좁은 옆 패널에서는 advisor와 토큰 비율이 제목 아래 한 줄로 줄어듭니다.

카드 색은 **에이전트 이름이 아니라 모델**을 따릅니다. 그래서 이 플러그인의 에이전트든, oh-my-claudecode 같은 다른 플러그인의 에이전트든, 내장 `Explore`든 자기 모델 색으로 나타납니다.

움직이는 막대는 진행률이 아니라 "일하는 중"이라는 표시입니다. 서브에이전트의 실제 진행률은 알 수 없습니다.

모델 계열마다 색이 다릅니다. opus는 보라, sonnet은 주황, haiku는 파랑입니다.

### 명령

| 명령 | 동작 |
|---|---|
| (자동) | 세션이 시작될 때 패널을 엽니다. 터미널 폭이 좁으면(약 144열 미만) 자리가 날 때까지 기다립니다 |
| `/routing` 또는 `/routing show` | 패널 열기. 다음 세션부터 다시 자동으로 열림 |
| `/routing hide` | 패널 닫기. 새 세션에서도 계속 닫혀 있음(`show`로 다시 열 때까지) |
| `/routing toggle` | 열려 있으면 숨기고, 숨겨져 있으면 열기 |
| `/routing full` | 패널을 터미널 전체 화면으로 띄우기. `Esc`를 누르면 옆 패널로 돌아감 |
| `/routing demo` | build·search·grep·audit에 읽기 전용 작은 작업을 하나씩 동시에 실행합니다. 패널이 실제로 움직이는지 바로 확인할 수 있습니다. 결과는 채팅이 아니라 패널 로그에 남습니다 |
| `/routing status` | 현재 lead 모델, 모델별 토큰 비율, 서브에이전트 목록을 텍스트로 출력 |
| `/routing clear` | 카운터, 목록, 로그 초기화 |
| `/routing delegate on\|off` | 위임 규칙 켜기/끄기(새 대화부터 적용) |
| `/routing help` | 명령 목록 (패널 오른쪽 위에도 표시) |

`/routing demo` 참고:
- Haiku 3번, Sonnet 1번을 호출하므로 토큰이 조금 듭니다.
- build는 "파일을 수정하지 말라"는 지시를 받지만, 편집 도구 자체는 가지고 있습니다.
- audit은 worktree에서 실행되므로 git 저장소가 아닌 폴더에서는 시작되지 않을 수 있습니다. 그런 경우 명령 결과에 "Not started"로 표시됩니다.

> `/routing demo`의 `audit`는 worktree에서 돌기 때문에 git 저장소 안에서만 시작됩니다. git이 아닌 폴더에서는 search·grep·build만 실행됩니다.

## oh-my-claudecode(OMC)와 함께 쓰기

- **보이는 것:** OMC가 Agent 도구로 띄우는 에이전트(`executor`, `explore`, `architect` 등), OMC `team`(Claude Code 자체 팀 기능), Workflow로 띄운 에이전트. 모두 모델별 칸, 토큰 비율, 로그에 잡힙니다.
- **보이지 않는 것:** Claude Code 바깥의 별도 프로세스로 도는 작업. 예를 들어 `omc-teams`(tmux 워커), `/ask codex`·`/ask gemini`, `ccg`가 그렇습니다.
- **위임 규칙이 겹칩니다:** OMC에도 자체 위임 규칙(CLAUDE.md)이 있습니다. 위임은 OMC에 맡기고 패널은 모니터링만 쓰려면 `/routing delegate off`를 실행하세요. 끄더라도 패널 모니터링은 그대로 동작합니다.

## 한계

- 위임 여부는 결국 Opus가 판단합니다. 규칙은 지시일 뿐 강제가 아닙니다. CLAUDE.md 등에 다른 위임 규칙이 있으면 그쪽 에이전트가 선택될 수 있고, 그런 에이전트는 패널 하단에 표시됩니다.
- 서브에이전트의 진행률은 알 수 없어서 % 막대 대신 스피너를 씁니다.
- advisor를 켜 두면 호출 횟수만 표시하고, 조언 내용은 표시하지 않습니다(`Ctrl+O`로 확인).
- 패널 상태는 세션 단위라서 새 세션은 빈 패널에서 시작합니다.

## 개발

```bash
claude plugin validate .
claude plugin test .
```

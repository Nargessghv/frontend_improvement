# Frontend Improvement Plan (Workflow Progress + Bug Fixes)
- **Branch:** frontend_improvement
- **Context:** Upgrade "Workflow Progress" UI; fix two UX bugs; keep frontend in lockstep with backend stage events.

## Goals
- Make the Workflow Progress UI more "fantasy" yet clean and accessible.
- Reflect backend stage states in real time (no guessing).
- Fix Bug #1 (modal close on backdrop click) and Bug #2 (route persistence).

## Current vs Proposed
- **Current:** Basic progress indicators with minimal visual feedback; static stage display; inconsistent state reflection.
- **Proposed:** Rounded-2xl containers with soft shadows, subtle gradients, animated progress bars, and clear state transitions.

## Stages & States (source of truth: backend)
- **Stages (exact labels):** Layout Analysis, Presentation Planning, Content Generation, HTML Generation, HTML Refinement
- **States:** Pending (Swiss red), Completed (green with "completed" label)
- **Overall Progress:** Aggregate from backend per-stage status

| Stage | Pending State | Completed State |
|-------|---------------|-----------------|
| Layout Analysis | Swiss red pill, pending icon | Green pill, "completed" label, checkmark icon |
| Presentation Planning | Swiss red pill, pending icon | Green pill, "completed" label, checkmark icon |
| Content Generation | Swiss red pill, pending icon | Green pill, "completed" label, checkmark icon |
| HTML Generation | Swiss red pill, pending icon | Green pill, "completed" label, checkmark icon |
| HTML Refinement | Swiss red pill, pending icon | Green pill, "completed" label, checkmark icon |

## Backend → Frontend Contract
Expected payload structure:

```ts
type StageKey = 'layout_analysis' | 'presentation_planning' | 'content_generation' | 'html_generation' | 'html_refinement';

interface WorkflowStatus {
  overallPercent: number;               // 0–100
  stages: Record<StageKey, 'pending' | 'completed'>;
  // optional timestamps, iteration counts, etc.
}
```

**Sample JSON:**
```json
{
  "overallPercent": 60,
  "stages": {
    "layout_analysis": "completed",
    "presentation_planning": "completed", 
    "content_generation": "completed",
    "html_generation": "pending",
    "html_refinement": "pending"
  }
}
```

**Transport:** Currently using polling (every 2 seconds); websocket implementation planned for real-time updates.

## Event Handling Model
- **Polling:** 2-second intervals to fetch latest workflow status
- **State Mapping:** Direct backend state → UI visual mapping (no local derivation)
- **Loading States:** Skeleton loaders during initial fetch
- **Error States:** Graceful fallback with retry mechanism
- **Empty States:** Clear messaging when no workflow data available

## Acceptance Criteria
- [ ] Each stage pill shows Swiss red while **Pending** and turns green with "completed" when backend marks it **Completed**
- [ ] Overall Progress bar and "Overall Progress (X%)" match backend percentage exactly
- [ ] A11y: `role="progressbar"`, ARIA labels for states, keyboard navigation intact
- [ ] Dark-mode parity (if project supports it)
- [ ] Smooth transitions between states (CSS transitions)

## Bugs to Fix

### Bug #1 — Slide Review modal doesn't close on backdrop click
- **Repro:** Generate slides → click "Review slides" → modal opens → clicking outside does nothing
- **Expected:** Backdrop click closes modal; Esc closes; focus returns to trigger button
- **Plan:** Enable overlay click in modal component; add focus-restore; tests

### Bug #2 — Route resets to /dashboard after leaving/returning
- **Repro:** Be at `/projects/:id` (e.g., `/projects/332f42b0-...`) → leave tab/app → return → redirected to `/dashboard`
- **Expected:** Return to the last working route if user still has access
- **Plan:** Persist `lastVisitedPath` per user (localStorage or cookie); restore after auth guard completes; TTL 7 days; loop guard

## Test Plan

### E2E Tests
- [ ] Workflow stages transition pending→completed reflect colors/labels; overall progress updates
- [ ] Modal closes on backdrop click & Esc; focus restored
- [ ] Route persistence survives reload/revisit; lands back on `/projects/:id`

### Unit Tests
- [ ] Status mapping util (payload → UI state)
- [ ] Route persistence util (read/write/TTL)
- [ ] Modal component behavior (backdrop click, Esc, focus management)

### CI Integration
- [ ] Include in existing pipeline; flake-free
- [ ] Visual regression tests for workflow progress UI

## Milestones
- **Stage 0:** This documentation (current)
- **Stage 1:** UI shell + status mapping utilities
- **Stage 2:** Backend wiring and real-time updates
- **Stage 3:** Bug #1 fix (modal backdrop click)
- **Stage 4:** Bug #2 fix (route persistence)
- **Stage 5:** Tests + polish

## Risks & Mitigations
- **Desync with backend schema:** Define strict contract and implement type guards
- **Auth redirection loops:** Implement "restoredOnce" flag to prevent infinite redirects
- **Performance impact:** Optimize polling frequency and implement request deduplication
- **Browser compatibility:** Test across target browsers and implement polyfills if needed

## Out of Scope
- New backend endpoints
- Slide generation logic changes
- Global redesign
- New feature additions beyond workflow progress improvements

## Open Questions
- Exact backend transport (poll vs websocket)?
- Final color tokens for Swiss red/green?
- Should we implement optimistic updates for better UX?
- Do we need to support partial stage completion (e.g., "in progress")?

## Implementation Notes
- Use CSS custom properties for consistent theming
- Implement proper error boundaries for workflow status components
- Consider implementing a custom hook for workflow status management
- Ensure all interactive elements have proper focus indicators

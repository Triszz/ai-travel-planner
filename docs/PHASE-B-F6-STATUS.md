# F6 validator: status and open gaps (2027-01-02)

Branch `huy/phase-b-f6-validator`. This file records status only; contracts stay in `docs/contract/`.

| Check at Save                                  | Status      | Evidence                                                       |
| ---------------------------------------------- | ----------- | -------------------------------------------------------------- |
| V1 place and item exist                        | Implemented | unit, in-memory E2E                                            |
| V2 opening hours                               | Implemented | unit (V2-N3), in-memory E2E                                    |
| V3 travel time, overlap, day matches `startAt` | Implemented | unit (V3-N7), in-memory E2E (M6-SAVE-V3b, V3c)                 |
| V4 spending caps and group total               | Implemented | unit, in-memory E2E                                            |
| V5 outdoor stops and rain                      | Implemented | unit, in-memory E2E; shared provider, integration contract §17 |
| Item assigned to an inactive member            | Implemented | unit (VAL-009), in-memory E2E (PAR-12)                         |
| Browser check of F6, real model                | Not run     | none                                                           |

| #   | Open gap                                                                                                                                          | Needs                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| 1   | The agent requires an item for every member at every stop (`NO_ITEM`); Save does not (PAR-13, MM-E2E-01)                                          | Product Owner decision        |
| 2   | Closed: a stop outside `plan.trip.date` is 422 `OUTSIDE_REQUEST` (CTX-SAVE-06 to 08). A plan without trip context is still not checked, see gap 3 | Done                          |
| 3   | A plan without trip context skips the first leg and the time window; manual planning does not send that context                                   | F7                            |
| 4   | The Save contract example uses `PLACE_CLOSED` but the code returns `CLOSED`; `MEMBER_NOT_ACTIVE` is not documented                                | Approval to edit the contract |
| 5   | `docs/DECISIONS.md` G6 recomputes a 422 on retry; integration contract §17 and the Save code replay it                                            | Product Owner decision        |

# GET /places/{placeId}

- **Contract status:** Implemented in Milestone 1
- **API version:** v1
- **Base path:** `/api/v1`
- **Method:** `GET`
- **Path:** `/places/{placeId}`
- **Purpose:** Return one place together with its menu items and opening hours.

---

## 1. Responsibility and invariants

This endpoint returns a place with its menu. It does not generate a plan, call a model, compute a schedule or calculate costs.

The backend MUST enforce all of the following:

1. The response MUST contain the place information, the menu items of that place and the opening hours of that place.
2. The menu items MUST belong to the requested place. An item of another place MUST NOT appear.
3. The menu items and the place MUST be returned in a single response. The client MUST NOT need a second request to obtain the menu.
4. The response MUST NOT expose internal database fields such as row timestamps or internal foreign keys.
5. The ticket price of the place MUST NOT be added to the prices of the menu items. The two are separate amounts and MUST NOT be summed here.
6. The endpoint MUST NOT return the menu of a place that does not exist. It returns `404 place-not-found` instead.
7. The endpoint MUST NOT return user names, email addresses or any other personal data.

## 2. Authentication and authorization

- Authentication: not required for this milestone. The endpoint exposes public catalogue data only.

## 3. Request

### 3.1 Path parameter

| Name      | Type   | Required | Rules                                                              |
| --------- | ------ | -------: | ------------------------------------------------------------------ |
| `placeId` | string |      Yes | The place identifier published by the dataset, for example `p001`. |

An unknown identifier returns `404 place-not-found`. The identifier is looked up as an exact key; it is never interpolated into a database query.

### 3.2 Example request

```http
GET /api/v1/places/p001 HTTP/1.1
Host: api.example.test
Accept: application/json
```

## 4. Preconditions and state rules

1. The request MUST be a well-formed HTTP GET.
2. The place MUST exist. Otherwise the endpoint returns `404 place-not-found`.

## 5. Success response

- Status: `200 OK`
- Content-Type: `application/json`

```json
{
  "place": {
    "id": "p001",
    "name": "Bảo tàng Chứng tích Chiến tranh",
    "nameEn": "War Remnants Museum",
    "category": "museum",
    "categoryVi": "Bảo tàng",
    "district": "Quận 3",
    "address": "58 Võ Văn Tần, Phường 7, Quận 3",
    "lat": 10.7821,
    "lon": 106.6924,
    "coordPrecision": "exact",
    "description": "...",
    "indoorOutdoor": "indoor",
    "ticketPriceVnd": 40000,
    "priceLevel": 1,
    "typicalDurationMin": 90,
    "openingHoursNote": null,
    "interests": ["history", "museum"],
    "sources": [
      { "url": "https://www.openstreetmap.org/", "covers": ["geometry"] }
    ]
  },
  "menuItems": [
    {
      "itemId": "m0001",
      "placeId": "p001",
      "name": "Vé vào cổng",
      "kind": "ticket",
      "priceVnd": 40000
    }
  ],
  "openingHours": [
    {
      "weekday": "mon",
      "periods": [{ "start": "07:30", "end": "17:30", "overnight": false }]
    }
  ],
  "eligible": true
}
```

Field rules:

| Field                                | Type            | Rule                                                                               |
| ------------------------------------ | --------------- | ---------------------------------------------------------------------------------- |
| `place`                              | object          | The place, with the same shape as in the search response, minus `openingStatus`.   |
| `menuItems`                          | array           | The menu items of this place. Empty when the place has no menu.                    |
| `menuItems[].itemId`                 | string          | The menu item identifier published by the dataset.                                 |
| `menuItems[].placeId`                | string          | Always the requested `placeId`.                                                    |
| `menuItems[].name`                   | string          | The item name.                                                                     |
| `menuItems[].kind`                   | string          | One of `ticket`, `food`, `drink`, `service`.                                       |
| `menuItems[].priceVnd`               | integer         | The price in VND. Never a floating-point value.                                    |
| `openingHours`                       | array or `null` | One entry per weekday, or `null` when the place has no usable opening hours.       |
| `openingHours[].weekday`             | string          | One of `mon`, `tue`, `wed`, `thu`, `fri`, `sat`, `sun`.                            |
| `openingHours[].periods`             | array           | The opening periods of that weekday. Empty means the place is closed that day.     |
| `openingHours[].periods[].start`     | string          | The start of the period, `HH:MM`.                                                  |
| `openingHours[].periods[].end`       | string          | The end of the period, `HH:MM`. May be later than `24:00` for an overnight period. |
| `openingHours[].periods[].overnight` | boolean         | `true` when the period continues into the next calendar day.                       |
| `eligible`                           | boolean         | Whether the place satisfies the candidate eligibility rule.                        |

The `openingHours` array always contains the seven weekdays in order, so a client can render the whole week without filling in missing days.

## 6. Error responses

All errors use **RFC 9457 Problem Details** with `Content-Type: `application/problem+json``.

### 6.1 Error catalogue

| HTTP status | `type`                                           | `code`            | Meaning                                        |
| ----------: | ------------------------------------------------ | ----------------- | ---------------------------------------------- |
|       `404` | `urn:ai-travel-planner:problems:place-not-found` | `PLACE_NOT_FOUND` | No place exists with the requested identifier. |
|       `500` | `urn:ai-travel-planner:problems:internal-error`  | `INTERNAL_ERROR`  | Unexpected server error.                       |

### 6.2 Problem Details shape

```json
{
  "type": "urn:ai-travel-planner:problems:place-not-found",
  "title": "Not Found",
  "status": 404,
  "detail": "The requested place was not found.",
  "instance": "/api/v1/places/p999",
  "code": "PLACE_NOT_FOUND",
  "traceId": "83686235-3269-43c3-8d00-8b9f5421cad0"
}
```

`code` and `traceId` are extension members. Clients MUST branch on the stable `type` or `code`, not parse the human-readable `detail`.

### 6.3 Error-specific response requirements

- `place-not-found`: `404`; the response does not disclose whether the identifier ever existed.
- `internal-error`: `500`; generic detail only, without stack traces, SQL, secrets or private data.

## 7. Contract test requirements

Automated tests MUST cover at least:

- An existing place returns `200` with its own menu.
- A place with several menu items returns all of them.
- Every returned menu item belongs to the requested place.
- An unknown identifier returns `404 place-not-found` with `application/problem+json`.
- The response contains the seven weekday entries of the opening hours.
- An overnight period is marked as `overnight`.

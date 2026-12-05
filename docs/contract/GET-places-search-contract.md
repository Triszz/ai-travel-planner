# GET /places

- **Contract status:** Implemented in Milestone 1
- **API version:** v1
- **Base path:** `/api/v1`
- **Method:** `GET`
- **Path:** `/places`
- **Purpose:** Search the place catalogue by category, district, opening status and price level.

---

## 1. Responsibility and invariants

This endpoint searches places. It does not generate a plan, call a model, compute a schedule or calculate costs.

The backend MUST enforce all of the following:

1. Every filter is optional. An omitted filter MUST NOT restrict the results.
2. The filters MUST compose: a request with several filters returns the places that satisfy all of them.
3. A filter value MUST be validated against an allow-list or a strict format before it reaches the database. An arbitrary string MUST NOT be used as a database query fragment.
4. Only eligible places are returned. A place is eligible when it has valid opening hours, a valid ticket price and at least one valid menu item. An ineligible place MUST NOT appear in the results.
5. The opening status MUST be evaluated by the domain rule that owns it. The database pre-filter is a broad superset and MUST NOT decide the final open/closed answer.
6. The opening status is only evaluated when both a weekday and a time are supplied. When either is missing the response MUST NOT contain an opening status, because a status for an unspecified moment would be misleading.
7. The results MUST be sorted deterministically so that repeated searches return the same order.
8. The response MUST NOT expose internal database fields such as row timestamps or internal foreign keys.
9. The endpoint MUST NOT return a menu item list; menu items are returned by the place detail endpoint.

## 2. Authentication and authorization

- Authentication: not required for this milestone. The endpoint exposes public catalogue data only.
- The endpoint MUST NOT return user names, email addresses or any other personal data.

## 3. Request

### 3.1 Query parameters

| Name         | Type    | Required | Rules                                                                                                                           |
| ------------ | ------- | -------: | ------------------------------------------------------------------------------------------------------------------------------- |
| `category`   | string  |       No | A place category key, for example `museum`. An empty value is treated as omitted.                                               |
| `district`   | string  |       No | A district name as published by the dataset, for example `Quận 1`. An empty value is treated as omitted.                        |
| `weekday`    | string  |       No | One of `mon`, `tue`, `wed`, `thu`, `fri`, `sat`, `sun`. An empty value is treated as omitted.                                   |
| `time`       | string  |       No | A local clock time `HH:MM` between `00:00` and `23:59`, in `Asia/Ho_Chi_Minh` local time. An empty value is treated as omitted. |
| `priceLevel` | integer |       No | An integer between `1` and `4`. An empty value is treated as omitted.                                                           |
| `limit`      | integer |       No | A positive integer. The value is capped at `200`. The default is `50`.                                                          |
| `offset`     | integer |       No | A non-negative integer. The default is `0`.                                                                                     |

When `weekday` is supplied without `time`, or `time` without `weekday`, the opening-status filter is not applied and the response contains no opening status.

### 3.2 Example request

```http
GET /api/v1/places?category=museum&district=Qu%E1%BA%ADn%201&weekday=mon&time=10:00&priceLevel=1&limit=50 HTTP/1.1
Host: api.example.test
Accept: application/json
```

## 4. Preconditions and state rules

1. The request MUST be a well-formed HTTP GET.
2. Every supplied filter MUST pass validation. A malformed value returns `400 invalid-search-filter` and the search is not executed.
3. Only eligible places are eligible for the result set.

## 5. Success response

- Status: `200 OK`
- Content-Type: `application/json`

```json
{
  "items": [
    {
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
      ],
      "openingStatus": {
        "open": true,
        "weekday": "mon",
        "time": "10:00",
        "closesAtMinute": 1020
      }
    }
  ],
  "total": 1,
  "limit": 50,
  "offset": 0
}
```

Field rules:

| Field                                  | Type              | Rule                                                                          |
| -------------------------------------- | ----------------- | ----------------------------------------------------------------------------- |
| `items`                                | array             | The matching eligible places.                                                 |
| `items[].id`                           | string            | The place identifier published by the dataset, preserved as-is.               |
| `items[].name`                         | string            | The Vietnamese name.                                                          |
| `items[].nameEn`                       | string or `null`  | The English name when the dataset provides one.                               |
| `items[].category`                     | string            | The machine-readable category key.                                            |
| `items[].categoryVi`                   | string            | The human-readable Vietnamese category.                                       |
| `items[].district`                     | string            | The district name.                                                            |
| `items[].address`                      | string            | The address.                                                                  |
| `items[].lat`                          | number            | The latitude.                                                                 |
| `items[].lon`                          | number            | The longitude.                                                                |
| `items[].coordPrecision`               | string            | The precision of the coordinates, for example `exact`.                        |
| `items[].description`                  | string            | The description.                                                              |
| `items[].indoorOutdoor`                | string            | `indoor` or `outdoor`.                                                        |
| `items[].ticketPriceVnd`               | integer           | The adult ticket price in VND. Never a floating-point value.                  |
| `items[].priceLevel`                   | integer           | The price level, `1` to `4`.                                                  |
| `items[].typicalDurationMin`           | integer           | The typical visit duration in minutes.                                        |
| `items[].openingHoursNote`             | string or `null`  | A note about the opening hours, when the dataset provides one.                |
| `items[].interests`                    | array of strings  | The interest tags of the place.                                               |
| `items[].sources`                      | array of objects  | The source attributions of the place, each with a `url` and a `covers` array. |
| `items[].openingStatus`                | object or absent  | Present only when both `weekday` and `time` were supplied.                    |
| `items[].openingStatus.open`           | boolean           | Whether the place is open at the requested weekday and time.                  |
| `items[].openingStatus.weekday`        | string            | The evaluated weekday key.                                                    |
| `items[].openingStatus.time`           | string            | The evaluated local time, `HH:MM`.                                            |
| `items[].openingStatus.closesAtMinute` | integer or `null` | The minute of the day the place closes, when it is open.                      |
| `total`                                | integer           | The number of returned places.                                                |
| `limit`                                | integer           | The effective limit that was applied.                                         |
| `offset`                               | integer           | The effective offset that was applied.                                        |

The `openingStatus` member MUST be absent, not `null`, when the opening status was not evaluated.

## 6. Error responses

All errors use **RFC 9457 Problem Details** with `Content-Type: application/problem+json`.

### 6.1 Error catalogue

| HTTP status | `type`                                                 | `code`                  | Meaning                                                 |
| ----------: | ------------------------------------------------------ | ----------------------- | ------------------------------------------------------- |
|       `400` | `urn:ai-travel-planner:problems:invalid-search-filter` | `INVALID_SEARCH_FILTER` | A filter value is malformed or outside its allowed set. |
|       `500` | `urn:ai-travel-planner:problems:internal-error`        | `INTERNAL_ERROR`        | Unexpected server error.                                |

### 6.2 Problem Details shape

```json
{
  "type": "urn:ai-travel-planner:problems:invalid-search-filter",
  "title": "Bad Request",
  "status": 400,
  "detail": "The weekday filter must be one of: mon, tue, wed, thu, fri, sat, sun.",
  "instance": "/api/v1/places",
  "code": "INVALID_SEARCH_FILTER",
  "parameter": "weekday",
  "traceId": "1aa72dd7-24e4-4642-be91-ea17d54a3de3"
}
```

`code`, `parameter` and `traceId` are extension members. `parameter` names the offending query parameter. Clients MUST branch on the stable `type` or `code`, not parse the human-readable `detail`.

### 6.3 Error-specific response requirements

- `invalid-search-filter`: `400`; the response names the offending parameter and lists the accepted values where the set is closed.
- `internal-error`: `500`; generic detail only, without stack traces, SQL, secrets or private data.

## 7. Time and timezone semantics

The `weekday` and `time` filters are expressed in **local Vietnam time (`Asia/Ho_Chi_Minh`, UTC+7)**, not in UTC. The backend never converts the supplied time to UTC before evaluating it.

The opening-hours rule uses these intervals:

- The opening interval is **inclusive**.
- The closing interval is **exclusive**.

A period whose end is later than `24:00` continues into the next calendar day. A place can therefore be open at a weekday and time that is covered by a period that started on the **previous** weekday, including a Sunday period that continues into Monday.

## 8. Contract test requirements

Automated tests MUST cover at least:

- A successful search with no filter.
- A search filtered by category.
- A search filtered by district.
- A search filtered by price level.
- A search filtered by weekday and time.
- A search with several filters combined.
- A search that matches no place.
- A search that excludes an ineligible place.
- An invalid `weekday` returns `400 invalid-search-filter`.
- An invalid `time` returns `400 invalid-search-filter`.
- An invalid `priceLevel` returns `400 invalid-search-filter`.
- The results are sorted deterministically.

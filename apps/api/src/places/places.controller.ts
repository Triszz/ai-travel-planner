import { Controller, Get, Param, Query } from '@nestjs/common';

import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import { isEligiblePlace } from './domain/place-eligibility.js';
import { WEEKDAYS } from './domain/opening-hours.js';
import { PlacesService, parseSearchQuery } from './places.service.js';
import type { PlaceSearchQuery } from './places.service.js';
import type { PlaceWithMenu } from './repositories/place.repository.js';

/** Formats a minute of the day as a `HH:MM` clock time. */
function formatMinute(minute: number): string {
  const hours = Math.floor(minute / 60);
  const minutes = minute % 60;

  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/**
 * The shape of a place as it is exposed to a client.
 *
 * Only the fields the product needs are exposed; the internal database
 * columns (timestamps, foreign keys) are not.
 */
function toPlaceResponse(place: PlaceWithMenu) {
  return {
    id: place.id,
    name: place.name,
    nameEn: place.nameEn,
    category: place.category,
    categoryVi: place.categoryVi,
    district: place.district,
    address: place.address,
    lat: place.lat,
    lon: place.lon,
    coordPrecision: place.coordPrecision,
    description: place.description,
    indoorOutdoor: place.indoorOutdoor,
    ticketPriceVnd: place.ticketPriceVnd,
    priceLevel: place.priceLevel,
    typicalDurationMin: place.typicalDurationMin,
    openingHoursNote: place.openingHoursNote,
    interests: [...place.interests],
    sources: place.sources.map((source) => ({
      url: source.url,
      covers: [...source.covers],
    })),
    ...(place.openingStatus ? { openingStatus: place.openingStatus } : {}),
  };
}

/**
 * The opening hours of a place, rendered for the detail view.
 */
function toOpeningHoursResponse(openingHours: PlaceWithMenu['openingHours']) {
  if (openingHours === null) {
    return null;
  }

  return WEEKDAYS.map((weekday) => ({
    weekday,
    periods: openingHours[weekday].map((period) => ({
      start: formatMinute(period.startMinute),
      end: formatMinute(period.endMinute),
      overnight: period.endMinute > 1440,
    })),
  }));
}

@Controller('places')
export class PlacesController {
  constructor(private readonly placesService: PlacesService) {}

  /**
   * Searches places.
   *
   * Every filter is optional and they compose freely. An omitted filter does
   * not restrict the results.
   */
  @Get()
  async search(@Query() query: PlaceSearchQuery) {
    const filters = parseSearchQuery(query);

    const result = await this.placesService.search(filters);

    return {
      items: result.items.map((place) => toPlaceResponse(place)),
      total: result.total,
      limit: result.limit,
      offset: result.offset,
    };
  }

  /**
   * Returns a place with its menu items.
   */
  @Get(':placeId')
  async findById(@Param('placeId') placeId: string) {
    const place = await this.placesService.findById(placeId);

    if (place === null) {
      throw new ProblemDetailsException({
        status: 404,
        type: 'place-not-found',
        code: 'PLACE_NOT_FOUND',
        title: 'Not Found',
        detail: 'The requested place was not found.',
      });
    }

    return {
      place: toPlaceResponse(place),
      menuItems: place.menuItems.map((item) => ({
        itemId: item.itemId,
        placeId: item.placeId,
        name: item.name,
        kind: item.kind,
        priceVnd: item.priceVnd,
      })),
      openingHours: toOpeningHoursResponse(place.openingHours),
      eligible: isEligiblePlace(place, place.menuItems),
    };
  }
}

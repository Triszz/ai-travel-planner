import type { Prisma } from '../../generated/prisma/client.js';
import type { MenuItem, Place, PlaceOpeningPeriod } from '../domain/place.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import type { ImportTarget } from '../importer/dataset-importer.js';
import { toDomainPlace } from './prisma-place.repository.js';

/**
 * The PostgreSQL implementation of the {@link ImportTarget} contract.
 *
 * The import runs inside a single transaction, so a failure never leaves the
 * store half written. The places and menu items are upserted on their source
 * id, so an existing record keeps its identity and no duplicate can ever
 * appear. The opening periods are fully derived from the dataset and are
 * therefore rewritten. A record that disappeared upstream is deleted.
 */
/**
 * The import is one all-or-nothing transaction of a few hundred upserts. Prisma's
 * default interactive-transaction timeout is 5 s, which a remote database
 * (round trip of tens of milliseconds per query) exceeds. The limits are
 * generous because this is an operator command, not a request handler.
 */
const IMPORT_TRANSACTION_OPTIONS = {
  maxWait: 30_000,
  timeout: 300_000,
} as const;

export class PrismaImportTarget implements ImportTarget {
  constructor(private readonly prisma: PrismaClient) {}

  async listPlaces(): Promise<readonly Place[]> {
    const rows = await this.prisma.place.findMany({
      include: { openingPeriods: true, menuItems: true },
    });

    return rows.map((row) => toDomainPlace(row));
  }

  async listMenuItems(): Promise<readonly MenuItem[]> {
    const rows = await this.prisma.menuItem.findMany({
      orderBy: { itemId: 'asc' },
    });

    return rows.map((row): MenuItem => ({
      itemId: row.itemId,
      placeId: row.placeId,
      name: row.name,
      kind: row.kind as MenuItem['kind'],
      priceVnd: row.priceVnd,
    }));
  }

  async applyDataset(input: {
    readonly places: readonly Place[];
    readonly openingPeriods: readonly PlaceOpeningPeriod[];
    readonly menuItems: readonly MenuItem[];
  }): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.placeOpeningPeriod.deleteMany({});

      for (const place of input.places) {
        const data = {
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
          sources: place.sources as unknown as Prisma.InputJsonValue,
        };

        await tx.place.upsert({
          where: { id: place.id },
          create: { id: place.id, ...data },
          update: data,
        });
      }

      if (input.openingPeriods.length > 0) {
        await tx.placeOpeningPeriod.createMany({
          data: input.openingPeriods.map((period) => ({
            placeId: period.placeId,
            weekday: period.weekday,
            startMinute: period.startMinute,
            endMinute: period.endMinute,
          })),
        });
      }

      for (const item of input.menuItems) {
        const data = {
          placeId: item.placeId,
          name: item.name,
          kind: item.kind,
          priceVnd: item.priceVnd,
        };

        await tx.menuItem.upsert({
          where: { itemId: item.itemId },
          create: { itemId: item.itemId, ...data },
          update: data,
        });
      }

      // A record that disappeared upstream must not linger.
      await tx.menuItem.deleteMany({
        where: {
          itemId: { notIn: input.menuItems.map((item) => item.itemId) },
        },
      });

      await tx.place.deleteMany({
        where: { id: { notIn: input.places.map((place) => place.id) } },
      });
    }, IMPORT_TRANSACTION_OPTIONS);
  }
}

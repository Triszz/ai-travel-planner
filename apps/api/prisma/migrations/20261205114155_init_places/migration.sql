-- CreateTable
CREATE TABLE "Place" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameEn" TEXT,
    "category" TEXT NOT NULL,
    "categoryVi" TEXT NOT NULL,
    "district" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lon" DOUBLE PRECISION NOT NULL,
    "coordPrecision" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "indoorOutdoor" TEXT NOT NULL,
    "ticketPriceVnd" INTEGER NOT NULL,
    "priceLevel" INTEGER NOT NULL,
    "typicalDurationMin" INTEGER NOT NULL,
    "openingHoursNote" TEXT,
    "interests" TEXT[],
    "sources" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Place_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlaceOpeningPeriod" (
    "id" SERIAL NOT NULL,
    "placeId" TEXT NOT NULL,
    "weekday" INTEGER NOT NULL,
    "startMinute" INTEGER NOT NULL,
    "endMinute" INTEGER NOT NULL,

    CONSTRAINT "PlaceOpeningPeriod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MenuItem" (
    "itemId" TEXT NOT NULL,
    "placeId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "priceVnd" INTEGER NOT NULL,

    CONSTRAINT "MenuItem_pkey" PRIMARY KEY ("itemId")
);

-- CreateIndex
CREATE INDEX "Place_category_idx" ON "Place"("category");

-- CreateIndex
CREATE INDEX "Place_district_idx" ON "Place"("district");

-- CreateIndex
CREATE INDEX "Place_priceLevel_idx" ON "Place"("priceLevel");

-- CreateIndex
CREATE INDEX "PlaceOpeningPeriod_placeId_weekday_idx" ON "PlaceOpeningPeriod"("placeId", "weekday");

-- CreateIndex
CREATE UNIQUE INDEX "PlaceOpeningPeriod_placeId_weekday_startMinute_endMinute_key" ON "PlaceOpeningPeriod"("placeId", "weekday", "startMinute", "endMinute");

-- CreateIndex
CREATE INDEX "MenuItem_placeId_idx" ON "MenuItem"("placeId");

-- AddForeignKey
ALTER TABLE "PlaceOpeningPeriod" ADD CONSTRAINT "PlaceOpeningPeriod_placeId_fkey" FOREIGN KEY ("placeId") REFERENCES "Place"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MenuItem" ADD CONSTRAINT "MenuItem_placeId_fkey" FOREIGN KEY ("placeId") REFERENCES "Place"("id") ON DELETE CASCADE ON UPDATE CASCADE;

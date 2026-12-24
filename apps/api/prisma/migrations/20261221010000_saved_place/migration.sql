-- Want-to-go places per member.
--
-- PA#5 scope part S3 ("your places") starts with a want-to-go list. This table
-- is that list: one row per (member, place) the member wants to go to.
--
-- It is deliberately NOT a visit and NOT a review. A check-in ("I have been
-- here") is a different fact with a different time, and the brief requires
-- reviews only after a check-in; storing an intention and a visit in one row
-- would make that rule impossible to enforce. Those tables are separate work.
--
-- The pair (userId, placeId) is the primary key rather than a surrogate id:
-- the product has exactly one entry per place per member, so a repeated save
-- cannot create a duplicate, and no application code has to check first.
--
-- No name or email is copied here: a member is a `userId` and a place is a
-- dataset id. `Place` and `User` already hold the rest.
--
-- Additive only: no existing table or column is altered or dropped. A member
-- with no row has an empty list, which is the empty state, not an error.

-- CreateTable
CREATE TABLE "SavedPlace" (
    "userId" TEXT NOT NULL,
    "placeId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SavedPlace_pkey" PRIMARY KEY ("userId","placeId")
);

-- CreateIndex
CREATE INDEX "SavedPlace_userId_createdAt_idx" ON "SavedPlace"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "SavedPlace" ADD CONSTRAINT "SavedPlace_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedPlace" ADD CONSTRAINT "SavedPlace_placeId_fkey" FOREIGN KEY ("placeId") REFERENCES "Place"("id") ON DELETE CASCADE ON UPDATE CASCADE;

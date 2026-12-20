-- Member interest profiles.
--
-- PA#5 scope part S2 asks for an interests profile per account, and the agent's
-- `get_profile` tool already had a `findInterests` seam that answered with an
-- empty array because "the User model persists neither interests nor visited
-- places". This table is that persistence.
--
-- Its own table rather than a column on `User`, for two reasons:
--   * `User` is read on every authentication and by the invite flow, which has
--     no business loading interests; a separate row keeps that read narrow.
--   * it makes "the agent may only see interests" a structural fact: the tool
--     reads this table, which holds no name, email or password hash at all.
--
-- `interests` is a PostgreSQL text array, matching how the place dataset
-- stores the same vocabulary. The API validates every element against that
-- vocabulary, so an unknown value cannot be stored through the API.
--
-- Additive only: no existing table or column is altered or dropped. A member
-- with no row has no interests, which is the empty state, not an error.

-- CreateTable
CREATE TABLE "MemberProfile" (
    "userId" TEXT NOT NULL,
    "interests" TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MemberProfile_pkey" PRIMARY KEY ("userId")
);

-- AddForeignKey
ALTER TABLE "MemberProfile" ADD CONSTRAINT "MemberProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

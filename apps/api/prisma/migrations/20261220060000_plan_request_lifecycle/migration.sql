-- Request lifecycle identity on a plan.
--
-- PA#5 criterion 4 measures one planning request from the moment it is opened
-- to the moment its schedule is saved, in both modes. The request id is minted
-- once, when the request is opened, and copied onto the draft. Save reads it
-- from the row, not from the client, so the two events of one request can be
-- paired and a client cannot forge either the id or the mode.
--
-- Both columns are nullable: a draft created outside a measured request (a
-- test, a script, every row written before this migration) has no lifecycle
-- identity, and Save then records nothing rather than guessing one.
-- Additive only: no existing column is altered or dropped.

-- AlterTable
ALTER TABLE "Plan" ADD COLUMN "requestId" TEXT,
ADD COLUMN "mode" TEXT;

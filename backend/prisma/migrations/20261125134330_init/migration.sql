-- CreateTable
CREATE TABLE "Admin" (
    "cid" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL DEFAULT '',
    "addedBy" TEXT NOT NULL,
    "addedAt" TEXT NOT NULL
);

-- CreateTable
CREATE TABLE "Config" (
    "kind" TEXT NOT NULL,
    "icao" TEXT NOT NULL,
    "wef" TEXT NOT NULL,
    "config" TEXT NOT NULL,
    "comment" TEXT NOT NULL DEFAULT '',
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL,

    PRIMARY KEY ("kind", "icao", "wef")
);

-- CreateTable
CREATE TABLE "ConfigHistory" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "kind" TEXT NOT NULL,
    "icao" TEXT NOT NULL,
    "wef" TEXT NOT NULL,
    "config" TEXT NOT NULL,
    "comment" TEXT NOT NULL DEFAULT '',
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL,
    "archivedBy" TEXT NOT NULL,
    "archivedAt" TEXT NOT NULL
);

-- CreateTable
CREATE TABLE "Token" (
    "cid" TEXT NOT NULL PRIMARY KEY,
    "hash" TEXT NOT NULL,
    "createdAt" TEXT NOT NULL
);

-- CreateIndex
CREATE INDEX "ConfigHistory_kind_icao_idx" ON "ConfigHistory"("kind", "icao");

-- Persist only keyed login-attempt identifiers; no raw usernames or IP addresses are stored.
CREATE TABLE "AuthLoginAttempt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "usernameHash" TEXT NOT NULL,
    "ipHash" TEXT NOT NULL,
    "success" BOOLEAN NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "AuthLoginAttempt_usernameHash_success_createdAt_idx" ON "AuthLoginAttempt"("usernameHash", "success", "createdAt");
CREATE INDEX "AuthLoginAttempt_ipHash_success_createdAt_idx" ON "AuthLoginAttempt"("ipHash", "success", "createdAt");
CREATE INDEX "AuthLoginAttempt_createdAt_idx" ON "AuthLoginAttempt"("createdAt");

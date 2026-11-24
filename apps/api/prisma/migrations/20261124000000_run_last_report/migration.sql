-- The agent's latest report on a run. A late delivery whose signed terms set
-- latePolicy.idleSeconds is refunded once the agent stops reporting that long.
ALTER TABLE "provider_runs" ADD COLUMN "lastReportAt" TIMESTAMP(3);
